import { useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronRight, Copy, Download, FileText, Layers, MapPin, Network, Search, ShieldCheck, SlidersHorizontal, Sparkles, Target, X } from 'lucide-react';
import SpatialMap from './SpatialMap';
import { candidates, COLORS, Conditions, difference, download, enrichGenericReport, GROUPS, makeReport, Recipe, score, selectStrategies, TYPES, Version } from './model';
import { PotentialReport } from './potentialModel';
import { withPotentialClasses } from './spatialData';
import { enrichCaseReport } from './caseEvidence';
import { liveReportsEnabled, requestReport } from './reportApi';
import { formatReportHtml, reportDisplayTitle } from './reportPresentation';
import './strategy.css';

const STEPS = [
  {title:'确认区位与更新目标', detail:'核对所选街坊、目标类型与本次任务条件。', source:'用户任务'},
  {title:'查询街坊参数与活力配方', detail:'读取现有 CSV 的分值、L1 / L2 条件及 L3 候选策略。', source:'本地真实数据'},
  {title:'匹配本地配方关系图谱', detail:'沿“活力类型—评价条件—策略措施”追溯关联来源。', source:'本地配方关联'},
  {title:'核对案例与外部知识', detail:'匹配已提供的案例材料；外部政策知识库目前待接入。', source:'案例或待接入'},
  {title:'组织策略和实施路径', detail:'依据案例正文或本地配方模板整理建议；在线大模型尚未调用。', source:'演示性整理'},
  {title:'绘制证据链并生成报告', detail:'将条件、判断、配方与措施整理成可查看的图文报告。', source:'本地报告'},
];

type Props = {
  geo:any; recipes:Recipe[]; block:string; conditions:Conditions; versions:Version[];
  handoff:PotentialReport|null; resume:Version|null; quickGenerate:{id:string;block:string;target:string}|null;
  onChangeBlock:(block:string,target:string)=>void; onChangeCondition:(key:keyof Conditions,value:string|boolean)=>void;
  onSave:(version:Version)=>void; onOpenPotential:()=>void; onBackToMap:()=>void;
  onQuickGenerateConsumed:()=>void; notify:(text:string)=>void;
};

