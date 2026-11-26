import argparse
import csv
from email.utils import parsedate_to_datetime
import getpass
import json
import math
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from report_v5 import LAYERS, REPORT_MAX_TOKENS, prepare_report_input, render_report, report_filename
from evidence_sources import supplementary_evidence


VITALITY_TYPES = ("产城融合", "公共休闲", "市井烟火", "消费体验")
EVIDENCE_FIELDS = ("is_matched", "recommendations")
PROMPT_PATH = Path(__file__).with_name("prompt.md")
DEFAULT_CSV = PROMPT_PATH.parent / "data" / "全域街坊_权重推荐_1003_V2.csv"
BIGMODEL_BASE_URL = "https://open.bigmodel.cn/api/paas/v4"
BIGMODEL_MODEL = "glm-5"
TONGJI_BASE_URL = "https://agi.tongji.edu.cn/v1"
PROVIDER_SETTINGS = {
    BIGMODEL_BASE_URL: (BIGMODEL_MODEL, "BIGMODEL_API_KEY"),
    TONGJI_BASE_URL: ("DeepSeek-V4.1-Flash", "TONGJI_AGI_API_KEY"),
}
HTTP_ERROR_HINTS = {
    400: "请核对模型名称和请求参数。",
    401: "请核对 API Key 是否有效。",
    403: "请核对 API Key 的模型权限和访问网络。",
    404: "请核对接口地址及套餐中的模型标识。",
    429: "请稍后重试，或在模型平台核对账号的额度与速率限制。",
    503: "模型服务暂不可用，请稍后重试。",
}
BIGMODEL_RATE_LIMIT_HINTS = {
    "1113": "智谱返回账户欠费，请在控制台核对 API Key 所属账号的余额状态。",
    "1302": "账号的请求频率或并发达到上限，请等同账号的其他请求结束后再试。",
    "1305": "该模型当前访问量过大，请稍后再试。",
    "1308": "已达到当前周期用量上限，请在额度重置后再试。",
    "1309": "关联的 GLM Coding Plan 已到期，请核对 API Key 的产品类型。",
    "1310": "已达到每周或每月用量上限，请在额度重置后再试。",
    "1311": "当前套餐未开放这个模型，请核对该 API Key 的模型权限。",
    "1315": "这是企业编程套餐专用 Key，请从智谱开放平台获取用于模型 API 的 Key。",
}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_evidence(csv_path, block_id, vitality_type):
    required = {"Block_ID", "types", "potential_score", "potential_class"}
    required.update(f"{layer}_{field}" for layer in LAYERS for field in EVIDENCE_FIELDS)
    match = None
    with csv_path.open(encoding="utf-8-sig", newline="") as source:
        rows = csv.DictReader(source)
        missing = required.difference(rows.fieldnames or ())
        if missing:
            raise ValueError(f"CSV 缺少字段：{', '.join(sorted(missing))}")

        for row in rows:
            if row["Block_ID"] != block_id or row["types"] != vitality_type:
                continue
            if match is not None:
                raise ValueError(f"街坊 {block_id} 的{vitality_type}存在重复记录。")
            match = row

    if match is None:
        raise ValueError(f"未找到街坊 {block_id} 的{vitality_type}记录。")
    if any(match[field] is None for field in required):
        raise ValueError(f"街坊 {block_id} 的{vitality_type}记录列数不完整。")

    return {
        "target_block_id": match["Block_ID"],
        "vitality_type": match["types"],
        "potential_score": match["potential_score"],
        "potential_class": match["potential_class"],
        "data_source": csv_path.name,
        "supplementary": supplementary_evidence(csv_path.parent, block_id, vitality_type),
        "evidence": {
            layer: {field: match[f"{layer}_{field}"] or None for field in EVIDENCE_FIELDS}
            for layer in LAYERS
        },
    }


def build_messages(report_input):
    return [
        {"role": "system", "content": PROMPT_PATH.read_text(encoding="utf-8")},
        {"role": "user", "content": json.dumps(report_input, ensure_ascii=False, separators=(",", ":"))},
    ]


