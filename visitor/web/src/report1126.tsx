import React from 'react';
import Markdown from 'react-markdown';
import { renderToStaticMarkup } from 'react-dom/server';
import style from './report1126.css?raw';
import { formatReportHtml } from './reportPresentation';
import { normalizeStrongMarkdown } from './markdownPresentation';

type Mix = {categories:string[];current:(string|null)[];recommended:(string|null)[]};
const buildingColors=['#4F83CC','#F5B544','#8675D1','#46B6AC','#8C9AA8'];
const landColors=['#69AD78','#58AADD','#4F83CC','#B59A70','#C7C7C7','#3D8058','#46B6AC','#8395A7','#F5B544','#8C9AA8','#657B91','#AB8D74','#B581A7'];
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
// Decimal string shift preserves the original precision, including tiny nonzero segments.
export function percent(value:string){
  const [whole,decimal='']=value.split('.');
  return ((whole+decimal.padEnd(2,'0').slice(0,2)).replace(/^0+(?=\d)/,'')||'0')+(decimal.length>2?'.'+decimal.slice(2):'');
}
export function functionMixChart(input:any){
  const group=(title:string,mix:Mix,colors:string[])=>`<div class="ratio-group"><div class="ratio-title">${title}</div>${(['current','recommended'] as const).map((key,i)=>{
    const values=mix[key];
    const segments=values.map((v,j)=>v!==null&&Number(v)!==0?`<span title="${esc(mix.categories[j])} ${Number(percent(v)).toFixed(2)}%" style="display:block;width:${percent(v)}%;flex-shrink:0;background:${colors[j]}"></span>`:'').join('');
    const legend=values.map((v,j)=>v===null||Number(v)===0?'':`<span><i style="background:${colors[j]}"></i>${esc(mix.categories[j])} ${Number(percent(v)).toFixed(2)}%</span>`).join('');
    return `<div class="ratio-row"><b>${i?'推荐参照':'现状'}</b><div class="ratio-bar" style="display:flex;width:100%">${segments}</div></div><div class="ratio-legend">${legend}</div>`;
  }).join('')}<p class="ratio-unit">${title.startsWith('建筑')?'建筑面积比例':'用地面积比例'}</p></div>`;
  return `<div class="ratio-comparison">${group('建筑功能面积配比',input.building_function_mix,buildingColors)}${group('建设用地面积配比',input.land_use_mix,landColors)}</div>`;
}

export function normalizeReportMarkdown(raw:string){
  let text=raw.replace(/^\uFEFF/,'').replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i,'$1').trim();
  // Remove a model-provided chart as a balanced div block, then rebuild it from CSV.
  const chart=/<div\b[^>]*class\s*=\s*["'][^"']*\bratio-comparison\b[^"']*["'][^>]*>/i;
  for(let match=chart.exec(text);match;match=chart.exec(text)){
    const tags=/<\/?div\b[^>]*>/gi;tags.lastIndex=match.index+match[0].length;let depth=1,end=-1,tag;
    while((tag=tags.exec(text))){depth+=tag[0].startsWith('</')?-1:1;if(depth===0){end=tags.lastIndex;break;}}
    if(end<0){const next=text.slice(match.index+match[0].length).search(/\n#{1,6}\s/);end=next<0?text.length:match.index+match[0].length+next;}
    text=text.slice(0,match.index)+'\n\n'+text.slice(end);
  }
  text=text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi,(_,n,s)=>'\n\n'+'#'.repeat(Number(n))+' '+s+'\n\n')
    .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/gi,(_,s)=>'\n\n**'+s+'**\n\n')
    .replace(/<\/?(?:details|div|section|article|p|span|strong|b)\b[^>]*>/gi,'\n');
  return normalizeStrongMarkdown(text.trim());
}

