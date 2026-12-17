import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateData } from '../../app/js/model.js';
import { exportJSON, parseJSON, exportMarkdown, parseMarkdown, mergeData, learningPathToMarkdown } from '../../app/js/io.js';
import { learningPath } from '../../app/js/graph.js';
import { concept, rel, dataset, loadSample } from './helpers.mjs';

// 比較用: 更新日時と関係の並び順(Markdown は概念ごとにまとめて出力する)の差を除く
const strip = (d) => JSON.parse(JSON.stringify({ ...d, meta: { ...d.meta, updatedAt: 'x' }, relations: d.relations.slice().sort((a, b) => a.id.localeCompare(b.id)) }));

test('JSON: エクスポート→インポートで内容が一致する(サンプル全件)', () => {
  const d = validateData(loadSample()).data;
  const back = parseJSON(exportJSON(d));
  assert.deepEqual(back.errors, []);
  assert.deepEqual(strip(back.data), strip(d));
});

test('JSON: 構文エラー・BOM・概念配列のみの JSON', () => {
  assert.match(parseJSON('{ broken').errors[0], /構文エラー/);
  assert.ok(parseJSON('\uFEFF' + JSON.stringify(dataset([concept('a', 'A')]))).data);
  const arr = parseJSON(JSON.stringify([concept('a', 'A')]));
  assert.equal(arr.data.concepts.length, 1);
});

test('JSON: 部分エクスポートは指定概念間の関係のみ含む', () => {
  const d = validateData(dataset([concept('a', 'A'), concept('b', 'B'), concept('c', 'C')], [rel('1', 'prerequisite', 'a', 'b'), rel('2', 'prerequisite', 'b', 'c')])).data;
  const part = JSON.parse(exportJSON(d, { conceptIds: ['a', 'b'] }));
  assert.equal(part.concepts.length, 2);
  assert.equal(part.relations.length, 1);
});

test('Markdown: エクスポート→インポートで内容が一致する(サンプル全件)', () => {
  const d = validateData(loadSample()).data;
  const md = exportMarkdown(d);
  const back = parseMarkdown(md);
  assert.deepEqual(back.errors, []);
  assert.equal(back.data.concepts.length, d.concepts.length);
  assert.equal(back.data.relations.length, d.relations.length);
  assert.deepEqual(strip(back.data), strip(d));
});

test('Markdown: 本文中の見出し記号・区切り記号・改行を保持する', () => {
  const tricky = concept('t1', 'トリッキー', {
    definition: '# 見出しに見える行\n## これも\n通常の行 | パイプ',
    references: [{ title: 'A | B', author: 'X', url: 'https://example.com/a?b=1|2' }],
    quiz: [{ question: '### Q風の行\n2行目', answer: '#### 解答風', explanation: '' }],
  });
  const d = validateData(dataset([tricky, concept('t2', '相手')], [rel('r1', 'similar', 't1', 't2', { note: 'メモ | 区切り' })])).data;
  const back = parseMarkdown(exportMarkdown(d));
  assert.deepEqual(back.errors, []);
  const c = back.data.concepts[0];
  assert.equal(c.definition, tricky.definition);
  assert.equal(c.references[0].title, 'A | B');
  assert.equal(c.references[0].url, 'https://example.com/a?b=1|2');
  assert.equal(c.quiz[0].question, '### Q風の行\n2行目');
  assert.equal(c.quiz[0].answer, '#### 解答風');
  assert.equal(back.data.relations[0].note, 'メモ | 区切り');
});

