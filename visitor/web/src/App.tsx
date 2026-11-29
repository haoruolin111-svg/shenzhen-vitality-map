import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowUpRight, BookOpen, Bot, Check, ChevronRight, Database, Download, FileText, History, Layers, MapPin, Menu, Network, Search, Settings2, ShieldCheck, Target, X } from 'lucide-react';
import Markdown from 'react-markdown';
import PotentialAgent, { PotentialHistory } from './PotentialAgent';
import StrategyAgent from './StrategyAgent';
import { enrichCaseReport } from './caseEvidence';
import { PotentialReport, POTENTIAL_STORAGE, readPotentialReports } from './potentialModel';
import { Candidate, candidates, COLORS, Conditions, difference, download, enrichGenericReport, GROUPS, makeReport, reason, Recipe, score, selectStrategies, TYPES, Version } from './model';
import { normalizeGeoCoordinates } from './spatialData';
import { liveReportsEnabled, loadRecipeEvidence } from './reportApi';
import VisitorSettings from './VisitorSettings';
import { visitorMode } from './visitorModel';

type Page = 'potential'|'resources'|'history';
const APPS = [
  { page:'potential' as const, name:'研判与配方报告', tag:'研判', icon:Target, color:'purple', desc:'查看活力潜力，直接生成策略配方报告', question:'适合什么活力？', result:'潜力画像、类型比较、策略配方报告' },
  { page:'graph' as const, name:'知识图谱查询', tag:'知识', icon:Network, color:'blue', desc:'浏览案例图谱和权重图谱', question:'关联什么知识？', result:'案例关系、命中节点与配方权重' }
];
const PAGE_NAMES: Record<Page,string> = { potential:'研判与配方报告',resources:'资源中心',history:'成果与历史' };
const CHAPTERS = ['项目与空间对象','活力潜力研判','L1 多尺度圈层诊断','L2 地块条件诊断','L3 策略配方匹配','策略论证与参考依据','方案调整与综合建议'];
const PROCESS = ['读取地块评价数据','核对 L1 / L2 配方条件','关联 L3 候选策略','应用目标与筛选约束','记录证据与版本差异','组织策略报告'];
const INITIAL: Conditions = { target:'消费体验', focus:'综合策略', intensity:'优先低干预', preserve:true, goal:'在保留现状开发容量的前提下，改善公共空间与日常活力，比较适合的更新策略。' };
type Rating = [string, string, string, string];

async function loadRecipes(base: string, signal: AbortSignal): Promise<Recipe[]> {
  const filename = liveReportsEnabled ? 'recipe-index.json?v=1126' : 'recipes.json';
  const response = await fetch(`${base}data/${filename}`, { signal });
  if (!response.ok) throw new Error('配方数据读取失败');
  if (!liveReportsEnabled) return response.json();
  const ratings: Rating[] = await response.json();
  return ratings.map(([Block_ID, types, potential_class, potential_score])=>({
    Block_ID, types, potential_class, potential_score,
    L1_is_matched: '', L1_recommendations: '', L2_is_matched: '', L2_recommendations: '', L3_is_matched: '', L3_recommendations: '',
  }));
}

