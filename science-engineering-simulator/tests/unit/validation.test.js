'use strict';
// 入力検証:境界値・異常値
const test = require('node:test');
const assert = require('node:assert/strict');
const { SES } = require('./load.js');
const R = SES.registry;

test('全実験の数値パラメータ:最小値・最大値は受理、範囲外・非数値・空欄は拒否', () => {
  for (const e of R.list) for (const d of e.params) {
    if (d.type !== 'number') continue;
    const base = R.defaults(e);
    for (const [v, ok] of [[d.min, true], [d.max, true], [d.min - Math.max(Math.abs(d.min) * 0.01, 1e-9), false], [d.max + Math.max(Math.abs(d.max) * 0.01, 1e-9), false], ['abc', false], ['', false], [NaN, false], [Infinity, false]]) {
      const r = R.validateParams(e, Object.assign({}, base, { [d.key]: v }));
      // 範囲内の値でも、他パラメータとの組合せ(計算量上限など)で実験固有のエラーになることはあるため、範囲・型エラーのみを判定する
      const rangeErr = !!r.errors[d.key] && /以上|数値を入力|整数/.test(r.errors[d.key]);
      assert.equal(!rangeErr, ok, e.id + '.' + d.key + ' = ' + v + ' の判定');
    }
    if (d.integer) assert.ok(R.validateParams(e, Object.assign({}, base, { [d.key]: d.min + 0.5 })).errors[d.key], e.id + '.' + d.key + ' 小数を拒否');
  }
});

test('選択肢にない値は拒否', () => {
  const e = R.get('sho');
  const r = R.validateParams(e, Object.assign(R.defaults(e), { method: 'magic' }));
  assert.ok(r.errors.method);
});

test('文字列の数値("0.5")は受理して数値に変換', () => {
  const e = R.get('sho');
  const r = R.validateParams(e, Object.assign(R.defaults(e), { m: ' 2.5 ' }));
  assert.ok(r.ok); assert.equal(r.values.m, 2.5);
});

test('実験固有の検証:矛盾した組合せを拒否', () => {
  const thermo = R.get('thermo');
  assert.ok(R.validateParams(thermo, Object.assign(R.defaults(thermo), { Tmax: 250 })).errors.Tmax);
  const prob = R.get('prob');
  assert.ok(R.validateParams(prob, Object.assign(R.defaults(prob), { dist: 'uniform', a: 2, b: 1 })).errors.b);
  const forced = R.get('forced');
  assert.ok(R.validateParams(forced, Object.assign(R.defaults(forced), { c: 0, W: Math.sqrt(10) })).errors.W);
  const msd = R.get('msd2');
  assert.ok(R.validateParams(msd, Object.assign(R.defaults(msd), { k1: 0, k3: 0 })).errors.k1);
  const sho = R.get('sho');
  assert.ok(R.validateParams(sho, Object.assign(R.defaults(sho), { dt: 1e-5, tEnd: 500 })).errors.dt, '計算量の上限');
});

test('境界値の極端な組合せでも計算が例外なく完了する(各実験の最小・最大)', () => {
  for (const e of R.list) for (const which of ['min', 'max']) {
    // 計算量を抑えるため時間・分割系のパラメータは既定値のまま、物理量のみ端に寄せる
    const skip = /^(dt|tEnd|nx|N|Np|nPer|spp|runs|maxIter|K|T|tPer|bins|seed|nClt|nb)$/;
    const p = R.defaults(e);
    for (const d of e.params) if (d.type === 'number' && !skip.test(d.key)) { const q = Object.assign({}, p, { [d.key]: d[which] }); const v = R.validateParams(e, q); if (v.ok) Object.assign(p, { [d.key]: d[which] }); }
    const v = R.validateParams(e, p); if (!v.ok) continue;
    assert.doesNotThrow(() => e.compute(v.values), e.id + ' ' + which);
  }
});
