import style from '../../report_style.css?raw';
import { formatReportHtml } from './reportPresentation';

type Data = Record<string, any>;
const layers = ['L1','L2','L3'];
const statuses = ['已满足','部分满足','未满足','无法判定'];
const esc = (value: any) => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

function strictJson(text: string): any {
  let pos=0;
  const ws=()=>{while(/\s/.test(text[pos]||'')&&pos<text.length)pos++;};
  const string=()=>{const start=pos++;for(;pos<text.length;pos++){if(text[pos]==='\\'){pos++;continue;}if(text[pos]==='"'){pos++;return JSON.parse(text.slice(start,pos));}}throw Error('JSON字符串不完整');};
  const value=():any=>{ws();const ch=text[pos];if(ch==='"')return string();if(ch==='{'){pos++;const result:Data=Object.create(null),keys=new Set();ws();if(text[pos]==='}'){pos++;return result;}while(pos<text.length){ws();if(text[pos]!=='"')throw Error('JSON字段名无效');const key=string();if(keys.has(key))throw Error('模型返回了重复字段');keys.add(key);ws();if(text[pos++]!==':')throw Error('JSON缺少冒号');result[key]=value();ws();const end=text[pos++];if(end==='}')return result;if(end!==',')throw Error('JSON对象不完整');}throw Error('JSON对象不完整');}if(ch==='['){pos++;const result=[];ws();if(text[pos]===']'){pos++;return result;}while(pos<text.length){result.push(value());ws();const end=text[pos++];if(end===']')return result;if(end!==',')throw Error('JSON数组不完整');}throw Error('JSON数组不完整');}const match=text.slice(pos).match(/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/);if(!match)throw Error('JSON值无效');pos+=match[0].length;return JSON.parse(match[0]);};
  const result=value();ws();if(pos!==text.length)throw Error('JSON对象后包含额外内容');return result;
}

export function parseReportJson(raw: string): Data {
  let text=raw.replace(/^\uFEFF/,'').trim().replace(/^<think>[\s\S]*?<\/think>\s*/,'');
  const fence=text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);if(fence)text=fence[1];
  let result;try{result=strictJson(text);}catch(error){const start=text.indexOf('{'),end=text.lastIndexOf('}');if(start<0||end<start||text.startsWith('['))throw error;result=strictJson(text.slice(start,end+1));}
  if(typeof result==='string')result=strictJson(result);
  if(!result||Array.isArray(result)||typeof result!=='object')throw Error('模型报告不是JSON对象。');
  return result;
}

