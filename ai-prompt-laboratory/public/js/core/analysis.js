// 評価・適性分析・再現性分析(純粋関数)
import { mean, stddev, cv, groupBy, nums } from './stats.js';
import { pairwiseSimilarity } from './similarity.js';
import { conditionKey, settingsSummary } from './condition.js';
import { providerLabel } from './constants.js';

/** 尺度値を 0〜100 に正規化 */
export function normalizeScore(value, min = 1, max = 5) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (max <= min) return null;
  const v = Math.min(max, Math.max(min, value));
  return ((v - min) / (max - min)) * 100;
}

export function buildIndex(data) {
  const byId = (arr) => new Map((arr || []).map((x) => [x.id, x]));
  return {
    prompts: byId(data.prompts),
    versions: byId(data.versions),
    experiments: byId(data.experiments),
    rubrics: byId(data.rubrics),
    runs: byId(data.runs),
    evalsByRun: groupBy(data.evaluations || [], (e) => e.runId),
  };
}

/** 実行のタスク種別(実験の指定 > プロンプトの指定) */
export function runTaskType(run, idx) {
  const exp = run.experimentId ? idx.experiments.get(run.experimentId) : null;
  if (exp?.taskType) return exp.taskType;
  const ver = idx.versions.get(run.promptVersionId);
  const prompt = idx.prompts.get(run.promptId || ver?.promptId);
  return prompt?.taskType || '未分類';
}

/** 1実行の観点別スコア(複数評価者の平均, 0〜100) */
export function runScores(run, idx) {
  const evals = idx.evalsByRun.get(run.id) || [];
  const acc = {};
  for (const ev of evals) {
    const rubric = idx.rubrics.get(ev.rubricId);
    const min = rubric?.scaleMin ?? 1, max = rubric?.scaleMax ?? 5;
    for (const [key, val] of Object.entries(ev.scores || {})) {
      const n = normalizeScore(val, min, max);
      if (n === null) continue;
      (acc[key] ||= []).push(n);
    }
  }
  const scores = {};
  for (const [k, arr] of Object.entries(acc)) scores[k] = mean(arr);
  return { scores, evalCount: evals.length };
}

/** 重み付き平均。利用可能な観点のみで計算し、重みの充足率(coverage)も返す */
export function weightedScore(scores, weights = {}) {
  let wsum = 0, total = 0, wAll = 0;
  for (const [k, w] of Object.entries(weights)) {
    const weight = Number(w) || 0;
    if (weight <= 0) continue;
    wAll += weight;
    if (typeof scores[k] === 'number') { total += scores[k] * weight; wsum += weight; }
  }
  if (wsum === 0) return { score: null, coverage: 0 };
  return { score: total / wsum, coverage: wAll ? wsum / wAll : 0 };
}

export function groupKeyOf(run, idx, by) {
  switch (by) {
    case 'provider': return { key: run.provider, label: providerLabel(run.provider) };
    case 'version': {
      const v = idx.versions.get(run.promptVersionId);
      const p = idx.prompts.get(v?.promptId || run.promptId);
      return { key: run.promptVersionId || '-', label: v ? `${p?.title ?? '(削除済み)'} v${v.versionNo}` : '(プロンプト未指定)' };
    }
    case 'model+version': {
      const v = idx.versions.get(run.promptVersionId);
      return { key: `${run.provider}|${(run.model || '').toLowerCase()}|${run.promptVersionId}`, label: `${providerLabel(run.provider)} / ${run.model} × v${v?.versionNo ?? '-'}` };
    }
    case 'model':
    default:
      return { key: `${run.provider}|${(run.model || '').trim().toLowerCase()}`, label: `${providerLabel(run.provider)} / ${run.model}` };
  }
}

/** 実行群の要約 */
export function summarizeRuns(runs, idx, criteriaKeys) {
  const per = runs.map((r) => ({ run: r, ...runScores(r, idx) }));
  const evaluated = per.filter((p) => p.evalCount > 0);
  const scores = {}, scoreN = {};
  for (const k of criteriaKeys) {
    const arr = nums(evaluated.map((p) => p.scores[k]));
    scores[k] = arr.length ? mean(arr) : null;
    scoreN[k] = arr.length;
  }
  return {
    n: runs.length,
    evaluatedN: evaluated.length,
    errorN: runs.filter((r) => r.status === 'error').length,
    scores, scoreN,
    cost: mean(runs.map((r) => r.cost)),
    costN: nums(runs.map((r) => r.cost)).length,
    duration: mean(runs.map((r) => r.durationSec)),
    durationN: nums(runs.map((r) => r.durationSec)).length,
    fix: mean(runs.map((r) => r.fixMinutes)),
    fixN: nums(runs.map((r) => r.fixMinutes)).length,
    tokensOut: mean(runs.map((r) => r.outputTokens)),
  };
}

