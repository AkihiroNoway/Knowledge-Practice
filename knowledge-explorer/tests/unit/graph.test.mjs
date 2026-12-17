import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateData } from '../../app/js/model.js';
import { extractPrerequisites, learningPath, detectCycles, buildTree, neighborhood, relationsOf, stronglyConnectedComponents } from '../../app/js/graph.js';
import { concept, rel, dataset } from './helpers.mjs';

const mk = (concepts, relations) => validateData(dataset(concepts, relations)).data;

// a → b → d, a → c → d, d → e(前提知識)
const diamond = () => mk(
  ['a', 'b', 'c', 'd', 'e'].map((x) => concept(x, x.toUpperCase())),
  [rel('1', 'prerequisite', 'a', 'b'), rel('2', 'prerequisite', 'a', 'c'), rel('3', 'prerequisite', 'b', 'd'), rel('4', 'prerequisite', 'c', 'd'), rel('5', 'prerequisite', 'd', 'e')],
);

test('前提知識を推移的に抽出する', () => {
  const r = extractPrerequisites(diamond(), 'e');
  assert.deepEqual([...r.nodes].sort(), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(r.distance.get('a'), 3);
});

test('学習順序はトポロジカル順で、目標が最後', () => {
  const p = learningPath(diamond(), 'e');
  const order = p.steps.map((s) => s.id);
  assert.deepEqual(order, ['a', 'b', 'c', 'd', 'e']);
  const pos = Object.fromEntries(order.map((id, i) => [id, i]));
  for (const [f, t] of [['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd'], ['d', 'e']]) assert.ok(pos[f] < pos[t], `${f} は ${t} より前`);
  assert.equal(p.steps.at(-1).isTarget, true);
  assert.equal(p.totalPrerequisites, 4);
  assert.deepEqual(p.steps.map((s) => s.level), [0, 1, 1, 2, 3]);
});

test('前提知識のない概念は目標のみ', () => {
  const p = learningPath(diamond(), 'a');
  assert.equal(p.steps.length, 1);
  assert.equal(p.totalPrerequisites, 0);
});

test('存在しない概念を指定すると例外', () => {
  assert.throws(() => learningPath(diamond(), 'zzz'), /存在しません/);
});

test('未検証の関係を除外できる・却下は常に除外', () => {
  const d = mk(['a', 'b', 'c'].map((x) => concept(x)), [
    rel('1', 'prerequisite', 'a', 'c', { provenance: 'ai' }),
    rel('2', 'prerequisite', 'b', 'c', { status: 'rejected' }),
  ]);
  assert.deepEqual(learningPath(d, 'c').steps.map((s) => s.id), ['a', 'c']);
  assert.equal(learningPath(d, 'c').unverifiedEdgeCount, 1);
  assert.deepEqual(learningPath(d, 'c', { includeUnverified: false }).steps.map((s) => s.id), ['c']);
});

test('構成要素・上位概念を学習順序に含めるオプション', () => {
  const d = mk(['x', 'y', 'z'].map((v) => concept(v)), [rel('1', 'component', 'x', 'z'), rel('2', 'hypernym', 'y', 'z')]);
  assert.equal(learningPath(d, 'z').steps.length, 1);
  assert.deepEqual(learningPath(d, 'z', { types: ['prerequisite', 'component', 'hypernym'] }).steps.map((s) => s.id).sort(), ['x', 'y', 'z']);
});

test('理解済みの概念を省く(目標は残す)', () => {
  const d = mk([concept('a', 'A', { understanding: 4 }), concept('b', 'B', { understanding: 5 })], [rel('1', 'prerequisite', 'a', 'b')]);
  const p = learningPath(d, 'b', { hideUnderstood: true });
  assert.deepEqual(p.steps.map((s) => s.id), ['b']);
});

test('循環する前提関係を検出し、停止せずに順序を返す', () => {
  const d = mk(['a', 'b', 'c', 'd'].map((x) => concept(x)), [rel('1', 'prerequisite', 'a', 'b'), rel('2', 'prerequisite', 'b', 'c'), rel('3', 'prerequisite', 'c', 'b'), rel('4', 'prerequisite', 'c', 'd')]);
  const p = learningPath(d, 'd');
  assert.equal(p.cycles.length, 1);
  assert.deepEqual(p.cycles[0].sort(), ['b', 'c']);
  assert.deepEqual(p.steps.map((s) => s.id)[0], 'a');
  assert.equal(p.steps.at(-1).id, 'd');
  assert.deepEqual(detectCycles(d), [['b', 'c']]);
});

test('目標自身が循環に含まれても最後に置く', () => {
  const d = mk(['a', 'b'].map((x) => concept(x)), [rel('1', 'prerequisite', 'a', 'b'), rel('2', 'prerequisite', 'b', 'a')]);
  const p = learningPath(d, 'a');
  assert.equal(p.steps.at(-1).id, 'a');
  assert.equal(p.steps.length, 2);
});

test('深い連鎖(2000段)でもスタックあふれしない', () => {
  const n = 2000;
  const cs = Array.from({ length: n }, (_, i) => concept(`n${i}`, `N${i}`));
  const rs = Array.from({ length: n - 1 }, (_, i) => rel(`r${i}`, 'prerequisite', `n${i}`, `n${i + 1}`));
  const p = learningPath(mk(cs, rs), `n${n - 1}`);
  assert.equal(p.steps.length, n);
  assert.equal(p.steps[0].id, 'n0');
  assert.equal(stronglyConnectedComponents(cs.map((c) => c.id), rs).length, n);
});

test('階層ツリー: 上位・下位の軸、複数の親は再掲、孤立概念を分離', () => {
  const d = mk(['root', 'm1', 'm2', 'leaf', 'iso'].map((x) => concept(x)), [
    rel('1', 'hypernym', 'root', 'm1'), rel('2', 'hypernym', 'root', 'm2'), rel('3', 'hypernym', 'm1', 'leaf'), rel('4', 'hypernym', 'm2', 'leaf'),
  ]);
  const t = buildTree(d, { axis: 'hypernym' });
  assert.equal(t.roots.length, 1);
  assert.equal(t.roots[0].id, 'root');
  const leaves = t.roots[0].children.flatMap((c) => c.children);
  assert.equal(leaves.length, 2);
  assert.equal(leaves.filter((x) => x.duplicate).length, 1);
  assert.deepEqual(t.isolated, ['iso']);
});

test('階層ツリー: 構成要素の軸は全体が親になる / 分野別 / 循環でも停止', () => {
  const d = mk([concept('whole'), concept('part'), concept('m', 'M', { domain: 'math' })], [rel('1', 'component', 'part', 'whole')]);
  const t = buildTree(d, { axis: 'component' });
  assert.equal(t.roots[0].id, 'whole');
  assert.equal(t.roots[0].children[0].id, 'part');
  const byDomain = buildTree(d, { axis: 'domain' });
  assert.deepEqual(byDomain.roots.map((g) => g.id), ['domain:cs', 'domain:math']);
  const cyc = mk([concept('a'), concept('b')], [rel('1', 'hypernym', 'a', 'b'), rel('2', 'hypernym', 'b', 'a')]);
  const ct = buildTree(cyc, { axis: 'hypernym' });
  assert.equal(ct.roots.length, 1);
  assert.equal(ct.roots[0].children[0].children[0].cycle, true);
});

test('近傍と関係のグループ化', () => {
  const d = diamond();
  const nb = neighborhood(d, 'd', 1);
  assert.deepEqual([...nb.keys()].sort(), ['b', 'c', 'd', 'e']);
  const groups = relationsOf(d, 'd');
  assert.deepEqual(groups.map((g) => g.label), ['前提知識', '発展先(この概念を前提とする)']);
});
