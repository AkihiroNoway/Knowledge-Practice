import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScore, weightedScore, suitability, taskMatrix, reproducibility, checkConstraints, estimateCost, experimentPlan, costSummary } from '../../public/js/core/analysis.js';
import { DEFAULT_CRITERIA } from '../../public/js/core/constants.js';

const rubric = { id: 'rb', scaleMin: 1, scaleMax: 5, criteria: DEFAULT_CRITERIA };
function fixture() {
  const runs = [], evaluations = [];
  const add = (id, provider, model, vid, scores, extra = {}) => {
    runs.push({ id, provider, model, promptVersionId: vid, promptId: 'p1', channel: 'web', settings: {}, variables: {}, output: extra.output ?? `out ${id}`, status: 'ok', executedAt: '2026-12-01T00:00:00Z', ...extra });
    if (scores) evaluations.push({ id: 'e' + id, runId: id, rubricId: 'rb', scores });
  };
  // A: 正確性が高いが修正工数大 / B: 完成度・修正工数が良い
  add('a1', 'openai', 'A', 'v1', { accuracy: 5, completeness: 2, instruction: 3 }, { fixMinutes: 30, cost: 10, durationSec: 5, output: '同じ出力です' });
  add('a2', 'openai', 'A', 'v1', { accuracy: 5, completeness: 2, instruction: 3 }, { fixMinutes: 20, cost: 10, durationSec: 7, output: '同じ出力です' });
  add('b1', 'anthropic', 'B', 'v1', { accuracy: 3, completeness: 5, instruction: 5 }, { fixMinutes: 2, cost: 20, durationSec: 10, output: 'まったく違う内容' });
  add('b2', 'anthropic', 'B', 'v1', { accuracy: 3, completeness: 5, instruction: 5 }, { fixMinutes: 4, cost: 20, durationSec: 10, output: 'ほかの回答テキスト' });
  add('c1', 'google', 'C', 'v1', null, { status: 'error', output: '' });
  return {
    prompts: [{ id: 'p1', title: 'P', taskType: '要約' }],
    versions: [{ id: 'v1', promptId: 'p1', versionNo: 1 }],
    experiments: [], rubrics: [rubric], runs, evaluations, blindSessions: [],
    settings: { prices: [{ provider: 'openai', model: 'A', inputPer1M: 100, outputPer1M: 400 }] },
  };
}

test('normalizeScore: 範囲外は丸め、不正値は null', () => {
  assert.equal(normalizeScore(1), 0); assert.equal(normalizeScore(5), 100); assert.equal(normalizeScore(3), 50);
  assert.equal(normalizeScore(9), 100); assert.equal(normalizeScore(null), null); assert.equal(normalizeScore(3, 5, 5), null);
});

test('weightedScore: 未評価観点は除外し充足率を返す', () => {
  const r = weightedScore({ accuracy: 100, logic: null }, { accuracy: 1, logic: 1, coverage: 0 });
  assert.equal(r.score, 100); assert.equal(r.coverage, 0.5);
  assert.deepEqual(weightedScore({}, { a: 1 }), { score: null, coverage: 0 });
});

test('suitability: 用途プロファイルで順位が入れ替わる(単一順位ではない)', () => {
  const d = fixture();
  const acc = suitability(d, { profile: { weights: { accuracy: 1 } } });
  const del = suitability(d, { profile: { weights: { completeness: 1, instruction: 1 } } });
  assert.equal(acc.rows[0].label, 'ChatGPT / A');
  assert.equal(del.rows[0].label, 'Claude / B');
  const a = acc.rows.find((r) => r.label === 'ChatGPT / A');
  assert.equal(a.n, 2); assert.equal(a.evaluatedN, 2); assert.equal(a.fix, 25); assert.equal(a.lowSample, true);
  const c = acc.rows.find((r) => r.label === 'Gemini / C');
  assert.equal(c.errorN, 1); assert.equal(c.profileScore, null);
});

test('suitability: 制約超過の候補は後ろに回る・未記録は不明扱い', () => {
  const d = fixture();
  const r = suitability(d, { profile: { weights: { accuracy: 1 }, constraints: { maxFixMinutes: 10 } } });
  assert.equal(r.rows[0].label, 'Claude / B');
  assert.deepEqual(r.rows.find((x) => x.label === 'ChatGPT / A').constraint.issues, ['修正工数']);
  assert.deepEqual(r.rows.find((x) => x.label === 'Gemini / C').constraint.unknown, ['修正工数']);
  assert.deepEqual(checkConstraints({ cost: 5, scores: {} }, { maxCost: 5 }), { ok: true, issues: [], unknown: [] }, '境界値(等しい)は適合');
});

test('taskMatrix: タスク種別×モデルのセルと件数', () => {
  const m = taskMatrix(fixture(), { metric: 'accuracy' });
  assert.deepEqual(m.taskTypes, ['要約']);
  const cell = m.cell('要約', 'openai|a');
  assert.equal(cell.value, 100); assert.equal(cell.n, 2);
  assert.equal(taskMatrix(fixture(), { metric: 'fix' }).cell('要約', 'anthropic|b').value, 3);
});

test('reproducibility: 同一条件を集約しエラーは除外', () => {
  const r = reproducibility(fixture());
  assert.equal(r.testable.length, 2);
  const a = r.testable.find((x) => x.model === 'A');
  assert.equal(a.simMean, 1); assert.equal(a.grade, '高'); assert.equal(a.scoreSD, 0);
  const b = r.testable.find((x) => x.model === 'B');
  assert.ok(b.simMean < 0.6); assert.equal(b.grade, '低');
  assert.ok(!r.rows.some((x) => x.model === 'C'));
});

test('estimateCost: 単価表(100万トークンあたり)', () => {
  const prices = fixture().settings.prices;
  assert.equal(estimateCost(prices, 'openai', ' a ', 1000, 500), 0.3);
  assert.equal(estimateCost(prices, 'openai', 'X', 1000, 500), null);
  assert.equal(estimateCost(prices, 'openai', 'A', 0, 0), null);
});

test('experimentPlan: 計画数・実績・計画外', () => {
  const exp = { id: 'x', promptVersionIds: ['v1', 'v2'], variableSets: [], targets: [{ id: 't1' }, { id: 't2' }], repetitions: 3 };
  const runs = [
    { id: 'r1', experimentId: 'x', promptVersionId: 'v1', variableSetId: '_none', targetId: 't1' },
    { id: 'r2', experimentId: 'x', promptVersionId: 'v1', variableSetId: '', targetId: 't1' },
    { id: 'r3', experimentId: 'x', promptVersionId: 'v9', targetId: 't1' },
    { id: 'r4', experimentId: 'y', promptVersionId: 'v1', targetId: 't1' },
  ];
  const p = experimentPlan(exp, runs);
  assert.equal(p.planned, 12); assert.equal(p.done, 2); assert.equal(p.extraRuns.length, 1);
});

test('costSummary', () => {
  const rows = costSummary(fixture());
  const a = rows.find((r) => r.label === 'ChatGPT / A');
  assert.equal(a.costTotal, 20); assert.equal(a.fixTotal, 50); assert.equal(a.durationMean, 6);
});
