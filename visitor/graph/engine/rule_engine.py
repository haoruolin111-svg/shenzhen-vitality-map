# -*- coding: utf-8 -*-
"""Self-contained rule engine for Shenzhen 1003V2 dynamic knowledge graph.

Ports the logic from the senior's original scripts:
  - score_v2_0929.py   : poi_activity, supply_strength
  - run_regression.py  : poi_flags, recipe_hit
  - score_fullcity_0928.py : base_hit, profile_hit, supply_state
  - 最终计算代码.py     : strength_matrix
"""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

# ---------------------------------------------------------------------------
# Supply/demand taxonomy
# ---------------------------------------------------------------------------
SUPPLY_FIELDS = {
    "高能级商业供给": ["MA_COM_Sum", "Mall_Num_Sum", "Commercial_Street_Num_Sum", "COM_PC"],
    "社区商业供给": ["Community_Com_Num_Sum", "Community_Com_PC"],
    "公服文体供给": ["MA_PUB_Sum", "PUB_PC", "Major_Culture_Num_Sum", "Major_Leisure_Num_Sum"],
    "居住供给": ["MA_RES_Sum", "RES_PC"],
    "办公供给": ["MA_OFF_Sum", "OFF_PC"],
}

SUPPLY_LABELS = {
    "高能级商业供给": ("高能级商业供给充足", "高能级商业供给一般", "高能级商业供给偏弱"),
    "社区商业供给": ("社区商业供给充足", "社区商业供给一般", "社区商业供给偏弱"),
    "公服文体供给": ("公服文体供给充足", "公服文体供给一般", "公服文体供给偏弱"),
    "居住供给": ("居住供给充足", "居住供给一般", "居住供给偏弱"),
    "办公供给": ("办公供给充足", "办公供给一般", "办公供给偏弱"),
}

# ---------------------------------------------------------------------------
# Static numeric thresholds (from run_regression.py / score_fullcity_0928.py)
# ---------------------------------------------------------------------------
DENSITY_EDGES = {
    "高密度": (0.28, np.inf, False),
    "中密度": (0.165, 0.28, True),    # 0.165 <= x <= 0.28
    "低密度": (-np.inf, 0.165, False),
}

BLOCK_AREA_EDGES = {
    "极小街坊": (-np.inf, 61737, False),
    "较小街坊": (61737, 159356, True),   # 61737 <= x < 159356
    "较大街坊": (159356, 365600, True),
    "极大街坊": (365600, np.inf, False),
}

ROAD_DENSITY_BOUNDS = {
    "低路网密度": (-np.inf, 9.9002, False),
    "较低路网密度": (9.9002, 12.7716, True),
    "平均路网密度": (12.7716, 15.7078, True),
    "较高路网密度": (15.7078, 19.7262, True),
    "高路网密度": (19.7262, np.inf, False),
}


