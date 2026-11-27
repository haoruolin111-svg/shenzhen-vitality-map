const UPSTREAM = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const SITE_ORIGIN = 'https://haoruolin111-svg.github.io';
const allowedOrigin = origin => origin === SITE_ORIGIN || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin || '');
function headers(origin,type='application/json; charset=utf-8') {
 const result={'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'};
 if(allowedOrigin(origin))Object.assign(result,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS, GET','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'});
 return result;
}
const error=(message,status,origin)=>new Response(JSON.stringify({error:{message}}),{status,headers:headers(origin)});
export default {async fetch(request){
 const origin=request.headers.get('Origin'),path=new URL(request.url).pathname;
 if(origin&&!allowedOrigin(origin))return error('不支持此网页来源。',403,origin);
 if(request.method==='OPTIONS')return new Response(null,{status:204,headers:headers(origin)});
 if(request.method==='GET'&&path==='/health')return new Response(JSON.stringify({status:'ok',model:'glm-5',key_storage:'none'}),{headers:headers(origin)});
 if(request.method==='GET'&&path==='/')return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>城市活力访客模型转发</title><body style="font:16px/1.8 system-ui;max-width:660px;margin:10vh auto;padding:24px"><h1>城市活力访客模型转发</h1><p>此接口仅将访客主动提交的请求转发至智谱 GLM-5，不配置站点所有者的 Key，不将访客 Key、请求正文或报告写入文件、数据库及应用日志。</p><p>访客 Key 会在请求期间经此服务转发给智谱；费用由该 Key 所属账号承担。</p><a href="https://haoruolin111-svg.github.io/shenzhen-vitality-map/">打开城市活力研判网页</a></body></html>',{headers:headers(origin,'text/html; charset=utf-8')});
 if(path!=='/api/chat'||request.method!=='POST')return error('接口不存在。',404,origin);
 const auth=request.headers.get('Authorization')||'';
 if(!/^Bearer [\x21-\x7e]{8,2048}$/.test(auth))return error('请填写有效的访客 API Key。',401,origin);
 if(!request.headers.get('Content-Type')?.startsWith('application/json'))return error('仅支持 JSON 请求。',415,origin);
 let raw;try{raw=await request.text()}catch{return error('无法读取请求。',400,origin)}
 if(new TextEncoder().encode(raw).length>1500000)return error('报告输入过长。',413,origin);
 let input;try{input=JSON.parse(raw)}catch{return error('请求不是有效 JSON。',400,origin)}
 if(input.model!=='glm-5'||!Array.isArray(input.messages)||!input.messages.length||input.messages.length>6||input.messages.some(m=>!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'))return error('模型或消息格式无效。',400,origin);
 const body={model:'glm-5',messages:input.messages,stream:true,max_tokens:65536,temperature:1.0,thinking:{type:'enabled'},...(input.response_format?.type==='json_object'?{response_format:{type:'json_object'}}:{})};
 try{
  // Workers supports manual redirects. Never follow a redirect with the visitor's credential.
  const upstream=await fetch(UPSTREAM,{method:'POST',headers:{'Content-Type':'application/json',Authorization:auth},body:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(900000)});
  if(upstream.status>=300&&upstream.status<400){await upstream.body?.cancel();return error('智谱接口返回了重定向，转发已停止。',502,origin)}
  if(!upstream.ok){const text=(await upstream.text()).split(auth.slice(7)).join('[Key已隐藏]').slice(0,2000);let message=`智谱返回 HTTP ${upstream.status}。`;try{const result=JSON.parse(text);message+=result.error?.message||result.message||''}catch{}return error(message,upstream.status,origin)}
  return new Response(upstream.body,{status:upstream.status,headers:headers(origin,upstream.headers.get('Content-Type')||'text/event-stream; charset=utf-8')});
 }catch{return error('转发连接失败或超时，请稍后重试。',502,origin)}
}};
