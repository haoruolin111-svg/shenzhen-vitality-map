import type { Conditions } from './model';

export type ReportDraft={block:string;target:string;raw:string;input:any;template:string;finish:string;time:string;conditions:Conditions};
const storageKey='uv-model-results-v1';
let memory:ReportDraft[]=[];
function records(){
  try{const saved=JSON.parse(localStorage.getItem(storageKey)||'[]');if(Array.isArray(saved))return [...memory,...saved.filter(d=>d&&typeof d.raw==='string'&&typeof d.block==='string'&&d.input)].filter((d,i,all)=>all.findIndex(x=>x.block===d.block&&x.target===d.target)===i).slice(0,3);}catch{}
  return memory;
}
export function saveReportDraft(draft:ReportDraft){
  memory=[draft,...records().filter(d=>d.block!==draft.block||d.target!==draft.target)].slice(0,3);
  // This object contains report data only. The API credential is never passed here.
  try{localStorage.setItem(storageKey,JSON.stringify(memory));}catch{/* Keep this page's in-memory copy if storage is full/unavailable. */}
}
export function getReportDraft(block:string,target:string){return records().find(d=>d.block===block&&d.target===target);}
export function downloadReportDraft(block:string,target:string){
  const draft=getReportDraft(block,target);if(!draft)return;
  const blob=new Blob([draft.raw],{type:'text/markdown;charset=utf-8'}),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=`街坊${block}_${target}_模型原文.md`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
