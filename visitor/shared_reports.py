"""Loopback-only shared-report prototype. No credentials are stored or logged."""
from contextlib import closing
import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import sqlite3
import threading
import unicodedata
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parent
DEFAULT_GOAL = '在保留现状开发容量的前提下，改善公共空间与日常活力，比较适合的更新策略。'
TYPES = ('产城融合', '公共休闲', '市井烟火', '消费体验')
DEFAULTS = {'focus': '综合策略', 'intensity': '优先低干预', 'preserve': True, 'goal': DEFAULT_GOAL}

class ReportBusy(Exception):
    pass

def standard(conditions):
    return (conditions.get('focus', DEFAULTS['focus']) == DEFAULTS['focus']
            and conditions.get('intensity', DEFAULTS['intensity']) == DEFAULTS['intensity']
            and conditions.get('preserve', True) is True
            and conditions.get('goal', '').strip() in ('', DEFAULT_GOAL, '根据街坊配方证据梳理现状及更新方向。'))

def complete_report(raw, inp):
    """Only structurally complete standard results may enter the shared library."""
    def normalize(s):
        return re.sub(r'[\s｜|]', '', unicodedata.normalize('NFKC', s))
    matches = list(re.finditer(r'^#{1,6}\s+(.+)$', raw, re.M))
    headings = [m.group(1) for m in matches]
    for layer, nodes in inp['node_groups'].items():
        actual = [h for h in headings if re.match(layer+r'\s*[-－]\s*\d', h)]
        if len(actual) != len(nodes):
            return False
        for heading, node in zip(actual, nodes):
            label = normalize(heading)
            if not all(normalize(s) in label for s in (node['id'], node['node_name'], node['status'])):
                return False
            index = headings.index(heading)
            paragraph = raw[matches[index].end():matches[index+1].start() if index+1<len(matches) else len(raw)]
            if not all(s in paragraph for s in ('综合推荐理由', '对应配置方向')):
                return False
    return all(s in raw for s in ('总体诊断', '核心问题', '配比', '子图推理穴位', '大语言模型推理穴位', '综合推荐理由', '对应配置方向'))

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def call_model(messages, key):
    body = {'model': 'glm-5', 'messages': messages, 'stream': True, 'max_tokens': 65536,
            'temperature': 1.0, 'thinking': {'type': 'enabled'}}
    request = Request('https://open.bigmodel.cn/api/paas/v4/chat/completions',
                      data=json.dumps(body, ensure_ascii=False).encode(),
                      headers={'Content-Type': 'application/json', 'Authorization': 'Bearer '+key})
    raw, finish = '', ''
    try:
        with build_opener(NoRedirect()).open(request, timeout=900) as response:
            for line in response:
                line = line.decode('utf-8').strip()
                if not line.startswith('data:') or line[5:].strip() == '[DONE]':
                    continue
                chunk = json.loads(line[5:])
                if chunk.get('error'):
                    raise RuntimeError('模型流式请求失败；未写入共享库。')
                choice = (chunk.get('choices') or [{}])[0]
                raw += choice.get('delta', {}).get('content') or ''
                finish = choice.get('finish_reason') or finish
    except HTTPError as e:
        raise RuntimeError(f'智谱返回 HTTP {e.code}；未写入共享库。') from None
    return {'raw': raw.replace(key, '[Key已隐藏]'), 'finish': finish}

