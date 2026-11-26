from html import escape
import json
from pathlib import Path
import re
from unicodedata import normalize


LAYERS = {
    "L1": "区位与周边人群条件",
    "L2": "规划设计资源配置",
    "L3": "场景导入与业态运营",
}
ISSUE_TITLES = {"people": "人群", "business": "业态", "space": "空间联系"}
SOURCE_GROUPS = {"is_matched": "已匹配", "recommendations": "配方推荐"}
CONDITION_STATUSES = ("已满足", "部分满足", "未满足", "无法判定")
REPORT_MAX_TOKENS = 65536
STYLE_PATH = Path(__file__).with_name("report_style.css")
RECIPE_LINE = re.compile(
    r"^【(?P<field_name>[^】]+)】(?:(?P<scope>\d+m)｜)?(?P<node_name>.+?)｜权重(?P<weight>[+-]?\d+(?:\.\d+)?)"
    r"(?:［当前值：(?P<current>.*?)；实际区间：(?P<actual_interval>.*?)；目标区间：(?P<target>.*)］)?$"
)


def prepare_report_input(evidence, goal):
    fields_by_layer = evidence["evidence"]
    nodes = {}
    for layer in LAYERS:
        entries = []
        for field, source_label in SOURCE_GROUPS.items():
            source_field = f"{layer}_{field}"
            for line in (fields_by_layer[layer][field] or "").splitlines():
                if not line.strip():
                    continue
                match = RECIPE_LINE.fullmatch(line.strip())
                if not match:
                    raise ValueError(f"{source_field} 第 {len(entries) + 1} 条指标的格式无法识别，请核对原始 CSV。")
                entries.append({
                    "id": f"{layer}-{len(entries) + 1:02}",
                    "source_field": source_field,
                    "source_group": source_label,
                    **match.groupdict(),
                })
        nodes[layer] = entries

    scopes = {node["scope"] for entries in nodes.values() for node in entries if node["scope"]}
    supplementary = evidence.get("supplementary", {})
    recommendation = supplementary.get("recommendation_record")
    source_ratings = [{"source": evidence.get("data_source"), "score": evidence.get("potential_score"),
                       "class": evidence.get("potential_class"), "role": "主评分，沿用1003_V2"}]
    if recommendation:
        source_ratings.append({"source": "推荐总表_1028.csv", "score": recommendation["评分"],
                               "class": recommendation["评级"], "role": "穴位推荐来源；不替换主评分"})
    return {
        **{key: value for key, value in evidence.items() if key not in ("evidence", "supplementary")},
        "research_goal": goal,
        "nodes": nodes,
        "source_ratings": source_ratings,
        "supplementary_nodes": supplementary.get("supplementary_nodes", []),
        "node_statuses": supplementary.get("node_statuses", []),
        "coverage": {
            "circles_in_recipe": sorted(scopes, key=lambda value: int(value[:-1])),
            "street_block_source_table": False,
            "ring_source_tables": supplementary.get("ring_record") is not None,
            "subgraph_acupoints": supplementary.get("subgraph_acupoints", []),
            "independent_candidate_nodes": supplementary.get("independent_candidate_nodes", []),
            "no_subgraph_reason": supplementary.get("no_subgraph_reason", "未提供街坊级穴位推荐。"),
        },
    }


def unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("模型返回了重复字段，请重新生成报告。")
    return result


def canonical_node_id(value):
    if not isinstance(value, str):
        return None
    text = normalize("NFKC", value).strip().strip("[]()【】").strip().upper()
    match = re.fullmatch(r"(L[123])\s*[-_‐‑‒–—−]\s*0*([0-9]{1,2})", text)
    if not match:
        return text if re.fullmatch(r"(?:SG-\d{2}|[NS]-L[123]-\d{2}|R(?:800|2000|5000)-\d{3})", text) else None
    return f"{match[1]}-{int(match[2]):02}"


