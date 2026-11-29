import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowLeft, ArrowUpRight, Check, ChevronRight, Copy, Download, FileText, MapPin, Network, ShieldCheck, Sparkles, Target, X } from 'lucide-react';
import SpatialMap from './SpatialMap';
import { withPotentialClasses } from './spatialData';
import { candidates, COLORS, download, Recipe, score, TYPES } from './model';
import { conditionLines, defaultUpdateType, highPotentialRows, PotentialReport, POTENTIAL_CHAPTERS, POTENTIAL_STEPS, reportMarkdown, summaryText } from './potentialModel';
import { liveReportsEnabled } from './reportApi';
import './assessment.css';

type Props = {
  geo: any; recipes: Recipe[]; selection: string|null; resume: PotentialReport|null; saved: PotentialReport[];
  onSelect: (id:string)=>void; onSave: (report:PotentialReport)=>void;
  onNext: (report:PotentialReport,target:string)=>void; onGenerateStrategy:(block:string,target:string)=>void; onBusy: (busy:boolean)=>void; notify: (text:string)=>void;
};
function Radar({rows}:{rows:Recipe[]}) {
  const point=(index:number,value:number)=>{const a=(-90+index*90)*Math.PI/180;return `${120+Math.cos(a)*77*value},${120+Math.sin(a)*77*value}`;};
  return <svg className="potential-report-radar" viewBox="0 0 240 240" role="img" aria-label="报告中的四类潜力雷达图">{[.25,.5,.75,1].map(r=><polygon key={r} points={TYPES.map((_,i)=>point(i,r)).join(' ')} fill="none" stroke="#e1e7f3"/>)}{TYPES.map((_,i)=>{const [x,y]=point(i,1).split(',');return <line key={i} x1="120" y1="120" x2={x} y2={y} stroke="#e1e7f3"/>;})}<polygon points={TYPES.map((t,i)=>point(i,score(rows.find(r=>r.types===t))/100)).join(' ')} fill="#6979db20" stroke="#6779da" strokeWidth="2"/>{TYPES.map((t,i)=>{const [x,y]=point(i,score(rows.find(r=>r.types===t))/100).split(',');return <circle key={t} cx={x} cy={y} r="3" fill="#6578d9"/>;})}<text x="120" y="24" textAnchor="middle">产城融合</text><text x="215" y="124" textAnchor="middle">公共休闲</text><text x="120" y="225" textAnchor="middle">市井烟火</text><text x="24" y="124" textAnchor="middle">消费体验</text></svg>;
}
function SourceDialog({row,onClose}:{row:Recipe;onClose:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current!;d.showModal();return()=>d.close();},[]);
  return <dialog className="modal wide" ref={ref} aria-label="研判原始依据" onCancel={e=>{e.preventDefault();onClose();}}><header><div><span className="eyebrow">全域_评分及推荐总表_1126.csv</span><h3>Block {row.Block_ID} · {row.types}原始依据</h3></div><button className="icon-button" aria-label="关闭依据" onClick={onClose}><X size={20}/></button></header><div className="modal-body">{[['L1 圈层已匹配条件',row.L1_is_matched],['L1 现状与建议',row.L1_recommendations],['L2 地块已匹配条件',row.L2_is_matched],['L2 现状与条件差异',row.L2_recommendations],['L3 关联候选配方',row.L3_recommendations]].map(([name,text])=><section className="potential-source-section" key={name}><h3>{name}</h3><div className="raw-content">{text||'记录未提供。'}</div></section>)}</div></dialog>;
}