# ---------------------------------------------------------------------------
# POI activity flags
# ---------------------------------------------------------------------------
def poi_activity(json_series: pd.Series) -> pd.DataFrame:
    """Apply the established 0915 POI rules to raw big/middle-category counts."""
    records = []
    for raw in json_series:
        try:
            entries = json.loads(raw) if isinstance(raw, str) else []
        except (json.JSONDecodeError, TypeError):
            entries = []
        big, mid, mid_types = Counter(), Counter(), Counter()
        total = 0.0
        for item in entries:
            b, m = str(item.get("大类", "")), str(item.get("中类", ""))
            try:
                n = float(item.get("计数", 0) or 0)
            except (TypeError, ValueError):
                n = 0.0
            big[b] += n
            mid[m] += n
            if n > 0:
                mid_types[b] += 1
            total += n
        gb = lambda x: big.get(x, 0.0)  # noqa: E731
        gm = lambda x: mid.get(x, 0.0)  # noqa: E731

        community_components = ["便民商店/便利店", "超级市场", "医药保健销售店", "维修站点", "诊所"]
        community_total = sum(gm(x) for x in community_components)
        community_kinds = sum(gm(x) > 0 for x in community_components)
        light = sum(gm(x) for x in ["咖啡厅", "甜品店", "茶艺馆", "冷饮店", "快餐厅"])
        culture = sum(gm(x) for x in ["博物馆", "美术馆", "展览馆", "文化宫", "图书馆", "会展中心", "科教文化场所"])
        sport = sum(gm(x) for x in ["休闲场所", "影剧院", "娱乐场所", "运动场馆"])
        office_share_raw = (gm("公司") + gm("公司企业")) / total if total else 0.0
        housing_share_raw = gb("商务住宅") / total if total else 0.0

        vals = {
            "社区生活活力": community_total > 25 and community_kinds >= 3 or gm("便民商店/便利店") > 10 or gm("诊所") > 3 or gb("生活服务") > 30,
            "餐饮活力": mid_types.get("餐饮服务", 0) >= 7 or gb("餐饮服务") > 50 or light > 14,
            "零售商业活力": gm("商场") > 0 or gm("家电电子卖场") > 5 or gb("购物服务") > 50 and gb("餐饮服务") > 20 and gb("生活服务") > 20,
            "商务办公活力": office_share_raw > 0.15 or gm("银行") + gm("金融保险服务机构") > 3,
            "文化休闲活力": culture >= 2 or gm("博物馆") + gb("风景名胜") > 0 or gm("公园广场") > 0,
            "文体娱乐活力": gm("运动场馆") > 3 or sport > 5 or mid_types.get("体育休闲服务", 0) >= 2,
            "大型交通枢纽": gm("火车站") + gm("长途汽车站") > 0,
            "公共交通便利": gm("地铁站") >= 2 or gm("公交车站") >= 2,
            "商贸市场": gm("综合市场") + gm("家居建材市场") > 0,
            "学校学区": gm("学校") > 1,
            "医疗健康核心": gm("综合医院") + gm("专科医院") >= 1,
            "酒店商旅核心": gm("宾馆酒店") + gm("旅馆招待所") > 5,
            "政务与公共服务窗口": gb("政府机构及社会团体") > 5,
            "高品质居住核心": housing_share_raw > 0.02,
            "产研基地": gm("产业园区") + gm("工厂") > 0,
            "新能源补能站点": gm("充电站") > 0,
        }
        # keep the diagnostic keys too
        vals.update({
            "POI总量": total,
            "公司企业占POI比例": office_share_raw,
            "商务住宅占POI比例": housing_share_raw,
            "便民服务设施种类": community_kinds,
            "便民服务设施合计": community_total,
            "轻餐快餐合计": light,
            "餐饮服务中类种类": mid_types.get("餐饮服务", 0),
            "文化设施合计": culture,
            "文体娱乐合计": sport,
            "POI_JSON有效": bool(entries),
        })
        records.append(vals)
    return pd.DataFrame(records, index=json_series.index)


def poi_flags(frame: pd.DataFrame) -> pd.DataFrame:
    """Final 1003V2 POI flags; office/housing shares use 有效POI总数 denominator."""
    flags = poi_activity(frame["POI_Detail_JSON"].reset_index(drop=True))
    totals = pd.to_numeric(frame["有效POI总数"], errors="coerce").to_numpy(float)

    def sum_by(key, value_set):
        out = []
        for raw in frame["POI_Detail_JSON"]:
            try:
                entries = json.loads(raw) if isinstance(raw, str) else []
            except (json.JSONDecodeError, TypeError):
                entries = []
            out.append(sum(float(z.get("计数", 0) or 0) for z in entries if z.get(key) in value_set))
        return np.asarray(out, dtype=float)

    office = sum_by("中类", {"公司", "公司企业"})
    housing = sum_by("大类", {"商务住宅"})
    bank = sum_by("中类", {"银行", "金融保险服务机构"})

    with np.errstate(divide="ignore", invalid="ignore"):
        office_share = np.divide(office, totals, out=np.zeros(len(totals)), where=totals > 0)
        housing_share = np.divide(housing, totals, out=np.zeros(len(totals)), where=totals > 0)

    flags["商务办公活力"] = (office_share > 0.15) | (bank > 3)
    flags["高品质居住核心"] = housing_share > 0.02
    return flags