/** 制約判定。値が未記録の制約は「不明」として扱う */
export function checkConstraints(summary, constraints = {}) {
  const issues = [], unknown = [];
  const chk = (limit, value, label) => {
    if (limit === undefined || limit === null || limit === '') return;
    if (value === null || value === undefined) { unknown.push(label); return; }
    if (value > Number(limit)) issues.push(label);
  };
  chk(constraints.maxCost, summary.cost, 'コスト');
  chk(constraints.maxDurationSec, summary.duration, '所要時間');
  chk(constraints.maxFixMinutes, summary.fix, '修正工数');
  if (constraints.minScores) {
    for (const [k, min] of Object.entries(constraints.minScores)) {
      if (min === '' || min === null || min === undefined) continue;
      const v = summary.scores[k];
      if (v === null || v === undefined) unknown.push(k);
      else if (v < Number(min)) issues.push(k);
    }
  }
  return { ok: issues.length === 0, issues, unknown };
}

/**
 * 用途別の適性表。総合順位を1つに決めず、用途プロファイル(重み)と制約ごとに並べる。
 * @param {object} data ワークスペース全体
 * @param {object} opt {taskType, groupBy, profile:{weights,constraints}, criteriaKeys, experimentId, minEvaluated}
 */
export function suitability(data, opt = {}) {
  const idx = buildIndex(data);
  const criteriaKeys = opt.criteriaKeys || collectCriteriaKeys(data);
  const runs = (data.runs || []).filter((r) => {
    if (opt.taskType && runTaskType(r, idx) !== opt.taskType) return false;
    if (opt.experimentId && r.experimentId !== opt.experimentId) return false;
    if (opt.provider && r.provider !== opt.provider) return false;
    if (opt.promptId) { const v = idx.versions.get(r.promptVersionId); if ((r.promptId || v?.promptId) !== opt.promptId) return false; }
    return true;
  });
  const groups = new Map();
  for (const r of runs) {
    const g = groupKeyOf(r, idx, opt.groupBy || 'model');
    if (!groups.has(g.key)) groups.set(g.key, { ...g, runs: [] });
    groups.get(g.key).runs.push(r);
  }
  const weights = opt.profile?.weights || {};
  const constraints = { ...(opt.profile?.constraints || {}), ...(opt.constraints || {}) };
  const minEvaluated = opt.minEvaluated ?? 3;
  const rows = [...groups.values()].map((g) => {
    const s = summarizeRuns(g.runs, idx, criteriaKeys);
    const ws = weightedScore(s.scores, weights);
    const cons = checkConstraints(s, constraints);
    return { key: g.key, label: g.label, ...s, profileScore: ws.score, profileCoverage: ws.coverage, constraint: cons, lowSample: s.evaluatedN < minEvaluated };
  });
  rows.sort((a, b) => {
    if (a.constraint.ok !== b.constraint.ok) return a.constraint.ok ? -1 : 1;
    return (b.profileScore ?? -1) - (a.profileScore ?? -1);
  });
  return { rows, criteriaKeys, runCount: runs.length };
}

/** タスク種別 × グループのマトリクス */
export function taskMatrix(data, opt = {}) {
  const idx = buildIndex(data);
  const criteriaKeys = collectCriteriaKeys(data);
  const metric = opt.metric || 'profile';
  const cells = new Map();
  const taskTypes = new Set(), groupLabels = new Map();
  for (const r of data.runs || []) {
    const t = runTaskType(r, idx);
    const g = groupKeyOf(r, idx, opt.groupBy || 'model');
    taskTypes.add(t); groupLabels.set(g.key, g.label);
    const k = t + '\u0000' + g.key;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(r);
  }
  const out = {};
  for (const [k, runs] of cells) {
    const s = summarizeRuns(runs, idx, criteriaKeys);
    let value = null, n = s.evaluatedN;
    if (metric === 'profile') value = weightedScore(s.scores, opt.profile?.weights || {}).score;
    else if (metric === 'cost') { value = s.cost; n = s.costN; }
    else if (metric === 'duration') { value = s.duration; n = s.durationN; }
    else if (metric === 'fix') { value = s.fix; n = s.fixN; }
    else { value = s.scores[metric] ?? null; n = s.scoreN[metric] ?? 0; }
    out[k] = { value, n, runs: s.n };
  }
  return {
    taskTypes: [...taskTypes].sort((a, b) => a.localeCompare(b, 'ja')),
    groups: [...groupLabels.entries()].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label, 'ja')),
    cell: (task, groupKey) => out[task + '\u0000' + groupKey] || null,
    metric,
  };
}

export function collectCriteriaKeys(data) {
  const keys = [];
  for (const r of data.rubrics || []) for (const c of r.criteria || []) if (!keys.includes(c.key)) keys.push(c.key);
  return keys;
}

export function criteriaLabelMap(data) {
  const m = {};
  for (const r of data.rubrics || []) for (const c of r.criteria || []) if (!m[c.key]) m[c.key] = c.label;
  return m;
}

/** 判定区分 */
export function similarityGrade(sim) {
  if (sim === null || sim === undefined) return '—';
  if (sim >= 0.8) return '高';
  if (sim >= 0.6) return '中';
  return '低';
}