type EvidencePart = {text:string;nodes?:never;label?:never;sources?:never;boundary?:never;reasoning?:never}|{nodes:string[];label:string;sources?:string[];boundary?:string;reasoning?:string[];text?:never};
function evidenceParts(markdown:string):EvidencePart[] {
  const lines=markdown.replace(/\r\n/g,'\n').split('\n'),parts:EvidencePart[]=[];
  let buffer:string[]=[];
  const flush=()=>{if(buffer.length){parts.push({text:buffer.join('\n')});buffer=[];}};
  const addChain=(label:string,value:string,sources?:string[],boundary?:string,reasoning?:string[])=>{const end=value.indexOf('。');const chain=end>=0?value.slice(0,end):value;flush();parts.push({label,nodes:chain.split('→').map(x=>x.trim()).filter(Boolean),sources,boundary,reasoning});if(end>=0&&value.slice(end+1).trim())buffer.push(value.slice(end+1).trim());};
  for(let i=0;i<lines.length;i++){
    const line=lines[i].trim();
    const recommendation=line.match(/^\*\*推演依据｜(.+)\*\*$/);
    if(recommendation){
      let j=i+1;while(j<lines.length&&!lines[j].trim())j++;
      const chain=lines[j]?.trim().match(/^证据链：(.+→.+)$/);
      if(chain){
        let k=j+1;while(k<lines.length&&!lines[k].trim())k++;
        const reasoning:string[]=[];
        if(lines[k]?.trim()==='推演过程：'){
          k++;
          while(k<lines.length){
            const step=lines[k].trim().match(/^\d+\.\s*(.+)$/);
            if(!step)break;
            reasoning.push(step[1]);k++;
          }
          while(k<lines.length&&!lines[k].trim())k++;
        }
        const source=lines[k]?.trim().match(/^参考知识库与数据：(.+)$/);
        if(source){
          let n=k+1;while(n<lines.length&&!lines[n].trim())n++;
          const boundary=lines[n]?.trim().match(/^依据边界：(.+)$/);
          addChain(recommendation[1],chain[1],source[1].split('；').map(x=>x.trim()).filter(Boolean),boundary?.[1],reasoning);
          i=boundary?n:k;
          continue;
        }
      }
    }
    if(/^(证据链：|推荐依据：|证据路径：)$/.test(line)){
      let j=i+1;while(j<lines.length&&!lines[j].trim())j++;
      if(j<lines.length&&lines[j].includes('→')){addChain(line.replace('：',''),lines[j]);i=j;continue;}
    }
    const inline=line.match(/^(证据链|推荐依据|证据路径)：\s*(.+→.+)$/);
    if(inline){addChain(inline[1],inline[2]);continue;}
    if(line.includes('→')&&line.split('→').length>=3&&line.length<280&&!line.startsWith('|')){
      addChain('推导路径',line);continue;
    }
    buffer.push(lines[i]);
  }
  flush();return parts;
}
function EvidenceFlow({label,nodes,sources,boundary,reasoning,id,number}:{label:string;nodes:string[];sources?:string[];boundary?:string;reasoning?:string[];id?:string;number?:number}) {
  return <div id={id} className={`strategy-evidence-flow ${sources?.length?'with-sources':''}`} role="group" aria-label={`${number?`推荐 ${number}，`:''}${label}：${nodes.join('，随后')}`}><div className="flow-heading"><Network size={15}/>{number&&<em className="flow-recommendation-number">推荐 {String(number).padStart(2,'0')}</em>}<b>{label}</b><span>{sources?.length?'与上方建议对应':'案例推导路径'}</span></div><div className="flow-nodes">{nodes.map((node,i)=><div className="flow-step" key={`${node}-${i}`}><span className="flow-node"><em>{String(i+1).padStart(2,'0')}</em>{node}</span>{i<nodes.length-1&&<ArrowRight className="flow-arrow" size={18}/>}</div>)}</div>{!!reasoning?.length&&<div className="flow-reasoning"><b>推演过程</b><ol>{reasoning.map((step,i)=><li key={i}><em>{i+1}</em><span>{step}</span></li>)}</ol></div>}{!!sources?.length&&<div className="flow-sources"><div><BookOpen size={14}/><b>参考知识库与数据</b></div><ul>{sources.map(source=><li key={source}>{source}</li>)}</ul>{boundary&&<p><ShieldCheck size={13}/>{boundary}</p>}</div>}</div>;
}
function HtmlReport({html,title}:{html:string;title:string}) {
  const frameRef=useRef<HTMLIFrameElement>(null);
  useEffect(()=>{
    const frame=frameRef.current;
    if(!frame)return;
    let observer:ResizeObserver|undefined;
    const resize=()=>{const body=frame.contentDocument?.body;if(body)frame.style.height=`${Math.ceil(body.getBoundingClientRect().height)+8}px`;};
    const loaded=()=>{observer?.disconnect();const doc=frame.contentDocument;if(!doc)return;observer=new ResizeObserver(resize);observer.observe(doc.body);resize();};
    frame.addEventListener('load',loaded);
    if(frame.contentDocument?.readyState==='complete')loaded();
    return()=>{observer?.disconnect();frame.removeEventListener('load',loaded);};
  },[html]);
  return <iframe ref={frameRef} className="block2429-report-frame" title={title} srcDoc={html} sandbox="allow-same-origin allow-modals"/>;
}

