export const TYPES = ['产城融合', '公共休闲', '市井烟火', '消费体验'];
export const COLORS = ['#6373e5', '#3daaa3', '#d49b53', '#9a76cc'];
export type Recipe = { Block_ID: string; types: string; potential_class: string; potential_score: string; L1_is_matched: string; L1_recommendations: string; L2_is_matched: string; L2_recommendations: string; L3_is_matched: string; L3_recommendations: string };
export type Candidate = { name: string; group: string; weight: string };
export type Conditions = { target: string; focus: string; intensity: string; preserve: boolean; goal: string };
export type Version = { id: string; block: string; time: string; conditions: Conditions; items: Candidate[]; report: string; changes: string[]; kind?: 'agent3'; caseStudy?: boolean; caseStudy2429?: boolean; liveModel?: string; reportFormat?: 'html' };
export const GROUPS = ['空间设计', '业态结构', '运营管理'];
export const score = (r?: Recipe) => {const raw=r?.potential_score||'0',value=Number.parseFloat(raw)||0;return raw.includes('%')?value:value*100;};
export function candidates(row?: Recipe): Candidate[] {
  if (!row) return [];
  if (!row.L3_recommendations.includes('【') && row.L3_recommendations.includes('（')) return row.L3_recommendations.split('、').flatMap(text=>{const m=text.trim().match(/^(.*?)（([\d.]+)）$/);return m?[{name:m[1],group:'业态结构',weight:m[2]}]:[];});
  return row.L3_recommendations.split('\n').flatMap(line => {
    const weightedIndicator = line.match(/^【[^】]+】(.+?)｜权重([\d.]+)/);
    if (weightedIndicator) return [{ group: '业态结构', name: weightedIndicator[1].trim(), weight: weightedIndicator[2] }];
    const group = line.match(/【([^】]+)】/)?.[1] || '空间设计';
    return line.replace(/【[^】]+】/g, '').split(/[；;]/).map(part => {
      const match = part.trim().match(/权重([\d.]+)\s*(.+)/);
      return match ? { group, weight: match[1], name: match[2].trim() } : null;
    }).filter(Boolean) as Candidate[];
  });
}
export function selectStrategies(row: Recipe | undefined, c: Conditions) {
  let list = candidates(row).filter(x => c.focus === '综合策略' || x.group === c.focus);
  if (c.preserve) list = list.filter(x => !/立体商业|商务办公|产研基地|高品质居住/.test(x.name));
  if (c.intensity === '优先低干预') list = list.filter(x => !/立体商业|天际线|室内公共文化|产研基地/.test(x.name));
  // 配方顺序和权重保留为来源信息；此处只做明确的演示筛选，不作效果预测或权重优先级排序。
  const result: Candidate[] = [];
  GROUPS.forEach(group => result.push(...list.filter(x => x.group === group).slice(0, c.focus === '综合策略' ? 3 : 6)));
  return result;
}
export function reason(item: Candidate, row: Recipe, c: Conditions) {
  const scope = item.group === '空间设计' ? 'L2 城市形态与交通区位条件' : item.group === '业态结构' ? 'L1 圈层供需与 L2 功能容量条件' : 'L1 周边支撑条件及实施安排';
  return `该措施来自“${row.types}”的 L3 ${item.group}配方，需对照${scope}核实适用性。当前${c.preserve ? '保留现状开发容量，' : ''}${c.intensity === '优先低干预' ? '按低干预偏好保留，' : ''}仅作为候选措施；条件与措施的关联属于演示假设，尚未完成专业校验。`;
}
function conditionExcerpt(item: Candidate, row: Recipe) {
  const raw = item.group === '空间设计' ? row.L2_is_matched || row.L2_recommendations
    : item.group === '业态结构' ? row.L1_is_matched || row.L1_recommendations
    : row.L1_is_matched || row.L1_recommendations;
  const first = raw.split('\n').find(line => line.trim())?.trim() || '原始记录未提供对应条件';
  return first.length > 64 ? `${first.slice(0, 64)}…` : first;
}

