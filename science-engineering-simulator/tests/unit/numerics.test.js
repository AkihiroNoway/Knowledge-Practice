'use strict';
// 数値計算コアの単体テスト(node:test)
const test = require('node:test');
const assert = require('node:assert/strict');
const { SES } = require('./load.js');
const N = SES.num;

test('linspace:端点と点数', () => {
  const a = N.linspace(0, 1, 5);
  assert.deepEqual(a, [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(N.linspace(2, 3, 1), [2]);
});

test('FFT と直接 DFT が一致し、逆変換で元に戻る', () => {
  const R = N.rng(1); const n = 64; const x = Array.from({ length: n }, () => R.normal());
  const re = x.slice(), im = new Array(n).fill(0); N.fft(re, im);
  const d = N.dft(x);
  for (let k = 0; k < n; k++) { assert.ok(Math.abs(re[k] - d.re[k]) < 1e-10); assert.ok(Math.abs(im[k] - d.im[k]) < 1e-10); }
  N.fft(re, im, true);
  for (let k = 0; k < n; k++) assert.ok(Math.abs(re[k] - x[k]) < 1e-12);
});

test('FFT:2 のべき乗以外は例外(異常系)', () => {
  assert.throws(() => N.fft([1, 2, 3], [0, 0, 0]), /2 のべき乗/);
});

test('行列指数関数:回転行列 exp([[0,-θ],[θ,0]])', () => {
  const th = 1.3; const E = N.expm([[0, -th], [th, 0]]);
  assert.ok(Math.abs(E[0][0] - Math.cos(th)) < 1e-13);
  assert.ok(Math.abs(E[1][0] - Math.sin(th)) < 1e-13);
  const E2 = N.expm([[-50, 0], [0, 3]]); // ノルムの大きい行列(スケーリング&スクエアリング)
  assert.ok(Math.abs(E2[0][0] / Math.exp(-50) - 1) < 1e-9);
  assert.ok(Math.abs(E2[1][1] / Math.exp(3) - 1) < 1e-12);
});

test('三重対角ソルバとガウス消去が一致', () => {
  const n = 6; const A = N.zeros(n, n); const a = [], b = [], c = [], d = [];
  for (let i = 0; i < n; i++) { a.push(-1); b.push(4); c.push(-1); d.push(i + 1); A[i][i] = 4; if (i) A[i][i - 1] = -1; if (i < n - 1) A[i][i + 1] = -1; }
  const x1 = N.solveTridiagonal(a, b, c, d), x2 = N.solve(A, d);
  for (let i = 0; i < n; i++) assert.ok(Math.abs(x1[i] - x2[i]) < 1e-13);
  assert.throws(() => N.solve([[1, 2], [2, 4]], [1, 2]), /特異/);
});

test('ODE:各解法の観測収束次数が理論次数と一致(y\' = −y)', () => {
  const f = (t, y) => [-y[0]];
  for (const [m, order] of [['euler', 1], ['heun', 2], ['rk4', 4]]) {
    const errs = [0.1, 0.05, 0.025].map((h) => { const r = N.integrate(f, [1], { t1: 2, dt: h, method: m }); return Math.abs(r.y[0][r.y[0].length - 1] - Math.exp(-2)); });
    const p = Math.log2(errs[1] / errs[2]);
    assert.ok(Math.abs(p - order) < 0.15, m + ' の次数 ' + p);
  }
});

test('ODE:半陰的Euler は調和振動子のエネルギー誤差が有界', () => {
  const f = (t, y) => [y[1], -y[0]];
  const r = N.integrate(f, [1, 0], { t1: 500, dt: 0.1, method: 'symplectic', nPos: 1 });
  let m = 0; for (let i = 0; i < r.t.length; i++) m = Math.max(m, Math.abs(0.5 * (r.y[0][i] ** 2 + r.y[1][i] ** 2) - 0.5));
  assert.ok(m < 0.05, 'エネルギー誤差 ' + m);
});

test('ODE:不正な入力は例外(異常系)', () => {
  const f = (t, y) => [-y[0]];
  assert.throws(() => N.integrate(f, [1], { t1: 1, dt: 0, method: 'rk4' }), /正/);
  assert.throws(() => N.integrate(f, [1], { t1: 0, dt: 0.1, method: 'rk4' }), /終了時刻/);
  assert.throws(() => N.integrate(f, [1], { t1: 1, dt: 0.1, method: 'xxx' }), /未知/);
  assert.throws(() => N.integrate(f, [1], { t1: 1e9, dt: 1e-3, method: 'rk4' }), /上限/);
});

test('適応刻み Dormand–Prince:許容誤差に応じた精度', () => {
  const f = (t, y) => [-2 * t * y[0]];
  const r = N.integrateAdaptive(f, [1], { t1: 2, rtol: 1e-10, atol: 1e-12 });
  assert.ok(Math.abs(r.y[0][r.y[0].length - 1] - Math.exp(-4)) < 1e-9);
  assert.ok(Math.abs(r.t[r.t.length - 1] - 2) < 1e-14);
});

test('特殊関数:erf・lgamma', () => {
  assert.ok(Math.abs(N.erf(1) - 0.8427007929497149) < 1e-14);
  assert.ok(Math.abs(N.erf(-0.5) + 0.5204998778130465) < 1e-14);
  assert.ok(Math.abs(N.erf(4) - 0.9999999845827421) < 1e-13);
  assert.ok(Math.abs(N.lgamma(10) - Math.log(362880)) < 1e-11);
  assert.ok(Math.abs(Math.exp(N.lgamma(0.5)) - Math.sqrt(Math.PI)) < 1e-12);
});

test('確率分布:PMF の総和 = 1、乱数の再現性', () => {
  let s = 0; for (let k = 0; k <= 30; k++) s += N.dist.binomPmf(k, 30, 0.37); assert.ok(Math.abs(s - 1) < 1e-12);
  s = 0; for (let k = 0; k < 200; k++) s += N.dist.poissonPmf(k, 12.5); assert.ok(Math.abs(s - 1) < 1e-12);
  const a = N.rng(42), b = N.rng(42); for (let i = 0; i < 100; i++) assert.equal(a.uniform(), b.uniform());
  const R = N.rng(7); let m = 0; const n = 20000; for (let i = 0; i < n; i++) m += R.normal(); assert.ok(Math.abs(m / n) < 4 / Math.sqrt(n));
});

test('減衰1自由度系の解析解:微分方程式を満たす(3つの領域)', () => {
  for (const c of [0.5, 2 * Math.sqrt(10), 30]) {
    const s = N.dampedFree(1, c, 10, 0.3, -0.2); const h = 1e-4;
    for (const t of [0.1, 0.7, 2.3]) {
      const acc = (s.v(t + h) - s.v(t - h)) / (2 * h);
      assert.ok(Math.abs(acc + c * s.v(t) + 10 * s.x(t)) < 1e-5, s.regime + ' t=' + t);
    }
    assert.ok(Math.abs(s.x(0) - 0.3) < 1e-12 && Math.abs(s.v(0) + 0.2) < 1e-12);
  }
});

test('2自由度の固有値:det(K − ω²M) = 0', () => {
  const K = [[150, -50], [-50, 150]]; const e = N.eig2Generalized(K, 1, 1);
  assert.ok(Math.abs(e[0].w2 - 100) < 1e-9 && Math.abs(e[1].w2 - 200) < 1e-9);
  assert.ok(Math.abs(e[0].phi[1] - 1) < 1e-12 && Math.abs(e[1].phi[1] + 1) < 1e-12);
});