# ---------------------------------------------------------------------------
# Base nodes
# ---------------------------------------------------------------------------
def base_hit(node: pd.Series, frame: pd.DataFrame) -> np.ndarray:
    name, family = str(node["节点名称"]), str(node["分类"])

    if family == "建筑密度":
        x = pd.to_numeric(frame["Density"], errors="coerce").to_numpy(float)
        lo, hi, right = DENSITY_EDGES[name]
        ok = np.isfinite(x)
        if lo == -np.inf:
            return ok & (x <= hi)
        if hi == np.inf:
            return ok & (x > lo)
        return ok & ((x > lo) & (x <= hi) if right else (x > lo) & (x < hi))

    if family == "街坊面积":
        x = pd.to_numeric(frame["Block_Area"], errors="coerce").to_numpy(float)
        lo, hi, right = BLOCK_AREA_EDGES[name]
        ok = np.isfinite(x)
        if lo == -np.inf:
            return ok & (x < hi)
        if hi == np.inf:
            return ok & (x >= lo)
        return ok & (x >= lo) & (x < hi)

    if family == "路网密度":
        x = pd.to_numeric(frame["Road_Den"], errors="coerce").to_numpy(float)
        lo, hi, right = ROAD_DENSITY_BOUNDS[name]
        ok = np.isfinite(x)
        if lo == -np.inf:
            return ok & (x <= hi)
        if hi == np.inf:
            return ok & (x > lo)
        return ok & ((x > lo) & (x <= hi) if right else (x > lo) & (x < hi))

    if family == "快速路接口距离":
        x = pd.to_numeric(frame["Express_Dis"], errors="coerce").to_numpy(float)
        ok = np.isfinite(x)
        if " 或 " in name:
            return ok & (x < 2000)
        if "高效相接" in name:
            return ok & (x < 1000)
        if "有效覆盖" in name:
            return ok & ((x >= 1000) & (x < 2000))
        if "不便" in name:
            return ok & (x >= 2000)
        raise ValueError(f"未知快速路节点名称：{name}")

    if family in {"居住建筑面积", "办公建筑面积"}:
        # legacy Q50/Q80 path, kept for completeness but not used in 208 V2 nodes
        field = "MA_RES" if family == "居住建筑面积" else "MA_OFF"
        area = pd.to_numeric(frame[field], errors="coerce").to_numpy(float)
        total = pd.to_numeric(frame["TOT_Area"], errors="coerce").to_numpy(float)
        ratio = np.divide(area, total, out=np.full(len(area), np.nan), where=(total != 0) & np.isfinite(area) & np.isfinite(total))
        rule = str(node["判定规则"])
        nums = re.search(r"area Q50=([0-9.eE+\-]+), area Q80=([0-9.eE+\-]+), share Q50=([0-9.eE+\-]+), share Q80=([0-9.eE+\-]+)", rule)
        if not nums:
            raise ValueError(f"面积规则阈值无法解析：{name} / {rule}")
        aq50, aq80, rq50, rq80 = map(float, nums.groups())
        ag = np.where(area <= aq50, 1, np.where(area <= aq80, 2, 3))
        rg = np.where(ratio <= rq50, 1, np.where(ratio <= rq80, 2, 3))
        levels = {"弱居住功能": (1, 1), "大规模混合居住区": (3, 1), "大规模居住主导区": (3, 2),
                  "大型办公主导": (3, 3), "大规模办公混合": (3, 2)}[name]
        return np.isfinite(area) & np.isfinite(ratio) & (ag == levels[0]) & (rg == levels[1])

    raise ValueError(f"未知基础节点分类：{family}")