export default function PotentialAgent({geo,recipes,selection,resume,saved,onSelect,onSave,onNext,onGenerateStrategy,onBusy,notify}:Props) {
  const [phase,setPhase]=useState<'setup'|'running'|'report'>('setup');
  const [project,setProject]=useState(''),[goal,setGoal]=useState('比较四类活力潜力，分析各方向的支撑条件与限制，为下一步更新策略提供依据。');
  const [chosenTypes,setChosenTypes]=useState<string[]>([...TYPES]),[mapFilter,setMapFilter]=useState('');
  const [step,setStep]=useState(0),[result,setResult]=useState<PotentialReport|null>(null),[nextTarget,setNextTarget]=useState(''),[source,setSource]=useState<Recipe|null>(null),[error,setError]=useState('');
  const timer=useRef<ReturnType<typeof setInterval>|null>(null), taskSerial=useRef(0);
  const saveRef=useRef(onSave),busyRef=useRef(onBusy);saveRef.current=onSave;busyRef.current=onBusy;
  const selected=selection||'';
  const example = selected === '2429' ? 'block2429-report.html' : selected === '5' ? 'block5-strategy-case.md' : null;
  const rows=useMemo(()=>recipes.filter(r=>r.Block_ID===selected),[recipes,selected]);
  const mapData=useMemo(()=>withPotentialClasses(geo,recipes),[geo,recipes]);
  useEffect(()=>()=>{taskSerial.current++;if(timer.current)clearInterval(timer.current);busyRef.current(false);},[]);
  useEffect(()=>{if(resume){setResult(resume);setProject(resume.project);setGoal(resume.goal);setChosenTypes(TYPES.filter(t=>resume.rows.some(r=>r.types===t)));setNextTarget(defaultUpdateType(resume.rows));setPhase('report');}},[resume]);
  useEffect(()=>{if(phase==='setup'&&selected)setProject(`Block ${selected} 活力潜力研判`);},[selected,phase]);
  const stop=()=>{taskSerial.current++;if(timer.current)clearInterval(timer.current);timer.current=null;setPhase('setup');busyRef.current(false);setStep(0);};
  const select=(id:string)=>{setError('');onSelect(id);setChosenTypes([...TYPES]);setProject(`Block ${id} 活力潜力研判`);};
  const start=()=>{
    if(!selected){setError('请先在地图上选择街坊。');return;}
    setChosenTypes([...TYPES]);
    const selectedRows=TYPES.map(t=>rows.find(r=>r.types===t));
    if(selectedRows.some(r=>!r)){setError('所选类型的配方记录不完整，暂时无法生成研判。');return;}
    if(!goal.trim()){setError('请填写这次想研究的问题。');return;}
    setError('');setStep(0);setPhase('running');busyRef.current(true);
    const version=Math.max(0,...saved.filter(r=>r.block===selected).map(r=>r.version))+1;
    const snapshot:PotentialReport={id:crypto.randomUUID(),block:selected,project:project.trim()||`Block ${selected} 活力潜力研判`,goal:goal.trim(),time:new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),version,rows:selectedRows.map(r=>({...r!}))};
    const token=++taskSerial.current;let index=0;
    timer.current=setInterval(()=>{
      if(taskSerial.current!==token)return;
      index++;setStep(index);
      if(index>=POTENTIAL_STEPS.length){clearInterval(timer.current!);timer.current=null;busyRef.current(false);setResult(snapshot);setNextTarget(defaultUpdateType(snapshot.rows));setPhase('report');saveRef.current(snapshot);window.scrollTo({top:0,behavior:'smooth'});}
    },900);
  };
  const modify=()=>{stop();setResult(null);setSource(null);setChosenTypes([...TYPES]);setGoal('比较四类活力潜力，分析各方向的支撑条件与限制，为下一步更新策略提供依据。');window.scrollTo({top:0,behavior:'smooth'});};
  const newTask=()=>{modify();setProject('');setGoal('比较四类活力潜力，分析各方向的支撑条件与限制，为下一步更新策略提供依据。');setChosenTypes([...TYPES]);setMapFilter('');onSelect('');};
  const copy=async()=>{if(!result)return;try{await navigator.clipboard.writeText(reportMarkdown(result));notify('潜力研判报告正文已复制。');}catch{notify('复制失败，请使用导出功能保存报告。');}};
  const openSaved=(r:PotentialReport)=>{onSelect(r.block);setResult(r);setProject(r.project);setGoal(r.goal);setChosenTypes(TYPES.filter(t=>r.rows.some(row=>row.types===t)));setNextTarget(defaultUpdateType(r.rows));setPhase('report');window.scrollTo({top:0,behavior:'smooth'});};

  if(phase==='running')return <div className="potential-generation" aria-live="polite">
    <span className="generation-icon"><FileText size={28}/></span><div className="eyebrow">潜力类型研判</div><h1>正在生成潜力研判报告</h1><p className="generation-project">{project.trim()||`Block ${selected} 活力潜力研判`}</p><p className="generation-selected-types">本次研判：{chosenTypes.join('、')}</p>
    <div className="generation-progress"><span style={{width:`${Math.round(step/POTENTIAL_STEPS.length*100)}%`}}/></div><div className="generation-current"><span>{POTENTIAL_STEPS[Math.min(step,POTENTIAL_STEPS.length-1)].title}</span><b>{Math.round(step/POTENTIAL_STEPS.length*100)}%</b></div>
    <ol className="generation-steps">{POTENTIAL_STEPS.map((item,i)=><li key={item.title} className={`${i<step?'complete':''} ${i===step?'current':''}`}><span>{i<step?<Check size={15}/>:String(i+1).padStart(2,'0')}</span><div><b>{item.title}</b><p>{i===0&&i<step?`已确认 Block ${selected}、研究目标与 ${chosenTypes.length} 类研判范围。`:i===1&&i<step?`${chosenTypes.length} 类活力评价记录与空间对象已关联。`:item.detail}</p></div></li>)}</ol>
    <p className="generation-note">本地研判流程模拟 · 依据已有评价与配方组织报告，未调用在线模型。</p><button className="button secondary" onClick={stop}><ArrowLeft size={14}/>返回修改任务</button>
  </div>;

  if(phase==='report'&&result){
    const reportRows=TYPES.flatMap(t=>result.rows.filter(r=>r.types===t));
    const ranked=[...reportRows].sort((a,b)=>score(b)-score(a)), top=ranked[0], eligible=highPotentialRows(reportRows);
    const canUpdate=eligible.some(r=>r.types===nextTarget);
    const scope=reportRows.length===4?'四类活力':`所选 ${reportRows.length} 类活力`;
    return <div className="potential-report-view">
      <div className="potential-report-toolbar"><div><span>潜力类型研判</span><small>V{result.version} · 研判报告</small></div><div><button className="text-button" onClick={modify}>修改任务</button><button className="text-button" onClick={newTask}>新建任务</button><button className="text-button" onClick={copy}><Copy size={14}/>复制正文</button><button className="button primary" onClick={()=>download(`Block-${result.block}-潜力研判-V${result.version}.md`,reportMarkdown(result))}><Download size={14}/>导出报告</button></div></div>
      <article className="potential-report-paper">
        <header className="potential-report-cover"><div className="eyebrow">潜力类型研判 <span>·</span> AGENT 01</div><h1>地块活力潜力研判报告</h1><h2>{result.project}</h2><p>深圳 · Block {result.block} · V{result.version} · 生成于 {result.time}</p><div className="report-origin"><ShieldCheck size={15}/>以{scope}评价、L1 / L2 配方条件与关联策略为依据，形成可追溯的类型研判。</div></header>
        <div className="potential-report-layout"><div className="potential-report-body">
          <section id="potential-chapter-0"><h2>01 项目概况与研究任务</h2><blockquote>本次任务：{result.goal}</blockquote><p>本次以深圳街坊 <b>Block {result.block}</b> 为研究对象，按照用户勾选的范围，对<b>{reportRows.map(r=>r.types).join('、')}</b>进行潜力研判，并梳理其支撑条件、配方差异和后续研究方向。</p><div className="task-facts"><span><small>研究对象</small><b>Block {result.block}</b></span><span><small>研判范围</small><b>{reportRows.length} 类 · {reportRows.map(r=>r.types).join(' / ')}</b></span><span><small>评价层级</small><b>L1 · L2 · L3</b></span></div></section>
          <section id="potential-chapter-1"><h2>02 {scope}潜力画像</h2><div className={`potential-score-overview ${reportRows.length<4?'partial-types':''}`}>{reportRows.length===4&&<Radar rows={reportRows}/>}<div className="report-score-bars">{reportRows.map(r=>{const i=TYPES.indexOf(r.types);return <div key={r.types}><div><span><i style={{background:COLORS[i]}}/>{r.types}</span><b>{r.potential_score}</b></div><div className="score-bar"><span style={{width:`${score(r)}%`,background:COLORS[i]}}/></div><small>{r.potential_class}{reportRows.length>1?` · 所选类型中第 ${ranked.findIndex(x=>x.types===r.types)+1} 位`:' · 单类型研判'}</small></div>;})}</div></div><p className="report-caption">只展示本次勾选的类型。得分为已有评价结果，评分照录1126原值，图形按0—1比例显示；排序只在所选类型内对照。</p></section>
          <section id="potential-chapter-2"><h2>03 逐类研判与理由依据</h2><p>逐项展示所选类型的潜力分值、潜力状态和判断依据，展开可查看原始配方内容。</p>{reportRows.map((r,position)=>{const t=r.types,i=TYPES.indexOf(t);return <div className="type-assessment" id={`potential-type-${i}`} key={t}>
            <header><div><i style={{background:COLORS[i]}}/><h3>03.{position+1} {t}</h3><span className="tiny-tag">{r.potential_class}</span></div><strong style={{color:COLORS[i]}}>{r.potential_score}<small>潜力得分</small></strong></header>
            <div className="type-judgment"><b>研判说明</b><p>{summaryText(r,reportRows)}</p></div>
            <div className="type-evidence"><div><span className="raw-tag">依据 01</span><b>圈层支撑条件</b><p>{conditionLines(r.L1_is_matched).join('；')||'原始记录未提供已匹配圈层条件，需要补充核实。'}</p></div><div><span className="raw-tag">依据 02</span><b>地块已匹配条件</b><p>{r.L2_is_matched||'原始记录未提供已匹配地块条件。'}</p></div><details><summary><span className="raw-tag">依据 03</span><b>现状差异与待关注条件</b><ChevronRight size={15}/></summary><h4>L1 圈层现状</h4><p className="preserve-lines">{r.L1_recommendations||'原始记录未提供。'}</p><h4>L2 地块条件差异</h4><p className="preserve-lines">{r.L2_recommendations||'原始记录未提供。'}</p></details><div className="type-linked"><Network size={16}/><div><b>关联的策略方向</b><p>{candidates(r).slice(0,4).map(c=>c.name).join('、')||'待补充'}。{r.potential_class==='高潜力'?'可进入更新策略任务核验与筛选。':'仅作为潜力研判依据，当前等级不支持生成更新报告。'}</p></div></div></div>
            <button className="assessment-source" onClick={()=>setSource(r)}><FileText size={14}/>全域_评分及推荐总表_1126.csv · Block {result.block} · {t}<ArrowUpRight size={13}/></button>
          </div>;})}</section>
          <section id="potential-chapter-3"><h2>04 综合判断与研究方向</h2><p>{reportRows.length===1?'本次所选类型为':'本次所选类型中，得分相对最高的是'}<b>{top.types}</b>，得分为 <b>{top.potential_score}</b>，等级为{top.potential_class}。{eligible.length?`其中 ${eligible.map(r=>r.types).join('、')}为高潜力，可以继续生成更新策略报告。`:'本次所选类型中没有高潜力类型，可保留研判报告，但不开放更新报告生成。'}</p><div className="report-insight"><Target size={19}/><div><b>{eligible.length?'高潜力方向可进入更新策略研究':'先保留潜力研判，补充条件核查'}</b><p>{eligible.length?'只针对本次报告中的高潜力类型，进一步分析可干预条件，筛选空间、业态与运营措施。':'低潜力和中等潜力均不支持生成更新报告；可修改任务范围或研究其他街坊。'}</p></div></div></section>
          <section id="potential-chapter-4" className="next-strategy-section"><h2>05 下一步更新任务</h2><p>仅本次报告中判定为高潜力的类型可以生成更新策略报告。当前街坊、研究问题与前序研判将随任务传递。</p><div className="next-type-options">{reportRows.map(r=>{const i=TYPES.indexOf(r.types),high=r.potential_class==='高潜力';return <button key={r.types} disabled={!high} title={high?'选择此高潜力类型生成更新报告':'仅高潜力类型支持生成更新报告'} className={nextTarget===r.types&&high?'selected':''} onClick={()=>{if(high)setNextTarget(r.types);}}><i style={{background:COLORS[i]}}/><span>{r.types}<small>{r.potential_class}{!high?' · 不支持更新生成':''}</small></span>{nextTarget===r.types&&high&&<Check size={14}/>}</button>;})}</div>
            {!eligible.length&&<div className="update-eligibility-note" role="status"><ShieldCheck size={16}/><span>本次所选类型均未达到高潜力，暂不能生成更新报告。可返回修改研判类型或更换街坊。</span></div>}
            <button className="button primary" disabled={!canUpdate} onClick={()=>{if(canUpdate)onNext(result,nextTarget);}}><Sparkles size={16}/>{canUpdate?`以${nextTarget}为目标生成更新报告`:'暂无高潜力类型，不能生成更新报告'}{canUpdate&&<ChevronRight size={15}/>}</button>
          </section>
          <section id="potential-chapter-5" className="potential-report-sources"><h2>06 数据来源与适用边界</h2><p>评价、地图筛选与配方均采用全域_评分及推荐总表_1126.csv，按街坊ID与类定位记录。空间边界来源：深圳街坊_评分带活力_ToJSON.geojson，研究单元为街坊，不等同于法定宗地。</p><p>当前为本地 Agent 研判流程模拟，得分与等级来自已有评价；研究问题用于组织任务，不改变评分。地图展示预计算结果，报告仅覆盖所选类型；未选择的类型不参与排序。配方阈值不是正式规划控制要求，政策案例知识库尚未接入。</p></section>
        </div><nav className="potential-report-toc" aria-label="潜力报告目录"><b>目录</b>{POTENTIAL_CHAPTERS.map((title,i)=><a key={title} href={`#potential-chapter-${i}`}><span>{String(i+1).padStart(2,'0')}</span>{title}</a>)}<div className="toc-type-links">{reportRows.map(r=><a href={`#potential-type-${TYPES.indexOf(r.types)}`} key={r.types}>{r.types} · 得分与依据</a>)}</div><button className="button secondary full" onClick={()=>document.getElementById('potential-chapter-4')?.scrollIntoView({behavior:'smooth'})}>{eligible.length?'进入更新任务':'查看更新资格'}<ChevronRight size={14}/></button></nav></div>
      </article>{source&&<SourceDialog row={source} onClose={()=>setSource(null)}/>}</div>;
  }

  return <div className="workspace potential-task-workspace">
    <div className="page-heading"><div><div className="heading-title"><span className="app-icon purple"><Target size={24}/></span><span className="agent-number">AGENT 01</span><h1>研判与配方报告</h1></div><p>在地图选择街坊，查看四类活力潜力，并直接生成所选类型的策略。</p></div></div>
    <div className="potential-task-layout assessment-layout">
      <section className="card spatial-card assessment-spatial-card">
        <SpatialMap data={mapData} selected={selected} onSelect={select} target="" selectionOnly assessmentMode highPotentialType={mapFilter} onFilterChange={setMapFilter}/>
        <div className="map-info"><span>点击地图中的街坊查看四类活力潜力</span><span>{selected?`当前选中 · Block ${selected}`:'请先选择街坊'}</span></div>
      </section>
      <section className="card potential-task-form assessment-summary-card">
        <div className="assessment-summary-heading"><span className="assessment-summary-icon"><Activity size={18}/></span><div><b>地块活力现状潜力研判</b>{selected&&<small>深圳 · Block {selected}</small>}</div></div>
        {selected ? <div className="assessment-type-list">{TYPES.map(type=>{
          const row=rows.find(r=>r.types===type);
          const high=row?.potential_class==='高潜力';
          return <div className="assessment-type-row" key={type}>
            <span className="assessment-type-name">{type}型</span>
            <span className={`assessment-grade ${high?'high':['中潜力','中等潜力'].includes(row?.potential_class||'')?'medium':'low'}`}>{row?.potential_class||'暂无评价'}</span>
            <span className="assessment-score">{row?`${score(row).toFixed(2)}%`:'—'}</span>
            <button className="assessment-generate" aria-label={`生成${type}策略`} disabled={!row} onClick={()=>onGenerateStrategy(selected,type)}>
              <Sparkles size={13}/>生成策略
            </button>
          </div>;
        })}</div> : <div className="assessment-empty"><MapPin size={30}/><b>请先选择街坊</b><p>点击左侧地图中的街坊，查看各类型潜力。</p></div>}
        {liveReportsEnabled && example && <a className="text-button assessment-example" href={`${import.meta.env.BASE_URL}data/${example}`} target="_blank" rel="noopener noreferrer">查看街坊 {selected} 已有样例 <ArrowUpRight size={14}/></a>}
        {error&&<div className="potential-input-error" role="alert">{error}</div>}
      </section>
    </div>    <div className="potential-flow-hint">{['选择街坊与类型','读取配方依据','生成策略报告','查看与导出报告'].map((text,i)=><span key={text}><em>{String(i+1).padStart(2,'0')}</em>{text}{i<3&&<ChevronRight size={13}/>}</span>)}</div>
    {saved.length>0&&<section className="card potential-recent"><div className="panel-heading"><div><FileText size={17}/><b>已生成的潜力报告</b></div><small>本地保存</small></div>{[...saved].reverse().slice(0,3).map(r=><button key={r.id} onClick={()=>openSaved(r)}><div><b>{r.project}</b><small>Block {r.block} · {r.rows.map(row=>row.types).join(' / ')} · V{r.version} · {r.time}</small></div><span>查看报告<ChevronRight size={14}/></span></button>)}</section>}
  </div>;
}

export function PotentialHistory({reports,onOpen}:{reports:PotentialReport[];onOpen:(report:PotentialReport)=>void}) {
  if(!reports.length)return null;
  return <section className="card potential-history"><div className="panel-heading"><div><Target size={17}/><b>潜力类型研判报告</b></div><span className="tiny-tag">{reports.length} 份</span></div>{[...reports].reverse().map(r=><div key={r.id}><div><b>{r.project}</b><small>Block {r.block} · {r.rows.map(row=>row.types).join(' / ')} · V{r.version} · {r.time}</small></div><button className="text-button" onClick={()=>onOpen(r)}>查看研判报告</button><button className="icon-button" aria-label={`导出 ${r.project}`} onClick={()=>download(`Block-${r.block}-潜力研判.md`,reportMarkdown(r))}><Download size={15}/></button></div>)}</section>;
}
