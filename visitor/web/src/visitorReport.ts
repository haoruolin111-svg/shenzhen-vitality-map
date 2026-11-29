import prompt from '../../prompt.md?raw';
import type { Conditions, Recipe } from './model';
import { getVisitorConfig } from './visitorModel';
import { renderBrowserReport } from './browserReport';
import { render1126Report, functionMixChart } from './report1126';
import { saveReportDraft, getReportDraft } from './reportDraft';

export function restoreVisitorReport(blockId:string,target:string){
  const saved=getReportDraft(blockId,target);if(!saved)throw Error('本浏览器没有保留这份模型原文。');
  const html=saved.input.data_version==='1126'?render1126Report(saved.raw,saved.input):renderBrowserReport(saved.raw,saved.input,saved.template);
  if(saved.finish&&saved.finish!=='stop')throw Error('保留的是未完成结果，请先下载原文检查，不能标为完整报告。');
  return {html,model:'glm-5',conditions:saved.conditions};
}

type BlockData={recipes:Recipe[];common_nodes:any[];reports:Record<string,{input:any;template:string}>};
const blockCache=new Map<string,Promise<BlockData>>();
export function loadVisitorBlock(blockId:string,signal?:AbortSignal):Promise<BlockData>{
  if(!/^\d{1,12}$/.test(blockId))return Promise.reject(Error('街坊编号须为数字。'));
  if(!blockCache.has(blockId)){
    const pending=(async()=>{const response=await fetch(`${import.meta.env.BASE_URL}data/blocks/${blockId}.json.gz?v=1126`);if(!response.ok||!response.body)throw Error('该地块的相关数据读取失败。');const bytes=new Uint8Array(await response.arrayBuffer());let text:string;if(bytes[0]===0x1f&&bytes[1]===0x8b){if(typeof DecompressionStream==='undefined')throw Error('请使用新版 Chrome、Edge 或 Safari 浏览器。');text=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();}else{text=new TextDecoder().decode(bytes);}return JSON.parse(text) as BlockData;})();
    blockCache.set(blockId,pending);pending.catch(()=>blockCache.delete(blockId));
  }
  if(signal?.aborted)return Promise.reject(new DOMException('已取消','AbortError'));
  return blockCache.get(blockId)!;
}

export async function requestVisitorReport(blockId:string,conditions:Conditions,signal:AbortSignal){
  if(import.meta.env.VITE_SHARED_REPORTS_ENABLED==='1')return requestSharedReport(blockId,conditions,signal);
  const {key,endpoint}=getVisitorConfig();
  if(!key){window.dispatchEvent(new Event('visitor-model-settings'));throw Error('请先在右上角“配置我的 Key”中填写你自己的智谱 Key。');}
  const block=await loadVisitorBlock(blockId,signal),report=block.reports[conditions.target];if(!report)throw Error('该地块缺少所选类型的相关数据。');
  const input=structuredClone(report.input);const is1126=input.data_version==='1126';if(!is1126)input.supplementary_nodes.push(...block.common_nodes);input.research_goal=conditions.goal;input.study_constraints={focus:conditions.focus,intensity:conditions.intensity,preserve_existing_capacity:conditions.preserve};if(is1126){input.function_mix_chart_html=functionMixChart(input);input.planning_constraints={research_goal:conditions.goal,...input.study_constraints};}
  if(signal.aborted)throw new DOMException('已取消','AbortError');
  const controller=new AbortController(),cancel=()=>controller.abort(signal.reason);signal.addEventListener('abort',cancel,{once:true});const timer=setTimeout(()=>controller.abort(new Error('模型请求超时。')),900000);
  let raw='',finish='',saved=false;
  const retain=()=>{if(raw.trim()){saveReportDraft({block:blockId,target:conditions.target,raw:raw.split(key).join('[Key已隐藏]'),input,template:report.template,finish:finish||'interrupted',time:new Date().toISOString(),conditions:structuredClone(conditions)});saved=true;}};
  try{
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify({model:'glm-5',messages:[{role:'system',content:prompt},{role:'user',content:JSON.stringify(input)}],stream:true,max_tokens:65536,temperature:1.0,thinking:{type:'enabled'},...(!is1126?{response_format:{type:'json_object'}}:{})}),signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(!response.ok){const text=(await response.text()).split(key).join('[Key已隐藏]');let message=`模型请求返回 HTTP ${response.status}。`;try{const json=JSON.parse(text);message+=json.error?.message||json.message||'';}catch{}throw Error(message);}
    if(response.headers.get('Content-Type')?.includes('text/event-stream')){
      if(!response.body)throw Error('模型未返回正文。');const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
      const handle=(line:string)=>{if(!line.startsWith('data:'))return;const data=line.slice(5).trim();if(!data||data==='[DONE]')return;const chunk=JSON.parse(data);if(chunk.error)throw Error(String(chunk.error.message||'模型流式请求失败'));const choice=chunk.choices?.[0];if(typeof choice?.delta?.content==='string')raw+=choice.delta.content;if(choice?.finish_reason)finish=choice.finish_reason;};
      try{while(true){const part=await reader.read();buffer+=decoder.decode(part.value,{stream:!part.done});const lines=buffer.split(/\r?\n/);buffer=lines.pop()||'';lines.forEach(handle);if(part.done){if(buffer.trim())handle(buffer);break;}}}finally{reader.releaseLock();}
    }else{const result=await response.json();raw=result.choices?.[0]?.message?.content||'';finish=result.choices?.[0]?.finish_reason||'';}
    retain();
    if(finish==='length')throw Error('报告达到输出上限而截断，原文已保留，可先下载检查。');if(finish&&finish!=='stop')throw Error('模型未正常完成报告，已返回内容已保留。');if(!raw.trim())throw Error('模型未返回报告正文。');
    return {html:is1126?render1126Report(raw,input):renderBrowserReport(raw,input,report.template),model:'glm-5'};
  }catch(error){if(!saved)retain();if(signal.aborted)throw new DOMException('已取消','AbortError');if(error instanceof TypeError)throw Error('无法连接转发接口，或接口不允许当前网页跨域访问。请检查模型设置中的转发地址。');if(error instanceof Error)throw Error(error.message.split(key).join('[Key已隐藏]'));throw error;}
  finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);}
}

