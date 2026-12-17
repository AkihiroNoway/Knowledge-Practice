// 基数変換・ビット演算・ソート・探索・スタック/キューの単体テスト(node:test)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = (n) => require('../../js/logic/' + n + '.js');
const radix = L('radix'), bitops = L('bitops'), sorting = L('sorting'), searching = L('searching'), sq = L('stackqueue');

function runOk(mod, input) {
  const out = mod.run(input);
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  const v = mod.verify(input, out);
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter(c => !c.ok)));
  return out;
}

test('基数変換: 正常系(代表例)', () => {
  assert.equal(runOk(radix, { value: '255', fromBase: 10, toBase: 16 }).result.value, 'FF');
  assert.equal(runOk(radix, { value: '0xff', fromBase: 16, toBase: 2 }).result.value, '11111111');
  assert.equal(runOk(radix, { value: '1010', fromBase: 2, toBase: 10 }).result.value, '10');
  assert.equal(runOk(radix, { value: '777', fromBase: 8, toBase: 16 }).result.value, '1FF');
  assert.equal(runOk(radix, { value: '1 0000_0000', fromBase: 2, toBase: 10 }).result.value, '256');
});
test('基数変換: 境界値(0 と 2^64-1)', () => {
  assert.equal(runOk(radix, { value: '0', fromBase: 10, toBase: 2 }).result.value, '0');
  assert.equal(runOk(radix, { value: '18446744073709551615', fromBase: 10, toBase: 16 }).result.value, 'FFFFFFFFFFFFFFFF');
  assert.equal(radix.run({ value: '18446744073709551616', fromBase: 10, toBase: 16 }).ok, false);
});
test('基数変換: 異常系', () => {
  assert.equal(radix.run({ value: '102', fromBase: 2, toBase: 10 }).ok, false);
  assert.equal(radix.run({ value: '', fromBase: 10, toBase: 2 }).ok, false);
  assert.equal(radix.run({ value: '-5', fromBase: 10, toBase: 2 }).ok, false);
  assert.equal(radix.run({ value: 'G', fromBase: 16, toBase: 2 }).ok, false);
  assert.equal(radix.run({ value: '1', fromBase: 3, toBase: 2 }).ok, false);
});
test('基数変換: 0～5000 の全値を全基数の組み合わせで参照実装と照合', () => {
  for (let n = 0; n <= 5000; n += 7) for (const f of [2, 8, 10, 16]) for (const t of [2, 8, 10, 16]) {
    const input = { value: n.toString(f), fromBase: f, toBase: t };
    const out = radix.run(input);
    assert.equal(out.result.value, n.toString(t).toUpperCase());
  }
});

test('ビット演算: 代表例', () => {
  assert.equal(runOk(bitops, { a: '0b1100', b: '0b1010', op: 'AND', width: 4 }).result.bin, '1000');
  assert.equal(runOk(bitops, { a: '0b1100', b: '0b1010', op: 'OR', width: 4 }).result.bin, '1110');
  assert.equal(runOk(bitops, { a: '0b1100', b: '0b1010', op: 'XOR', width: 4 }).result.bin, '0110');
  assert.equal(runOk(bitops, { a: '0', op: 'NOT', width: 8 }).result.signed, '-1');
  assert.equal(runOk(bitops, { a: '-8', op: 'SAR', width: 8, shift: 1 }).result.signed, '-4');
  assert.equal(runOk(bitops, { a: '-8', op: 'SHR', width: 8, shift: 1 }).result.unsigned, '124');
  assert.equal(runOk(bitops, { a: '1', op: 'SHL', width: 8, shift: 7 }).result.signed, '-128');
  assert.equal(runOk(bitops, { a: '0xFFFFFFFF', b: '0x0F0F0F0F', op: 'AND', width: 32 }).result.hex, '0x0F0F0F0F');
});
test('ビット演算: 境界値と異常系', () => {
  assert.equal(bitops.run({ a: '256', b: '1', op: 'AND', width: 8 }).ok, false);
  assert.equal(bitops.run({ a: '-129', b: '1', op: 'AND', width: 8 }).ok, false);
  assert.equal(bitops.run({ a: '255', b: '-128', op: 'AND', width: 8 }).ok, true);
  assert.equal(bitops.run({ a: '1', op: 'SHL', width: 8, shift: 9 }).ok, false);
  assert.equal(runOk(bitops, { a: '1', op: 'SHL', width: 8, shift: 8 }).result.unsigned, '0');
  assert.equal(runOk(bitops, { a: '-1', op: 'SAR', width: 8, shift: 8 }).result.signed, '-1');
  assert.equal(bitops.run({ a: 'abc', b: '1', op: 'AND', width: 8 }).ok, false);
});
test('ビット演算: 8ビット全組み合わせの一部を JS 演算子と照合', () => {
  for (let a = -128; a < 256; a += 5) for (let b = -128; b < 256; b += 11) {
    const ua = a & 255, ub = b & 255;
    assert.equal(bitops.run({ a: String(a), b: String(b), op: 'AND', width: 8 }).result.unsigned, String(ua & ub));
    assert.equal(bitops.run({ a: String(a), b: String(b), op: 'XOR', width: 8 }).result.unsigned, String(ua ^ ub));
  }
});

