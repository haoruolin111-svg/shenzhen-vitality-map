import type { Conditions, Recipe } from './model';
import { visitorMode } from './visitorModel';
import { loadVisitorBlock, requestVisitorReport } from './visitorReport';

const apiBase = (import.meta.env.VITE_REPORT_API_BASE ?? '/api').replace(/\/+$/, '');
export const liveReportsEnabled = visitorMode || Boolean(apiBase);

export async function loadRecipeEvidence(blockId: string, vitalityType: string, signal: AbortSignal): Promise<Recipe> {
  if (visitorMode) {
    const data = await loadVisitorBlock(blockId, signal);
    const recipe = data.recipes.find(row => row.types === vitalityType);
    if (!recipe) throw Error('该地块缺少所选类型的数据。');
    return recipe;
  }
  const query = new URLSearchParams({ blockId, vitalityType });
  const response = await fetch(`${apiBase}/recipe?${query}`, { signal });
  if (!response.ok) throw new Error('该街坊的配方原文读取失败。');
  return response.json();
}

export async function requestReport(blockId: string, conditions: Conditions, signal: AbortSignal) {
  if (visitorMode) return requestVisitorReport(blockId, conditions, signal);
  const response = await fetch(`${apiBase}/reports`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      blockId,
      vitalityType: conditions.target,
      goal: conditions.goal,
      focus: conditions.focus,
      intensity: conditions.intensity,
      preserve: conditions.preserve,
    }),
    signal,
  }).catch(error => {
    if (signal.aborted) throw error;
    throw new Error('无法连接报告服务，请检查服务状态后重试。');
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof result?.error === 'string' ? result.error : `报告服务请求失败（${response.status}）。`);
  }
  if (typeof result?.markdown === 'string') {
    throw new Error('本机报告服务仍在使用旧版格式，请重启服务后再生成报告。');
  }
  if (typeof result?.html !== 'string' || !result.html.startsWith('<!doctype html>') || typeof result.model !== 'string') {
    throw new Error('报告服务未返回完整正文。');
  }
  return { html: result.html, model: result.model };
}
