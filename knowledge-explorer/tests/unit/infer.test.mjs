import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateData, relationKey } from '../../app/js/model.js';
import { inferLocal } from '../../app/js/infer.js';
import { concept, rel, dataset, loadSample } from './helpers.mjs';

test('定義での言及から前提知識候補、名称包含から上位概念候補、タグから類似候補を推定', () => {
  const d = validateData(dataset([
    concept('a', '探索', { tags: ['x', 'y'] }),
    concept('b', '二分探索', { definition: 'ソート済み配列に対する探索', tags: ['x', 'y'] }),
    concept('c', '配列', {}),
  ])).data;
  const c = inferLocal(d);
  const find = (type, from, to) => c.find((x) => x.type === type && x.from === from && x.to === to);
  assert.ok(find('prerequisite', 'c', 'b'), '配列 → 二分探索 の前提知識候補');
  // 探索 と 二分探索 は複数の根拠があるが、同じ組は最も確信度の高い1件にまとめる
  const ab = c.filter((x) => [x.from, x.to].sort().join() === 'a,b');
  assert.equal(ab.length, 1);
  assert.ok(ab[0].confidence >= 0.4);
  for (const x of c) assert.ok(x.reason && x.confidence >= 0.3 && x.confidence <= 1);
});

test('既存の関係がある組・却下済みの候補は再提案しない', () => {
  const d = validateData(dataset([
    concept('a', '配列'), concept('b', '二分探索', { definition: '配列を使う' }), concept('c', 'ソート', { definition: '配列を並べる' }),
  ], [rel('1', 'similar', 'b', 'a'), rel('2', 'prerequisite', 'a', 'c', { provenance: 'ai', status: 'rejected' })])).data;
  const c = inferLocal(d);
  assert.equal(c.length, 0);
});

test('対象を選択概念に絞れる・件数上限を守る', () => {
  const d = validateData(loadSample()).data;
  const all = inferLocal(d, { maxResults: 1000 });
  const keys = new Set(d.relations.map(relationKey));
  for (const x of all) assert.ok(!keys.has(relationKey(x)));
  assert.ok(inferLocal(d, { maxResults: 5 }).length <= 5);
  const scoped = inferLocal(d, { scopeIds: ['db-index'], maxResults: 1000 });
  for (const x of scoped) assert.ok(x.from === 'db-index' || x.to === 'db-index');
  // 決定的であること
  assert.deepEqual(inferLocal(d), inferLocal(d));
});
