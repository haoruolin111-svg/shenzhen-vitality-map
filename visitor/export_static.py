"""Prepare public evidence and HTML shells offline; never reads an API key."""
import csv
import gzip
import json
from pathlib import Path
import re
import shutil
import sys

from evidence_sources import supplementary_evidence
from generate import DEFAULT_CSV
from report_v5 import prepare_report_input, render_report

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / 'web' / 'public'


def shell(prepared):
    def para(ref):
        return {'text': '待填正文', 'evidence_ids': [ref]}
    def point(source):
        return {'source_id': source, 'heading': '待填标题', 'text': '待填正文', 'direction': '待填方向', 'evidence_ids': [source]}
    first = next(n['id'] for ns in prepared['nodes'].values() for n in ns)
    result = {'diagnosis': [para(first)], 'mechanism': [para(first)],
              'core_issues': {k: dict(para(first), heading='待填标题') for k in ('people', 'business', 'space')},
              'acupoints': {'subgraph': [point(n['id']) for n in prepared['coverage']['subgraph_acupoints']],
                            'independent': [point(n['id']) for n in prepared['coverage']['independent_candidate_nodes'][:3]]},
              'layers': {layer: {'overview': [para(ns[0]['id'])] if ns else [],
                                  'items': {n['id']: {'reason': '待填正文', 'direction': '待填方向', 'condition_status': '无法判定', 'evidence_ids': [n['id']]} for n in ns}}
                         for layer, ns in prepared['nodes'].items()}}
    return re.sub(r'<style>.*?</style>', '', render_report(json.dumps(result, ensure_ascii=False), prepared), flags=re.S)


def main():
    data = PUBLIC / 'data'
    (data / 'blocks').mkdir(parents=True, exist_ok=True)
    groups, ratings = {}, []
    with DEFAULT_CSV.open(encoding='utf-8-sig', newline='') as source:
        for row in csv.DictReader(source):
            groups.setdefault(row['Block_ID'], []).append(row)
            ratings.append([row[k] for k in ('Block_ID', 'types', 'potential_class', 'potential_score')])
    (data / 'recipe-index.json').write_text(json.dumps(ratings, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    total = 0
    for index, (block_id, rows) in enumerate(groups.items(), 1):
        reports, common = {}, None
        for row in rows:
            evidence = {'target_block_id': block_id, 'vitality_type': row['types'], 'potential_score': row['potential_score'],
                        'potential_class': row['potential_class'], 'data_source': DEFAULT_CSV.name,
                        'evidence': {layer: {key: row[f'{layer}_{key}'] for key in ('is_matched', 'recommendations')} for layer in ('L1', 'L2', 'L3')},
                        'supplementary': supplementary_evidence(DEFAULT_CSV.parent, block_id, row['types'])}
            prepared = prepare_report_input(evidence, '')
            template = shell(prepared)
            ring = [n for n in prepared['supplementary_nodes'] if n['kind'] == 'ring_metric']
            if common is None:
                common = ring
            elif common != ring:
                raise ValueError(f'{block_id} 圈层数据在类型之间不一致。')
            prepared['supplementary_nodes'] = [n for n in prepared['supplementary_nodes'] if n['kind'] != 'ring_metric']
            reports[row['types']] = {'input': prepared, 'template': template}
        raw = json.dumps({'recipes': rows, 'common_nodes': common, 'reports': reports}, ensure_ascii=False, separators=(',', ':')).encode()
        zipped = gzip.compress(raw, compresslevel=6, mtime=0)
        (data / 'blocks' / f'{block_id}.json.gz').write_bytes(zipped)
        total += len(zipped)
        if index % 500 == 0:
            print(f'Prepared {index}/{len(groups)} blocks', flush=True)
    for name in ('blocks.geojson', 'block2429-report.html', 'block5-strategy-case.md'):
        shutil.copyfile(ROOT / 'data' / 'public' / 'data' / name, data / name)
    print(json.dumps({'blocks': len(groups), 'ratings': len(ratings), 'compressed_bytes': total}), flush=True)
    export_graph()


def export_graph():
    sys.path.insert(0, str(ROOT / 'graph'))
    import app as graph
    dest = PUBLIC / 'knowledge-graph'
    (dest / 'data').mkdir(parents=True, exist_ok=True)
    case_names = list(graph._BASE40['Name'].unique()) + [c['case_name'] for c in graph._ADDED_CASES]
    snapshots = {'initial-graph': graph.initial_graph(), 'original-graph': graph.original_graph(), 'weights': graph.weights(),
                 'case-details': {str(name): graph.case_detail(str(name)) for name in case_names}}
    for name, result in snapshots.items():
        (dest / 'data' / f'{name}.json').write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding='utf-8')
    shutil.copyfile(ROOT / 'graph' / 'static' / 'echarts.min.js', dest / 'echarts.min.js')
    shutil.copyfile(ROOT / 'graph' / 'data' / 'upload_template.csv', dest / 'data' / 'upload_template.csv')
    html = (ROOT / 'graph' / 'static' / 'index.html').read_text(encoding='utf-8')
    adapter = '''<script>
    const networkFetch = window.fetch.bind(window);
    let caseDetails;
    window.fetch = async (input, options) => {
      const u = new URL(input, location.href);
      if (u.origin === location.origin && u.pathname.startsWith('/api/')) {
        if (options?.method && options.method !== 'GET') return new Response(JSON.stringify({detail:'在线访客版支持图谱查询；案例更新请使用本机版。'}),{status:405,headers:{'Content-Type':'application/json'}});
        const name=u.pathname.slice(5);
        if(name==='case-detail') { caseDetails ||= networkFetch('./data/case-details.json').then(r=>r.json()); const all=await caseDetails; const result=all[u.searchParams.get('name')]; return new Response(JSON.stringify(result||{detail:'未找到该案例'}),{status:result?200:404,headers:{'Content-Type':'application/json'}}); }
        if(!['original-graph','initial-graph','weights'].includes(name)) return new Response('{}',{status:404});
        return networkFetch('./data/'+name+'.json');
      }
      return networkFetch(input,options);
    };
    document.addEventListener('DOMContentLoaded',()=>{ const input=document.getElementById('csvInput');if(input){input.disabled=true;const label=input.previousElementSibling;if(label){label.textContent='访客版 · 图谱查询';label.title='案例上传和重新赋权保留在本机版';label.style.pointerEvents='none';}} });
    </script>'''
    html = html.replace('<head>', '<head>' + adapter, 1)
    html = html.replace('`${API_BASE}/api/template`', "'./data/upload_template.csv'").replace('href="/api/template"', 'href="./data/upload_template.csv"')
    (dest / 'index.html').write_text(html, encoding='utf-8')
    print('Prepared static knowledge graph and case details', flush=True)


if __name__ == '__main__':
    main()