def parse_analysis_json(content):
    """Remove transport wrappers without altering report facts or repairing content."""
    if not isinstance(content, str) or not content.strip():
        raise ValueError("模型返回的报告正文为空。")
    text = content.lstrip('\ufeff').strip()
    # Some providers put completed reasoning before the final answer.
    text = re.sub(r'^<think>.*?</think>\s*', '', text, count=1, flags=re.S)
    fenced = re.fullmatch(r'```(?:json)?\s*\n?(.*?)\n?```', text, flags=re.S | re.I)
    if fenced:
        text = fenced[1].strip()
    decoder = json.JSONDecoder(object_pairs_hook=unique_object)
    try:
        result = decoder.decode(text)
        if isinstance(result, str):
            result = decoder.decode(result)
        return result
    except json.JSONDecodeError as initial_error:
        # Accept one complete object with a short prose preface/suffix. Never
        # splice fragments, invent missing fields, or silently merge objects.
        start = text.find('{')
        if start >= 0 and not text.startswith('['):
            try:
                result, end = decoder.raw_decode(text, start)
                suffix = text[end:]
                if isinstance(result, dict) and not any(c in suffix for c in '{}[]'):
                    return result
            except json.JSONDecodeError:
                pass
        raise ValueError(f"模型返回的JSON无法解析（第{initial_error.lineno}行，第{initial_error.colno}列：{initial_error.msg}）。") from None


def validate_analysis(content, report_input):
    analysis = parse_analysis_json(content)
    valid_ids = {node["id"] for entries in report_input["nodes"].values() for node in entries}
    valid_ids.update(node["id"] for node in report_input.get("supplementary_nodes", []))

    def valid_text(value):
        return isinstance(value, str) and bool(value.strip())

    def validate_entry(entry, texts, context, source_id=None):
        if not isinstance(entry, dict) or any(not valid_text(entry.get(key)) for key in texts):
            raise ValueError(f"模型没有完整填写{context}，请重新生成。")
        supplied = entry.get("evidence_ids")
        refs = supplied if isinstance(supplied, list) else [] if supplied is None else [supplied]
        ids = [source_id] if source_id else []
        unverified_reference = False
        for ref in refs:
            node_id = canonical_node_id(ref)
            if node_id not in valid_ids:
                unverified_reference = True
            elif node_id not in ids:
                ids.append(node_id)
        if not ids and valid_ids:
            raise ValueError(f"{context}的证据编号无法对应原始记录，请重新生成。")
        entry["evidence_ids"] = ids
        entry["evidence_incomplete"] = unverified_reference

    def validate_paragraphs(entries, context, limit, minimum=1):
        if not isinstance(entries, list) or not minimum <= len(entries) <= limit:
            raise ValueError(f"模型没有完整填写{context}，请重新生成。")
        for entry in entries:
            validate_entry(entry, ("text",), context)

    if not isinstance(analysis, dict):
        raise ValueError("模型返回的报告结构无法读取，请重新生成。")
    validate_paragraphs(analysis.get("diagnosis"), "总体诊断", 2)
    validate_paragraphs(analysis.get("mechanism"), "活力形成机制", 4)
    issues = analysis.get("core_issues")
    if not isinstance(issues, dict) or set(issues) != set(ISSUE_TITLES):
        raise ValueError("模型没有完整填写人群、业态和空间联系三个部分，请重新生成。")
    for key, label in ISSUE_TITLES.items():
        validate_entry(issues[key], ("heading", "text"), label)

    layers = analysis.get("layers")
    if not isinstance(layers, dict) or set(layers) != set(LAYERS):
        raise ValueError("模型没有完整填写 L1、L2 和 L3，请重新生成。")
    for layer, nodes in report_input["nodes"].items():
        section = layers[layer]
        expected = {node["id"] for node in nodes}
        if not isinstance(section, dict) or not isinstance(section.get("items"), dict):
            raise ValueError(f"模型没有完整填写 {layer} 指标卡，请重新生成。")
        items = {}
        for raw_id, item in section["items"].items():
            node_id = canonical_node_id(raw_id)
            if node_id not in expected or node_id in items:
                raise ValueError(f"模型的 {layer} 指标卡包含无法对应或重复的编号，请重新生成。")
            items[node_id] = item
        missing = sorted(expected - items.keys())
        if missing:
            raise ValueError(f"模型的 {layer} 指标卡缺少 {', '.join(missing)}，请重新生成。")
        section["items"] = items
        validate_paragraphs(section.get("overview"), f"{layer} 整体研判", 2, minimum=int(bool(nodes)))
        for node in nodes:
            node_id = node["id"]
            item = items[node_id]
            validate_entry(item, ("reason", "direction"), f"指标 {node_id}", source_id=node_id)
            status = item.get("condition_status")
            if status not in CONDITION_STATUSES or (not node["target"] and status != "无法判定"):
                raise ValueError(f"指标 {node_id} 的条件判断无效，请重新生成。")
    coverage = report_input["coverage"]
    expected_subgraphs = {node["id"] for node in coverage["subgraph_acupoints"]}
    candidate_ids = {node["id"] for node in coverage["independent_candidate_nodes"]}
    acupoints = analysis.get("acupoints", {})
    if not isinstance(acupoints, dict):
        raise ValueError("模型的穴位研判格式无效。")
    for kind, allowed in (("subgraph", expected_subgraphs), ("independent", candidate_ids)):
        entries = acupoints.get(kind, [])
        if not isinstance(entries, list):
            raise ValueError("模型的穴位研判应为列表。")
        used = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError("模型的穴位研判格式无效。")
            source_id = canonical_node_id(entry.get("source_id"))
            if source_id not in allowed or source_id in used:
                raise ValueError("模型穴位的来源编号无效或重复。")
            used.add(source_id)
            entry["source_id"] = source_id
            validate_entry(entry, ("heading", "text", "direction"), "穴位研判", source_id=source_id)
        if kind == "subgraph" and used != allowed:
            raise ValueError("模型未逐一填写已提供的子图穴位。")
        if kind == "independent" and not min(2, len(allowed)) <= len(entries) <= min(3, len(allowed)):
            raise ValueError("模型须从独立推荐节点中选择2—3项；不足2项时全部填写。")
        acupoints[kind] = entries
    analysis["acupoints"] = acupoints
    return analysis