const standardGoal='在保留现状开发容量的前提下，改善公共空间与日常活力，比较适合的更新策略。';
export function isStandardReport(c:Conditions){return c.focus==='综合策略'&&c.intensity==='优先低干预'&&c.preserve&&['',standardGoal,'根据街坊配方证据梳理现状及更新方向。'].includes(c.goal.trim());}
async function requestSharedReport(blockId:string,conditions:Conditions,signal:AbortSignal){
  const api=import.meta.env.DEV?'/api/shared-reports':'https://urban-vitality-visitor-relay.tuftedpark16.chatgpt.site/api/shared-reports',standard=isStandardReport(conditions);
  let result:any;
  if(standard){
    for(;;){
      const response=await fetch(`${api}?${new URLSearchParams({block:blockId,target:conditions.target})}`,{signal,credentials:'omit'});
      result=await response.json();if(!response.ok)throw Error(result.error||'报告读取失败。');
      if(result.status!=='generating')break;
      await new Promise<void>((resolve,reject)=>{const cancel=()=>{clearTimeout(timer);reject(new DOMException('已取消','AbortError'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);resolve();},2000);signal.addEventListener('abort',cancel,{once:true});});
    }
  }
  if(!standard||result.status!=='hit'){
    const {key}=getVisitorConfig();if(!key){window.dispatchEvent(new Event('visitor-model-settings'));throw Error('请先在右上角“配置我的 Key”中填写你自己的智谱 Key。');}
    const response=await fetch(api,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`},body:JSON.stringify({block:blockId,target:conditions.target,conditions}),signal,credentials:'omit'});
    result=await response.json();
    if(response.status===409&&standard){
      do{await new Promise(resolve=>setTimeout(resolve,2000));const read=await fetch(`${api}?${new URLSearchParams({block:blockId,target:conditions.target})}`,{signal,credentials:'omit'});result=await read.json();if(!read.ok)throw Error(result.error||'报告读取失败。');}while(result.status==='generating');
      if(result.status!=='hit')throw Error('本次报告未完成，请稍后重试。');
    }else if(!response.ok||result.error)throw Error(result.error||'报告生成失败。');
  }
  const input=result.input?structuredClone(result.input):structuredClone((await loadVisitorBlock(blockId,signal)).reports[conditions.target].input);
  const task=result.conditions||conditions;
  input.research_goal=task.goal;input.study_constraints={focus:task.focus,intensity:task.intensity,preserve_existing_capacity:task.preserve};
  saveReportDraft({block:blockId,target:conditions.target,raw:result.raw,input,template:'',finish:result.finish,time:new Date().toISOString(),conditions:task});
  return {html:render1126Report(result.raw,input),model:'glm-5'};
}