class SharedReports:
    def __init__(self, root=ROOT, database=None, generator=call_model):
        self.root = Path(root)
        self.database = Path(database or self.root/'local-runs/shared-reports.sqlite3')
        self.database.parent.mkdir(parents=True, exist_ok=True)
        self.generator = generator
        self.guard = threading.Lock()
        self.locks = {}
        with closing(self.connect()) as db:
            db.execute('CREATE TABLE IF NOT EXISTS reports (cache_key TEXT PRIMARY KEY, result TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP)')
            db.commit()

    def connect(self):
        return sqlite3.connect(self.database, timeout=30)

    def source(self, block, target):
        if not re.fullmatch(r'\d{1,12}', block) or target not in TYPES:
            raise ValueError('地块编号或潜力类型无效。')
        data = self.root/'web/public/data/blocks'/f'{block}.json.gz'
        inp = json.loads(gzip.decompress(data.read_bytes()))['reports'][target]['input']
        prompt = (self.root/'prompt.md').read_text(encoding='utf-8-sig')
        fingerprint = json.dumps([block, target, inp, prompt, 'glm-5', 'standard-v1', DEFAULTS], ensure_ascii=False, sort_keys=True)
        return hashlib.sha256(fingerprint.encode()).hexdigest(), inp, prompt

    def lookup(self, cache_key):
        with closing(self.connect()) as db:
            row = db.execute('SELECT result FROM reports WHERE cache_key=?', (cache_key,)).fetchone()
        return json.loads(row[0]) if row else None

    def read(self, block, target):
        cache_key, _, _ = self.source(block, target)
        result = self.lookup(cache_key)
        with self.guard:
            lock = self.locks.get(cache_key)
            busy = lock is not None and lock.locked()
        return {'status': 'hit' if result else 'generating' if busy else 'missing', 'version': cache_key, **(result or {})}

    def generate(self, block, target, conditions, key):
        cache_key, inp, prompt = self.source(block, target)
        shared = standard(conditions)
        with self.guard:
            lock = self.locks.setdefault(cache_key, threading.Lock()) if shared else threading.Lock()
        # Concurrent requests for the same standard report wait for the first caller.
        if not lock.acquire(blocking=False):
            raise ReportBusy('同一标准报告正在生成，请等待现有任务。')
        try:
            if shared:
                hit = self.lookup(cache_key)
                if hit:
                    return {'status': 'hit', 'version': cache_key, **hit}
            if not key or not re.fullmatch(r'[\x21-\x7e]{8,2048}', key):
                raise PermissionError('尚无共享报告，请先配置自己的 Key 生成首份报告。')
            task = dict(DEFAULTS if shared else conditions, target=target)
            inp['research_goal'] = task.get('goal', '')
            inp['study_constraints'] = {'focus': task.get('focus'), 'intensity': task.get('intensity'), 'preserve_existing_capacity': task.get('preserve')}
            inp['planning_constraints'] = {'research_goal': inp['research_goal'], **inp['study_constraints']}
            result = self.generator([{'role': 'system', 'content': prompt}, {'role': 'user', 'content': json.dumps(inp, ensure_ascii=False)}], key)
            if result.get('finish') != 'stop' or not result.get('raw', '').strip():
                raise RuntimeError('模型未完整完成，结果未写入共享库。')
            clean = result['raw'].replace(key, '[Key已隐藏]')
            valid = complete_report(clean, inp)
            report = {'raw': clean, 'finish': 'stop', 'model': 'glm-5', 'conditions': task, 'input': inp,
                      'shared': shared and valid, 'validation': 'complete' if valid else 'needs_review'}
            if shared and valid:
                with closing(self.connect()) as db:
                    db.execute('INSERT OR IGNORE INTO reports(cache_key,result) VALUES(?,?)', (cache_key, json.dumps(report, ensure_ascii=False)))
                    db.commit()
            return {'status': 'generated', 'version': cache_key, **report}
        finally:
            lock.release()

def handler_for(service):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, data):
            raw = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def handle_request(self, write=False):
            try:
                if self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}':
                    return self.reply(403, {'error': '仅支持本机访问。'})
                path = urlsplit(self.path)
                if path.path != '/api/shared-reports':
                    return self.reply(404, {'error': '接口不存在。'})
                if write:
                    origin = self.headers.get('Origin')
                    if origin not in (None, 'http://127.0.0.1:4323'):
                        return self.reply(403, {'error': '不支持此来源写入。'})
                    size = int(self.headers.get('Content-Length', 0))
                    if not 0 < size <= 20000:
                        return self.reply(413, {'error': '请求长度无效。'})
                    data = json.loads(self.rfile.read(size))
                    auth = self.headers.get('Authorization', '')
                    result = service.generate(str(data.get('block', '')), data.get('target'), data.get('conditions', {}), auth[7:] if auth.startswith('Bearer ') else '')
                else:
                    query = parse_qs(path.query)
                    result = service.read(query.get('block', [''])[0], query.get('target', [''])[0])
                self.reply(200, result)
            except ReportBusy as e:
                self.reply(409, {'error': str(e), 'status': 'generating'})
            except PermissionError as e:
                self.reply(401, {'error': str(e)})
            except (ValueError, KeyError, FileNotFoundError):
                self.reply(400, {'error': '数据或任务参数无效。'})
            except Exception:
                self.reply(502, {'error': '生成或共享存储失败，未将失败结果存入共享库。'})

        def do_GET(self):
            self.handle_request()

        def do_POST(self):
            self.handle_request(True)
    return Handler

if __name__ == '__main__':
    with ThreadingHTTPServer(('127.0.0.1', 0), handler_for(SharedReports())) as server:
        print(server.server_port, flush=True)
        server.serve_forever()
