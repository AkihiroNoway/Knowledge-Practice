// クライアント状態(ワークスペースの全データを保持)
import { api } from './api.js';

export const state = {
  ws: localStorage.getItem('apl.ws') === 'sample' ? 'sample' : 'main',
  data: null,
  health: null,
  loadError: null,
};

export const wsPath = (p = '') => `/api/ws/${state.ws}${p}`;

export async function loadHealth() {
  state.health = await api.get('/api/health');
  return state.health;
}

export async function loadData() {
  try {
    state.data = await api.get(wsPath());
    state.loadError = null;
  } catch (e) {
    state.data = null;
    state.loadError = e;
  }
  return state.data;
}

export function setWorkspace(ws) {
  state.ws = ws === 'sample' ? 'sample' : 'main';
  localStorage.setItem('apl.ws', state.ws);
}

// ---- 参照ヘルパー ----
const by = (col, id) => state.data?.[col]?.find((x) => x.id === id) || null;
export const getPrompt = (id) => by('prompts', id);
export const getVersion = (id) => by('versions', id);
export const getExperiment = (id) => by('experiments', id);
export const getRun = (id) => by('runs', id);
export const getRubric = (id) => by('rubrics', id);
export const getSession = (id) => by('blindSessions', id);
export const versionsOf = (promptId) => (state.data?.versions || []).filter((v) => v.promptId === promptId).sort((a, b) => b.versionNo - a.versionNo);
export const latestVersion = (promptId) => versionsOf(promptId)[0] || null;
export const evaluationsOf = (runId) => (state.data?.evaluations || []).filter((e) => e.runId === runId);
export const settings = () => state.data?.settings || {};
export const defaultRubric = () => state.data?.rubrics?.find((r) => r.id === 'rb_default') || state.data?.rubrics?.[0] || null;

export function versionLabel(versionId) {
  const v = getVersion(versionId);
  if (!v) return '(プロンプト未指定)';
  const p = getPrompt(v.promptId);
  return `${p?.title ?? '(削除済み)'} v${v.versionNo}`;
}

/** 実行のタスク種別 */
export function taskTypeOfRun(run) {
  const exp = run.experimentId ? getExperiment(run.experimentId) : null;
  if (exp?.taskType) return exp.taskType;
  const p = getPrompt(run.promptId || getVersion(run.promptVersionId)?.promptId);
  return p?.taskType || '未分類';
}