// 旧的本地报告在打开时也经过此函数，因此不需要用户重新运行任务。
export function enrichGenericReport(markdown: string, row: Recipe | undefined, c: Conditions, items: Candidate[]) {
  if (!row || markdown.includes('**推演依据｜')) return markdown;
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inRecommendations = false;
  const result = lines.flatMap(line => {
    if (line.startsWith('## ')) inRecommendations = line.startsWith('## 05 ');
    if (line.startsWith('证据路径：街坊 → 目标类型 →')) {
      return ['每条候选策略的依据、推演过程和参考数据已列在第 05 章对应建议下方；问题与措施之间的关系仍需专业核验。'];
    }
    if (!inRecommendations) return [line];
    const item = items.find(candidate => line.startsWith(`- **${candidate.name}**`));
    if (!item) return [line];
    const layer = item.group === '空间设计' ? 'L2 地块条件' : item.group === '业态结构' ? 'L1 圈层条件' : 'L1 周边条件';
    const rawField = item.group === '空间设计' ? 'L2_is_matched / L2_recommendations' : 'L1_is_matched / L1_recommendations';
    const excerpt = conditionExcerpt(item, row);
    const constraint = `${c.focus}、${c.intensity}${c.preserve ? '、保留现状开发容量' : ''}`;
    const boundary = item.group === '空间设计'
      ? '空间条件与该措施的因果关系尚未验证，具体位置和实施条件需现场核验。'
      : item.group === '业态结构'
        ? '配方权重不是需求规模，业态导入须核对客群、市场与规划条件。'
        : '运营候选需核对运营主体、客流和成本，不能据权重预测效果。';
    return [line, '', `**推演依据｜${item.name}**`, '',
      `证据链：${layer}：${excerpt} → ${row.types} L3 ${item.group}配方：${item.name}（权重 ${item.weight}） → 任务约束：${constraint} → 候选措施：${item.name}`,
      '', '推演过程：',
      `1. 读取 Block ${row.Block_ID} 的${layer}原始记录：${excerpt}。该记录提供研判背景，尚不能单独证明该措施有效。`,
      `2. 在同一条“${row.types}”配方的 L3 ${item.group}中找到“${item.name}”，原始权重为 ${item.weight}。`,
      `3. 按本次“${constraint}”筛选后保留该候选；下一步需核实它与地块问题是否对应及能否实施。`,
      '', `参考知识库与数据：本地活力配方库：全域街坊_权重推荐_1003_V2.csv（Block_ID=${row.Block_ID}，types=${row.types}，${rawField}）；同条记录的 L3_recommendations（${item.group} · ${item.name} · 权重 ${item.weight}）；本次任务输入：${constraint}`,
      '', `依据边界：${boundary}外部政策与案例知识库尚未接入。`, ''];
  });
  return result.join('\n');
}
export function difference(previous: Version | undefined, items: Candidate[], c: Conditions) {
  if (!previous) return ['建立首个策略版本，保存地块、研究目标与筛选条件。'];
  const old = previous.items.map(x => x.name), current = items.map(x => x.name);
  const out = [];
  if (previous.conditions.target !== c.target) out.push(`目标活力：${previous.conditions.target} → ${c.target}`);
  if (previous.conditions.focus !== c.focus) out.push(`策略重点：${previous.conditions.focus} → ${c.focus}`);
  if (previous.conditions.intensity !== c.intensity) out.push(`实施偏好：${previous.conditions.intensity} → ${c.intensity}`);
  if (previous.conditions.preserve !== c.preserve) out.push(`开发容量约束：${c.preserve ? '保留现状' : '不设置限制'}`);
  if (previous.conditions.goal !== c.goal) out.push('研究目标说明已修改；当前本地演示记录该说明，不进行语义重推演。');
  const added = current.filter(x => !old.includes(x)), removed = old.filter(x => !current.includes(x));
  if (added.length) out.push(`新增候选：${added.join('、')}`);
  if (removed.length) out.push(`移出当前推荐：${removed.join('、')}`);
  return out.length ? out : ['当前条件与上一版本一致，候选策略保持不变。'];
}
export function makeReport(rows: Recipe[], row: Recipe, c: Conditions, items: Candidate[], changes: string[]) {
  const template = `# 城市活力策略配方研判报告\n\n街坊编号：${row.Block_ID} ｜ 目标活力：${c.target}\n\n> 本地交互演示。评分来自原始 CSV；策略采用演示筛选规则。尚未接入大模型、政策案例 RAG 与经校验的专业知识图谱。\n\n## 01 项目与空间对象\n\n研究对象为现有 GIS 街坊单元 Block ${row.Block_ID}，不等同于法定宗地。研究目标：${c.goal || '比较活力潜力，形成可追溯的更新策略。'}\n\n实施偏好：${c.intensity}；重点方向：${c.focus}；开发容量：${c.preserve ? '保持现状' : '未设置限制'}。\n\n## 02 活力潜力研判\n\n${rows.map(x => `- ${x.types}：${x.potential_score}，${x.potential_class}`).join('\n')}\n\n各类型得分按原始评价口径展示，排序仅用于类型对照。改变策略条件不会重新计算上述得分，需补充评价算法后才能开展情景评分。\n\n## 03 L1 多尺度圈层诊断\n\n### 已匹配条件\n${row.L1_is_matched || '原始记录未提供。'}\n\n### 配方建议与现状\n${row.L1_recommendations || '原始记录未提供。'}\n\n## 04 L2 地块条件诊断\n\n### 已匹配条件\n${row.L2_is_matched || '原始记录未提供。'}\n\n### 现状与评价条件\n${row.L2_recommendations || '原始记录未提供。'}\n\n评价阈值用于说明配方规则，不是正式规划控制要求。区位距离和街坊面积等因素不能直接视为单地块可改变的工程目标。\n\n## 05 L3 策略配方匹配\n\n${items.length ? GROUPS.map(group => `### ${group}\n${items.filter(x => x.group === group).map(x => `- **${x.name}**（原配方权重 ${x.weight}）：${reason(x, row, c)}`).join('\n') || '当前条件下未选入措施。'}`).join('\n\n') : '当前条件下无匹配措施，请调整重点或实施约束。'}\n\n## 06 策略论证与参考依据\n\n数据来源：全域街坊_权重推荐_1003_V2.csv，Block_ID=${row.Block_ID}，types=${row.types}；空间边界来源：深圳街坊_评分带活力_ToJSON.geojson。\n\n证据路径：街坊 → 目标类型 → L1/L2 原始条件 → L3 候选策略 → 用户筛选约束。类型与策略关系直接来源于 CSV；问题与措施之间的关系为待核实的演示假设，不代表因果关系。深圳政策、案例与专业文献尚未接入，不据此作合规或效果结论。\n\n## 07 方案调整与综合建议\n\n${changes.map(x => `- ${x}`).join('\n')}\n\n建议补充现状建筑、实际路网、人口与需求、政策约束和场地调研后，再校验措施适用性。配方权重不是实施优先级，也不代表预期活力提升幅度。`;
  return enrichGenericReport(template, row, c, items);
}
export function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: name.endsWith('.html') ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
