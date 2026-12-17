import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateData, CONCEPT_TEXT_FIELDS } from '../../app/js/model.js';
import { detectCycles, learningPath } from '../../app/js/graph.js';
import { loadSample } from './helpers.mjs';

const raw = loadSample();
const { data, errors, warnings } = validateData(raw);

test('サンプルデータは検証エラー・警告がない', () => {
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('4分野それぞれに概念があり、すべてサンプル区分', () => {
  for (const d of ['cs', 'network', 'database', 'math']) assert.ok(data.concepts.filter((c) => c.domain === d).length >= 10, d);
  assert.ok(data.concepts.every((c) => c.origin === 'sample'));
  assert.ok(data.relations.every((r) => r.origin === 'sample'));
});

test('各概念に定義・原理・具体例・使用条件・誤解・参考文献・確認問題がある', () => {
  for (const c of data.concepts) {
    for (const f of CONCEPT_TEXT_FIELDS.filter((x) => x.key !== 'formulas')) assert.ok(c[f.key], `${c.name} の${f.label}`);
    assert.ok(c.references.length >= 1, `${c.name} の参考文献`);
    assert.ok(c.quiz.length >= 1 && c.quiz.every((q) => q.question && q.answer), `${c.name} の確認問題`);
  }
});

test('7種類すべての関係と、AI推定(未検証・検証済み・却下)の例を含む', () => {
  const types = new Set(data.relations.map((r) => r.type));
  assert.equal(types.size, 7);
  const ai = data.relations.filter((r) => r.provenance === 'ai');
  assert.ok(ai.some((r) => r.status === 'unverified'));
  assert.ok(ai.some((r) => r.status === 'verified'));
  assert.ok(ai.some((r) => r.status === 'rejected'));
});

test('前提知識に循環がなく、全概念で学習順序を計算できる', () => {
  assert.deepEqual(detectCycles(data, { types: ['prerequisite', 'component', 'hypernym'] }), []);
  for (const c of data.concepts) {
    const p = learningPath(data, c.id, { types: ['prerequisite', 'component', 'hypernym'] });
    assert.equal(p.steps.at(-1).id, c.id);
  }
});
