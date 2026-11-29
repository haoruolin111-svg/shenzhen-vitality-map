# -*- coding: utf-8 -*-
"""Dynamic knowledge graph platform backend.

Endpoints:
  GET  /              -> serve static index.html
  GET  /api/initial-graph            -> simplified master graph: 4 categories + 208 recipe nodes + cases
  GET  /api/template                 -> download empty CSV template
  POST /api/upload-case              -> upload one-case CSV -> hit nodes + case graph
  POST /api/add-case                 -> add case to category -> recompute weights -> updated graph
"""
from __future__ import annotations

import io
import sys
import math
from copy import deepcopy
from functools import wraps
from threading import RLock
from pathlib import Path
from local_state import CaseStore

import numpy as np
import pandas as pd
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
ENGINE = ROOT / "engine"
STATIC = ROOT / "static"

sys.path.insert(0, str(ENGINE))
from rule_engine import build_case_matrix, strength_matrix  # noqa: E402
from weights import combos_and_weights  # noqa: E402

app = FastAPI(title="深圳城市活力配方知识图谱")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


@app.middleware("http")
async def accept_same_origin_writes(request: Request, call_next):
    origin = request.headers.get("origin")
    local_origin = str(request.base_url).rstrip("/")
    if request.method == "POST" and origin not in (None, local_origin):
        return JSONResponse({"detail": "请从本机知识图谱页面操作。"}, status_code=403)
    return await call_next(request)

# ---------------------------------------------------------------------------
# Cached reference data
# ---------------------------------------------------------------------------
_RULES = pd.read_csv(DATA / "关键图谱筛选后权重表_1003_V2.csv", encoding="utf-8-sig", low_memory=False)
_EDGE_TABLE = pd.read_csv(DATA / "06_规则展开节点边表.csv", encoding="utf-8-sig", low_memory=False)
_BASE40 = pd.read_csv(DATA / "案例基本指标_实际必需字段.csv", encoding="utf-8-sig", low_memory=False)
_CIRCLE40 = pd.read_csv(DATA / "案例圈层指标_实际必需字段.csv", encoding="utf-8-sig", low_memory=False)
_CASE_MATRIX = build_case_matrix(
    DATA / "关键图谱筛选后权重表_1003_V2.csv",
    DATA / "案例基本指标_实际必需字段.csv",
    DATA / "案例圈层指标_实际必需字段.csv",
)
_NODE_COLS = [c for c in _CASE_MATRIX.columns if c not in ("案例源OID", "案例名称", "类型")]
_WEIGHTS_REF = pd.read_csv(DATA / "04_四类208节点最终权重.csv", encoding="utf-8-sig", low_memory=False)

# Original visualization data (the senior's HTML input), now bundled under data/ for portability
_NODES_ORIG = pd.read_csv(DATA / "node.csv", encoding="utf-8-sig", low_memory=False)
_EDGES_ORIG = pd.read_csv(DATA / "edge.csv", encoding="utf-8-sig", low_memory=False)
# label -> node id lookup for feature nodes (used to attach a new case into the original view)
_LABEL_MAP = {
    str(row["label"]): str(row["id"])
    for _, row in _NODES_ORIG.iterrows()
    if row["type"] in ("BaseFeature", "SemanticFeature", "CircleAtom")
}
_CLASS_CATEGORIES = (
    "城市形态", "交通区位", "功能容量", "业态结构", "运营管理", "空间设计",
    "800m核心圈层", "2000m区域圈层", "5000m宏观圈层",
)
_ORIGINAL_CLASS_NAMES = _NODES_ORIG.loc[
    _NODES_ORIG["type"].eq("Classification"), ["id", "category"]
].set_index("id")["category"].to_dict()
_ORIGINAL_TARGET_CLASSES: dict[str, set[tuple[str, str]]] = {}
for _, _edge in _EDGES_ORIG.iterrows():
    _class_name = _ORIGINAL_CLASS_NAMES.get(str(_edge["source"]))
    if _class_name in _CLASS_CATEGORIES:
        _ORIGINAL_TARGET_CLASSES.setdefault(str(_edge["target"]), set()).add(
            (_class_name, str(_edge["relationship"]))
        )