function printHtmlReport() {
  const frame = document.querySelector<HTMLIFrameElement>('.block2429-report-frame');
  if (!frame?.contentDocument || !frame.contentWindow) return;
  const closedSections = Array.from(frame.contentDocument.querySelectorAll<HTMLDetailsElement>('details:not([open])'));
  closedSections.forEach(section=>{section.open=true;});
  try {
    frame.contentWindow.print();
  } finally {
    closedSections.forEach(section=>{section.open=false;});
  }
}
function StrategyReport({version,recipes,onModify,onNew,onCopy}:{version:Version;recipes:Recipe[];onModify:()=>void;onNew:()=>void;onCopy:()=>void}) {
  const displayHtml = useMemo(() => version.caseStudy2429 || version.reportFormat === 'html'
    ? formatReportHtml(version.report, version.block, version.conditions.target)
    : version.report, [version.report, version.block, version.conditions.target, version.caseStudy2429, version.reportFormat]);
  if (version.caseStudy2429 || version.reportFormat === 'html') {
    const title = reportDisplayTitle(version.block, version.conditions.target);
    const filename = version.caseStudy2429
      ? 'Block-2429-消费体验-策略报告.html'
      : `街坊${version.block}_${version.conditions.target}_城市街坊活力研判报告.html`;
    return <div className="strategy-report-view">
      <div className="potential-report-toolbar strategy-report-toolbar">
        <div><span>策略配方报告</span><small>Block {version.block} · {version.time}{version.liveModel ? ` · ${version.liveModel}` : ''}</small></div>
        <div>
          <button className="text-button" onClick={onModify}>修改条件</button>
          <button className="text-button" onClick={onNew}>新建任务</button>
          <button className="text-button" onClick={onCopy}><Copy size={14}/>复制正文</button>
          <button className="button primary" onClick={()=>download(filename,displayHtml)}><Download size={14}/>导出报告</button>
          <button className="button secondary" onClick={printHtmlReport}>打印 / PDF</button>
        </div>
      </div>
      <HtmlReport html={displayHtml} title={title}/>
    </div>;
  }
  if (version.liveModel) {
    const filename = `Block-${version.block}-${version.conditions.target}-策略报告.md`;
    return <div className="strategy-report-view">
      <div className="potential-report-toolbar strategy-report-toolbar">
        <div><span>策略配方报告</span><small>{version.time} · {version.liveModel}</small></div>
        <div>
          <button className="text-button" onClick={onModify}>修改条件</button>
          <button className="text-button" onClick={onNew}>新建任务</button>
          <button className="button primary" onClick={()=>download(filename,version.report)}><Download size={14}/>导出报告</button>
        </div>
      </div>
      <article className="potential-report-paper strategy-report-paper">
        <div className="strategy-report-body live-report-body">
          <Markdown skipHtml disallowedElements={['a','img']} unwrapDisallowed>{version.report}</Markdown>
        </div>
      </article>
    </div>;
  }
  const row=recipes.find(r=>r.Block_ID===version.block&&r.types===version.conditions.target);
  const source=(version.caseStudy?enrichCaseReport(version.report):enrichGenericReport(version.report,row,version.conditions,version.items)).replace(/\r\n/g,'\n');
  const body=version.caseStudy?source.replace(/^# [^\n]+\n\n高潜力\n\nBlock 5[^\n]*\n\n/,''):source.replace(/^# [^\n]+\n\n/,'');
  const chapters=[...body.matchAll(/^## (.+)$/gm)].map(match=>match[1]);
  const parts=evidenceParts(body);
  const firstEvidenceIndex=parts.findIndex(part=>!!part.sources?.length);
  const recommendationCount=parts.filter(part=>!!part.sources?.length).length;
  let sequence=0;
  const recommendationNumbers=parts.map(part=>part.sources?.length?++sequence:undefined);
  const citation=version.caseStudy?'用户提供的 5 号地块案例正文':'现有 CSV 条件与演示筛选规则';
  return <div className="strategy-report-view"><div className="potential-report-toolbar strategy-report-toolbar"><div><span>策略配方报告</span><small>Block {version.block} · {version.time}</small></div><div><button className="text-button" onClick={onModify}>修改条件</button><button className="text-button" onClick={onNew}>新建任务</button><button className="text-button" onClick={onCopy}><Copy size={14}/>复制正文</button><button className="button primary" onClick={()=>download(`Block-${version.block}-${version.conditions.target}-策略报告.md`,source)}><Download size={14}/>导出报告</button><button className="button secondary" onClick={()=>window.print()}>打印 / PDF</button></div></div>
    <article className="potential-report-paper strategy-report-paper"><header className="potential-report-cover"><div className="eyebrow">策略配方研判 <span>·</span> AGENT 01</div><h1>{version.caseStudy?'5号地块城市空间潜力与更新策略智能研判报告':'城市活力策略配方研判报告'}</h1><h2>深圳 · Block {version.block} · {version.conditions.target}方向</h2><p>生成于 {version.time} · {version.caseStudy?'案例示例':'本地配方报告'}</p><div className="report-origin"><ShieldCheck size={15}/>潜力等级和配方条件来自现有评价；正文依据：{citation}。</div></header>
      <div className="potential-report-layout"><div className="strategy-report-body"><div className="strategy-report-meta"><span><small>目标活力</small><b>{version.conditions.target}</b></span><span><small>实施偏好</small><b>{version.conditions.intensity}</b></span><span><small>材料范围</small><b>{version.caseStudy?'Block 5 案例':'当前街坊 CSV'}</b></span></div>
        {version.caseStudy&&<div className="strategy-case-note"><FileText size={17}/><p>此页展示用户提供的案例正文。文中的图谱节点、典型案例及规划推导保留原材料表述，独立图谱 JSON 和外部知识库尚未逐条核验；本次任务条件不自动改写案例正文。</p></div>}
        {recommendationCount>0&&<a className="strategy-reasoning-jump" href="#strategy-first-evidence"><Network size={17}/><span><b>查看 {recommendationCount} 项推荐的推演过程</b><small>每项建议后都有证据链、三步推演、参考来源和依据边界</small></span><ArrowRight size={16}/></a>}
        {parts.map((part,i)=>part.nodes?<EvidenceFlow key={i} id={i===firstEvidenceIndex?'strategy-first-evidence':undefined} number={recommendationNumbers[i]} label={part.label} nodes={part.nodes} sources={part.sources} boundary={part.boundary} reasoning={part.reasoning}/>:<Markdown key={i} components={{h2:({children})=><h2 id={`strategy-chapter-${chapters.indexOf(String(children))}`}>{children}</h2>}}>{part.text}</Markdown>)}
        <section id="strategy-report-sources" className="strategy-report-footer"><h2>数据来源与使用说明</h2><p>街坊潜力、L1 / L2 条件与 L3 策略来自“全域街坊_权重推荐_1003_V2.csv”；地图边界来自“深圳街坊_评分带活力_ToJSON.geojson”。{version.caseStudy?'Block 5 产城融合案例正文来自本次提供的示例材料。':'非案例组合报告为现有配方的模板整理。'}外部政策检索与在线大模型尚未接入，图中的策略衔接需进一步专业核验。</p></section>
      </div><nav className="potential-report-toc strategy-report-toc" aria-label="策略报告目录"><b>目录</b>{chapters.map((chapter,i)=><a key={`${chapter}-${i}`} href={`#strategy-chapter-${i}`}><span>{String(i+1).padStart(2,'0')}</span>{chapter}</a>)}<div className="toc-type-links"><a href="#strategy-report-sources">来源与边界</a></div></nav></div></article></div>;
}

function StrategyMapDialog({geo,recipes,current,onChoose,onClose}:{geo:any;recipes:Recipe[];current:string;onChoose:(block:string)=>void;onClose:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null);
  const [mapFilter,setMapFilter]=useState(''),[preview,setPreview]=useState(''),[input,setInput]=useState(''),[error,setError]=useState('');
  const mapData=useMemo(()=>withPotentialClasses(geo,recipes),[geo,recipes]);
  const previewRows=recipes.filter(r=>r.Block_ID===preview);
  useEffect(()=>{const dialog=ref.current!;dialog.showModal();const frame=requestAnimationFrame(()=>window.dispatchEvent(new Event('resize')));return()=>{cancelAnimationFrame(frame);dialog.close();};},[]);
  const choose=(id:string)=>{setPreview(id);setInput(id);setError('');};
  const locate=()=>{const id=/^(?:block\s*)?\d+$/i.test(input.trim())?String(Number(input.trim().replace(/block\s*/i,''))):'';
    const rows=recipes.filter(r=>r.Block_ID===id);
    if(!rows.length){setError('该街坊没有配方数据，或编号不存在。请选择地图中的街坊。');return;}
    if(mapFilter&&!rows.some(r=>r.types===mapFilter&&r.potential_class==='高潜力')){setError(`Block ${id} 不属于当前“${mapFilter}高潜力”筛选，请切换到全部街坊。`);return;}
    choose(id);
  };
  return <dialog ref={ref} className="strategy-map-dialog" aria-label="选择街坊地图" onCancel={e=>{e.preventDefault();onClose();}}><header><div><span className="eyebrow">独立选择区位</span><h2>选择街坊</h2><p>地图显示全部街坊，也可按高潜力类型筛选。</p></div><button className="icon-button" aria-label="关闭地图" onClick={onClose}><X size={20}/></button></header>
    <div className="strategy-map-layout"><div className="strategy-map-stage"><SpatialMap data={mapData} selected={preview} onSelect={choose} target="" selectionOnly highPotentialType={mapFilter} onFilterChange={type=>{setMapFilter(type);setPreview('');setInput('');setError('');}}/></div><aside className="strategy-map-aside"><h3>研究对象</h3><label>输入街坊编号<div className="potential-location-input"><input aria-label="街坊编号" placeholder="例如 5" value={input} onChange={e=>{setInput(e.target.value);setError('');}} onKeyDown={e=>{if(e.key==='Enter')locate();}}/><button className="button secondary" onClick={locate}><Search size={15}/>定位</button></div></label>{error&&<p className="potential-input-error" role="alert">{error}</p>}
      {preview?<div className="strategy-map-selection"><span>当前选中</span><h3>深圳 · Block {preview}</h3><p>{previewRows.length} 类活力类型</p><div>{previewRows.map(r=><span key={r.types} className="strategy-high-row"><i style={{background:COLORS[TYPES.indexOf(r.types)]}}/>{r.types}<b>{r.potential_score}</b></span>)}</div></div>:<div className="strategy-map-empty"><MapPin size={22}/><p>点击地图中的街坊，或输入街坊编号。</p>{current&&<small>当前工作对象：Block {current}</small>}</div>}
      <button className="button primary full" disabled={!preview||!previewRows.length} onClick={()=>{onChoose(preview);onClose();}}><Check size={16}/>选用这个街坊</button><button className="text-button" onClick={onClose}>返回任务</button></aside></div>
  </dialog>;
}

export default function StrategyAgent({geo,recipes,block,conditions,versions,handoff,resume,quickGenerate,onChangeBlock,onChangeCondition,onSave,onOpenPotential,onBackToMap,onQuickGenerateConsumed,notify}:Props) {
  const [phase,setPhase]=useState<'setup'|'running'|'error'|'report'>('setup'),[step,setStep]=useState(0),[report,setReport]=useState<Version|null>(null),[mapOpen,setMapOpen]=useState(false);
  const [caseText,setCaseText]=useState(''),[caseError,setCaseError]=useState(false),[case2429Html,setCase2429Html]=useState(''),[case2429Error,setCase2429Error]=useState(false),[error,setError]=useState('');
  const timer=useRef<ReturnType<typeof setInterval>|null>(null),taskSerial=useRef(0),quickHandled=useRef<string|null>(null);
  const liveRequest=useRef<AbortController|null>(null);
  useEffect(()=>{if(liveReportsEnabled)return;fetch(`${import.meta.env.BASE_URL}data/block5-strategy-case.md`).then(r=>{if(!r.ok)throw Error('案例正文读取失败');return r.text();}).then(text=>setCaseText(enrichCaseReport(text))).catch(()=>setCaseError(true));},[]);
  useEffect(()=>{if(liveReportsEnabled)return;fetch(`${import.meta.env.BASE_URL}data/block2429-report.html`).then(r=>{if(!r.ok)throw Error('Block 2429 报告读取失败');return r.text();}).then(setCase2429Html).catch(()=>setCase2429Error(true));},[]);
  useEffect(()=>{if(resume?.kind==='agent3'){setReport(resume);setPhase('report');}},[resume]);
  useEffect(()=>()=>{taskSerial.current++;if(timer.current)clearInterval(timer.current);liveRequest.current?.abort();},[]);
  const rows=recipes.filter(r=>r.Block_ID===block), selected=rows.length?block:'';
  const chosen=rows.find(r=>r.types===conditions.target)||[...rows].sort((a,b)=>score(b)-score(a))[0];
  const currentVersions=versions.filter(v=>v.kind==='agent3'&&v.block===selected), latest=currentVersions.at(-1);
  const caseMode=!liveReportsEnabled&&selected==='5'&&chosen?.types==='产城融合';
  const case2429=!liveReportsEnabled&&selected==='2429'&&chosen?.types==='消费体验';
  const previewItems=chosen?selectStrategies(chosen,{...conditions,target:chosen.types}):[];
  const stop=()=>{taskSerial.current++;if(timer.current)clearInterval(timer.current);timer.current=null;setPhase('setup');setStep(0);};
  const pickBlock=(id:string)=>{const available=recipes.filter(r=>r.Block_ID===id);const target=available.some(r=>r.types===conditions.target)?conditions.target:[...available].sort((a,b)=>score(b)-score(a))[0]?.types||'';onChangeBlock(id,target);setReport(null);setError('');};
  const loadBlock5Demo=()=>{onChangeBlock('5','产城融合');setReport(null);setError('');window.scrollTo({top:0,behavior:'smooth'});};
  const showError = (message: string) => {
    setError(message);
    if (liveReportsEnabled) setPhase('error');
  };
  const startLive = async (blockId: string, snapshot: Conditions, items: Version['items'], changes: string[]) => {
    if (liveRequest.current) return;
    const controller = new AbortController();
    liveRequest.current = controller;
    try {
      const result = await requestReport(blockId, snapshot, controller.signal);
      if (controller.signal.aborted) return;
      const version: Version = {
        id: crypto.randomUUID(), kind: 'agent3', block: blockId,
        time: new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),
        conditions: snapshot, items, changes, report: result.html, liveModel: result.model, reportFormat: 'html',
      };
      setReport(version);
      setPhase('report');
      onSave(version);
      window.scrollTo({top:0,behavior:'smooth'});
    } catch (cause) {
      if (controller.signal.aborted) return;
      showError(cause instanceof Error ? cause.message : '暂时无法生成研判报告，请重试。');
    } finally {
      if (liveRequest.current === controller) liveRequest.current = null;
    }
  };
  const start=()=>{
    if(!selected||!chosen){showError('请先从地图中选择有配方数据的街坊。');return;}
    const goal = conditions.goal.trim();
    if(!goal&&!liveReportsEnabled){showError('请填写研究目标。');return;}
    if(caseMode&&!caseText){setError(caseError?'Block 5 案例材料读取失败，请刷新页面后重试。':'正在读取 Block 5 案例材料，请稍后开始。');return;}
    if(case2429&&!case2429Html){setError(case2429Error?'Block 2429 报告读取失败，请刷新页面后重试。':'正在读取 Block 2429 报告，请稍后开始。');return;}
    setError('');setStep(0);setPhase('running');
    const snapshot:Conditions={...conditions,target:chosen.types,goal:goal||'根据街坊配方证据梳理现状及更新方向。'},items=selectStrategies(chosen,snapshot),changes=difference(latest,items,snapshot);
    if (liveReportsEnabled) {
      void startLive(selected, snapshot, items, changes);
      return;
    }
    const fullText=case2429?case2429Html:caseMode?caseText:makeReport(rows,chosen,snapshot,items,changes);
    const version:Version={id:crypto.randomUUID(),kind:'agent3',caseStudy:caseMode,caseStudy2429:case2429,block:selected,time:new Date().toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),conditions:snapshot,items,changes,report:fullText};
    const token=++taskSerial.current;let index=0;
    timer.current=setInterval(()=>{if(taskSerial.current!==token)return;index++;setStep(index);if(index>=STEPS.length){clearInterval(timer.current!);timer.current=null;setReport(version);setPhase('report');onSave(version);window.scrollTo({top:0,behavior:'smooth'});}},800);
  };
  useEffect(()=>{
    if(!quickGenerate||quickHandled.current===quickGenerate.id||quickGenerate.block!==block||quickGenerate.target!==conditions.target||!recipes.length||caseMode&&!caseText&&!caseError||case2429&&!case2429Html&&!case2429Error)return;
    const queued = window.setTimeout(()=>{
      quickHandled.current=quickGenerate.id;
      onQuickGenerateConsumed();
      start();
    },0);
    return ()=>window.clearTimeout(queued);
  },[quickGenerate,block,conditions.target,recipes,caseText,caseError,case2429Html,case2429Error]);
  const copy=async()=>{if(!report)return;try{const row=recipes.find(r=>r.Block_ID===report.block&&r.types===report.conditions.target);const content=report.caseStudy2429||report.reportFormat==='html'?new DOMParser().parseFromString(formatReportHtml(report.report,report.block,report.conditions.target),'text/html').body.textContent||'':report.caseStudy?enrichCaseReport(report.report):enrichGenericReport(report.report,row,report.conditions,report.items);await navigator.clipboard.writeText(content);notify('策略报告正文已复制。');}catch{notify('复制失败，请导出报告。');}};
  if(phase==='report'&&report) return <StrategyReport version={report} recipes={recipes} onModify={liveReportsEnabled?onBackToMap:()=>{setPhase('setup');setReport(null);}} onNew={liveReportsEnabled?onBackToMap:()=>{setPhase('setup');setReport(null);setMapOpen(true);}} onCopy={copy}/>;
  if (liveReportsEnabled) {
    const failed = phase === 'error';
    return <div className="potential-generation strategy-generation">
      <span className="generation-icon"><FileText size={27}/></span>
      <div className="eyebrow">策略配方报告</div>
      <h1>{failed?'报告生成失败':'正在生成更新研判报告'}</h1>
      {selected&&chosen&&<p className="generation-project">Block {selected} · {chosen.types}方向</p>}
      {failed ? <>
        <p className="potential-input-error" role="alert">{error}</p>
        <div className="report-generation-actions">
          <button className="button primary" onClick={start} disabled={!chosen}>重新生成</button>
          <button className="button secondary" onClick={onBackToMap}><ArrowLeft size={14}/>返回地图</button>
        </div>
      </> : <>
        <div className="generation-progress generation-progress-indeterminate" role="progressbar" aria-label="报告生成进度" aria-valuetext="正在处理相关数据并等待模型返回"><span/></div>
        <p className="generation-note" role="status">正在读取该街坊的相关数据并等待模型返回，请保留此页面。</p>
      </>}
    </div>;
  }
  if(phase==='running')return <div className="potential-generation strategy-generation" aria-live="polite"><span className="generation-icon"><FileText size={27}/></span><div className="eyebrow">策略配方报告</div><h1>正在生成更新研判报告</h1><p className="generation-project">Block {selected} · {chosen?.types}方向</p><div className="generation-progress"><span style={{width:`${Math.round(step/STEPS.length*100)}%`}}/></div><div className="generation-current"><span>{STEPS[Math.min(step,STEPS.length-1)].title}</span><b>{Math.round(step/STEPS.length*100)}%</b></div><ol className="generation-steps">{STEPS.map((s,i)=><li key={s.title} className={`${i<step?'complete':''} ${i===step?'current':''}`}><span>{i<step?<Check size={15}/>:String(i+1).padStart(2,'0')}</span><div><b>{s.title}</b><p>{s.detail}</p><small>{s.source}</small></div></li>)}</ol><p className="generation-note">此处展示可核验的处理步骤。外部知识库和在线大模型仍待接入。</p><button className="button secondary" onClick={stop}><ArrowLeft size={14}/>返回修改任务</button></div>;
  return <div className="workspace strategy-agent-workspace"><div className="page-heading"><div><div className="heading-title"><span className="app-icon teal"><SlidersHorizontal size={22}/></span><span className="agent-number">AGENT 01</span><h1>研判与配方报告</h1></div><p>先选择街坊与目标类型，再分步核对依据并生成更新报告。</p></div>{liveReportsEnabled&&<button className="button secondary" onClick={onBackToMap}><ArrowLeft size={14}/>返回地图</button>}</div>
    {!liveReportsEnabled&&<button className={`strategy-demo-banner ${selected==='5'&&chosen?.types==='产城融合'?'active':''}`} onClick={loadBlock5Demo}><span className="strategy-demo-index">示例</span><span><b>查看完整示例报告：选择 Block 5 · 产城融合</b><small>已配置案例正文、逐项编号、证据链、三步推演与参考来源</small></span><ChevronRight size={16}/></button>}
    {handoff?.block===selected&&<div className="potential-handoff-banner"><FileText size={18}/><div><b>已承接潜力研判报告 · Block {handoff.block} · V{handoff.version}</b><p>{handoff.project} · 研究问题和高潜力目标已带入。</p></div><button className="text-button" onClick={onOpenPotential}>查看前序报告</button></div>}
    <div className="strategy-setup-layout"><section className="card strategy-form-card"><div className="panel-heading"><div><SlidersHorizontal size={18}/><b>更新目标与约束</b></div><button className="strategy-block-trigger" onClick={()=>setMapOpen(true)}><MapPin size={14}/>{selected?`Block ${selected}`:'选择区位'}<ChevronRight size={13}/></button></div><div className="strategy-form-body"><button className={`strategy-object-card ${selected?'chosen':''}`} onClick={()=>setMapOpen(true)}><MapPin size={19}/><span><b>{selected?`深圳 · Block ${selected}`:'从地图选择街坊'}</b><small>{selected?case2429?'已配置消费体验案例报告 · 点击可重新选择区位':caseMode?'已配置产城融合案例报告 · 点击可重新选择区位':`${rows.length} 类活力类型 · 点击可重新选择区位`:'打开地图后选择有配方数据的街坊'}</small></span><ChevronRight size={15}/></button>
      <div className="form-row"><label>目标活力类型<select aria-label="目标活力类型" value={chosen?.types||''} disabled={!selected} onChange={e=>onChangeCondition('target',e.target.value)}>{!selected&&<option value="">请先选择街坊</option>}{rows.map(r=><option key={r.types} value={r.types}>{r.types} · {r.potential_score}</option>)}</select></label><label>重点策略方向<select aria-label="重点策略方向" value={conditions.focus} onChange={e=>onChangeCondition('focus',e.target.value)}>{['综合策略',...GROUPS].map(t=><option key={t}>{t}</option>)}</select></label></div>
      <label className="form-label">研究目标<textarea rows={4} maxLength={liveReportsEnabled?1000:undefined} value={conditions.goal} aria-label="研究目标" onChange={e=>{onChangeCondition('goal',e.target.value);setError('');}} placeholder="描述希望解决的更新问题"/></label><div className="form-label">实施偏好</div><div className="segmented">{['优先低干预','允许中长期改造','不设置偏好'].map(t=><button key={t} className={conditions.intensity===t?'selected':''} onClick={()=>onChangeCondition('intensity',t)}>{t}</button>)}</div><label className="check-row"><input type="checkbox" checked={conditions.preserve} onChange={e=>onChangeCondition('preserve',e.target.checked)}/><span>保持现状开发容量，不优先考虑增量开发</span></label>
      {error&&<div className="potential-input-error" role="alert">{error}</div>}
      <div className="strategy-start-row"><button className="button primary" onClick={start} disabled={!selected||!recipes.length||(caseMode&&!caseText&&!caseError)||(case2429&&!case2429Html&&!case2429Error)}><Sparkles size={16}/>开始策略推演</button><span>{selected?liveReportsEnabled?'读取所选街坊的 CSV 记录':`${previewItems.length} 项本地候选 · ${case2429?'使用 Block 2429 报告正文':caseMode?'使用 Block 5 案例正文':'使用 CSV 配方整理'}`:'先选择街坊'}</span></div></div></section>
      {liveReportsEnabled?<section className="card strategy-preview-card"><h2>城市空间潜力与更新策略研判报告</h2><p>包含总体研判、重点更新方向与 L1／L2／L3 逐项依据。</p></section>:
      <section className="card strategy-preview-card"><div className="eyebrow"><FileText size={15}/> 预计成果</div><h2>城市空间潜力与更新策略研判报告</h2><p>完成后进入独立报告页，包含 L1–L3 研判、更新路径与可视化证据链。</p><div className="strategy-preview-paper"><span>URBAN VITALITY AI <small>策略报告</small></span><h3>{selected?`Block ${selected} · ${chosen?.types}方向`:'待选择街坊'}</h3><p>{case2429?'Block 2429 报告正文':caseMode?'5 号地块案例正文':selected?'当前街坊 CSV 配方':'地图点选后确定报告范围'}</p><div>{['研究对象与来源','总体潜力判断','L1 多尺度供需','L2 地块适配性','L3 更新策略','证据链与实施路径'].map((text,i)=><span key={text}><em>{String(i+1).padStart(2,'0')}</em>{text}</span>)}</div></div><div className="strategy-preview-foot"><Network size={16}/>证据链将以文本框与箭头展示</div></section>}</div>
    {!liveReportsEnabled&&<div className="strategy-flow-hint">{STEPS.map((s,i)=><span key={s.title}><em>{String(i+1).padStart(2,'0')}</em>{s.title}{i<STEPS.length-1&&<ChevronRight size={13}/>}</span>)}</div>}
    {currentVersions.length>0&&<section className="card strategy-recent"><div className="panel-heading"><div><FileText size={17}/><b>已生成的更新报告</b></div><small>本地保存</small></div>{[...currentVersions].reverse().slice(0,3).map(v=><button key={v.id} onClick={()=>{setReport(v);setPhase('report');window.scrollTo({top:0,behavior:'smooth'});}}><span><b>Block {v.block} · {v.conditions.target}</b><small>{v.caseStudy2429?'用户报告':v.caseStudy?'用户案例':'CSV 配方'} · {v.time}</small></span><ChevronRight size={14}/></button>)}</section>}
    {mapOpen&&<StrategyMapDialog geo={geo} recipes={recipes} current={block} onChoose={pickBlock} onClose={()=>setMapOpen(false)}/>}
  </div>;
}