def read_bigmodel_error(error, api_key):
    try:
        result = json.loads(error.read(16384))
        detail = result["error"]
        code = str(detail.get("code", ""))
        message = detail.get("message")
    except (KeyError, AttributeError, TypeError, ValueError, OSError):
        return None, None
    code = code if 3 <= len(code) <= 6 and code.isascii() and code.isdecimal() else None
    if not isinstance(message, str):
        return code, None
    if api_key:
        message = message.replace(api_key, "[Key已隐藏]")
    message = re.sub(r"(?i)Bearer\s+[^\s\"'<>]+", "Bearer [Key已隐藏]", message)
    return code, " ".join(message.split())[:700] or None


def validate_api_key(value):
    if not isinstance(value, str):
        raise ValueError("请填写模型 API Key。")
    key = value.strip()
    if key.lower().startswith("bearer "):
        key = key[7:].strip()
    if not key or len(key) > 2048:
        raise ValueError("请填写完整的模型 API Key。")
    if not all(33 <= ord(char) <= 126 for char in key):
        raise ValueError("API Key 含空格、换行或控制字符，可能未正确粘贴。请改在本机 /settings 配置页的密码框中粘贴 Key。")
    return key


def retry_delay(retry_after):
    if not retry_after:
        return 5
    try:
        return max(5, int(retry_after))
    except ValueError:
        try:
            return max(5, math.ceil(parsedate_to_datetime(retry_after).timestamp() - time.time()))
        except (ValueError, TypeError, OverflowError, OSError):
            return 5