/**
 * 再現性分析: 同一条件の実行(成功分)が2件以上あるグループについて、
 * 出力類似度・評価スコアのばらつき・所要時間/コストの変動を算出する。
 */
export function reproducibility(data, opt = {}) {
  const idx = buildIndex(data);
  const criteriaKeys = collectCriteriaKeys(data);
  const runs = (data.runs || []).filter((r) => r.status !== 'error' && (!opt.experimentId || r.experimentId === opt.experimentId));
  const groups = groupBy(runs, conditionKey);
  const rows = [];
  for (const [key, list] of groups) {
    const first = list[0];
    const v = idx.versions.get(first.promptVersionId);
    const p = idx.prompts.get(v?.promptId || first.promptId);
    const sims = list.length >= 2 ? pairwiseSimilarity(list.map((r) => r.output || '')) : [];
    const overall = list.map((r) => {
      const { scores } = runScores(r, idx);
      return mean(criteriaKeys.map((k) => scores[k]));
    });
    rows.push({
      key,
      runIds: list.map((r) => r.id),
      n: list.length,
      provider: first.provider,
      model: first.model,
      channel: first.channel,
      settingsText: settingsSummary(first.settings),
      variables: first.variables || {},
      promptLabel: v ? `${p?.title ?? '(削除済み)'} v${v.versionNo}` : '(プロンプト未指定)',
      simMean: sims.length ? mean(sims) : null,
      simMin: sims.length ? Math.min(...sims) : null,
      grade: similarityGrade(sims.length ? mean(sims) : null),
      scoreSD: stddev(overall),
      scoreMean: mean(overall),
      scoredN: nums(overall).length,
      durationCV: cv(list.map((r) => r.durationSec)),
      costCV: cv(list.map((r) => r.cost)),
      lengthCV: cv(list.map((r) => (r.output || '').length)),
    });
  }
  rows.sort((a, b) => b.n - a.n || (a.simMean ?? 2) - (b.simMean ?? 2));
  return { rows, testable: rows.filter((r) => r.n >= 2), single: rows.filter((r) => r.n < 2) };
}

/** 費用・時間・工数の集計 */
export function costSummary(data, by = 'model') {
  const idx = buildIndex(data);
  const groups = new Map();
  for (const r of data.runs || []) {
    const g = groupKeyOf(r, idx, by);
    if (!groups.has(g.key)) groups.set(g.key, { ...g, runs: [] });
    groups.get(g.key).runs.push(r);
  }
  return [...groups.values()].map((g) => {
    const costs = nums(g.runs.map((r) => r.cost));
    return {
      label: g.label,
      n: g.runs.length,
      costTotal: costs.length ? costs.reduce((a, b) => a + b, 0) : null,
      costMean: mean(costs),
      durationMean: mean(g.runs.map((r) => r.durationSec)),
      fixMean: mean(g.runs.map((r) => r.fixMinutes)),
      fixTotal: nums(g.runs.map((r) => r.fixMinutes)).reduce((a, b) => a + b, 0),
      tokensIn: mean(g.runs.map((r) => r.inputTokens)),
      tokensOut: mean(g.runs.map((r) => r.outputTokens)),
    };
  }).sort((a, b) => a.label.localeCompare(b.label, 'ja'));
}

/** 単価表からコストを算出(単価は100万トークンあたり) */
export function estimateCost(prices = [], provider, model, inputTokens, outputTokens) {
  const m = (model || '').trim().toLowerCase();
  const p = prices.find((x) => x.provider === provider && (x.model || '').trim().toLowerCase() === m);
  if (!p) return null;
  const i = Number(inputTokens) || 0, o = Number(outputTokens) || 0;
  if (!i && !o) return null;
  return (i * (Number(p.inputPer1M) || 0) + o * (Number(p.outputPer1M) || 0)) / 1_000_000;
}

/** 実験の計画セル(版 × 変数セット × 対象モデル × 反復) と実績の対応 */
export function experimentPlan(exp, runs) {
  const cells = [];
  const reps = Math.max(1, exp.repetitions || 1);
  const sets = exp.variableSets?.length ? exp.variableSets : [{ id: '_none', label: '(変数なし)', values: {} }];
  const targets = exp.targets?.length ? exp.targets : [];
  const expRuns = runs.filter((r) => r.experimentId === exp.id);
  for (const vid of exp.promptVersionIds || []) {
    for (const vs of sets) {
      for (const t of targets) {
        const done = expRuns.filter((r) => r.promptVersionId === vid && (r.variableSetId || '_none') === vs.id && r.targetId === t.id);
        cells.push({ versionId: vid, variableSet: vs, target: t, planned: reps, done: done.length, runIds: done.map((r) => r.id) });
      }
    }
  }
  const planned = cells.reduce((s, c) => s + c.planned, 0);
  const done = cells.reduce((s, c) => s + Math.min(c.done, c.planned), 0);
  return { cells, planned, done, extraRuns: expRuns.filter((r) => !cells.some((c) => c.runIds.includes(r.id))) };
}
