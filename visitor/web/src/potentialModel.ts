import { candidates, Recipe, score, TYPES } from './model';

export type PotentialReport = {
  id: string; block: string; project: string; goal: string; time: string; version: number; rows: Recipe[];
};
export const POTENTIAL_STORAGE = 'uv-potential-reports';
export const POTENTIAL_STEPS = [
  { title: '识别研究任务与空间对象', detail: '核对项目名称、研究问题与地图选择的街坊。' },
  { title: '读取活力评价与空间数据', detail: '关联地块边界，获取所选类型的评价记录。' },
  { title: '逐类核对 L1 / L2 配方条件', detail: '梳理圈层支撑、地块条件与现状差异。' },
  { title: '比较潜力类型与关键依据', detail: '整理各类型得分、等级与相对差异。' },
  { title: '关联策略方向与来源证据', detail: '关联 L3 候选配方，保留每项判断的数据出处。' },
  { title: '生成独立潜力研判报告', detail: '组织类型画像、逐项依据与下一阶段研究建议。' },
];
export const POTENTIAL_CHAPTERS = ['项目概况与研究任务', '所选类型潜力画像', '逐类研判与理由依据', '综合判断与研究方向', '下一步更新任务', '数据来源与适用边界'];
export const highPotentialRows = (rows: Recipe[]) => rows.filter(r => r.potential_class === '高潜力').sort((a,b) => score(b)-score(a));
export const defaultUpdateType = (rows: Recipe[]) => highPotentialRows(rows)[0]?.types || '';
export function readPotentialReports(): PotentialReport[] {
  try {
    const value = JSON.parse(localStorage.getItem(POTENTIAL_STORAGE) || '[]');
    return Array.isArray(value) ? value.filter(v => v && typeof v.id === 'string' && typeof v.block === 'string' && typeof v.project === 'string' && typeof v.goal === 'string' && Array.isArray(v.rows) && v.rows.length >= 1 && v.rows.length <= 4 && new Set(v.rows.map((r: Recipe) => r?.types)).size === v.rows.length && v.rows.every((r: Recipe) => r && TYPES.includes(r.types) && String(r.Block_ID) === v.block)).slice(-12) : [];
  } catch { return []; }
}
export function summaryText(row: Recipe, all: Recipe[]) {
  const ranked = [...all].sort((a,b) => score(b)-score(a));
  const place = ranked.findIndex(r => r.types === row.types) + 1;
  const gap = Math.max(0,score(ranked[0])-score(row)).toFixed(2);
  const comparison = all.length === 1 ? '本次仅选择该类型，不进行跨类型排序。' : place === 1 ? `在本次所选的 ${all.length} 类记录中得分最高，可作为优先深入研究的方向。` : `在本次所选类型中，按原始得分排序为第 ${place} 位，与最高类型相差 ${gap} 个百分点。`;
  const level = row.potential_class === '低潜力' ? '当前等级为低潜力，仍需对照圈层与地块条件审查发展限制。' : row.potential_class === '中等潜力' ? '当前等级为中等潜力，需进一步核实配方差异与实施条件。' : '当前等级为高潜力，后续需结合项目目标校验策略适用性。';
  return `${comparison}${level}该说明基于类型比较与配方记录，不代表评分算法的因果归因。`;
}
export function conditionLines(value: string) {
  return (value || '').split('\n').map(x=>x.trim()).filter(Boolean);
}
export function reportMarkdown(report: PotentialReport) {
  const rows = TYPES.flatMap(t => report.rows.filter(r => r.types === t));
  const ranked = [...rows].sort((a,b)=>score(b)-score(a));
  const eligible = highPotentialRows(rows);
  const scope = rows.length === 4 ? '四类活力' : `所选 ${rows.length} 类活力`;
  return `# 地块活力潜力研判报告

${report.project}

深圳街坊 Block ${report.block} · V${report.version} · ${report.time}

## 01 项目概况与研究任务

研究目标：${report.goal}

本次以 GIS 街坊单元 Block ${report.block} 为研究对象，按用户勾选范围研判${rows.map(r=>r.types).join('、')}，并核对配方条件。街坊不等同于法定宗地。

## 02 ${scope}潜力画像

${rows.map(r=>`- ${r.types}：${r.potential_score} · ${r.potential_class}`).join('\n')}

报告仅覆盖所选类型，排序只在本次研判范围内比较。

## 03 逐类研判与理由依据

${rows.map((r,i)=>`### 03.${i+1} ${r.types}

潜力得分：${r.potential_score}；等级：${r.potential_class}。

${summaryText(r,rows)}

#### L1 已匹配圈层条件
${r.L1_is_matched||'记录未提供。'}

#### L1 圈层现状与配方建议
${r.L1_recommendations||'记录未提供。'}

#### L2 已匹配地块条件
${r.L2_is_matched||'记录未提供。'}

#### L2 地块条件差异
${r.L2_recommendations||'记录未提供。'}

#### 关联策略方向
${candidates(r).slice(0,4).map(c=>`${c.name}（${c.group}）`).join('、')||'记录未提供。'}。这些是关联候选；${r.potential_class==='高潜力'?'可在更新策略任务中核验与筛选。':'该类型当前不支持生成更新报告。'}

来源定位：全域街坊_权重推荐_1003_V2.csv，Block_ID=${r.Block_ID}，types=${r.types}。`).join('\n\n')}

## 04 综合判断与研究方向

${rows.length===1?'本次所选类型为':'本次所选类型中，原始得分最高的是'}${ranked[0].types}（${ranked[0].potential_score}，${ranked[0].potential_class}）。${eligible.length?'相对排序与潜力等级需结合研究目标、资源条件和实际需求共同判断。':'本次所选类型中没有高潜力类型，可保留研判报告，不开放更新报告生成。'}

## 05 下一步更新任务

${eligible.length?`可生成更新报告的高潜力类型：${eligible.map(r=>r.types).join('、')}。选择其中一个类型，将当前街坊、研究目标与本报告传入策略配方 Agent。`:'本次研判范围内暂无高潜力类型，不能生成更新报告。可修改研判类型或更换研究街坊。'}低潜力和中等潜力均不支持更新生成，未选择的类型不参与本次更新任务。

## 06 数据来源与适用边界

评价、地图筛选与配方均采用全域街坊_权重推荐_1003_V2.csv；边界来源为深圳街坊_评分带活力_ToJSON.geojson。地图潜力等级与报告采用同一评价数据；总览取四类评价中的最高潜力等级。得分与等级来自已有评价，研究问题不改变原始评分。流程为本地 Agent 研判模拟，未调用在线模型或政策案例 RAG。评价阈值不是正式规划控制要求，缺少完整算法时不生成分项评分归因。`;
}
function pointInRing(point: number[], ring: number[][]) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [xi,yi]=ring[i], [xj,yj]=ring[j];
    if ((yi>point[1]) !== (yj>point[1]) && point[0] < (xj-xi)*(point[1]-yi)/(yj-yi)+xi) inside=!inside;
  }
  return inside;
}
export function findBlockAtPoint(data: any, point: number[]) {
  const feature=data?.features.find((f:any)=>{
    const polygons=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.type==='MultiPolygon'?f.geometry.coordinates:[];
    return polygons.some((rings:number[][][])=>pointInRing(point,rings[0])&&!rings.slice(1).some(r=>pointInRing(point,r)));
  });
  return feature ? String(feature.properties.Block_ID) : null;
}
