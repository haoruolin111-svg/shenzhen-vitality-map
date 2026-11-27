import React from 'react';
import Markdown from 'react-markdown';
import { renderToStaticMarkup } from 'react-dom/server';
import style from './report1126.css?raw';
import { formatReportHtml } from './reportPresentation';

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
    const segments=values.map((v,j)=>v!==null&&Number(v)!==0?`<span title="${esc(mix.categories[j])} ${percent(v)}%" style="display:block;width:${percent(v)}%;flex-shrink:0;background:${colors[j]}"></span>`:'').join('');
    const legend=values.map((v,j)=>v!==null&&Number(v)===0?'':`<span><i style="background:${colors[j]}"></i>${esc(mix.categories[j])} ${v===null?'—':percent(v)+'%'}</span>`).join('');
    return `<div class="ratio-row"><b>${i?'推荐参照':'现状'}</b><div class="ratio-bar" style="display:flex;width:100%">${segments}</div></div><div class="ratio-legend">${legend}</div>`;
  }).join('')}<p class="ratio-unit">${title.startsWith('建筑')?'建筑面积比例':'用地面积比例'}</p></div>`;
  return `<div class="ratio-comparison">${group('建筑功能面积配比',input.building_function_mix,buildingColors)}${group('建设用地面积配比',input.land_use_mix,landColors)}</div>`;
}

export function render1126Report(raw:string,input:any){
  const text=raw.replace(/^\uFEFF/,'').replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i,'$1').trim();
  if(!text.startsWith('# '))throw Error('新版报告须返回 Markdown 正文，请重新生成。');
  // All model HTML is ignored. Charts are always built from the selected CSV record.
  const html=renderToStaticMarkup(<Markdown skipHtml disallowedElements={['a','img']} unwrapDisallowed>{text}</Markdown>);
  const doc=new DOMParser().parseFromString(`<html><head></head><body><div class="main"><div class="content markdown-report">${html}</div></div></body></html>`,'text/html');
  const content=doc.querySelector('.content')!;
  const allHeadings=Array.from(content.querySelectorAll('h2,h3,h4,h5'));
  const required=['总体研判与重点更新方向','总体诊断','核心问题','控规调整与功能配比推荐配方','关键穴位与配置方向','子图推理穴位','大语言模型推理穴位','图谱推理与详细证据','L1 区位与周边人群条件','L2 规划设计资源配置','L3 场景导入与业态运营'];
  let last=-1;
  for(const title of required){const index=allHeadings.findIndex((h,i)=>i>last&&h.textContent?.includes(title));if(index<0)throw Error(`新版报告缺少或错序：${title}。`);last=index;}
  for(const layer of ['L1','L2','L3']){
    const headings=Array.from(content.querySelectorAll('h4')).filter(h=>new RegExp(`^${layer}[-－]`).test(h.textContent||''));
    const expected=input.node_groups[layer];
    if(headings.length!==expected.length)throw Error(`${layer} 节点数量与1126数据不一致。`);
    headings.forEach((h,i)=>{
      const label=h.textContent||'',node=expected[i];
      if(!label.startsWith(node.id)||!label.includes(node.status)||!label.replace(/\s/g,'').includes(node.node_name.replace(/｜/g,'').replace(/\s/g,''))&&!label.replace(/[｜|\s]/g,'').includes(node.node_name.replace(/[｜|\s]/g,'')))throw Error(`${layer} 节点名称、顺序或状态与1126数据不一致。`);
      let body='',next=h.nextElementSibling;while(next&&!/^H[1-4]$/.test(next.tagName)){body+=next.textContent;next=next.nextElementSibling;}
      if(!body.includes('综合推荐理由')||!body.includes('对应配置方向'))throw Error(`${node.id} 缺少推荐理由或配置方向。`);
    });
  }
  const ratioHeading=allHeadings.find(h=>h.textContent?.includes('控规调整与功能配比推荐配方'))!;
  ratioHeading.insertAdjacentHTML('afterend',functionMixChart(input));
  // Turn the two prompt-defined expansion labels into real, printable details.
  for(const p of Array.from(content.querySelectorAll('p'))){
    const label=p.textContent?.trim();if(!['查看推理过程与图谱依据','查看补充推理原因'].includes(label||''))continue;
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
  const css=doc.createElement('style');css.textContent=style;doc.head.append(css);
  return formatReportHtml('<!doctype html>'+doc.documentElement.outerHTML,input.block_id,input.vitality_type);
}
