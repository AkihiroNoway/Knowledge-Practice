import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractVariables, renderTemplate, reconcileVariables, resolveValues } from '../../public/js/core/template.js';
import { diffLines, diffStats } from '../../public/js/core/diff.js';
import { mean, stddev, median, cv, round } from '../../public/js/core/stats.js';
import { diceSimilarity, pairwiseSimilarity } from '../../public/js/core/similarity.js';
import { detectSensitive } from '../../public/js/core/sensitive.js';
import { conditionKey, settingsSummary } from '../../public/js/core/condition.js';
import { fenceFor, buildTemplateMarkdown } from '../../public/js/core/export-md.js';

test('extractVariables: 出現順・重複除去・日本語変数・空白許容', () => {
  assert.deepEqual(extractVariables('{{a}} {{ 本文 }} {{a}} {{b-1}}'), ['a', '本文', 'b-1']);
  assert.deepEqual(extractVariables('sys {{x}}', 'body {{y}} {{x}}'), ['x', 'y']);
  assert.deepEqual(extractVariables(''), []);
  assert.deepEqual(extractVariables(null), []);
  assert.deepEqual(extractVariables('{{}} {{a b}} {a}'), [], '不正な記法は変数として扱わない');
});

test('renderTemplate: 展開・未入力の検出・特殊文字', () => {
  const r = renderTemplate('{{a}}と{{b}}と{{a}}', { a: 'X$1', b: '' });
  assert.equal(r.text, 'X$1と{{b}}とX$1');
  assert.deepEqual(r.missing, ['b']);
  assert.deepEqual(r.used, ['a']);
  assert.equal(renderTemplate('{{n}}', { n: 0 }).text, '0', '数値0は有効な値');
  assert.equal(renderTemplate(undefined, {}).text, '');
});

test('reconcileVariables / resolveValues', () => {
  const r = reconcileVariables([{ name: 'a', description: 'd', defaultValue: '1', required: true }, { name: 'old', description: '', defaultValue: '', required: true }], '{{a}} {{new}}');
  assert.deepEqual(r.variables.map((v) => v.name), ['a', 'new']);
  assert.equal(r.variables[0].description, 'd');
  assert.deepEqual(r.unused, ['old']);
  assert.deepEqual(resolveValues([{ name: 'a', defaultValue: 'D' }, { name: 'b', defaultValue: 'E' }], { a: '', b: 'x', c: 'y' }), { a: 'D', b: 'x', c: 'y' });
});

test('diffLines: 追加・削除・同一・空', () => {
  const p = diffLines('a\nb\nc', 'a\nB\nc\nd');
  assert.deepEqual(diffStats(p), { add: 2, del: 1, same: 2 });
  assert.deepEqual(p.map((x) => x.type), ['same', 'del', 'add', 'same', 'add']);
  assert.deepEqual(diffStats(diffLines('', '')), { add: 0, del: 0, same: 1 });
  assert.deepEqual(diffStats(diffLines('x', 'x')), { add: 0, del: 0, same: 1 });
});

test('diffLines: 大きな入力でもフォールバックで完了する', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join('\n');
  const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join('\n');
  const st = diffStats(diffLines(a, b));
  assert.equal(st.add, 3000); assert.equal(st.del, 3000);
});

test('stats: null・NaN除外と境界', () => {
  assert.equal(mean([1, 2, null, NaN, 3]), 2);
  assert.equal(mean([]), null);
  assert.equal(stddev([5]), null);
  assert.equal(round(stddev([2, 4, 4, 4, 5, 5, 7, 9]), 3), 2.138);
  assert.equal(median([3, 1, 2, 4]), 2.5);
  assert.equal(cv([0, 0]), null, '平均0は算出不能');
  assert.equal(round(cv([10, 20]), 3), 0.471);
});

test('diceSimilarity', () => {
  assert.equal(diceSimilarity('', ''), 1);
  assert.equal(diceSimilarity('abc', ''), 0);
  assert.equal(diceSimilarity('同じ文章です', '同じ文章です'), 1);
  const s = diceSimilarity('今日は晴れです', '今日は雨です');
  assert.ok(s > 0.3 && s < 0.9, String(s));
  assert.equal(pairwiseSimilarity(['a', 'b', 'c']).length, 3);
  assert.equal(pairwiseSimilarity(Array.from({ length: 100 }, (_, i) => `t${i}`)).length, 40 * 39 / 2, '上限40件で打ち切る');
});

test('detectSensitive: 代表パターンとマスク', () => {
  const hits = detectSensitive('key=sk-ant-abcdefghijklmnopqrstuvwxyz012345 mail a.b@example.co.jp tel 03-1234-5678');
  const types = hits.map((h) => h.type);
  assert.ok(types.includes('APIキー(OpenAI/Anthropic形式)'));
  assert.ok(types.includes('メールアドレス'));
  assert.ok(types.includes('電話番号'));
  assert.ok(!hits.some((h) => h.sample.includes('abcdefghij')), 'サンプルはマスクされる');
  assert.deepEqual(detectSensitive('普通の文章 2026-12-17'), []);
});

test('conditionKey: 同一条件は同じキー、設定・変数・モデル差は別キー', () => {
  const base = { promptVersionId: 'v1', variables: { b: '2', a: '1' }, provider: 'openai', model: 'GPT', channel: 'web', settings: { temperature: 0.5 } };
  assert.equal(conditionKey(base), conditionKey({ ...base, variables: { a: '1', b: '2' }, model: ' gpt ' }));
  assert.notEqual(conditionKey(base), conditionKey({ ...base, settings: { temperature: 0.7 } }));
  assert.notEqual(conditionKey(base), conditionKey({ ...base, variables: { a: '1', b: '3' } }));
  assert.equal(conditionKey({ ...base, settings: {} }), conditionKey({ ...base, settings: { mode: '' } }), '空の設定値は無視');
  assert.equal(settingsSummary({}), '既定');
  assert.equal(settingsSummary({ temperature: 0, effort: 'high' }), 'temperature=0 / effort=high');
});

test('Markdownテンプレート: フェンス衝突回避・表のエスケープ・サンプル表示', () => {
  assert.equal(fenceFor('no fence'), '```');
  assert.equal(fenceFor('```python\nx\n```'), '````');
  const md = buildTemplateMarkdown({
    prompt: { title: 'T|1', purpose: '目的', taskType: '要約', tags: ['a'] },
    version: { versionNo: 2, status: 'adopted', body: '```\n{{x}}\n```', systemText: 'S', variables: [{ name: 'x', description: 'a|b', required: true, defaultValue: '' }], changeNote: '変更' },
    evidence: { rows: [{ label: 'M', n: 2, evaluatedN: 2, scores: { accuracy: 75 }, duration: 3, fix: null }], criteriaKeys: ['accuracy'], criteriaLabels: { accuracy: '正確性' } },
    workspaceKind: 'sample', generatedAt: '2026-12-17T00:00:00Z',
  });
  assert.match(md, /^---\ntitle: "T\|1"/);
  assert.match(md, /````text\n```\n\{\{x\}\}\n```\n````/);
  assert.match(md, /a\\\|b/);
  assert.match(md, /\| M \| 2 \| 2 \| 75\.0 \| 3\.0 \| — \|/);
  assert.match(md, /data_kind: "sample"/);
  assert.match(md, /status: "採用"/);
});