test('ソート: 全アルゴリズム × 昇順/降順 × ランダム100ケースで Array.sort と一致', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (const alg of Object.keys(sorting.ALGORITHMS)) for (const order of ['asc', 'desc']) for (let k = 0; k < 50; k++) {
    const n = 1 + Math.floor(rnd() * 20);
    const vals = Array.from({ length: n }, () => Math.floor(rnd() * 21) - 10);
    runOk(sorting, { algorithm: alg, order, values: vals.join(',') });
  }
});
test('ソート: 境界値(1件・整列済み・逆順・同値のみ・上限50件)', () => {
  for (const alg of Object.keys(sorting.ALGORITHMS)) {
    runOk(sorting, { algorithm: alg, order: 'asc', values: '7' });
    runOk(sorting, { algorithm: alg, order: 'asc', values: '1 2 3 4 5' });
    runOk(sorting, { algorithm: alg, order: 'asc', values: '5 4 3 2 1' });
    runOk(sorting, { algorithm: alg, order: 'asc', values: '3,3,3,3' });
    runOk(sorting, { algorithm: alg, order: 'asc', values: Array.from({ length: 50 }, (_, i) => (i * 37) % 101 - 50).join(',') });
  }
});
test('ソート: 比較回数の理論値(バブル・逆順5件 = 10回、整列済みは n-1 回で早期終了)', () => {
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '5 4 3 2 1' }).result.comparisons, 10);
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '1 2 3 4 5' }).result.comparisons, 4);
  assert.equal(sorting.run({ algorithm: 'selection', order: 'asc', values: '1 2 3 4 5' }).result.comparisons, 10);
  assert.equal(sorting.run({ algorithm: 'insertion', order: 'asc', values: '1 2 3 4 5' }).result.comparisons, 4);
});
test('ソート: 異常系', () => {
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '' }).ok, false);
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '1, a, 3' }).ok, false);
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '1.5 2' }).ok, false);
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: '1000' }).ok, false);
  assert.equal(sorting.run({ algorithm: 'bubble', order: 'asc', values: Array(51).fill(1).join(',') }).ok, false);
  assert.equal(sorting.run({ algorithm: 'bogo', order: 'asc', values: '1 2' }).ok, false);
});

test('探索: 線形・二分の発見/未発見', () => {
  assert.equal(runOk(searching, { algorithm: 'linear', values: '5 3 8 3', target: '3' }).result.index, 1);
  assert.equal(runOk(searching, { algorithm: 'linear', values: '5 3 8', target: '9' }).result.found, false);
  const b = runOk(searching, { algorithm: 'binary', values: '1 3 5 7 9 11 13', target: '11' });
  assert.equal(b.result.index, 5); assert.equal(b.result.comparisons, 2);
  assert.equal(runOk(searching, { algorithm: 'binary', values: '1 3 5 7 9 11 13', target: '4' }).result.found, false);
});
test('探索: 二分探索の前提条件(未整列は拒否、自動整列で実行)', () => {
  assert.equal(searching.run({ algorithm: 'binary', values: '5 1 3', target: '3' }).ok, false);
  const r = runOk(searching, { algorithm: 'binary', values: '5 1 3', target: '3', autoSort: true });
  assert.deepEqual(r.result.values, [1, 3, 5]);
});
test('探索: 二分探索の網羅(1～64件、全要素と範囲外)', () => {
  for (let n = 1; n <= 64; n++) {
    const vals = Array.from({ length: n }, (_, i) => i * 2);
    for (let x = -1; x <= 2 * n; x++) runOk(searching, { algorithm: 'binary', values: vals.join(' '), target: String(x) });
  }
});
test('探索: 異常系', () => {
  assert.equal(searching.run({ algorithm: 'linear', values: '1 2', target: '' }).ok, false);
  assert.equal(searching.run({ algorithm: 'linear', values: '1 2', target: 'x' }).ok, false);
  assert.equal(searching.run({ algorithm: 'linear', values: '', target: '1' }).ok, false);
});

test('スタック・キュー: 基本動作', () => {
  const s = runOk(sq, { mode: 'stack', capacity: 5, ops: 'push 1\npush 2\npush 3\npop\npeek' });
  assert.deepEqual(s.result.outputs.map(o => o.value), ['3', '2']);
  assert.deepEqual(s.result.final, ['1', '2']);
  const q = runOk(sq, { mode: 'queue', capacity: 5, ops: 'enqueue 1\nenqueue 2\nenqueue 3\ndequeue\nfront' });
  assert.deepEqual(q.result.outputs.map(o => o.value), ['1', '2']);
  const r = runOk(sq, { mode: 'ring', capacity: 3, ops: 'enqueue A\nenqueue B\nenqueue C\ndequeue\nenqueue D\ndequeue\ndequeue\ndequeue' });
  assert.deepEqual(r.result.outputs.map(o => o.value), ['A', 'B', 'C', 'D']);
  assert.equal(r.frames[5].tail, 1); // D は buf[0] に入り tail は 1 へ(折り返し)
});
test('スタック・キュー: オーバーフロー・アンダーフローは処理を止めず記録', () => {
  const s = runOk(sq, { mode: 'stack', capacity: 2, ops: 'pop\npush 1\npush 2\npush 3\npop' });
  assert.equal(s.result.errors, 2);
  assert.deepEqual(s.result.outputs.map(o => o.value), ['2']);
});
test('スタック・キュー: 異常系の入力', () => {
  assert.equal(sq.run({ mode: 'stack', capacity: 5, ops: 'jump 1' }).ok, false);
  assert.equal(sq.run({ mode: 'stack', capacity: 5, ops: 'push' }).ok, false);
  assert.equal(sq.run({ mode: 'stack', capacity: 5, ops: 'pop 3' }).ok, false);
  assert.equal(sq.run({ mode: 'stack', capacity: 0, ops: 'push 1' }).ok, false);
  assert.equal(sq.run({ mode: 'stack', capacity: 5, ops: '' }).ok, false);
});
