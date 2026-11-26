import { useEffect, useMemo, useState } from 'react';
import { Search, Plus, Minus, RotateCcw, Network, ChevronRight, BookOpen, Database, LoaderCircle } from 'lucide-react';
import { Recipe, TYPES } from './model';

type GraphNode = {
  id: string; name: string; kind: string; category: string; color: string;
  symbolSize: number; weight?: number; attributes: Record<string,string|number>;
};
type GraphLink = {
  source: string; target: string; relation: string; weight?: number;
  judgement_rule?: string; source_fields?: string;
};
type GraphData = {
  nodes: GraphNode[]; links: GraphLink[];
  meta: { name:string; version:string; source:string; weight_unit:string; judgement_note:string; structure:string };
  legend: { key:string; label:string; color:string }[];
};
type PositionedNode = GraphNode & { x:number; y:number; r:number; level:number };

const formatWeight = (weight?:number) => weight==null ? '—' : Math.abs(weight)>=10 ? weight.toFixed(1) : weight.toFixed(3).replace(/0+$/,'').replace(/\.$/,'');
const splitValues = (value?:string|number) => String(value||'').split(/[;；,]/).map(item=>item.trim()).filter(Boolean);

export default function KnowledgeGraph({ rows, target, setTarget, onEvidence, onNext }: { rows: Recipe[]; target: string; setTarget: (t: string) => void; onEvidence: () => void; onNext: () => void }) {
  const [data,setData]=useState<GraphData|null>(null),[loadError,setLoadError]=useState('');
  const [query,setQuery]=useState(''),[filter,setFilter]=useState('全部'),[chosen,setChosen]=useState(''),[zoom,setZoom]=useState(.9);
  const [pan,setPan]=useState({x:0,y:0});

  useEffect(()=>{let cancelled=false;fetch(`${import.meta.env.BASE_URL}data/knowledge-graph.json`).then(response=>{if(!response.ok)throw Error('知识图谱数据读取失败');return response.json();}).then(graph=>{if(!cancelled)setData(graph);}).catch(error=>{if(!cancelled)setLoadError(error.message);});return()=>{cancelled=true;};},[]);
  useEffect(()=>{setChosen(`type:${target}`);setFilter('全部');setQuery('');setPan({x:0,y:0});setZoom(.9);},[target]);

  const graph=useMemo(()=>{
    if(!data)return {nodes:[] as PositionedNode[],links:[] as GraphLink[],parts:[] as PositionedNode[]};
    const scoped=data.nodes.filter(node=>node.id===`type:${target}`||node.attributes?.['活力类型']===target);
    const ids=new Set(scoped.map(node=>node.id));
    const links=data.links.filter(link=>ids.has(link.source)&&ids.has(link.target));
    const root=scoped.find(node=>node.id===`type:${target}`)!;
    const parts=scoped.filter(node=>node.kind==='得分组成');
    const leaves=scoped.filter(node=>node.kind!=='活力类型'&&node.kind!=='得分组成');
    const parentOf=new Map(links.map(link=>[link.target,link.source]));
    const grouped=parts.map(part=>({part,children:leaves.filter(node=>parentOf.get(node.id)===part.id)}));
    const orderedLeaves=grouped.flatMap(group=>group.children);
    const positions=new Map<string,{x:number;y:number;r:number;level:number}>();
    positions.set(root.id,{x:500,y:335,r:31,level:0});
    orderedLeaves.forEach((node,index)=>{
      const angle=(-Math.PI/2)+(Math.PI*2*index/Math.max(orderedLeaves.length,1));
      const radius=285+(index%2)*30;
      positions.set(node.id,{x:500+Math.cos(angle)*radius,y:335+Math.sin(angle)*radius,r:Math.max(7,Math.min(13,node.symbolSize*.43)),level:2});
    });
    grouped.forEach((group,index)=>{
      const childPositions=group.children.map(child=>positions.get(child.id)!).filter(Boolean);
      const fallback=(-Math.PI/2)+(Math.PI*2*index/Math.max(grouped.length,1));
      const average=childPositions.length?Math.atan2(childPositions.reduce((sum,p)=>sum+(p.y-335),0),childPositions.reduce((sum,p)=>sum+(p.x-500),0)):fallback;
      positions.set(group.part.id,{x:500+Math.cos(average)*158,y:335+Math.sin(average)*158,r:18,level:1});
    });
    return {nodes:scoped.map(node=>({...node,...positions.get(node.id)!})),links,parts:parts.map(node=>({...node,...positions.get(node.id)!}))};
  },[data,target]);

  const nodeMap=useMemo(()=>new Map(graph.nodes.map(node=>[node.id,node])),[graph.nodes]);
  const active=nodeMap.get(chosen)||nodeMap.get(`type:${target}`);
  const activeLink=data?.links.find(link=>link.target===active?.id);
  const parent=activeLink?nodeMap.get(activeLink.source):undefined;
  const related=active?graph.links.flatMap(link=>link.source===active.id?[nodeMap.get(link.target)]:link.target===active.id?[nodeMap.get(link.source)]:[]).filter(Boolean) as PositionedNode[]:[];
  const normalizedQuery=query.trim().toLowerCase();
  const matches=(node:PositionedNode)=>!normalizedQuery||`${node.name} ${Object.values(node.attributes||{}).join(' ')}`.toLowerCase().includes(normalizedQuery);
  const inCategory=(node:PositionedNode)=>filter==='全部'||node.kind==='活力类型'||node.kind==='得分组成'||node.category===filter;
  const nodeOpacity=(node:PositionedNode)=>!inCategory(node) ? .1 : matches(node) ? 1 : .12;
  const visibleLinks=graph.links.filter(link=>inCategory(nodeMap.get(link.target)!));
  const categoryCounts=useMemo(()=>data?.legend.map(item=>({...item,count:graph.nodes.filter(node=>node.category===item.label).length}))||[],[data,graph.nodes]);

  if(loadError)return <div className="card graph-load-state"><Network size={30}/><h3>知识图谱载入失败</h3><p>{loadError}</p></div>;
  if(!data)return <div className="card graph-load-state"><LoaderCircle className="spin" size={30}/><h3>正在载入完整知识图谱</h3><p>读取节点、关系与判定规则。</p></div>;

  return <div className="graph-layout"><section className="card graph-card"><div className="graph-toolbar"><div className="search-field"><Search size={16}/><input aria-label="搜索图谱节点" placeholder="搜索配方、规则、字段或案例" value={query} onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){const hit=graph.nodes.find(matches);if(hit)setChosen(hit.id);}}}/></div><select aria-label="图谱目标活力" value={target} onChange={event=>setTarget(event.target.value)}>{TYPES.map(type=><option key={type}>{type}</option>)}</select></div>
      <div className="graph-meta-strip"><span><Database size={14}/>{data.meta.name}</span><span>{data.meta.structure}</span><b>{graph.nodes.length} 个节点</b></div>
      <div className="graph-stage knowledge-graph-stage"><svg viewBox="0 0 1000 670" role="img" aria-label={`${target}活力配方知识图谱`} onPointerDown={event=>{if(event.target===event.currentTarget)event.currentTarget.setPointerCapture(event.pointerId);}} onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))setPan(value=>({x:value.x+event.movementX,y:value.y+event.movementY}));}} onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}>
        <g transform={`translate(${pan.x+(1-zoom)*500} ${pan.y+(1-zoom)*335}) scale(${zoom})`}>
          {visibleLinks.map((link,index)=>{const source=nodeMap.get(link.source)!,destination=nodeMap.get(link.target)!;const highlight=chosen===source.id||chosen===destination.id;return <line key={`${link.source}-${link.target}-${index}`} x1={source.x} y1={source.y} x2={destination.x} y2={destination.y} stroke={highlight?'#6075de':'#cbd3de'} strokeWidth={highlight?2.4:Math.max(.7,Math.min(1.5,(link.weight||0)/12))} opacity={Math.min(nodeOpacity(source),nodeOpacity(destination))*(highlight?1:.72)}/>;})}
          {graph.nodes.map(node=>{const selected=node.id===active?.id,showLabel=node.level<2||selected||matches(node)&&!!normalizedQuery;return <g key={node.id} transform={`translate(${node.x} ${node.y})`} opacity={nodeOpacity(node)} className="graph-node" tabIndex={0} role="button" aria-label={`${node.name}，${node.category}`} onClick={()=>setChosen(node.id)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' ')setChosen(node.id);}}><title>{node.name} · {node.category} · {formatWeight(node.weight)} 分</title><circle r={node.r+7} fill={selected?'#ffcf3f30':'transparent'} stroke={selected?'#efb944':'transparent'} strokeWidth="2"/><circle r={node.r} fill={node.color} stroke="#fff" strokeWidth="2"/><text y={node.level===0?4:node.r+13} textAnchor="middle" fill={node.level===0?'#fff':'#3f516d'} fontSize={node.level===0?15:node.level===1?10:8} fontWeight={node.level<2?600:400} className={showLabel?'':'graph-leaf-label'}>{node.name}</text></g>;})}
        </g></svg>
        <div className="graph-legend knowledge-graph-legend"><button className={filter==='全部'?'selected':''} onClick={()=>setFilter('全部')}><i style={{background:'#c3ccdc'}}/>全部 <em>{graph.nodes.length}</em></button>{categoryCounts.map(item=><button key={item.label} className={filter===item.label?'selected':''} onClick={()=>setFilter(filter===item.label?'全部':item.label)}><i style={{background:item.color}}/>{item.label.replace('配方·','')} <em>{item.count}</em></button>)}</div>
        <div className="graph-controls"><button aria-label="放大图谱" onClick={()=>setZoom(value=>Math.min(value+.15,1.8))}><Plus size={17}/></button><button aria-label="缩小图谱" onClick={()=>setZoom(value=>Math.max(value-.15,.5))}><Minus size={17}/></button><button aria-label="重置图谱" onClick={()=>{setZoom(.9);setPan({x:0,y:0});}}><RotateCcw size={16}/></button></div>
        {normalizedQuery&&<div className="graph-search-result">找到 {graph.nodes.filter(matches).length} 个匹配节点</div>}
      </div>
      <footer className="graph-footer"><span><Network size={15}/>{graph.nodes.length} 个节点 · {graph.links.length} 条关系</span><span>版本 {data.meta.version} · 来源：{data.meta.source}</span></footer></section>
    <aside className="card node-panel knowledge-node-panel"><div className="eyebrow">知识节点详情</div><h3>{active?.name||'选择一个节点'}</h3><div className="node-category"><i style={{background:active?.color}}/>{active?.category}<span>权重 {formatWeight(active?.weight)} {data.meta.weight_unit}</span></div>
      <div className="divider"/><b className="small-title">关联路径</b><div className="path-stack"><span>{target}型活力</span>{parent&&parent.kind!=='活力类型'&&<><ChevronRight size={15}/><span>{parent.name}</span></>}{active?.kind!=='活力类型'&&<><ChevronRight size={15}/><span>{active?.name}</span></>}</div>
      {activeLink&&<div className="graph-relation-box"><small>{activeLink.relation}</small><b>{formatWeight(activeLink.weight)} 分</b>{activeLink.judgement_rule&&<p>{activeLink.judgement_rule}</p>}</div>}
      {active?.attributes?.['组合逻辑']&&<Detail title="组合逻辑" text={String(active.attributes['组合逻辑'])}/>} {active?.attributes?.['判定规则']&&<Detail title="判定规则" text={String(active.attributes['判定规则'])}/>} 
      {!!active?.attributes?.['来源字段']&&<div className="graph-detail-section"><b>来源字段</b><div className="graph-detail-chips">{splitValues(active.attributes['来源字段']).map(value=><span key={value}>{value}</span>)}</div></div>}
      {!!active?.attributes?.['覆盖案例']&&<div className="graph-detail-section"><b>覆盖案例</b><div className="graph-case-list">{splitValues(active.attributes['覆盖案例']).map(value=><span key={value}>{value}</span>)}</div></div>}
      {!!related.length&&<div className="graph-detail-section"><b>关联节点 · {related.length}</b><div className="graph-related-list">{related.slice(0,20).map(node=><button key={node.id} onClick={()=>setChosen(node.id)}><i style={{background:node.color}}/>{node.name}</button>)}</div></div>}
      <div className="graph-source-note"><BookOpen size={14}/><p>{data.meta.judgement_note}<br/>原始来源：{data.meta.source}<br/>当前地块：Block {rows[0]?.Block_ID||'—'}</p></div>
      <button className="button secondary full" onClick={onEvidence}>查看当前地块配方依据</button><button className="button primary full" onClick={onNext}>用于地块潜力研判</button></aside></div>;
}

function Detail({title,text}:{title:string;text:string}) {
  return <div className="graph-detail-section"><b>{title}</b><p>{text}</p></div>;
}
