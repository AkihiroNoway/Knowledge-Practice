import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateData, normalizeConcept, normalizeRelation, validateConcept, isValidId, relationKey, relationTrust, LIMITS, generateId, emptyData } from '../../app/js/model.js';
import { concept, rel, dataset } from './helpers.mjs';

test('正常系: 最小限のデータを正規化して受け付ける', () => {
  const r = validateData(dataset([concept('a', 'A'), concept('b', 'B')], [rel('r1', 'prerequisite', 'a', 'b')]));
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.concepts.length, 2);
  assert.equal(r.data.concepts[0].understanding, 0);
  assert.equal(r.data.concepts[0].origin, 'user');
  assert.equal(r.data.relations[0].provenance, 'human');
  assert.equal(r.data.relations[0].status, 'verified');
  assert.equal(r.data.domains.length, 4, '分野未指定なら既定の4分野');
});

test('AI推定の関係は既定で未検証になる', () => {
  const r = normalizeRelation({ id: 'x', type: 'similar', from: 'a', to: 'b', provenance: 'ai', confidence: 0.4 });
  assert.equal(r.status, 'unverified');
  assert.equal(relationTrust(r), 'ai-unverified');
  assert.equal(relationTrust({ ...r, status: 'verified' }), 'ai-verified');
  assert.equal(relationTrust({ ...r, status: 'rejected' }), 'rejected');
});

test('異常系: 必須項目・参照整合性・自己参照・未知の種別', () => {
  const r = validateData(dataset([concept('a', ''), concept('b', 'B')], [
    rel('r1', 'prerequisite', 'b', 'zzz'),
    rel('r2', 'prerequisite', 'b', 'b'),
    rel('r3', 'unknown', 'b', 'b'),
  ]));
  assert.equal(r.data, null);
  const all = r.errors.join('\n');
  assert.match(all, /名称は必須/);
  assert.match(all, /終点概念「zzz」が存在しません/);
  assert.match(all, /自己参照/);
  assert.match(all, /関係種別「unknown」は未定義/);
});

test('異常系: ID 重複と不正 ID', () => {
  const r = validateData(dataset([concept('a', 'A'), concept('a', 'A2'), concept('不正 id', 'X')]));
  assert.equal(r.data, null);
  assert.match(r.errors.join('\n'), /重複/);
  assert.match(r.errors.join('\n'), /ID「不正 id」が不正/);
});

test('異常系: 形式違い・新しすぎる schemaVersion・配列でない入力', () => {
  assert.match(validateData({ format: 'other', concepts: [] }).errors[0], /対応していません/);
  assert.match(validateData({ schemaVersion: 99, concepts: [] }).errors[0], /新しい/);
  assert.equal(validateData([]).data, null);
  assert.equal(validateData(null).data, null);
  assert.match(validateData({}).errors.join(), /concepts/);
});

test('境界値: 理解度 0 と 5 は可、-1 と 6 は不可、小数は切り捨て', () => {
  for (const [u, ok] of [[0, true], [5, true], [-1, false], [6, false]]) {
    const c = normalizeConcept(concept('a', 'A', { understanding: u }));
    assert.equal(validateConcept(c).length === 0, ok, `understanding=${u}`);
  }
  assert.equal(normalizeConcept({ understanding: 2.9 }).understanding, 2);
  assert.equal(normalizeConcept({ understanding: 'abc' }).understanding, 0);
});

test('境界値: 名称は100文字まで、ID は80文字まで', () => {
  const ok = normalizeConcept(concept('a', 'あ'.repeat(LIMITS.nameMax)));
  assert.deepEqual(validateConcept(ok), []);
  const ng = normalizeConcept(concept('a', 'あ'.repeat(LIMITS.nameMax + 1)));
  assert.equal(validateConcept(ng).length, 1);
  assert.equal(isValidId('a'.repeat(80)), true);
  assert.equal(isValidId('a'.repeat(81)), false);
  assert.equal(isValidId(''), false);
  assert.equal(isValidId('-a'), false);
});

test('入力検証: 参考文献 URL は http(s) のみ、確認問題は問題文必須', () => {
  const c = normalizeConcept(concept('a', 'A', { references: [{ title: 't', url: 'javascript:alert(1)' }, { title: '' }], quiz: [{ answer: 'x' }] }));
  const errs = validateConcept(c).join('\n');
  assert.match(errs, /http\(s\)/);
  assert.match(errs, /タイトルは必須/);
  assert.match(errs, /問題文は必須/);
});

test('タグ・別名は文字列でも配列でも受け付け、重複と空白を除去する', () => {
  const c = normalizeConcept({ tags: 'a, b、a ,, c', aliases: [' x ', 'x', ''] });
  assert.deepEqual(c.tags, ['a', 'b', 'c']);
  assert.deepEqual(c.aliases, ['x']);
});

test('重複関係は警告付きで除外し、対称関係は向きを問わず同一とみなす', () => {
  const r = validateData(dataset([concept('a', 'A'), concept('b', 'B')], [
    rel('r1', 'similar', 'a', 'b'), rel('r2', 'similar', 'b', 'a'), rel('r3', 'prerequisite', 'a', 'b'), rel('r4', 'prerequisite', 'b', 'a'),
  ]));
  assert.equal(r.data.relations.length, 3);
  assert.equal(r.warnings.length, 1);
  assert.equal(relationKey({ type: 'similar', from: 'b', to: 'a' }), relationKey({ type: 'similar', from: 'a', to: 'b' }));
  assert.notEqual(relationKey({ type: 'cause', from: 'b', to: 'a' }), relationKey({ type: 'cause', from: 'a', to: 'b' }));
});

test('確信度は 0〜1 のみ許可', () => {
  const base = [concept('a', 'A'), concept('b', 'B')];
  assert.ok(validateData(dataset(base, [rel('r', 'similar', 'a', 'b', { provenance: 'ai', confidence: 1 })])).data);
  assert.equal(validateData(dataset(base, [rel('r', 'similar', 'a', 'b', { confidence: 1.01 })])).data, null);
  assert.equal(validateData(dataset(base, [rel('r', 'similar', 'a', 'b', { confidence: 'x' })])).data, null);
});

test('未定義の分野は警告して自動追加する', () => {
  const r = validateData(dataset([concept('a', 'A', { domain: 'physics' })]));
  assert.ok(r.data.domains.some((d) => d.id === 'physics'));
  assert.equal(r.warnings.length, 1);
});

test('generateId は既存 ID と衝突しない / emptyData は妥当', () => {
  const used = new Set();
  for (let i = 0; i < 200; i++) { const id = generateId('c', (x) => used.has(x)); assert.ok(isValidId(id)); assert.ok(!used.has(id)); used.add(id); }
  assert.ok(validateData(emptyData()).data);
});