def generate_report(base_url, model, api_key, messages, max_tokens=REPORT_MAX_TOKENS):
    api_key = validate_api_key(api_key)
    url = urlsplit(base_url)
    if url.scheme != "https" or not url.hostname or url.username is not None or url.query or url.fragment:
        raise ValueError("模型 API 基础地址须使用 HTTPS，并填写服务商文档给出的基础地址。")
    base_url = base_url.rstrip("/")

    payload = {"model": model, "messages": messages, "max_tokens": max_tokens, "stream": False}
    if base_url == BIGMODEL_BASE_URL:
        payload["response_format"] = {"type": "json_object"}
        if model == "glm-5":
            # Input validation now rejects malformed pasted keys before HTTP.
            # Use the provider's supported JSON mode as well as local validation.
            payload["thinking"] = {"type": "enabled"}
            payload["temperature"] = 1.0
        else:
            if model == "glm-4.7-flash":
                payload["thinking"] = {"type": "disabled"}
    request = Request(
        f"{base_url}/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
    )
    opener = build_opener(NoRedirect())
    for attempt in range(2):
        try:
            with opener.open(request, timeout=300) as response:
                result = json.load(response)
            break
        except HTTPError as error:
            with error:
                status = error.code
                business_code, business_message = read_bigmodel_error(error, api_key) if base_url == BIGMODEL_BASE_URL else (None, None)
                retry_after = (error.headers or {}).get("Retry-After")
            if attempt == 0 and business_code in ("1302", "1305"):
                delay = retry_delay(retry_after)
                if delay <= 30:
                    print(f"智谱限流（业务码 {business_code}），{delay} 秒后自动重试一次。", file=sys.stderr, flush=True)
                    time.sleep(delay)
                    continue
            hint = HTTP_ERROR_HINTS.get(status, "请稍后重试或查看模型平台状态。")
            if business_code:
                hint = f"智谱业务码 {business_code}。{BIGMODEL_RATE_LIMIT_HINTS.get(business_code, hint)}"
            if business_message:
                hint = f"{hint} 平台说明：{business_message}"
            if status == 403 and base_url == TONGJI_BASE_URL:
                hint += "同济 AGI 可能要求校园网或学校 VPN。"
            raise ValueError(f"模型 {model} 请求返回 HTTP {status}。{hint}") from None
        except (URLError, TimeoutError):
            raise ValueError("未能连接到模型服务，或请求超时。") from None
        except (UnicodeError, json.JSONDecodeError):
            raise ValueError("模型接口返回的内容无法解析为 JSON。") from None

    try:
        choice = result["choices"][0]
        report = choice["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise ValueError("模型接口未返回 Chat Completions 格式的报告。") from None
    if choice.get("finish_reason") == "length":
        raise ValueError("报告达到输出上限而截断，请重试或提高生成设置中的输出上限。")
    if choice.get("finish_reason") != "stop" or not isinstance(report, str) or not report.strip():
        raise ValueError("模型未返回完整报告，请检查模型的输出设置或重试。")
    return report.strip(), result.get("usage") or {}


def main():
    parser = argparse.ArgumentParser(description="读取指定街坊的配方 CSV，并生成 V5 HTML 城市街坊活力研判报告。")
    parser.add_argument("--csv", type=Path, default=DEFAULT_CSV, help="配方 CSV 文件路径。默认读取随交接包提供的配方表。")
    parser.add_argument("--block", default="2429", help="街坊编号，默认 2429。")
    parser.add_argument("--type", choices=VITALITY_TYPES, default="消费体验", help="目标活力类型，默认消费体验。")
    parser.add_argument("--goal", default="根据配方证据梳理街坊现状与更新方向。", help="可选的研究目标。")
    parser.add_argument("--dry-run", action="store_true", help="检查数据和请求内容，无需密钥。")
    parser.add_argument("--base-url", default=os.environ.get("MODEL_BASE_URL", BIGMODEL_BASE_URL),
                        help="模型 API 基础地址，默认为智谱 BigModel。")
    parser.add_argument("--model", default=os.environ.get("MODEL_NAME"),
                        help="服务商控制台中的模型标识。智谱 BigModel 默认使用 glm-5。")
    parser.add_argument("--max-tokens", type=int, default=REPORT_MAX_TOKENS, help="模型单次输出上限，默认 %(default)s。")
    parser.add_argument("--output", type=Path, help="输出的 HTML 文件路径。")
    args = parser.parse_args()
    if not args.block.isascii() or not args.block.isdecimal():
        parser.error("--block 必须为数字街坊编号。")
    if args.max_tokens < 1:
        parser.error("--max-tokens 必须为正整数。")
    default_model, key_name = PROVIDER_SETTINGS.get(args.base_url.rstrip("/"), (None, "MODEL_API_KEY"))
    model = args.model or default_model
    if not args.dry_run and not model:
        parser.error("请用 --model 或 MODEL_NAME 填写控制台显示的模型标识。")

    try:
        evidence = read_evidence(args.csv, args.block, args.type)
        report_input = prepare_report_input(evidence, args.goal)
        messages = build_messages(report_input)
        print(f"街坊 {args.block}｜{args.type}｜{evidence['potential_score']}｜{evidence['potential_class']}")
        if args.dry_run:
            for layer, nodes in report_input["nodes"].items():
                print(f"{layer} 证据记录 {len(nodes)} 条")
            coverage = report_input["coverage"]
            print(f"补充证据 {len(report_input['supplementary_nodes'])} 条；完整圈层表：{'已关联' if coverage['ring_source_tables'] else '未关联'}；"
                  f"子图 {len(coverage['subgraph_acupoints'])} 条；独立候选 {len(coverage['independent_candidate_nodes'])} 条")
            for rating in report_input["source_ratings"]:
                print(f"来源口径：{rating['source']}｜{rating['score']}｜{rating['class']}｜{rating['role']}")
            print(f"请求已组装，输入共 {sum(len(message['content']) for message in messages)} 字符。本次未调用模型。")
            return 0

        output = args.output or Path(report_filename(args.block, args.type))
        if output.suffix.lower() != ".html":
            raise ValueError("请为 V5 报告指定 .html 输出文件。")
        if not output.parent.is_dir() or output.exists():
            raise ValueError("输出文件已存在，或其所在目录不存在。请指定新的 --output 路径。")
        api_key = os.environ.get(key_name, "").strip()
        if not api_key and sys.stdin.isatty():
            api_key = getpass.getpass("模型 API Key（输入时不显示）：").strip()
        if not api_key:
            raise ValueError(f"缺少模型 API Key。可设置 {key_name}，或在终端的隐藏输入提示中填写。")

        started = time.perf_counter()
        report, usage = generate_report(args.base_url, model, api_key, messages, args.max_tokens)
        elapsed = time.perf_counter() - started
        html = render_report(report, report_input)
        with output.open(mode="x", encoding="utf-8") as file:
            file.write(html)
        print(f"报告已保存至 {output.resolve()}")
        print(f"模型耗时：{elapsed:.1f} 秒，输入 token：{usage.get('prompt_tokens', '未返回')}，"
              f"输出 token：{usage.get('completion_tokens', '未返回')}")
        return 0
    except (ValueError, OSError, csv.Error) as error:
        print(f"生成失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