# ---------------------------------------------------------------------------
# Circle profile and supply
# ---------------------------------------------------------------------------
def profile_hit(profile: str, f: pd.DataFrame, scale: int) -> np.ndarray:
    def high(field):
        col = f"{scale}_{field}_Level"
        if col not in f:
            raise ValueError(f"圈层人群字段缺失：{col}")
        return f[col].astype(str).eq("高位").to_numpy()

    density, high_edu, mid_edu = high("POP_Den"), high("EDU_高_Ratio"), high("EDU_中_Ratio")
    age = "青年" if "青年" in profile else "中年" if "中年" in profile else "老年"
    age_hi = high(f"AGE_{age}_Ratio")

    if profile.startswith("高密度中高学历"):
        return density & high_edu & mid_edu & age_hi
    if profile.startswith("中高学历"):
        return high_edu & mid_edu & age_hi
    if profile.startswith("高密度高学历"):
        return density & high_edu & ~mid_edu & age_hi
    if profile.startswith("高学历"):
        return high_edu & ~mid_edu & age_hi
    if profile.startswith("高密度中学历"):
        return density & mid_edu & ~high_edu & age_hi
    if profile.startswith("中学历"):
        return mid_edu & ~high_edu & age_hi
    if profile.startswith("高密度"):
        return density & age_hi
    return age_hi


def supply_state(node: pd.Series, f: pd.DataFrame) -> pd.Series:
    scale, group = int(float(node["尺度"])), str(node["供给类别"])
    if group == "绿色环境供给":
        return f[f"{scale}_绿地_Sum_Level"].astype(str)
    fields = SUPPLY_FIELDS[group]
    cols = [f"{scale}_{m}_Level" for m in fields]
    absent = set(cols) - set(f.columns)
    if absent:
        raise ValueError(f"圈层供给指标缺失：{sorted(absent)}")
    labels = SUPPLY_LABELS[group]
    states = []
    for vals in f[cols].itertuples(index=False, name=None):
        levels = {str(x) for x in vals if pd.notna(x)}
        states.append(labels[0] if "高位" in levels else labels[1] if "中位" in levels else labels[2] if "低位" in levels else None)
    return pd.Series(states, index=f.index, dtype="object")


def supply_strength(state: pd.Series, group: str) -> pd.Series:
    labels = SUPPLY_LABELS[group]
    return state.map({labels[0]: 1.0, labels[1]: 0.5, labels[2]: 0.25}).fillna(0.0)


# ---------------------------------------------------------------------------
# Per-node recipe hit (boolean / graded)
# ---------------------------------------------------------------------------
def num(frame, col):
    return pd.to_numeric(frame[col], errors="coerce").to_numpy(float)


def recipe_hit(row: pd.Series, frame: pd.DataFrame, circle: pd.DataFrame, poi: pd.DataFrame) -> np.ndarray:
    group, name = str(row["得分组成"]), str(row["节点名称"])

    if group == "功能容量":
        field = str(row["来源字段"]).split(";")[0]
        area, ba, total = num(frame, field), num(frame, "Block_Area"), num(frame, "TOT_Area")
        den = np.divide(area, ba, out=np.full(len(area), np.nan), where=ba > 0)
        share = np.divide(area, total, out=np.full(len(area), np.nan), where=total > 0)
        finite = np.isfinite(den) & np.isfinite(share)
        if name == "弱居住功能":
            ts = re.findall(r"Q50\(([0-9.eE+\-]+)\)", str(row["判定规则"]))
            if len(ts) != 2:
                raise ValueError(f"弱居住阈值无法解析：{row['判定规则']}")
            return finite & (den <= float(ts[0])) & (share <= float(ts[1]))
        return finite & (den > float(row["功能密度Q60"])) & (share > float(row["功能占比Q60"]))

    if group == "其他基础条件":
        if str(row["分类"]) == "快速路接口距离":
            x = num(frame, "Express_Dis")
            ok = np.isfinite(x)
            if " 或 " in name:
                return ok & (x < 2000)
            if "高效相接" in name:
                return ok & (x < 1000)
            return ok & ((x >= 1000) & (x < 2000))
        return base_hit(row, frame)

    if group == "功能业态":
        if str(row["来源字段"]) == "POI_Detail_JSON":
            return poi[name].to_numpy(bool)
        x = num(frame, row["来源字段"])
        m = re.search(r"Q33\.333=([0-9.eE+\-]+), Q66\.667=([0-9.eE+\-]+)", str(row["判定规则"]))
        if not m:
            raise ValueError(f"POI数值阈值无法解析：{row['判定规则']}")
        lo, hi = map(float, m.groups())
        ok = np.isfinite(x)
        if name.endswith("_高"):
            return ok & (x > hi)
        if name.endswith("_中"):
            return ok & ((x > lo) & (x <= hi))
        # _低  if any
        return ok & (x <= lo)

    scale = int(float(row["尺度"]))
    if group == "圈层需求":
        return profile_hit(str(row["人群画像"]), circle, scale)

    if str(row["供给类别"]) == "绿色环境供给":
        state = circle[f"{scale}_绿地_Sum_Level"].astype(str)
        graded = state.map({"高位": 1.0, "中位": 0.5, "低位": 0.25}).fillna(0).to_numpy(float)
    else:
        state = supply_state(row, circle)
        graded = supply_strength(state, str(row["供给类别"])).to_numpy(float)

    if group == "圈层供给":
        return graded > 0
    if group == "圈层供需匹配加分":
        return profile_hit(str(row["人群画像"]), circle, scale) & (graded > 0)

    raise ValueError(f"未知节点类型：{row['节点ID']}")