export function render1126Report(raw:string,input:any){
  const text=normalizeReportMarkdown(raw);
  if(!text||text.startsWith('{'))throw Error('返回内容不是新版报告正文；原始结果已保留，可下载检查。');
  // All model HTML is ignored. Charts are always built from the selected CSV record.
  const html=renderToStaticMarkup(<Markdown skipHtml disallowedElements={['a','img']} unwrapDisallowed>{text}</Markdown>);
  const doc=new DOMParser().parseFromString(`<html><head></head><body><div class="main"><div class="content markdown-report">${html}</div></div></body></html>`,'text/html');
  const content=doc.querySelector('.content')!;
  const issues:string[]=[];
  const layerNames:Record<string,string>={L1:'区位与周边人群条件',L2:'规划设计资源配置',L3:'场景导入与业态运营'};
  const replaceHeading=(h:Element,level:number,title:string)=>{const next=doc.createElement('h'+level);next.textContent=title;h.replaceWith(next);return next;};
  for(const p of Array.from(content.querySelectorAll('p'))){
    const label=(p.textContent||'').trim();
    const onlyBold=Array.from(p.childNodes).every(n=>n.nodeType===Node.TEXT_NODE?!n.textContent?.trim():n instanceof Element&&n.tagName==='STRONG');
    if(onlyBold&&label.length<120&&/^(?:第[一二]部分|L[123](?:\s|[-－‐‑–—])|图谱.*详细)/i.test(label))replaceHeading(p,3,label);
  }
  for(const h of Array.from(content.querySelectorAll('h1,h2,h3,h4,h5,h6'))){
    const title=(h.textContent||'').normalize('NFKC').trim();
    const node=title.match(/^(L[123])\s*[-－‐‑–—]\s*0*(\d{1,2})\s*(.*)$/i);
    const layer=title.match(/^(L[123])(?!\s*[-\d])\s*[|｜:：]?\s*(.*)$/i);
    if(node){replaceHeading(h,4,`${node[1].toUpperCase()}-${Number(node[2]).toString().padStart(2,'0')} ${node[3]}`);continue;}
    if(layer){const key=layer[1].toUpperCase();replaceHeading(h,3,`${key} ${layerNames[key]}`);continue;}
    if(/第二部分/.test(title)||/图谱.*(?:详细证据|详细依据)|详细证据.*图谱/.test(title))replaceHeading(h,2,'第二部分 图谱推理与详细证据');
    else if(/第一部分/.test(title))replaceHeading(h,2,'第一部分 总体研判与重点更新方向');
    else if(/(?:控规|功能).*配比.*(?:推荐|配方)|控规调整.*配比/.test(title))replaceHeading(h,3,'3. 控规调整与功能配比推荐配方');
  }
  const find=(title:string)=>Array.from(content.querySelectorAll('h1,h2,h3,h4,h5')).find(h=>h.textContent?.replace(/\s/g,'').includes(title.replace(/\s/g,'')));
  if(!find('图谱推理与详细证据')){const first=find('L1 区位与周边人群条件');if(first){const heading=doc.createElement('h2');heading.textContent='第二部分 图谱推理与详细证据';first.before(heading);}}
  if(!find('总体研判与重点更新方向')){const first=find('总体诊断');if(first){const heading=doc.createElement('h2');heading.textContent='第一部分 总体研判与重点更新方向';first.before(heading);}}
  if(!find('控规调整与功能配比推荐配方')){const h=doc.createElement('h3');h.textContent='3. 控规调整与功能配比推荐配方';const anchor=find('关键穴位')||find('图谱推理与详细证据');if(anchor)anchor.before(h);else content.append(h);issues.push('功能配比文字章节未识别，已保留原文并补入原始配比图。');}
  if(!content.querySelector('h1')){const h=doc.createElement('h1');h.textContent='活力研判报告';content.prepend(h);}
  const allHeadings=Array.from(content.querySelectorAll('h2,h3,h4,h5'));
  const required=['总体研判与重点更新方向','总体诊断','核心问题','控规调整与功能配比推荐配方','关键穴位与配置方向','子图推理穴位','大语言模型推理穴位','图谱推理与详细证据','L1 区位与周边人群条件','L2 规划设计资源配置','L3 场景导入与业态运营'];
  let last=-1;
  for(const title of required){const index=allHeadings.findIndex((h,i)=>i>last&&h.textContent?.replace(/\s/g,'').includes(title.replace(/\s/g,'')));if(index<0)issues.push(`章节待核对：${title}`);else last=index;}
  for(const layer of ['L1','L2','L3']){
    const headings=Array.from(content.querySelectorAll('h4')).filter(h=>new RegExp(`^${layer}[-－]`).test(h.textContent||''));
    const expected=input.node_groups[layer];
    if(headings.length!==expected.length)issues.push(`${layer} 节点数量待核对：返回${headings.length}项，来源${expected.length}项。`);
    headings.forEach((h,i)=>{
      const label=h.textContent||'',node=expected[i];
      if(!node||!label.startsWith(node.id)||!label.includes(node.status)||!label.replace(/[｜|\s]/g,'').includes(node.node_name.replace(/[｜|\s]/g,'')))issues.push(`${layer} 第${i+1}项的节点名称、顺序或状态待核对。`);
      let body='',next=h.nextElementSibling;while(next&&!/^H[1-4]$/.test(next.tagName)){body+=next.textContent;next=next.nextElementSibling;}
      if(!body.includes('综合推荐理由')||!body.includes('对应配置方向'))issues.push(`${node?.id||layer} 推荐理由或配置方向待核对。`);
    });
  }
  const ratioHeading=allHeadings.find(h=>h.textContent?.includes('控规调整与功能配比推荐配方'))!;
  ratioHeading.insertAdjacentHTML('afterend',functionMixChart(input));
  // Turn the two prompt-defined expansion labels into real, printable details.
  for(const p of Array.from(content.querySelectorAll('p'))){
    const label=p.textContent?.trim().replace(/[：:。\s]+$/,'');if(!['查看推理过程与图谱依据','查看补充推理原因'].includes(label||''))continue;
    const details=doc.createElement('details'),summary=doc.createElement('summary');summary.textContent=label!;details.append(summary);p.replaceWith(details);
    while(details.nextSibling){const n=details.nextSibling;if(n instanceof Element&&/^H[1-5]$/.test(n.tagName))break;details.append(n);}
  }
  for(const h of Array.from(content.querySelectorAll('h3'))){
    if(!/^L[123]\s/.test(h.textContent||''))continue;
    const details=doc.createElement('details');details.className='layer-panel';details.open=true;const summary=doc.createElement('summary');summary.textContent=h.textContent;details.append(summary);h.replaceWith(details);
    while(details.nextSibling){const n=details.nextSibling;if(n instanceof Element&&/^H[123]$/.test(n.tagName))break;details.append(n);}
  }
  const title=content.querySelector('h1');
  if(title){const hero=doc.createElement('div');hero.className='hero';title.replaceWith(hero);hero.append(title);const p=hero.nextElementSibling;if(p?.tagName==='P')p.remove();hero.insertAdjacentHTML('beforeend',`<p>模型评分：${esc(input.report_identity[2])}｜评级：${esc(input.report_identity[3])}｜目标活力类型：${esc(input.vitality_type)}</p>`);}
  if(issues.length){const note=doc.createElement('aside');note.className='report-validation-note';note.setAttribute('role','status');note.style.cssText='padding:16px 20px;margin:18px 0;border:1px solid #e4bd6d;border-radius:10px;background:#fff8e8;color:#73521a';note.innerHTML='<strong>正文已保留，以下内容待核对</strong><ul>'+[...new Set(issues)].slice(0,12).map(s=>`<li>${esc(s)}</li>`).join('')+'</ul><p>本页保留模型实际返回内容，不补写缺失的分析。可下载原文后修订，无需为排版问题重新调用模型。</p>';content.querySelector('.hero')!.after(note);}
  const css=doc.createElement('style');css.textContent=style;doc.head.append(css);
  return formatReportHtml('<!doctype html>'+doc.documentElement.outerHTML,input.block_id,input.vitality_type);
}