def report_filename(block_id, vitality_type):
    return f"街坊{block_id}_{vitality_type}_城市街坊活力研判报告.html"


def render_report(content, report_input):
    analysis = validate_analysis(content, report_input)
    all_nodes = {node["id"]: node for entries in report_input["nodes"].values() for node in entries}
    all_nodes.update({node["id"]: node for node in report_input.get("supplementary_nodes", [])})

    def references(entry, source_id=None):
        rows = []
        for node_id in entry["evidence_ids"]:
            if node_id == source_id:
                continue
            node = all_nodes[node_id]
            label = " · ".join(value for value in (node_id, node["scope"], node["field_name"]) if value)
            value = node["current"] if node["current"] is not None else "原记录未单列现状值"
            rows.append(f'<li><a href="#node-{escape(node_id)}">{escape(label)}</a><span>{escape(value)}</span></li>')
        citations = f'<ul class="field-references">{"".join(rows)}</ul>' if rows else ""
        if entry["evidence_incomplete"]:
            citations += '<p class="method-note">部分联合依据待核对。</p>'
        return citations

    def paragraphs(entries):
        return "".join(f'<p class="analysis-text">{escape(entry["text"])}</p>{references(entry)}' for entry in entries)

    def render_card(node, item):
        details = {
            "指标字段": node["field_name"],
            "空间圈层": node["scope"],
            "节点权重": node["weight"],
            "原始分组": node["source_group"],
            "当前值": node["current"],
            "实际区间": node["actual_interval"],
            "目标条件": node["target"],
            "条件判断（研判）": item["condition_status"],
            "来源字段": node["source_field"],
        }
        fields = "".join(
            f'<div><dt>{label}</dt><dd>{escape(value or "原记录未单列")}</dd></div>'
            for label, value in details.items()
        )
        title = escape(f'{node["id"]} {node["node_name"]}')
        return f'''<article class="lv-item" id="node-{escape(node['id'])}">
          <h3 class="lv-title">{title}</h3>
          <dl class="report-fields">{fields}</dl>
          <p class="analysis-text"><strong>综合推荐理由</strong>　{escape(item['reason'])}</p>
          {references(item, node['id'])}
          <p class="analysis-text"><strong>配置方向</strong>　{escape(item['direction'])}</p>
        </article>'''

    issue_sections = []
    for key, label in ISSUE_TITLES.items():
        item = analysis["core_issues"][key]
        heading = escape(item["heading"])
        issue_sections.append(f'<h4>{label}｜{heading}</h4>{paragraphs([item])}')

    layer_sections = []
    for layer, title in LAYERS.items():
        section = analysis["layers"][layer]
        nodes = report_input["nodes"][layer]
        cards = "".join(render_card(node, section["items"][node["id"]]) for node in nodes)
        layer_sections.append(f'''<section class="section markdown-report" id="{layer.lower()}">
          <details class="report-fold"><summary>{layer} {title} · {len(nodes)} 条记录</summary>
            <div class="report-fold-body">{paragraphs(section['overview'])}{cards or '<p>本层级暂无配方记录。</p>'}</div>
          </details></section>''')

    def acupoint_cards(kind):
        paths = {p["id"]: p for p in report_input["coverage"]["subgraph_acupoints"]}
        statuses = {}
        for node in report_input.get("node_statuses", []):
            statuses.setdefault(node["node_name"], set()).add(node["current"])
        def status(name):
            values = statuses.get(name, set())
            return next(iter(values)) + "（1028）" if len(values) == 1 else "状态待核对"
        result = []
        for entry in analysis["acupoints"][kind]:
            source_id = entry["source_id"]
            node = all_nodes[source_id]
            weight = node.get("weight")
            label = "子图权重" if kind == "subgraph" else "候选附带权重（1028）"
            metadata = f'{label}：{escape(str(weight))}' if weight is not None else "原表未提供权重"
            geometry = ""
            if kind == "subgraph":
                path = paths[source_id]
                geometry = ''.join(
                    f'<div class="logic-map"><div class="logic-node"><span>{escape(status(edge["source"]))}</span><b>{escape(edge["source"])}</b></div>'
                    f'<div class="logic-arrow"><small>{escape(edge["relation"])}</small><span aria-label="指向">→</span></div>'
                    f'<div class="logic-node"><span>{escape(status(edge["target"]))}</span><b>{escape(edge["target"])}</b></div></div>'
                    for edge in path["edges"])
                geometry += f'<details class="acu-fold"><summary>原表研判与案例线索</summary><p>{escape(path["source_analysis"])}</p><p>案例名称为原表线索，尚未核验案例原文；图谱关系不等于已证实因果。</p></details>'
            else:
                metadata += f' · 候选节点：{escape(node["node_name"])}'
            result.append(f'<article class="acu"><h4>{escape(entry["heading"])}</h4><p class="method-note">{metadata}</p>'
                          f'<p>{escape(entry["text"])}</p>{references(entry)}<p><strong>配置方向</strong>　{escape(entry["direction"])}</p>{geometry}</article>')
        return '<div class="acu-list">' + ''.join(result) + '</div>' if result else (
            '<p>' + escape(report_input["coverage"].get("no_subgraph_reason", "未提供合格子图。") if kind == "subgraph" else "当前材料未提供独立推荐候选。") + '</p>')

    rating_notes = ''.join(f'<li>{escape(r["source"] or "未标注来源")}：{escape(r["score"] or "未提供")}，{escape(r["class"] or "未提供")}；{escape(r["role"])}</li>' for r in report_input.get("source_ratings", []))
    extra_rows = []
    for node in report_input.get("supplementary_nodes", []):
        current = node["current"] if node["current"] is not None else "原表空值"
        detail = '；'.join(f'{label}={node[key]}' for key, label in (("weight", "来源权重"), ("percentile", "原表PCT"), ("level", "原表等级")) if node.get(key) is not None)
        extra_rows.append(f'<tr id="node-{escape(node["id"])}"><td>{escape(node["id"])}</td><td>{escape(node["field_name"])}</td><td>{escape(str(current))}</td><td>{escape(detail)}</td><td>{escape(node["data_source"])}</td></tr>')
    extra_section = ('<section class="section"><details class="report-fold"><summary>补充数据与引用原值</summary><div class="report-fold-body"><div class="source-table-scroll"><table class="source-table"><thead><tr><th>证据编号</th><th>原始字段或节点</th><th>原值</th><th>附带信息</th><th>来源</th></tr></thead><tbody>' + ''.join(extra_rows) + '</tbody></table></div></div></details></section>') if extra_rows else ''

    block_id = escape(report_input["target_block_id"])
    vitality_type = escape(report_input["vitality_type"])
    title = f"{block_id}号街坊｜{vitality_type}型城市活力研判报告"
    source = escape(report_input["data_source"])
    score = report_input["potential_score"]
    score_width = float(score[:-1]) if re.fullmatch(r"\d{1,3}(?:\.\d+)?%", score) else None
    score_bar = ""
    if score_width is not None and 0 <= score_width <= 100:
        score_bar = f'<div class="score-bar"><div class="score-fill" style="width:{score_width:g}%"></div></div>'
    circles = report_input["coverage"]["circles_in_recipe"]
    ring_note = f'配方包含{"／".join(circles)}圈层的部分指标。' if circles else '配方中暂无明确标注圈层的指标。'
    style = STYLE_PATH.read_text(encoding="utf-8")
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{title}</title><style>{style}</style></head>
<body><main class="main"><div class="content">
  <header class="hero">
    <div class="hero-head"><div class="hero-icon" aria-hidden="true">◈</div><div><h1>{title}</h1>
      <p class="desc">按目标街坊与活力类型关联配方、推荐和圈层数据。{escape(ring_note)}</p></div></div>
    <div class="hero-meta">
      <div class="meta-chip"><span class="k">目标活力类型</span><span class="v">{vitality_type}</span></div>
      <div class="meta-chip"><span class="k">模型评级</span><span class="v">{escape(report_input['potential_class'])}</span></div>
      <div class="score-wrap"><div class="score-top"><span>模型评分</span><b>{escape(score)}</b></div>{score_bar}</div>
    </div>
  </header>
  <section class="section markdown-report summary-report" id="summary">
    <span class="sec-tag purple">第一部分</span><h2>总体研判与重点更新方向</h2>
    <h3>1. 总体诊断</h3>{paragraphs(analysis['diagnosis'])}
    <h3>2. 核心问题｜人群、业态、空间联系</h3>{''.join(issue_sections)}
    <h3>3. 关键穴位与配置方向</h3>
    <h4>3.1 子图推理穴位</h4>{acupoint_cards('subgraph')}
    <h4>3.2 大语言模型推理穴位</h4>{acupoint_cards('independent')}
    <h3>4. 活力形成机制</h3>{paragraphs(analysis['mechanism'])}
  </section>
  <section class="section" id="evidence"><span class="sec-tag green">第二部分</span><h2>图谱推理与详细证据</h2>
    <p>按 CSV 的原始分组与顺序回填指标。「配方推荐」只表示来源分组，具体差异见当前值与目标条件。</p>
  </section>
  {''.join(layer_sections)}
  {extra_section}
  <div class="method-note">数据来源为 {source}（Block_ID = {block_id}，目标类型 = {vitality_type}）。
    <ul>{rating_notes}</ul>评分、权重和满足状态保留各自来源；1028附带权重不替换1003节点权重，不转为实施优先级。
    {'完整圈层表已关联，空值保留缺失，累计圈层不相加。' if report_input['coverage']['ring_source_tables'] else '完整圈层表尚未关联。'}
    独立的完整街坊现状表尚未纳入；街坊现状以配方已有字段为限。PCT保留原表含义，不作为潜力评分或比例解释。报告正文按 V5 提示词生成。</div>
</div></main></body></html>'''
