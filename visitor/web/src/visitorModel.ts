export const visitorMode = import.meta.env.VITE_REPORT_MODE === 'visitor';
export const defaultRelay = 'https://urban-vitality-visitor-relay.tuftedpark16.chatgpt.site/api/chat';
let configuredKey = '';
let configuredEndpoint = defaultRelay;
export const getVisitorConfig = () => ({ key: configuredKey, endpoint: configuredEndpoint });
export function setVisitorConfig(key: string, endpoint: string) {
  const clean = key.trim().replace(/^Bearer\s+/i, '');
  if (!clean || !/^[\x21-\x7e]+$/.test(clean)) throw Error('请粘贴完整 Key，不能包含空格、换行或控制字符。');
  const url = new URL(endpoint.trim());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname))) throw Error('接口地址须为 HTTPS。');
  if (url.username || url.password || url.search || url.hash) throw Error('接口地址不能包含账号、Key、查询参数或片段。');
  configuredKey = clean;
  configuredEndpoint = url.href;
  window.dispatchEvent(new Event('visitor-model-configured'));
}
export function clearVisitorConfig() {
  configuredKey = '';
  window.dispatchEvent(new Event('visitor-model-configured'));
}
