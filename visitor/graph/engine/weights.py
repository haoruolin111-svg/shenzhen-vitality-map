# -*- coding: utf-8 -*-
"""FP-Growth closed frequent itemsets and 50/50 recipe weighting.

Ports:
  - fp_closed()          from 最终计算代码.py
  - combos_and_weights() from 10_完整复现代码.py
"""
from __future__ import annotations

import math
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

TYPES = ("市井烟火", "消费体验", "产城融合", "公共休闲")
SHORT = {"市井烟火": "市井", "消费体验": "消费", "产城融合": "产城", "公共休闲": "公共"}
BUDGET = {
    "功能容量": 30.0,
    "其他基础条件": 30.0,
    "圈层需求": 10.0,
    "圈层供给": 10.0,
    "圈层供需匹配加分": 10.0,
    "功能业态": 10.0,
}
LAYER = {
    "圈层需求": "L1",
    "圈层供给": "L1",
    "圈层供需匹配加分": "L1",
    "功能容量": "L2",
    "其他基础条件": "L2",
    "功能业态": "L3",
}


# ---------------------------------------------------------------------------
# FP-tree closed itemset mining (ported from 最终计算代码.py)
# ---------------------------------------------------------------------------
class FPNode:
    __slots__ = ("item", "count", "parent", "children")

    def __init__(self, item=None, count=0, parent=None):
        self.item, self.count, self.parent = item, count, parent
        self.children = {}


def make_tree(paths, minimum):
    counts = defaultdict(int)
    for items, weight in paths:
        for item in items:
            counts[item] += weight
    counts = {i: c for i, c in counts.items() if c >= minimum}
    if not counts:
        return {}, {}
    order = {i: k for k, i in enumerate(sorted(counts, key=lambda i: (-counts[i], i)))}
    root = FPNode()
    headers = {i: [] for i in counts}
    for items, weight in paths:
        current = root
        for item in sorted((i for i in items if i in counts), key=order.get):
            if item not in current.children:
                child = FPNode(item, 0, current)
                current.children[item] = child
                headers[item].append(child)
            current = current.children[item]
            current.count += weight
    return headers, counts


def fp_closed(binary: np.ndarray, minimum: int) -> dict[tuple[int, ...], int]:
    """FP-tree bitmask conditional projection; returns {itemset: extent_mask}.

    Ported from 最终计算代码.py.  n <= 13 in this project, so a brute-force
    verification of extents is also performed.
    """
    n, p = binary.shape
    groups = defaultdict(list)
    for j in range(p):
        mask = sum(1 << i for i in range(n) if binary[i, j])
        if mask.bit_count() >= minimum:
            groups[mask].append(j)
    masks = sorted(groups)
    members = [tuple(groups[m]) for m in masks]
    transactions = [([g for g, mask in enumerate(masks) if mask >> i & 1], 1) for i in range(n)]
    headers, counts = make_tree(transactions, minimum)
    full = (1 << n) - 1
    extents = set()

    def walk(hdr, support, prefix):
        for item in sorted(hdr, key=lambda i: (support[i], -i)):
            extent = prefix & masks[item]
            if extent.bit_count() < minimum:
                continue
            extents.add(extent)
            conditional = []
            for node in hdr[item]:
                path, parent = [], node.parent
                while parent is not None and parent.item is not None:
                    path.append(parent.item)
                    parent = parent.parent
                if path:
                    conditional.append((path, node.count))
            child, child_counts = make_tree(conditional, minimum)
            if child:
                walk(child, child_counts, extent)

    if headers:
        walk(headers, counts, full)

    closed = {}
    for extent in extents:
        expanded = tuple(sorted(
            j for g, mask in enumerate(masks)
            if mask & extent == extent for j in members[g]
        ))
        closed[expanded] = extent

    # brute-force integrity check (same as original)
    expected = set()
    for subset in range(1, 1 << n):
        extent = full
        seen = False
        for mask in masks:
            if mask & subset == subset:
                extent &= mask
                seen = True
        if seen and extent.bit_count() >= minimum:
            expected.add(extent)
    if set(closed.values()) != expected:
        raise AssertionError("闭合频繁外延完整性校验失败")
    return closed