test('Markdown: 人が書いた最小形式(ID 省略・日本語の種別名)を取り込める', () => {
  const md = [
    '# 集合', '', '## 定義', '', 'ものの集まり。', '',
    '# 写像', '- ID: map', '- 理解度: 2', '- タグ: 数学, 基礎', '', '## 関係', '', '- 応用 → md-', '',
  ].join('\n');
  const r1 = parseMarkdown(md);
  assert.ok(r1.errors.length > 0, '存在しない ID への関係はエラー');
  const md2 = md.replace('- 応用 → md-', '- 類似 → map');
  const bad = parseMarkdown(md2);
  assert.match(bad.errors.join(), /自己参照/);
  const md3 = ['# 集合', '- ID: set', '', '# 写像', '- ID: map', '- 理解度: 2', '', '## 関係', '', '- 前提知識 → set', '- 類似 -> set | 出典=ai | 確信度=0.5'].join('\n');
  // 「写像 → 集合 の前提知識」は from=写像 の意味になるため、ここでは向きの確認のみ行う
  const ok = parseMarkdown(md3);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.data.concepts[1].understanding, 2);
  assert.equal(ok.data.relations[0].from, 'map');
  assert.equal(ok.data.relations[1].provenance, 'ai');
  assert.equal(ok.data.relations[1].status, 'unverified');
  assert.equal(ok.data.relations[1].confidence, 0.5);
  const noId = parseMarkdown('# Hello World\n\n## 定義\n\nx\n');
  assert.equal(noId.data.concepts[0].id, 'md-hello-world');
  assert.ok(noId.warnings.some((w) => w.includes('割り当て')));
});

test('Markdown: 異常系(空・閉じないフロントマター・未知の種別)', () => {
  assert.match(parseMarkdown('').errors[0], /見つかりません/);
  assert.match(parseMarkdown('---\nformat: x\n').errors[0], /閉じられていません/);
  assert.match(parseMarkdown('# A\n- ID: a\n## 関係\n- 親友 → a\n').errors[0], /未定義/);
  assert.match(parseMarkdown('# A\n- ID: a\n## 関係\n- 書式違い\n').errors[0], /書式が不正/);
});

test('統合: 既存優先 / 上書き / 全置換 と ID 衝突の回避', () => {
  const cur = validateData(dataset([concept('a', 'A'), concept('b', 'B')], [rel('r1', 'prerequisite', 'a', 'b')])).data;
  const inc = validateData(dataset([concept('a', 'A2'), concept('c', 'C')], [rel('r1', 'prerequisite', 'a', 'c'), rel('r2', 'prerequisite', 'b', 'c')].slice(0, 1))).data;
  const skip = mergeData(cur, inc, { conflict: 'skip' });
  assert.equal(skip.data.concepts.find((c) => c.id === 'a').name, 'A');
  assert.equal(skip.report.added, 1);
  assert.equal(skip.report.skipped, 1);
  assert.equal(skip.data.relations.length, 2);
  assert.ok(skip.data.relations.some((r) => r.id === 'r1-2'), '関係 ID の衝突は別名にする');
  const over = mergeData(cur, inc, { conflict: 'overwrite' });
  assert.equal(over.data.concepts.find((c) => c.id === 'a').name, 'A2');
  assert.equal(over.report.updated, 1);
  const rep = mergeData(cur, inc, { mode: 'replace' });
  assert.deepEqual(rep.data.concepts.map((c) => c.id), ['a', 'c']);
  assert.notEqual(rep.data, inc, '入力を直接共有しない');
});

test('統合: 同じ関係は重複登録しない', () => {
  const d = validateData(loadSample()).data;
  const m = mergeData(d, d, { conflict: 'skip' });
  assert.equal(m.data.relations.length, d.relations.length);
  assert.equal(m.report.relationsSkipped, d.relations.length);
});

test('学習順序を Markdown に出力できる', () => {
  const d = validateData(loadSample()).data;
  const md = learningPathToMarkdown(d, learningPath(d, 'db-btree'), {});
  assert.match(md, /^# 学習順序: B\+木/);
  assert.match(md, /【目標】B\+木/);
});

test('USER_GUIDE.md の Markdown 記述例がそのまま取り込める', async () => {
  const { readFileSync } = await import('node:fs');
  const guide = readFileSync(new URL('../../USER_GUIDE.md', import.meta.url), 'utf8');
  const i = guide.indexOf('```markdown') + '```markdown\n'.length;
  const example = guide.slice(i, guide.indexOf('```', i));
  const r = parseMarkdown(example);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.data.concepts.map((c) => c.id), ['set', 'map']);
  assert.deepEqual(r.data.relations.map((x) => `${x.type}:${x.from}->${x.to}`), ['prerequisite:set->map']);
  assert.equal(r.data.concepts[0].quiz[0].answer, '2');
});
