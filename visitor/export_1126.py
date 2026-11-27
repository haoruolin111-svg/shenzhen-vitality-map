"""Export the 1126 CSV release without calling any model."""
import csv
import gzip
import json
import re
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / 'data' / '1126'
PUBLIC = ROOT / 'web' / 'public' / 'data'
BUILDING = ['居住', '商业', '办公', '公服', '产业']
LAND = ['绿地', '水域', '居住用地', '市政公用', '发展备用', '生态控制', '公共服务', '交通设施', '商业用地', '工业用地', '对外交通', '物流仓储', '特殊用地']

def read(name, keys):
    with (SOURCE / name).open(encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        if len(reader.fieldnames) != len(set(reader.fieldnames)):
            raise ValueError(f'{name}: duplicate columns')
        result = {}
        for row in reader:
            if None in row or any(v is None for v in row.values()):
                raise ValueError(f'{name}: malformed row')
            key = tuple(row[k].strip() for k in keys)
            if key in result:
                raise ValueError(f'{name}: duplicate key {key}')
            result[key] = row
        return result

def ratios(value, count):
    parts = value.split(',')
    if len(parts) != count:
        raise ValueError('Unexpected ratio category count')
    for p in parts:
        if p.strip() and (not Decimal(p).is_finite() or not 0 <= Decimal(p) <= 1):
            raise ValueError('Invalid ratio')
    return [p.strip() or None for p in parts]

def node_groups(row):
    result = {}
    for layer in ('L1', 'L2', 'L3'):
        items = []
        for status in ('已满足', '未满足'):
            for text in filter(None, row[layer + status].split('、')):
                match = re.fullmatch(r'(.*?)(?:（([+-]?\d+(?:\.\d+)?)）)?', text.strip())
                name, weight = match.groups()
                items.append({'id': f'{layer}-{len(items)+1:02}', 'node_name': name,
                              'status': status, **({'node_weight': weight} if weight is not None else {})})
        result[layer] = items
    return result

def main():
    base = read('全域_基础数据_1126.csv', ['Block_ID'])
    rings = read('全域_圈层_1126.csv', ['Block_IDnew'])
    recommendations = read('全域_评分及推荐总表_1126.csv', ['街坊ID', '类'])
    blocks, ratings = {}, []
    for (bid, typ), row in recommendations.items():
        record = base[(bid,)]
        ring = rings[(bid,)]
        if record['Block_IDnew'].strip() != bid:
            raise ValueError(f'Block_ID/Block_IDnew mismatch: {bid}')
        groups = node_groups(row)
        mixes = {}
        for key, label, categories in [('building_function_mix', '建筑', BUILDING), ('land_use_mix', '用地', LAND)]:
            fields = [f'{prefix}{label}面积比例（{",".join(categories)}）' for prefix in ('现状', '推荐')]
            mixes[key] = {'categories': categories, 'current': ratios(row[fields[0]], len(categories)),
                          'recommended': ratios(row[fields[1]], len(categories)), 'source_fields': fields}
        raw_paths = row['穴位推荐'].strip()
        if raw_paths.startswith('['):
            json.loads(raw_paths)
        if record.get('POI_Detail_JSON'):
            json.loads(record['POI_Detail_JSON'])
        inp = {'data_version': '1126', 'block_id': bid, 'vitality_type': typ,
               'report_identity': [bid, typ, row['评分'], row['评级']],
               'base_record_1126': record, 'recommendation_record_1126': row,
               'ring_record_1126': ring, 'node_groups': groups, **mixes,
               'source_metadata': {'data_version': '1126', 'land_classification': '深圳市城市规划标准与准则（2021年）表2.1.6（用户提供提示词固定参考）'}}
        recipe = {'Block_ID': bid, 'types': typ, 'potential_score': row['评分'], 'potential_class': row['评级']}
        for layer in groups:
            recipe[layer+'_is_matched'] = row[layer+'已满足']
            recipe[layer+'_recommendations'] = row[layer+'未满足']
        block = blocks.setdefault(bid, {'data_version': '1126', 'recipes': [], 'common_nodes': [], 'reports': {}})
        block['recipes'].append(recipe)
        block['reports'][typ] = {'input': inp, 'template': ''}
        ratings.append([bid, typ, row['评级'], row['评分']])
    if len(blocks) != len(base) or any(len(b['reports']) != 4 for b in blocks.values()):
        raise ValueError('Incomplete block/type coverage')
    PUBLIC.mkdir(parents=True, exist_ok=True)
    (PUBLIC/'blocks').mkdir(exist_ok=True)
    for bid, block in blocks.items():
        payload = json.dumps(block, ensure_ascii=False, separators=(',', ':')).encode()
        (PUBLIC/'blocks'/f'{bid}.json.gz').write_bytes(gzip.compress(payload, mtime=0))
    (PUBLIC/'recipe-index.json').write_text(json.dumps(ratings, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    (PUBLIC/'release.json').write_text(json.dumps({'version': '1126', 'blocks': len(blocks), 'ratings': len(ratings), 'base_columns': len(next(iter(base.values()))), 'ring_columns': len(next(iter(rings.values())))}, ensure_ascii=False), encoding='utf-8')
    print(f'1126 exported: {len(blocks)} blocks, {len(ratings)} ratings; all three tables aligned')

if __name__ == '__main__':
    main()