TYPES = ("市井烟火", "消费体验", "产城融合", "公共休闲")
MODULE_COLORS = {
    "功能容量": "#b19cd9",
    "其他基础条件": "#8fbc8f",
    "圈层需求": "#f08080",
    "圈层供给": "#6ea8fe",
    "圈层供需匹配加分": "#afd4df",
    "功能业态": "#f6c0ce",
}
CATEGORY_COLORS = {
    "市井烟火": "#f59e0b",
    "消费体验": "#ef4444",
    "产城融合": "#8b5cf6",
    "公共休闲": "#10b981",
}


def _split_upload(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Upload CSV has base columns then circle columns (Name only once)."""
    base_cols = list(_BASE40.columns)
    circle_cols = [c for c in _CIRCLE40.columns if c != "Name"]
    missing = [c for c in base_cols + circle_cols if c not in df.columns]
    if missing:
        raise HTTPException(400, f"上传文件缺少字段：{missing[:8]}{'...' if len(missing) > 8 else ''}")
    base = df[base_cols].copy()
    circle = df[["Name"] + circle_cols].copy() if "Name" in df.columns else df[circle_cols].copy()
    return base, circle


def _build_master_graph(weight_map: dict[str, float], extra_cases: list[dict] | None = None) -> dict:
    """Build simplified master graph: categories + recipe nodes + cases."""
    nodes = []
    edges = []

    # Category nodes
    for cat in TYPES:
        nodes.append({
            "id": f"CAT_{cat}",
            "name": cat,
            "type": "Category",
            "category": cat,
            "value": 100.0,
            "symbolSize": 70,
            "itemStyle": {"color": CATEGORY_COLORS[cat]},
            "label": {"show": True, "fontSize": 14, "fontWeight": "bold"},
        })

    # Recipe / feature nodes (208)
    for _, row in _RULES.iterrows():
        rid = str(row["节点ID"])
        w = float(weight_map.get(rid, 0.0))
        module = str(row["得分组成"])
        cat = str(row["活力类型"])
        nodes.append({
            "id": rid,
            "name": str(row["节点名称"]),
            "type": "Recipe",
            "module": module,
            "category": cat,
            "value": w,
            "symbolSize": 8 + w * 1.3,
            "itemStyle": {"color": MODULE_COLORS.get(module, "#cbd5e1"), "borderColor": "#fff", "borderWidth": 1},
            "label": {"show": w > 0.3, "fontSize": 9},
        })
        # each recipe belongs to its category
        edges.append({
            "source": f"CAT_{cat}",
            "target": rid,
            "relationship": "has_recipe",
            "lineStyle": {"width": 0.5, "opacity": 0.25},
        })

    # Semantic edges among recipe nodes (only existing 113)
    existing = _EDGE_TABLE[_EDGE_TABLE["边状态"].eq("既有113边")]
    for _, e in existing.iterrows():
        edges.append({
            "source": str(e["起点节点ID"]),
            "target": str(e["终点节点ID"]),
            "relationship": str(e["关系类型"]),
            "lineStyle": {"width": 1.2, "opacity": 0.7, "curveness": 0.1},
        })

    # Existing 40 cases
    for _, r in _BASE40.iterrows():
        name = str(r["Name"])
        cat = str(r["类别"])
        nodes.append({
            "id": name,
            "name": name,
            "type": "Case",
            "category": cat,
            "value": 0.0,
            "symbolSize": 22,
            "itemStyle": {"color": CATEGORY_COLORS.get(cat, "#f59e0b")},
            "label": {"show": True, "fontSize": 10},
        })
        edges.append({
            "source": name,
            "target": f"CAT_{cat}",
            "relationship": "belongs_to",
            "lineStyle": {"width": 1.5, "opacity": 0.5},
        })

    # Extra uploaded cases
    for c in (extra_cases or []):
        name, cat = c["name"], c["category"]
        if name not in {n["id"] for n in nodes}:
            nodes.append({
                "id": name,
                "name": name,
                "type": "Case",
                "category": cat,
                "value": 0.0,
                "symbolSize": 28,
                "itemStyle": {"color": CATEGORY_COLORS.get(cat, "#f59e0b"), "borderColor": "#1e293b", "borderWidth": 2},
                "label": {"show": True, "fontSize": 12, "fontWeight": "bold"},
            })
            edges.append({
                "source": name,
                "target": f"CAT_{cat}",
                "relationship": "belongs_to",
                "lineStyle": {"width": 2.5, "opacity": 0.8},
            })

    return {"nodes": nodes, "edges": edges}


# ---------------------------------------------------------------------------
# Owner's local state. The server only listens on loopback; public snapshots are read-only.
# ---------------------------------------------------------------------------
_CASE_STORE = CaseStore(ROOT / 'local-data' / 'added-cases.json')
_STATE_LOCK = RLock()


def _validated_case(payload):
    name, category = payload.get('case_name'), payload.get('category')
    hit_row = payload.get('hit_matrix_row', {})
    if not isinstance(name, str) or not name.strip() or category not in TYPES or not isinstance(hit_row, dict):
        raise HTTPException(400, '案例名称、类别或命中数据无效。')
    name = name.strip()
    if name in _BASE40['Name'].values:
        raise HTTPException(400, '不能覆盖原有40个案例。')
    allowed = set(_RULES.loc[_RULES['活力类型'].eq(category), '节点ID'])
    clean = {}
    for key, value in hit_row.items():
        if key not in allowed:
            raise HTTPException(400, '命中节点不属于所选类别。')
        try:
            number = float(value)
        except (TypeError, ValueError):
            raise HTTPException(400, '节点命中程度须为0至1的有限数值。')
        if not math.isfinite(number) or not 0 <= number <= 1:
            raise HTTPException(400, '节点命中程度须为0至1的有限数值。')
        clean[key] = number
    return {'case_name': name.strip(), 'category': category, 'hit_matrix_row': clean}


_ADDED_CASES: list[dict] = [_validated_case(c) for c in _CASE_STORE.load()]
if len({c['case_name'] for c in _ADDED_CASES}) != len(_ADDED_CASES):
    raise ValueError('本地已保存案例存在重名，请保留记录并检查。')


def _state_guard(write=False):
    def decorate(fn):
        @wraps(fn)
        def guarded(*args, **kwargs):
            with _STATE_LOCK:
                previous = deepcopy(_ADDED_CASES) if write else None
                try:
                    result = fn(*args, **kwargs)
                    if write:
                        _CASE_STORE.save(_ADDED_CASES)
                    return result
                except Exception:
                    if write:
                        _ADDED_CASES[:] = previous
                    raise
        return guarded
    return decorate


def _current_matrix() -> pd.DataFrame:
    """Return the 40-case matrix plus any cases added in this session."""
    if not _ADDED_CASES:
        return _CASE_MATRIX.copy()
    extra_rows = []
    node_cols = [c for c in _CASE_MATRIX.columns if c not in ("案例源OID", "案例名称", "类型")]
    next_oid = int(_CASE_MATRIX["案例源OID"].max()) + 1
    for c in _ADDED_CASES:
        row = {col: float(c["hit_matrix_row"].get(col, np.nan) or np.nan) for col in node_cols}
        row["案例源OID"] = next_oid
        row["案例名称"] = c["case_name"]
        row["类型"] = c["category"]
        extra_rows.append(row)
        next_oid += 1
    return pd.concat([_CASE_MATRIX, pd.DataFrame(extra_rows)], ignore_index=True)


def _recompute_weights(matrix: pd.DataFrame) -> dict[str, float]:
    """Recompute weights for all four types and return node_id -> weight."""
    node_cols = [c for c in matrix.columns if c not in ("案例源OID", "案例名称", "类型")]
    weight_map = {}
    for typ in TYPES:
        type_nodes = _RULES[_RULES["活力类型"].eq(typ)].reset_index(drop=True)
        col_order = [c for c in node_cols if c in type_nodes["节点ID"].values]
        subset = matrix[matrix["类型"].eq(typ)].reset_index(drop=True)
        if len(subset) == 0:
            continue
        ch = subset[col_order].to_numpy(float)
        _, weight_rows = combos_and_weights(type_nodes, ch)
        for w in weight_rows:
            weight_map[w["节点ID"]] = w["最终权重_分"]
    return weight_map


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


app.mount("/static", StaticFiles(directory=STATIC), name="static")
# 兼容前端根路径引用 echarts
@app.get("/echarts.min.js")
def echarts_js():
    return FileResponse(STATIC / "echarts.min.js", media_type="application/javascript")


@app.get("/api/initial-graph")
@_state_guard()
def initial_graph():
    """Return the simplified master graph. Use reference weights unless cases have been added."""
    extra_cases = [{"name": c["case_name"], "category": c["category"]} for c in _ADDED_CASES]
    if _ADDED_CASES:
        matrix = _current_matrix()
        weight_map = _recompute_weights(matrix)
    else:
        weight_map = _WEIGHTS_REF.set_index("节点ID")["最终权重_分"].to_dict()
    return _build_master_graph(weight_map, extra_cases=extra_cases)


@app.get("/api/template")
def template():
    path = DATA / "upload_template.csv"
    return FileResponse(path, filename="新案例上传模板.csv", media_type="text/csv")


def _hit_nodes_from_row(category: str, hit_row: dict) -> list[dict]:
    """从 hit_matrix_row（节点ID -> 命中程度）重建命中节点元数据（含名称）。"""
    type_nodes = _RULES[_RULES["活力类型"].eq(category)]
    hit_nodes = []
    for _, row in type_nodes.iterrows():
        rid = str(row["节点ID"])
        v = float(hit_row.get(rid, 0) or 0)
        if v > 0:
            hit_nodes.append({"节点ID": rid, "节点名称": str(row["节点名称"]), "命中程度": v})
    return hit_nodes


@app.get("/api/original-graph")
@_state_guard()
def original_graph():
    """Return the original case graph, including any cases added this session."""
    nodes = _NODES_ORIG.fillna("").to_dict(orient="records")
    edges = _EDGES_ORIG.fillna("").to_dict(orient="records")
    # 把本会话已加入的新案例拼进原版案例图谱（持久化到后端，刷新也不丢）
    for c in _ADDED_CASES:
        hit_nodes = _hit_nodes_from_row(c["category"], c["hit_matrix_row"])
        addition = _original_case_addition(c["case_name"], c["category"], hit_nodes)
        existing_node_ids = {str(n["id"]) for n in nodes}
        nodes.extend(n for n in addition["nodes"] if str(n["id"]) not in existing_node_ids)
        edges.extend(addition["edges"])
    return {"nodes": nodes, "edges": edges}


def _original_case_addition(case_name: str, category: str, hit_nodes: list[dict]) -> dict:
    """Attach a new case through its own nine classification nodes.

    Feature matching retains the existing rule: direct name or scale-prefixed name.
    The stored original graph determines which classification owns each feature.
    """
    links = []
    seen = set()
    for n in hit_nodes:
        name = str(n["节点名称"])
        for label, nid in _LABEL_MAP.items():
            if label == name or label.endswith("｜" + name) or label.endswith("|" + name):
                if nid not in seen:
                    seen.add(nid)
                    links.append(nid)
    case_node = {
        "id": f"Case_{case_name}", "label": case_name, "type": "Case",
        "category": category, "vitality_type": category, "is_new": True,
    }
    class_nodes = [
        {
            "id": f"Classification_{case_name}_{class_name}",
            "label": class_name, "type": "Classification", "category": class_name,
            "case_name": case_name, "is_new": True,
        }
        for class_name in _CLASS_CATEGORIES
    ]
    class_ids = {n["category"]: n["id"] for n in class_nodes}
    new_edges = [
        {"source": case_node["id"], "target": n["id"], "relationship": "belongs_to", "is_new": True}
        for n in class_nodes
    ]
    edge_keys = set()
    for target in links:
        for class_name, relationship in _ORIGINAL_TARGET_CLASSES.get(target, set()):
            key = (class_name, target, relationship)
            if key not in edge_keys:
                edge_keys.add(key)
                new_edges.append({
                    "source": class_ids[class_name], "target": target,
                    "relationship": relationship, "is_new": True,
                })
    return {
        "node": case_node,
        "nodes": [case_node, *class_nodes],
        "edges": new_edges,
        "edge_targets": links,
    }


@app.post("/api/upload-case")
def upload_case(file: UploadFile = File(...)):
    """Upload a one-row CSV and compute the case graph."""
    try:
        df = pd.read_csv(io.BytesIO(file.file.read()), encoding="utf-8-sig", low_memory=False)
    except Exception as e:
        raise HTTPException(400, f"CSV 解析失败：{e}")

    if len(df) != 1:
        raise HTTPException(400, f"请上传恰好一行案例数据，当前 {len(df)} 行")

    base, circle = _split_upload(df)
    category = str(base.iloc[0]["类别"])
    if category not in TYPES:
        raise HTTPException(400, f"类别必须是 {TYPES} 之一，当前为 {category}")
    case_name = str(base.iloc[0]["Name"])

    if case_name in _BASE40["Name"].values:
        raise HTTPException(400, f"案例名 {case_name} 与现有 40 案例重复")

    # Compute hit matrix row for the single case against its own category nodes
    nodes = _RULES[_RULES["活力类型"].eq(category)].reset_index(drop=True)
    mat = strength_matrix(nodes, base, circle)
    hit_row = mat[0]

    hit_nodes = []
    for j, row in nodes.iterrows():
        v = hit_row[j]
        if v > 0:
            hit_nodes.append({
                "节点ID": row["节点ID"],
                "节点名称": row["节点名称"],
                "模块": row["得分组成"],
                "命中程度": float(v),
            })

    # Semantic edges among hit nodes
    existing = _EDGE_TABLE[_EDGE_TABLE["边状态"].eq("既有113边")]
    present = {n["节点ID"] for n in hit_nodes}
    sem_edges = []
    for _, e in existing.iterrows():
        if e["起点节点ID"] in present and e["终点节点ID"] in present:
            sem_edges.append({
                "规则ID": e["规则ID"],
                "source": e["起点节点ID"],
                "target": e["终点节点ID"],
                "关系": e["关系类型"],
            })

    # Build a small case graph for visualization
    case_graph_nodes = [
        {
            "id": case_name,
            "name": case_name,
            "type": "Case",
            "category": category,
            "symbolSize": 55,
            "itemStyle": {"color": CATEGORY_COLORS[category], "borderColor": "#1e293b", "borderWidth": 2},
            "label": {"show": True, "fontSize": 14, "fontWeight": "bold"},
        }
    ]
    for n in hit_nodes:
        case_graph_nodes.append({
            "id": n["节点ID"],
            "name": n["节点名称"],
            "type": "Recipe",
            "module": n["模块"],
            "category": category,
            "value": n["命中程度"],
            "symbolSize": 16 + 28 * n["命中程度"],
            "itemStyle": {"color": MODULE_COLORS.get(n["模块"], "#cbd5e1")},
            "label": {"show": True, "fontSize": 10},
        })

    case_graph_edges = [{"source": case_name, "target": e["target"], "relationship": "has_feature"} for e in sem_edges]
    case_graph_edges += [{"source": e["source"], "target": e["target"], "relationship": e["关系"]} for e in sem_edges]

    return JSONResponse({
        "case_name": case_name,
        "category": category,
        "hit_count": len(hit_nodes),
        "edge_count": len(sem_edges),
        "hit_nodes": sorted(hit_nodes, key=lambda x: -x["命中程度"]),
        "semantic_edges": sem_edges,
        "case_graph": {"nodes": case_graph_nodes, "edges": case_graph_edges},
        "hit_matrix_row": {n["节点ID"]: n["命中程度"] for n in hit_nodes},
    })


def _node_meta() -> dict[str, dict]:
    """node_id -> {name, module, category} from the rule table."""
    meta = {}
    for _, r in _RULES.iterrows():
        meta[str(r["节点ID"])] = {
            "名称": str(r["节点名称"]),
            "模块": str(r["得分组成"]),
            "类别": str(r["活力类型"]),
        }
    return meta


@app.get("/api/weights")
@_state_guard()
def weights():
    """Return the full weight detail for all nodes (current state).

    Uses recomputed weights when cases have been added, otherwise the
    reference weights. Sorted by weight descending.
    """
    if _ADDED_CASES:
        matrix = _current_matrix()
        weight_map = _recompute_weights(matrix)
    else:
        weight_map = _WEIGHTS_REF.set_index("节点ID")["最终权重_分"].to_dict()

    meta = _node_meta()
    rows = []
    for rid, w in weight_map.items():
        m = meta.get(rid, {})
        rows.append({
            "节点ID": rid,
            "名称": m.get("名称", rid),
            "模块": m.get("模块", ""),
            "类别": m.get("类别", ""),
            "权重": round(float(w), 4),
        })
    rows.sort(key=lambda x: -x["权重"])
    return {
        "total": len(rows),
        "has_added_cases": bool(_ADDED_CASES),
        "weights": rows,
    }


@app.get("/api/case-detail")
@_state_guard()
def case_detail(name: str):
    """Return detailed info for any case (baseline 40 or a case added this session).

    Query: /api/case-detail?name=<案例名>
    Returns basic metrics, circle metrics, category, and hit nodes (name/module/degree).
    """
    # 1. 新增案例（本会话）
    added = next((c for c in _ADDED_CASES if c["case_name"] == name), None)
    if added is not None:
        hit_nodes = _hit_nodes_from_row(added["category"], added["hit_matrix_row"])
        return {
            "case_name": name,
            "category": added["category"],
            "is_new": True,
            "basic": {},
            "circle": {},
            "hit_count": len(hit_nodes),
            "hit_nodes": sorted(hit_nodes, key=lambda x: -x["命中程度"]),
        }

    # 2. 基线 40 案例
    base_row = _BASE40[_BASE40["Name"].eq(name)]
    if base_row.empty:
        raise HTTPException(404, f"未找到案例「{name}」")

    row = base_row.iloc[0]
    category = str(row["类别"])

    # 基本指标（跳过空值/JSON 长字段，只展示数值型简洁字段）
    skip_basic = {"OID_", "Name", "类别", "POI_Detail_JSON"}
    basic = {}
    for c in _BASE40.columns:
        if c in skip_basic:
            continue
        v = row[c]
        if pd.isna(v):
            continue
        basic[str(c)] = _fmt_val(v)

    # 圈层指标（所有 800/2000/5000 尺度字段）
    circle_row = _CIRCLE40[_CIRCLE40["Name"].eq(name)]
    circle = {}
    if not circle_row.empty:
        cr = circle_row.iloc[0]
        for c in _CIRCLE40.columns:
            if c == "Name":
                continue
            v = cr[c]
            if pd.isna(v):
                continue
            circle[str(c)] = _fmt_val(v)

    # 命中节点（从命中矩阵取该案例 >0 的节点列）
    row_hits = _CASE_MATRIX[_CASE_MATRIX["案例名称"].eq(name)]
    hit_nodes = []
    if not row_hits.empty:
        r = row_hits.iloc[0]
        for c in _NODE_COLS:
            try:
                v = float(r[c])
            except (TypeError, ValueError):
                v = 0.0
            if v > 0:
                m = _node_meta().get(str(c), {})
                hit_nodes.append({
                    "节点ID": str(c),
                    "节点名称": m.get("名称", str(c)),
                    "模块": m.get("模块", ""),
                    "命中程度": float(v),
                })
    hit_nodes.sort(key=lambda x: -x["命中程度"])

    return {
        "case_name": name,
        "category": category,
        "is_new": False,
        "basic": basic,
        "circle": circle,
        "hit_count": len(hit_nodes),
        "hit_nodes": hit_nodes,
    }


def _fmt_val(v):
    """Format a scalar for JSON display."""
    if isinstance(v, (int, float)):
        if float(v) == int(v):
            return int(v)
        return round(float(v), 4)
    return str(v)


@app.post("/api/delete-case")
@_state_guard(write=True)
def delete_case(payload: dict):
    """Remove a previously added case and recompute weights.

    Only cases added in this session (tracked in `_ADDED_CASES`) can be
    deleted — the 40 baseline cases are immutable.
    """
    case_name = payload.get("case_name")
    if not case_name:
        raise HTTPException(400, "缺少案例名")

    idx = next((i for i, c in enumerate(_ADDED_CASES) if c["case_name"] == case_name), None)
    if idx is None:
        raise HTTPException(404, f"案例「{case_name}」不是本次加入的新案例，无法删除（原版 40 案例不可删除）")

    removed = _ADDED_CASES.pop(idx)

    # 重新计算剩余案例的权重（删除后可能回到基准，也可能仍有其他新增案例）
    if _ADDED_CASES:
        matrix = _current_matrix()
        weight_map = _recompute_weights(matrix)
    else:
        weight_map = _WEIGHTS_REF.set_index("节点ID")["最终权重_分"].to_dict()

    remaining = [{"name": c["case_name"], "category": c["category"]} for c in _ADDED_CASES]
    graph = _build_master_graph(weight_map, extra_cases=remaining)

    return {
        "removed_case": case_name,
        "category": removed["category"],
        "remaining_count": len(_ADDED_CASES),
        "updated_weights": weight_map,
        **_build_master_graph(weight_map, extra_cases=remaining),
    }


@app.post("/api/add-case")
@_state_guard(write=True)
def add_case(payload: dict):
    """Add a new case to a category and recompute weights for all categories."""
    case = _validated_case(payload)
    case_name, category, hit_row = case['case_name'], case['category'], case['hit_matrix_row']
    if any(c['case_name'] == case_name for c in _ADDED_CASES):
        raise HTTPException(409, '案例已加入，请勿重复添加。')

    # 记录加入前的权重（基准 = 参考权重 + 本次会话已加入案例后的当前权重）
    if _ADDED_CASES:
        prev_map = _recompute_weights(_current_matrix())
    else:
        prev_map = _WEIGHTS_REF.set_index("节点ID")["最终权重_分"].to_dict()

    # Record the added case
    _ADDED_CASES.append(case)

    matrix = _current_matrix()
    weight_map = _recompute_weights(matrix)

    # Rebuild hit-node metadata (names) from the hit row for the original view
    type_nodes = _RULES[_RULES["活力类型"].eq(category)]
    hit_nodes = []
    for _, row in type_nodes.iterrows():
        rid = str(row["节点ID"])
        v = float(hit_row.get(rid, 0) or 0)
        if v > 0:
            hit_nodes.append({"节点ID": rid, "节点名称": str(row["节点名称"]), "命中程度": v})

    # 权重变化明细：旧值 vs 新值
    meta = _node_meta()
    weight_changes = []
    for rid, new_w in weight_map.items():
        old_w = float(prev_map.get(rid, 0.0))
        delta = float(new_w) - old_w
        if abs(delta) > 1e-9:
            m = meta.get(rid, {})
            weight_changes.append({
                "节点ID": rid,
                "名称": m.get("名称", rid),
                "模块": m.get("模块", ""),
                "类别": m.get("类别", ""),
                "旧权重": round(old_w, 4),
                "新权重": round(float(new_w), 4),
                "差值": round(delta, 4),
            })
    weight_changes.sort(key=lambda x: -abs(x["差值"]))

    return {
        "category": category,
        "new_case": case_name,
        "case_count": len(matrix[matrix["类型"].eq(category)]),
        "updated_weights": weight_map,
        "weight_changes": weight_changes,
        "changed_count": len(weight_changes),
        "original_case": _original_case_addition(case_name, category, hit_nodes),
        **_build_master_graph(weight_map, extra_cases=[{"name": c["case_name"], "category": c["category"]} for c in _ADDED_CASES]),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