function Modal({ title, children, onClose, wide=false }: {title:string;children:React.ReactNode;onClose:()=>void;wide?:boolean}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(()=>{const d=ref.current!;d.showModal();return()=>d.close();},[]);
  return <dialog ref={ref} className={`modal ${wide?'wide':''}`} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===e.currentTarget)onClose();}}><header><div><span className="eyebrow">URBAN VITALITY AI</span><h3>{title}</h3></div><button className="icon-button" aria-label="关闭窗口" onClick={onClose}><X size={20}/></button></header><div className="modal-body">{children}</div></dialog>;
}
function Radar({ rows }: {rows:Recipe[]}) {
  const center=105, radius=72;
  const point=(index:number,value:number)=>{const a=(-90+index*90)*Math.PI/180;return `${center+Math.cos(a)*radius*value},${center+Math.sin(a)*radius*value}`;};
  return <svg className="radar" viewBox="0 0 210 210" aria-label="四类活力潜力雷达图" role="img">{[.25,.5,.75,1].map(r=><polygon key={r} points={TYPES.map((_,i)=>point(i,r)).join(' ')} fill="none" stroke="#dfe5f2"/>)}{TYPES.map((_,i)=><line key={i} x1={center} y1={center} x2={point(i,1).split(',')[0]} y2={point(i,1).split(',')[1]} stroke="#e4e9f4"/>)}<polygon points={TYPES.map((t,i)=>point(i,score(rows.find(r=>r.types===t))/100)).join(' ')} fill="#6676dc25" stroke="#6373de" strokeWidth="2"/>{TYPES.map((t,i)=>{const [x,y]=point(i,score(rows.find(r=>r.types===t))/100).split(',');return <circle key={t} cx={x} cy={y} r="3" fill="#6373de"/>;})}<text x="105" y="18" textAnchor="middle">产城融合</text><text x="198" y="104" textAnchor="middle">公共休闲</text><text x="105" y="202" textAnchor="middle">市井烟火</text><text x="13" y="104" textAnchor="middle">消费体验</text></svg>;
}
function RawSection({ title, content, tag }: {title:string;content:string;tag:string}) {
  return <details className="raw-section"><summary><span className="raw-tag">{tag}</span><b>{title}</b><ChevronRight size={15}/></summary><div className="raw-content">{content||'原始记录未提供该项内容。'}</div></details>;
}

