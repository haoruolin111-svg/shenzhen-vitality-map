"""Join supplementary evidence without changing the authoritative 1003 rating."""
import csv
from functools import lru_cache
import json
from pathlib import Path
import re


RECOMMENDATION_NAME = "推荐总表_1028.csv"
RING_NAME = "全域圈层数据汇总表_1003_V2.csv"
LABEL = re.compile(r"^(.*?)(?:（([+-]?\d+(?:\.\d+)?)）)?$")
EDGE = re.compile(r"(.+?)\s*—\[([^\]]+)\]→\s*(.+)")


@lru_cache(maxsize=4)
def _indexed(path, size, mtime, keys):
    # The signature invalidates the cache when a local source is replaced.
    result = {}
    with Path(path).open(encoding="utf-8-sig", newline="") as source:
        reader = csv.DictReader(source)
        if len(reader.fieldnames or []) != len(set(reader.fieldnames or [])):
            raise ValueError(f"{Path(path).name} 存在重复列名。")
        if not set(keys).issubset(reader.fieldnames or []):
            raise ValueError(f"{Path(path).name} 缺少关联字段。")
        for row in reader:
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{Path(path).name} 存在列数不完整的记录。")
            key = tuple(row[field].strip() for field in keys)
            if key in result:
                raise ValueError(f"{Path(path).name} 存在重复关联记录：{' / '.join(key)}。")
            result[key] = row
    return result


def _lookup(path, keys, values):
    path = Path(path).resolve()
    if not path.is_file():
        return None
    stat = path.stat()
    row = _indexed(str(path), stat.st_size, stat.st_mtime_ns, keys).get(values)
    if row is None:
        raise ValueError(f"{path.name} 未找到 {' / '.join(values)} 的关联记录。")
    return row


def _label(value):
    match = LABEL.fullmatch(value.strip())
    return match[1].strip(), match[2]


def supplementary_evidence(directory, block_id, vitality_type):
    directory = Path(directory)
    recommendation = _lookup(directory / RECOMMENDATION_NAME, ("街坊ID", "类"), (block_id, vitality_type))
    ring = _lookup(directory / RING_NAME, ("Block_IDnew",), (block_id,))
    records, subgraphs, candidates, statuses = [], [], [], []
    no_subgraph_reason = "未提供街坊级穴位推荐表。"
    if recommendation is not None:
        required = {"评分", "评级", "穴位推荐", "独立推荐节点"}
        if not required.issubset(recommendation):
            raise ValueError(f"{RECOMMENDATION_NAME} 缺少评分或穴位字段。")
        for layer in ("L1", "L2", "L3"):
            for status in ("已满足", "未满足"):
                field = layer + status
                if field not in recommendation:
                    raise ValueError(f"{RECOMMENDATION_NAME} 缺少 {field}。")
                for text in filter(None, recommendation[field].split("、")):
                    name, weight = _label(text)
                    node = {"id": f"S-{layer}-{sum(n['layer'] == layer for n in statuses) + 1:02}",
                            "layer": layer, "node_name": name, "field_name": name,
                            "scope": name.split("｜", 1)[0] if "｜" in name else None,
                            "current": status, "weight": weight, "source_field": field,
                            "data_source": RECOMMENDATION_NAME, "kind": "node_status"}
                    statuses.append(node)
        raw_paths = recommendation.get("穴位推荐", "").strip()
        if raw_paths.startswith("无："):
            no_subgraph_reason = raw_paths
            paths = []
        elif not raw_paths:
            no_subgraph_reason, paths = "原表未提供穴位推荐。", []
        else:
            try:
                paths = json.loads(raw_paths, parse_float=str, parse_int=str)
            except ValueError:
                raise ValueError(f"{RECOMMENDATION_NAME} 穴位推荐 JSON 无法读取。") from None
            if not isinstance(paths, list):
                raise ValueError("穴位推荐须为 JSON 数组。")
            no_subgraph_reason = "原表没有合格子图。"
        for index, path in enumerate(paths, 1):
            if not isinstance(path, dict) or any(not isinstance(path.get(k), str) for k in ("穴位路径", "研判")):
                raise ValueError("穴位推荐缺少路径或研判字段。")
            edges = []
            for raw_edge in path["穴位路径"].split("；"):
                match = EDGE.fullmatch(raw_edge.strip())
                if not match:
                    raise ValueError("穴位路径中存在无法识别的有向关系。")
                source, relation, target = (s.strip() for s in match.groups())
                edges.append({"source": source, "relation": relation, "target": target})
            subgraphs.append({"id": f"SG-{index:02}", "weight": path.get("权重"),
                              "raw_path": path["穴位路径"], "source_analysis": path["研判"], "edges": edges})
        raw_candidates = recommendation.get("独立推荐节点", "").strip()
        for section in filter(None, raw_candidates.split("；")):
            match = re.fullmatch(r"(L[123])：(.*)", section)
            if not match:
                if section.startswith("无"):
                    continue
                raise ValueError("独立推荐节点的层级格式无法识别。")
            layer, content = match.groups()
            for text in filter(None, content.split("、")):
                name, weight = _label(text)
                candidates.append({"id": f"N-{layer}-{sum(n['layer'] == layer for n in candidates) + 1:02}",
                                   "layer": layer, "node_name": name, "field_name": name,
                                   "scope": name.split("｜", 1)[0] if "｜" in name else None,
                                   "current": "独立推荐候选（1028）", "weight": weight,
                                   "source_field": "独立推荐节点", "data_source": RECOMMENDATION_NAME,
                                   "kind": "independent_candidate"})
        records.extend(statuses)
        records.extend(candidates)
        records.extend({"id": p["id"], "field_name": "街坊级子图路径", "node_name": "街坊级子图路径",
                        "scope": None, "current": p["raw_path"], "weight": p["weight"],
                        "source_field": "穴位推荐", "data_source": RECOMMENDATION_NAME,
                        "kind": "subgraph"} for p in subgraphs)
    if ring is not None:
        for scope in ("800", "2000", "5000"):
            fields = [k for k in ring if k.startswith(scope + "_") and not k.endswith(("_PCT", "_Level"))]
            if not fields:
                raise ValueError(f"{RING_NAME} 缺少 {scope} 米圈层原始字段。")
            for index, field in enumerate(fields, 1):
                records.append({"id": f"R{scope}-{index:03}", "field_name": field, "node_name": field,
                                "scope": scope + "m", "current": ring[field] if ring[field] != "" else None,
                                "percentile": ring.get(field + "_PCT") or None,
                                "level": ring.get(field + "_Level") or None,
                                "data_source": RING_NAME, "source_field": field, "kind": "ring_metric"})
    return {"recommendation_record": recommendation, "ring_record": ring,
            "supplementary_nodes": records, "subgraph_acupoints": subgraphs,
            "independent_candidate_nodes": candidates, "node_statuses": statuses,
            "no_subgraph_reason": no_subgraph_reason}