function canonical(value: any) {
  if(typeof value!=='string')return '';
  const text=value.normalize('NFKC').trim().replace(/^[\[\](）(【]+|[\[\]）)】]+$/g,'').trim().toUpperCase();
  const match=text.match(/^(L[123])\s*[-_‐‑‒–—−]\s*0*(\d{1,2})$/);
  return match?`${match[1]}-${Number(match[2]).toString().padStart(2,'0')}`:/^(?:SG-\d{2}|[NS]-L[123]-\d{2}|R(?:800|2000|5000)-\d{3})$/.test(text)?text:'';
}

export function validateBrowserAnalysis(raw: string, input: Data): Data {
  const result=parseReportJson(raw),all=new Set([...Object.values(input.nodes).flat() as Data[],...input.supplementary_nodes].map(n=>n.id));
  const entry=(item:Data,fields:string[],label:string,source?:string)=>{
    if(!item||typeof item!=='object'||fields.some(k=>typeof item[k]!=='string'||!item[k].trim()))throw Error(`模型未完整填写${label}。`);
    const supplied=Array.isArray(item.evidence_ids)?item.evidence_ids:item.evidence_ids==null?[]:[item.evidence_ids];
    const ids=source?[source]:[];let incomplete=false;
    for(const ref of supplied){const id=canonical(ref);if(!all.has(id))incomplete=true;else if(!ids.includes(id))ids.push(id);}
    if(!ids.length&&all.size)throw Error(`${label}的证据编号无法对应数据。`);
    item.evidence_ids=ids;item.evidence_incomplete=incomplete;
  };
  const paragraphs=(items:any,label:string,max:number,min=1)=>{if(!Array.isArray(items)||items.length<min||items.length>max)throw Error(`${label}段落不完整。`);items.forEach(item=>entry(item,['text'],label));};
  const exact=(object:any,keys:string[])=>object&&typeof object==='object'&&!Array.isArray(object)&&Object.keys(object).length===keys.length&&keys.every(k=>Object.hasOwn(object,k));
  paragraphs(result.diagnosis,'总体诊断',2);paragraphs(result.mechanism,'活力形成机制',4);
  if(!exact(result.core_issues,['people','business','space']))throw Error('核心问题须包含人群、业态和空间联系。');
  Object.values(result.core_issues).forEach((item:any)=>entry(item,['heading','text'],'核心问题'));
  if(!exact(result.layers,layers))throw Error('模型未完整填写L1／L2／L3。');
  for(const layer of layers){const section=result.layers[layer],nodes=input.nodes[layer] as Data[];
    if(!section?.items||typeof section.items!=='object'||Array.isArray(section.items))throw Error(`${layer}指标卡不完整。`);
    const items:Data={};for(const [rawId,item] of Object.entries(section.items)){const id=canonical(rawId);if(!nodes.some(n=>n.id===id)||Object.hasOwn(items,id))throw Error(`${layer}含重复或无效指标编号。`);items[id]=item;}
    if(nodes.some(n=>!Object.hasOwn(items,n.id)))throw Error(`${layer}缺少部分指标卡。`);section.items=items;
    paragraphs(section.overview,`${layer}概述`,2,nodes.length?1:0);
    for(const node of nodes){const item=items[node.id];entry(item,['reason','direction'],node.id,node.id);if(!statuses.includes(item.condition_status)||!node.target&&item.condition_status!=='无法判定')throw Error(`${node.id}条件判断无效。`);}
  }
  result.acupoints ||= {};
  for(const [kind,available] of [['subgraph',input.coverage.subgraph_acupoints],['independent',input.coverage.independent_candidate_nodes]] as [string,Data[]][]){
    const items=result.acupoints[kind]||[],allowed=new Set(available.map(n=>n.id)),used=new Set();if(!Array.isArray(items))throw Error('穴位研判格式无效。');
    for(const item of items){const id=canonical(item?.source_id);if(!allowed.has(id)||used.has(id))throw Error('穴位来源无效或重复。');used.add(id);item.source_id=id;entry(item,['heading','text','direction'],'穴位研判',id);}
    if(kind==='subgraph'&&used.size!==allowed.size)throw Error('模型未逐一填写子图穴位。');
    if(kind==='independent'&&(items.length<Math.min(2,allowed.size)||items.length>Math.min(3,allowed.size)))throw Error('请从独立候选中选择2—3项。');
    result.acupoints[kind]=items;
  }
  return result;
}

export function renderBrowserReport(raw: string, input: Data, template: string): string {
  const analysis=validateBrowserAnalysis(raw,input),doc=new DOMParser().parseFromString(template,'text/html');
  const nodes=new Map<string,Data>([...Object.values(input.nodes).flat() as Data[],...input.supplementary_nodes].map(n=>[n.id,n]));
  const refs=(entry:Data,source?:string)=>{const rows=entry.evidence_ids.filter((id:string)=>id!==source).map((id:string)=>{const n=nodes.get(id)!;return `<li>${esc([id,n.scope,n.field_name].filter(Boolean).join(' · '))}<span>${esc(n.current??'原记录未单列现状值')}</span></li>`;}).join('');return(rows?`<ul class="field-references">${rows}</ul>`:'')+(entry.evidence_incomplete?'<p class="method-note">部分联合依据待核对。</p>':'');};
  const paragraphs=(items:Data[])=>items.map(e=>`<p class="analysis-text">${esc(e.text)}</p>${refs(e)}`).join('');
  const headings=Array.from(doc.querySelectorAll<HTMLElement>('.summary-report > h3'));
  const subheading=Array.from(doc.querySelectorAll<HTMLElement>('.summary-report > h4')).find(h=>h.textContent?.startsWith('3.1'));
  const sourceCards=subheading?.nextElementSibling?.classList.contains('acu-list')?Array.from(subheading.nextElementSibling.children):[];
  const replaceSection=(index:number,html:string)=>{const h=headings[index];if(!h)throw Error('报告模板章节缺失。');let next=h.nextSibling;while(next&&!(next instanceof Element&&next.tagName==='H3')){const remove=next;next=next.nextSibling;remove.parentNode?.removeChild(remove);}h.insertAdjacentHTML('afterend',html);};
  replaceSection(0,paragraphs(analysis.diagnosis));
  replaceSection(1,['people','business','space'].map((k,i)=>`<h4>${['人群','业态','空间联系'][i]}｜${esc(analysis.core_issues[k].heading)}</h4>${paragraphs([analysis.core_issues[k]])}`).join(''));
  const subgraphs=input.coverage.subgraph_acupoints.map((source:Data,index:number)=>{
    const entry=analysis.acupoints.subgraph.find((e:Data)=>e.source_id===source.id),card=sourceCards[index]?.cloneNode(true) as HTMLElement;
    if(!card||!entry)throw Error('子图模板与模型来源不一致。');
    card.querySelector('h4')!.textContent=entry.heading;
    card.querySelectorAll(':scope > .field-references').forEach(n=>n.remove());
    const text=Array.from(card.querySelectorAll<HTMLElement>(':scope > p:not(.method-note)'));
    text[0].textContent=entry.text;text[1].innerHTML=`<strong>配置方向</strong>　${esc(entry.direction)}`;
    text[1].insertAdjacentHTML('beforebegin',refs(entry));return card.outerHTML;
  }).join('');
  const independent=analysis.acupoints.independent.map((entry:Data)=>{const node=nodes.get(entry.source_id)!;return `<article class="acu"><h4>${esc(entry.heading)}</h4><p class="method-note">候选附带权重（1028）：${esc(node.weight??'原表未提供')} · 候选节点：${esc(node.node_name)}</p><p>${esc(entry.text)}</p>${refs(entry)}<p><strong>配置方向</strong>　${esc(entry.direction)}</p></article>`;}).join('');
  replaceSection(2,`<h4>3.1 子图推理穴位</h4>${subgraphs?`<div class="acu-list">${subgraphs}</div>`:`<p>${esc(input.coverage.no_subgraph_reason)}</p>`}<h4>3.2 大语言模型推理穴位</h4>${independent?`<div class="acu-list">${independent}</div>`:'<p>当前材料未提供独立推荐候选。</p>'}`);
  replaceSection(3,paragraphs(analysis.mechanism));
  for(const layer of layers){const body=doc.querySelector(`#${layer.toLowerCase()} .report-fold-body`)!;const first=body.querySelector(':scope > .lv-item');while(body.firstChild&&body.firstChild!==first)body.firstChild.remove();body.insertAdjacentHTML('afterbegin',paragraphs(analysis.layers[layer].overview));for(const node of input.nodes[layer]){
    const card=doc.getElementById('node-'+node.id)!;const item=analysis.layers[layer].items[node.id];
    card.querySelectorAll(':scope > .field-references').forEach(n=>n.remove());
    const texts=Array.from(card.querySelectorAll<HTMLElement>(':scope > .analysis-text'));
    texts[0].innerHTML=`<strong>综合推荐理由</strong>　${esc(item.reason)}`;texts[1].innerHTML=`<strong>配置方向</strong>　${esc(item.direction)}`;texts[1].insertAdjacentHTML('beforebegin',refs(item,node.id));
    const statusLabel=Array.from(card.querySelectorAll('dt')).find(n=>n.textContent==='条件判断（研判）');if(statusLabel?.nextElementSibling)statusLabel.nextElementSibling.textContent=item.condition_status;
  }}
  const css=doc.createElement('style');css.textContent=style;doc.head.append(css);
  if(doc.body.textContent?.includes('待填正文')||doc.body.textContent?.includes('待填标题')||doc.body.textContent?.includes('待填方向'))throw Error('报告模板仍有未回填内容。');
  return formatReportHtml('<!doctype html>\n'+doc.documentElement.outerHTML,input.target_block_id,input.vitality_type);
}