export default function App() {
  const [page,setPage] = useState<Page>('potential'), [mobileMenu,setMobileMenu] = useState(false);
  const [recipes,setRecipes] = useState<Recipe[]>([]), [geo,setGeo] = useState<any>(null), [loadError,setLoadError] = useState('');
  const [block,setBlock] = useState('1'), [blockInput,setBlockInput] = useState(''), [target,setTarget] = useState('消费体验');
  const [strategyResume,setStrategyResume] = useState<Version|null>(null);
  const [strategyView,setStrategyView] = useState(false);
  const [quickStrategy,setQuickStrategy] = useState<{id:string;block:string;target:string}|null>(null);
  const [potentialSelection,setPotentialSelection] = useState<string|null>(null), [potentialResume,setPotentialResume] = useState<PotentialReport|null>(null), [potentialReports,setPotentialReports] = useState<PotentialReport[]>(readPotentialReports), [potentialBusy,setPotentialBusy] = useState(false), [potentialContext,setPotentialContext] = useState<PotentialReport|null>(null);
  const [conditions,setConditions] = useState<Conditions>(INITIAL), [versions,setVersions] = useState<Version[]>(()=>{try{const value=JSON.parse(localStorage.getItem('uv-versions')||'[]');return Array.isArray(value)?value.filter(v=>v&&typeof v.block==='string'&&Array.isArray(v.items)&&v.conditions&&typeof v.report==='string').slice(-20):[];}catch{return [];}});
  const [step,setStep] = useState(-1), [running,setRunning] = useState(false), [evidence,setEvidence] = useState(false), [report,setReport] = useState<Version|null>(null), [editing,setEditing] = useState(false), [compare,setCompare] = useState(false), [toast,setToast] = useState('');
  const [evidenceRecipe, setEvidenceRecipe] = useState<Recipe|null>(null);
  const [evidenceError, setEvidenceError] = useState('');
  const [resourceTab,setResourceTab] = useState('知识与数据'), [resourceQuery,setResourceQuery] = useState(''), [attachment,setAttachment] = useState(''), [selectedChapter,setSelectedChapter] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval>|null>(null), toastTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const notify = (text:string) => {setToast(text);if(toastTimer.current)clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToast(''),4500);};
  useEffect(()=>{
    const controller = new AbortController();
    const base=import.meta.env.BASE_URL;
    Promise.all([
      loadRecipes(base, controller.signal),
      fetch(`${base}data/blocks.geojson`, { signal: controller.signal }).then(response=>{
        if(!response.ok) throw new Error('空间边界读取失败');
        return response.json();
      }),
    ]).then(([rows,map])=>{
      if (!controller.signal.aborted) {setRecipes(rows);setGeo(normalizeGeoCoordinates(map));}
    }).catch(error=>{if (!controller.signal.aborted) setLoadError(error.message);});
    return ()=>controller.abort();
  },[]);
  useEffect(()=>{
    if (!liveReportsEnabled || !evidence) return;
    const controller = new AbortController();
    setEvidenceRecipe(null);
    setEvidenceError('');
    loadRecipeEvidence(block, target, controller.signal).then(recipe=>{
      if (!controller.signal.aborted) setEvidenceRecipe(recipe);
    }).catch(error=>{if (!controller.signal.aborted) setEvidenceError(error.message);});
    return ()=>controller.abort();
  },[evidence,block,target]);
  useEffect(()=>{try{localStorage.setItem('uv-versions',JSON.stringify(versions.slice(-20)));}catch{notify('浏览器存储不可用，请导出报告以保存成果。');}},[versions]);
  useEffect(()=>{const sync=(event:StorageEvent)=>{if(event.key!=='uv-versions'||!event.newValue)return;try{const next=JSON.parse(event.newValue);if(Array.isArray(next))setVersions(next.filter(v=>v&&typeof v.block==='string'&&Array.isArray(v.items)&&v.conditions&&typeof v.report==='string').slice(-20));}catch{/* 保留当前可用记录 */}};window.addEventListener('storage',sync);return()=>window.removeEventListener('storage',sync);},[]);
  useEffect(()=>()=>{if(timer.current)clearInterval(timer.current);if(toastTimer.current)clearTimeout(toastTimer.current);},[]);
  const rowIndex = useMemo(()=>{const map=new Map<string,Recipe[]>();recipes.forEach(r=>map.set(r.Block_ID,[...(map.get(r.Block_ID)||[]),r]));return map;},[recipes]);
  const rows = rowIndex.get(block)||[], row=rows.find(r=>r.types===target), strategyRow=rows.find(r=>r.types===conditions.target);
  const rawRow = liveReportsEnabled
    ? evidenceRecipe?.Block_ID === block && evidenceRecipe.types === target ? evidenceRecipe : null
    : row;
  const ranked = [...rows].sort((a,b)=>score(b)-score(a)), currentVersions=versions.filter(v=>v.block===block), latest=currentVersions.at(-1), previous=currentVersions.at(-2);
  const selectedItems = selectStrategies(strategyRow,conditions);
  const selectedFeature=geo?.features.find((f:any)=>String(f.properties.Block_ID)===block);
  const firstPoint=selectedFeature?.geometry.type==='Polygon'?selectedFeature.geometry.coordinates[0][0]:selectedFeature?.geometry.coordinates[0][0][0];
  const navigate = (p: Page | 'graph') => {
    if (p === 'graph') {
      if (import.meta.env.DEV && import.meta.env.VITE_LOCAL_GRAPH_URL) {
        window.location.assign(import.meta.env.VITE_LOCAL_GRAPH_URL);
        return;
      }
      window.location.assign(`${import.meta.env.BASE_URL}knowledge-graph/`);
      return;
    }
    setPotentialResume(null);
    setStrategyResume(null);
    setQuickStrategy(null);
    setStrategyView(false);
    setPage(p);
    setMobileMenu(false);
  };
  const savePotential=(report:PotentialReport)=>{setPotentialReports(previous=>{const next=[...previous.filter(r=>r.id!==report.id),report].slice(-12);try{localStorage.setItem(POTENTIAL_STORAGE,JSON.stringify(next));}catch{notify('报告已生成，但本地保存失败，请导出报告。');}return next;});};
  const nextStrategy=(report:PotentialReport,type:string)=>{if(!report.rows.some(r=>r.types===type&&r.potential_class==='高潜力')||!rowIndex.get(report.block)?.some(r=>r.types===type&&r.potential_class==='高潜力')){notify('仅本次研判中判定为高潜力的类型可以生成更新报告。');return;}setBlock(report.block);setPotentialSelection(report.block);setTarget(type);setConditions(c=>({...c,target:type,goal:report.goal}));setPotentialContext(report);setStrategyResume(null);setQuickStrategy({id:crypto.randomUUID(),block:report.block,target:type});setStrategyView(true);window.scrollTo({top:0,behavior:'smooth'});};
  const generateStrategy=(selectedBlock:string,type:string)=>{if(!rowIndex.get(selectedBlock)?.some(r=>r.types===type)){notify('当前街坊缺少该类型的配方数据。');return;}setBlock(selectedBlock);setTarget(type);setConditions(c=>({...c,target:type}));setPotentialContext(null);setStrategyResume(null);setQuickStrategy({id:crypto.randomUUID(),block:selectedBlock,target:type});setStrategyView(true);window.scrollTo({top:0,behavior:'smooth'});};
  const chooseBlock=(id:string)=>{if(running||potentialBusy){notify('当前推演尚未完成，请完成后再切换地块。');return;}setPotentialSelection(id||null);if(id)setBlock(id);setBlockInput('');};
  const searchBlock=()=>{const id=String(Number(blockInput.replace(/block\s*/i,'')));if(!rowIndex.has(id)){notify('未找到该街坊编号，请输入现有 Block_ID，例如 1、100、1000。');return;}chooseBlock(id);navigate('potential');};
  const setCondition=(key:keyof Conditions,value:string|boolean)=>setConditions(c=>({...c,[key]:value}));
  const generate=()=>{
    if(!strategyRow||running){if(!strategyRow)notify('地块配方数据尚未准备好。');return;}
    if(potentialContext?.block===block&&!potentialContext.rows.some(r=>r.types===conditions.target&&r.potential_class==='高潜力')){notify('前序研判中的低潜力、中等潜力及未选择类型不支持生成更新报告。');return;}
    setRunning(true);setStep(0);
    const snapshot={...conditions}, runBlock=block, runRows=[...rows], runRow=strategyRow, items=selectStrategies(strategyRow,snapshot), changes=difference(latest,items,snapshot);
    let current=0;
    timer.current=setInterval(()=>{current++;setStep(current);if(current>=PROCESS.length){clearInterval(timer.current!);timer.current=null;
      const version:Version={id:crypto.randomUUID(),block:runBlock,time:new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),conditions:snapshot,items,changes,report:makeReport(runRows,runRow,snapshot,items,changes)};
      setVersions(v=>[...v,version].slice(-20));setRunning(false);notify('策略版本已生成，可以查看报告、证据和版本差异。');
    }},220);
  };
  const openVersion=(v:Version)=>{if(running)return;setBlock(v.block);setConditions({...v.conditions});setTarget(v.conditions.target);if(v.kind==='agent3'){setQuickStrategy(null);setStrategyResume(v);setStrategyView(true);setPage('potential');setReport(null);window.scrollTo({top:0,behavior:'smooth'});return;}setReport(v);setEditing(false);};
  const saveEdit=()=>{if(!report)return;setVersions(v=>v.map(x=>x.id===report.id?report:x));setEditing(false);notify('当前版本的报告正文已保存。');};
  return <div className="app-shell">
    <aside className={`sidebar ${mobileMenu?'mobile-open':''}`}><a className="brand" href="#" onClick={e=>{e.preventDefault();navigate('potential');}}><div className="brand-logo"><Activity size={26}/></div><div><strong>Urban Vitality AI</strong><span>城市活力智能研判平台</span></div></a>
      <div className="nav-label">专业应用</div><nav>{APPS.map(a=><button key={a.page} className={`nav-item ${page===a.page?'active':''}`} onClick={()=>navigate(a.page)}><span className={`app-icon ${a.color}`}><a.icon size={18}/></span><span>{a.name}</span><small>{a.tag}</small></button>)}</nav>
      <div className="sidebar-task"><div className="nav-label">当前研究对象</div><button onClick={()=>navigate('potential')}><div className="task-icon"><MapPin size={18}/></div><div><b>深圳 · Block {block}</b><small>{rows.length?'四类潜力数据已载入':'正在载入地块数据'}</small></div><ChevronRight size={14}/></button></div>
      <div className="sidebar-bottom"><button className={`nav-item ${page==='resources'?'active':''}`} onClick={()=>navigate('resources')}><BookOpen size={18}/><span>资源中心</span></button><button className={`nav-item ${page==='history'?'active':''}`} onClick={()=>navigate('history')}><History size={18}/><span>成果与历史</span>{versions.length+potentialReports.length>0&&<em>{versions.length+potentialReports.length}</em>}</button><div className="user-box"><div className="avatar">研</div><div><b>城市活力研究工作台</b><small>本地交互演示</small></div><ShieldCheck size={16}/></div></div></aside>
    <div className="main-shell"><header className="topbar"><div className="breadcrumb"><button className="mobile-menu icon-button" aria-label="打开侧栏" onClick={()=>setMobileMenu(!mobileMenu)}><Menu size={20}/></button><span>城市活力与空间更新</span><i>/</i><b>{PAGE_NAMES[page]}</b></div><div className="header-right">{visitorMode&&<VisitorSettings/>}<form className="block-search" onSubmit={e=>{e.preventDefault();searchBlock();}}><Search size={14}/><input aria-label="查找街坊编号" placeholder="查找 Block ID" value={blockInput} onChange={e=>setBlockInput(e.target.value)}/></form><span className="status-pill"><i/>{recipes.length?'本地数据已载入':'加载地块数据'}</span><span className="demo-pill">DEMO</span></div></header>
      <main className={`main-content page-${page}`}>
        {loadError&&<div className="error-banner" role="alert">{loadError}，请检查本地数据文件并刷新页面。</div>}
        {page==='potential'&&!strategyView&&<PotentialAgent geo={geo} recipes={recipes} selection={potentialSelection} resume={potentialResume} saved={potentialReports} onSelect={chooseBlock} onSave={savePotential} onNext={nextStrategy} onGenerateStrategy={generateStrategy} onBusy={setPotentialBusy} notify={notify}/>}
        {page==='potential'&&strategyView&&<StrategyAgent geo={geo} recipes={recipes} block={block} conditions={conditions} versions={versions} handoff={potentialContext} resume={strategyResume} quickGenerate={quickStrategy} onQuickGenerateConsumed={()=>setQuickStrategy(null)} onChangeBlock={(id,type)=>{setBlock(id);setTarget(type);setPotentialContext(null);setStrategyResume(null);setConditions(c=>({...c,target:type}));}} onChangeCondition={setCondition} onSave={version=>setVersions(old=>[...old,version].slice(-20))} onOpenPotential={()=>{if(potentialContext){setPotentialResume(potentialContext);setStrategyView(false);setPage('potential');}}} onBackToMap={()=>{setPotentialSelection(block);navigate('potential');}} notify={notify}/>}
        {page==='resources'&&<div className="workspace"><PageHeading title="资源中心" description="查看专业应用、知识与数据来源，以及待接入的能力。" icon={Database} color="blue"/><div className="tabbar">{['知识与数据','专业 Agent','接入状态'].map(t=><button key={t} className={resourceTab===t?'active':''} onClick={()=>setResourceTab(t)}>{t==='知识与数据'?<Database size={16}/>:t==='专业 Agent'?<Bot size={16}/>:<Settings2 size={16}/>} {t}</button>)}</div><div className="resource-search search-field"><Search size={16}/><input value={resourceQuery} aria-label="搜索资源" onChange={e=>setResourceQuery(e.target.value)} placeholder="搜索知识、数据或专业应用"/></div>
          {resourceTab==='专业 Agent'?<div className="resource-grid">{APPS.filter(a=>`${a.name}${a.desc}`.includes(resourceQuery)).map((a,i)=><button className="card resource-agent" key={a.page} onClick={()=>navigate(a.page)}><span className={`app-icon ${a.color}`}><Bot size={23}/></span><span className="agent-number">AGENT 0{i+1}</span><h3>{a.name} Agent</h3><p>{a.desc}，组织有来源的研判成果。</p><div className="divider"/><small>处理结果</small><p>{a.result}</p><span className={`tag ${a.color}`}>{a.name}<ArrowUpRight size={13}/></span></button>)}</div>:resourceTab==='接入状态'?<div className="card integration"><h3>当前 Demo 能力</h3>{[['GIS 街坊与评价数据','已接入','真实街坊边界、四类潜力得分与等级。'],['L1–L3 活力配方','已接入','原始 CSV 条件、候选策略与权重。'],['深圳城市活力配方知识图谱','已接入','优化版平台提供案例图谱、权重图谱、案例详情与节点权重。'],['动态策略与版本比较','演示实现','按显式约束筛选候选，保存本地版本；不重算评分。'],['大语言模型',visitorMode?'访客自带 Key':'已接入',visitorMode?'配置你自己的智谱 Key，通过转发接口调用 GLM-5；费用由你的智谱账号承担。':'后端支持 GLM-5 报告生成。'],['深圳与大湾区政策案例 RAG','待接入','未导入政策、案例或文献，不生成虚构引用。'],['情景评分与效果预测','待接入','需要原始指标、完整算法与情景模型。']].filter(x=>x.join('').includes(resourceQuery)).map(([name,status,detail])=><div className="integration-row" key={name}><div><b>{name}</b><p>{detail}</p></div><span className={`tag ${status==='待接入'?'gray':'teal'}`}>{status}</span></div>)}</div>:<div className="resource-grid">{[
            {name:'深圳街坊空间数据库',icon:MapPin,number:geo?.features?.length?.toLocaleString('zh-CN')||'—',unit:'个街坊单元',status:'真实数据',text:'blocks.geojson · 空间边界；潜力等级按 CSV 匹配',action:()=>navigate('potential')},
            {name:'城市活力评价与配方库',icon:Layers,number:recipes.length.toLocaleString('zh-CN'),unit:'条类型记录',status:'真实数据',text:'全域_评分及推荐总表_1126.csv · 四类潜力、L1 / L2 条件与 L3 权重推荐',action:()=>setEvidence(true)},
            {name:'深圳城市活力配方知识图谱',icon:Network,number:'654',unit:'个案例图谱节点',status:'优化版',text:'案例图谱包含 4,434 条关系，可切换权重图谱并查看案例详情。',action:()=>navigate('graph')},
            {name:'深圳与大湾区政策案例库',icon:BookOpen,number:'—',unit:'尚未导入',status:'待接入',text:'正式接入后需保留文档标题、原文、地域、时间和引用位置',action:()=>{setResourceTab('接入状态');setResourceQuery('')}},
          ].filter(x=>`${x.name}${x.text}`.includes(resourceQuery)).map(x=><button className="card dataset" key={x.name} onClick={x.action}><div className="dataset-top"><span className="app-icon blue"><x.icon size={23}/></span><span className={`tag ${x.status==='待接入'?'gray':'teal'}`}>{x.status}</span></div><h3>{x.name}</h3><div className="dataset-count">{x.number}<small>{x.unit}</small></div><p>{x.text}</p><span className="text-button">查看资源<ArrowUpRight size={14}/></span></button>)}</div>}</div>}
        {page==='history'&&<div className="workspace"><PageHeading title="成果与历史" description="保留研究条件与策略版本，继续迭代或导出已有成果。" icon={History} color="purple" action={<span className="tiny-tag">仅保存在当前浏览器</span>}/><PotentialHistory reports={potentialReports} onOpen={r=>{setPotentialResume(r);setPotentialSelection(r.block);setBlock(r.block);setStrategyView(false);setPage('potential');window.scrollTo({top:0,behavior:'smooth'});}}/>{versions.length?<div className="card history-card"><table><thead><tr><th>研究对象</th><th>目标与约束</th><th>候选策略</th><th>保存时间</th><th>成果</th></tr></thead><tbody>{[...versions].reverse().map((v,i)=><tr key={v.id}><td><b>Block {v.block}</b><small>策略版本 {versions.filter(x=>x.block===v.block).findIndex(x=>x.id===v.id)+1}</small></td><td>{v.conditions.target}<small>{v.conditions.intensity} · {v.conditions.focus}</small></td><td>{v.items.length} 项</td><td>{v.time}</td><td><button className="text-button" onClick={()=>openVersion(v)}>查看</button><button className="icon-button" aria-label={`下载 Block ${v.block} 报告`} onClick={()=>download(`Block-${v.block}-${i+1}.${v.caseStudy2429?'html':'md'}`,v.caseStudy2429?v.report:v.caseStudy?enrichCaseReport(v.report):enrichGenericReport(v.report,recipes.find(r=>r.Block_ID===v.block&&r.types===v.conditions.target),v.conditions,v.items))}><Download size={15}/></button></td></tr>)}</tbody></table></div>:<div className="card empty-history"><FileText size={36}/><h3>从一次策略推演开始</h3><p>生成策略报告后，研究目标、筛选条件与版本差异会保存在这里。</p><button className="button primary" onClick={()=>navigate('potential')}>创建策略报告</button></div>}</div>}
      </main></div>
    {evidence&&<Modal title={`Block ${block} · 原始数据与配方依据`} onClose={()=>setEvidence(false)} wide>
      <div className="source-header"><FileText size={20}/><div><b>全域_评分及推荐总表_1126.csv</b><p>记录定位：街坊ID = {block}，类 = {target}</p></div><span className="tag teal">真实来源</span></div>
      <div className="source-warning">以下保留 CSV 原始内容。空间边界来自现有 GeoJSON；政策与案例资料尚未接入。</div>
      <div className="source-metrics">{rows.map(r=><button key={r.types} onClick={()=>setTarget(r.types)} className={target===r.types?'active':''}><small>{r.types}</small><b>{r.potential_score}</b><span>{r.potential_class}</span></button>)}</div>
      {liveReportsEnabled&&!rawRow?<p role="status">{evidenceError||'正在读取该街坊的配方原文…'}</p>:<>
        <RawSection tag="L1" title="圈层已匹配条件" content={rawRow?.L1_is_matched||''}/>
        <RawSection tag="L1" title="圈层建议原文" content={rawRow?.L1_recommendations||''}/>
        <RawSection tag="L2" title="地块已匹配条件" content={rawRow?.L2_is_matched||''}/>
        <RawSection tag="L2" title="地块条件与阈值原文" content={rawRow?.L2_recommendations||''}/>
        <RawSection tag="L3" title="策略配方与权重原文" content={rawRow?.L3_recommendations||''}/>
      </>}
    </Modal>}
    {report&&<Modal title={`Block ${report.block} · ${report.conditions.target}策略报告`} onClose={()=>{setReport(null);setEditing(false);}} wide><div className="report-toolbar"><span>保存于 {report.time}</span><div>{editing?<button className="button primary" onClick={saveEdit}><Check size={15}/>保存正文</button>:<button className="button secondary" onClick={()=>setEditing(true)}>编辑报告</button>}<button className="button secondary" onClick={()=>download(`Block-${report.block}-策略报告.md`,report.report)}><Download size={15}/>导出 Markdown</button><button className="button secondary" onClick={()=>window.print()}>打印 / PDF</button></div></div>{editing?<textarea className="report-editor" aria-label="编辑报告正文" value={report.report} onChange={e=>setReport({...report,report:e.target.value})}/>:<article className="report-document"><Markdown>{report.report}</Markdown></article>}</Modal>}
    {compare&&<Modal title={`Block ${block} · 策略版本对比`} onClose={()=>setCompare(false)} wide>{previous&&latest?<><div className="compare-columns">{[previous,latest].map((v,i)=><section key={v.id}><span className="tag blue">{i?'当前版本':'上一版本'}</span><h3>{v.conditions.target}</h3><p>{v.time}</p><dl><dt>策略方向</dt><dd>{v.conditions.focus}</dd><dt>实施偏好</dt><dd>{v.conditions.intensity}</dd><dt>开发容量</dt><dd>{v.conditions.preserve?'保持现状':'不设置约束'}</dd></dl>{v.items.map(x=><div key={x.name} className={`compare-item ${i&&!previous.items.some(p=>p.name===x.name)?'added':!i&&!latest.items.some(p=>p.name===x.name)?'removed':''}`}><Check size={14}/>{x.name}</div>)}</section>)}</div><div className="subtle-box"><b>变化说明</b>{latest.changes.map(x=><p key={x}>{x}</p>)}<small>策略条件发生变化，原始潜力得分保持不变。</small></div></>:<div className="empty-state">至少生成两个同一地块的策略版本后，可以进行比较。</div>}</Modal>}
    {toast&&<div className="toast" role="status"><Check size={17}/>{toast}<button aria-label="关闭提示" onClick={()=>setToast('')}><X size={14}/></button></div>}
  </div>;
}

function PageHeading({ number,title,description,icon:Icon,color,action }: {number?:string;title:string;description:string;icon:typeof Network;color:string;action?:React.ReactNode}) {
  return <div className="page-heading"><div><div className="heading-title"><span className={`app-icon ${color}`}><Icon size={24}/></span>{number&&<span className="agent-number">AGENT {number}</span>}<h1>{title}</h1></div><p>{description}</p></div>{action}</div>;
}