# ---------------------------------------------------------------------------
# 50/50 weighting (ported from 10_完整复现代码.py)
# ---------------------------------------------------------------------------
def combos_and_weights(nodes: pd.DataFrame, case_hit: np.ndarray) -> tuple[list, list]:
    """Given node metadata and hit-degree matrix for one type, return combo_rows and weight_rows."""
    binary = case_hit > 0
    ncase, nnode = binary.shape
    modules = nodes["得分组成"].astype(str).to_numpy()
    minimum = math.ceil(0.50 * ncase - 1e-10)
    closed = fp_closed(binary, minimum)

    combos = []
    for members in closed:
        if len(members) < 2 or len({modules[j] for j in members}) < 2:
            continue
        hit = binary[:, list(members)].all(axis=1)
        support = float(hit.mean())
        combos.append({"members": list(members), "hit": hit, "support": support, "value": support})
    combos.sort(key=lambda c: (-c["support"], -len(c["members"]), c["members"]))

    if not combos:
        raise ValueError(f"没有跨模块闭合组合")

    p = binary.mean(axis=0)
    B = p.copy()
    involvement = np.zeros(nnode, dtype=float)
    for c in combos:
        for j in c["members"]:
            involvement[j] += c["value"]
    if involvement.max() > 0:
        involvement /= involvement.max()

    credit = np.zeros(nnode, dtype=float)
    case_credit = np.zeros(ncase, dtype=float)
    for i in range(ncase):
        active = [c for c in combos if c["hit"][i]]
        total = sum(c["value"] for c in active)
        if total == 0:
            # Case matches no cross-module combo (e.g. a sparse new case):
            # it simply contributes no combination credit.
            continue
        for c in active:
            share = c["value"] / total / ncase
            case_credit[i] += share
            ix = np.asarray(c["members"], dtype=int)
            a = p[ix] * (1 + involvement[ix])
            if a.sum() <= 0:
                raise ValueError("组合内部节点比例为零")
            credit[ix] += share * a / a.sum()

    weight = np.zeros(nnode, dtype=float)
    zero_C = []
    for module, budget in BUDGET.items():
        ix = np.flatnonzero(modules == module)
        if B[ix].sum() <= 0:
            raise ValueError(f"{module} ΣB=0")
        b = B[ix] / B[ix].sum()
        c = credit[ix]
        if c.sum() > 0:
            weight[ix] = budget * (0.5 * b + 0.5 * c / c.sum())
        else:
            zero_C.append(module)
            weight[ix] = budget * b
        if not np.isclose(weight[ix].sum(), budget, atol=1e-10):
            raise ValueError(f"{module} 预算不守恒")
    if not np.isclose(weight.sum(), 100, atol=1e-10):
        raise ValueError("配方未合计100分")

    ids = nodes["节点ID"].astype(str).to_numpy()
    combo_rows = []
    for k, c in enumerate(combos, 1):
        ix = c["members"]
        combo_rows.append({
            "组合ID": f"FC_{nodes['活力类型'].iloc[0]}_{k:03d}",
            "类型": nodes["活力类型"].iloc[0],
            "成员节点ID": "；".join(ids[j] for j in ix),
            "成员节点名称": "；".join(str(nodes.iloc[j]["节点名称"]) for j in ix),
            "组合长度": len(ix),
            "支持案例数": int(c["hit"].sum()),
            "支持率": c["support"],
            "组合价值": c["value"],
        })

    weight_rows = []
    for j, row in nodes.iterrows():
        weight_rows.append({
            "类型": row["活力类型"],
            "节点ID": row["节点ID"],
            "名称": row["节点名称"],
            "模块": modules[j],
            "层级": LAYER[modules[j]],
            "覆盖率p": float(p[j]),
            "基础贡献B": float(B[j]),
            "组合参与度I": float(involvement[j]),
            "组合贡献C": float(credit[j]),
            "最终权重_分": float(weight[j]),
        })
    return combo_rows, weight_rows


def compute_all_weights(graph_path: str | Path, base_path: str | Path, circle_path: str | Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    from rule_engine import build_case_matrix

    graph = pd.read_csv(graph_path, encoding="utf-8-sig", low_memory=False)
    case_matrix = build_case_matrix(graph_path, base_path, circle_path)

    node_cols = [c for c in case_matrix.columns if c not in ("案例源OID", "案例名称", "类型")]
    all_combos, all_weights = [], []
    for typ in TYPES:
        nodes = graph[graph["活力类型"].eq(typ)].reset_index(drop=True)
        subset = case_matrix[case_matrix["类型"].eq(typ)].reset_index(drop=True)
        col_order = [c for c in node_cols if c in nodes["节点ID"].values]
        ch = subset[col_order].to_numpy(float)
        combos, weights = combos_and_weights(nodes, ch)
        all_combos.extend(combos)
        all_weights.extend(weights)
    return pd.DataFrame(all_combos), pd.DataFrame(all_weights)