# ---------------------------------------------------------------------------
# Full strength matrix
# ---------------------------------------------------------------------------
def strength_matrix(nodes: pd.DataFrame, frame: pd.DataFrame, circle: pd.DataFrame) -> np.ndarray:
    """Return hit-degree matrix (n_samples, n_nodes) following 最终计算代码.py."""
    poi = poi_flags(frame)
    columns = []
    for _, row in nodes.iterrows():
        hit = recipe_hit(row, frame, circle, poi).astype(float)
        if str(row["得分组成"]) in ("圈层供给", "圈层供需匹配加分"):
            scale = int(float(row["尺度"]))
            if str(row["供给类别"]) == "绿色环境供给":
                graded = (circle[f"{scale}_绿地_Sum_Level"].astype(str)
                          .map({"高位": 1.0, "中位": 0.5, "低位": 0.25}).fillna(0).to_numpy(float))
            else:
                state = supply_state(row, circle)
                graded = supply_strength(state, str(row["供给类别"])).to_numpy(float)
            hit *= graded
        columns.append(hit)
    result = np.column_stack(columns).astype(float)
    if result.shape != (len(frame), len(nodes)) or not np.isfinite(result).all():
        raise AssertionError("配方命中矩阵形状或数值异常")
    if result.min() < 0 or result.max() > 1:
        raise AssertionError("配方命中程度超出0—1")
    return result


# ---------------------------------------------------------------------------
# Convenience: build the 40-case matrix exactly like the reference CSV
# ---------------------------------------------------------------------------
def build_case_matrix(graph_path: str | Path, base_path: str | Path, circle_path: str | Path) -> pd.DataFrame:
    graph = pd.read_csv(graph_path, encoding="utf-8-sig", low_memory=False)
    base = pd.read_csv(base_path, encoding="utf-8-sig", low_memory=False)
    circle = pd.read_csv(circle_path, encoding="utf-8-sig", low_memory=False)

    cases = pd.DataFrame({
        "案例源OID": base["OID_"].astype(int),
        "案例名称": base["Name"].astype(str),
        "类型": base["类别"].astype(str),
    })
    columns = {}
    for typ in ["市井烟火", "消费体验", "产城融合", "公共休闲"]:
        nodes = graph[graph["活力类型"].eq(typ)].reset_index(drop=True)
        subset = base[base["类别"].eq(typ)].reset_index(drop=True)
        sub_circles = circle.set_index("Name").loc[subset["Name"]].reset_index()
        mat = strength_matrix(nodes, subset, sub_circles)
        for j, rid in enumerate(nodes["节点ID"].astype(str)):
            values = np.full(len(base), np.nan, dtype=float)
            values[base["类别"].eq(typ).to_numpy()] = mat[:, j]
            columns[rid] = values
    return pd.concat([cases, pd.DataFrame(columns)], axis=1)
