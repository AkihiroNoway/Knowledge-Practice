'use strict';
// 全実験の検証テスト:各サンプル条件で「解析解・参照解との比較」がすべて合格すること、
// 観察用条件(demo)では誤差・不安定が実際に検出されること、出力構造が仕様を満たすことを確認する。
const test = require('node:test');
const assert = require('node:assert/strict');
const { SES } = require('./load.js');
const R = SES.registry;

const REQUIRED_TOPICS = ['sho', 'damped', 'forced', 'projectile', 'msd2', 'quartercar', 'fourier', 'wave1d', 'interference', 'thermo', 'heat', 'lorentz', 'prob', 'montecarlo', 'odesolver', 'optim'];

test('指定テーマの実験がすべて登録されている', () => {
  for (const id of REQUIRED_TOPICS) assert.ok(R.get(id), id + ' がありません');
});

for (const exp of R.list) {
  test(exp.id + ':定義の完全性(理論・仮定・条件・検証・限界・応用・課題・単位)', () => {
    assert.ok(exp.theory.length > 200);
    assert.ok(exp.assumptions.length >= 3);
    assert.ok(exp.conditions.initial && exp.conditions.boundary);
    assert.ok(exp.verification.length > 50 && exp.limits.length > 100);
    assert.ok(exp.applications.length >= 3 && exp.exercises.length >= 3);
    for (const d of exp.params) {
      if (d.type === 'number') { assert.ok('unit' in d, d.key + ' に単位がない'); assert.ok(d.default >= d.min && d.default <= d.max, d.key + ' の既定値が範囲外'); }
    }
  });

  const cases = [{ name: '既定値', params: {}, demo: false }].concat(exp.presets);
  for (const pr of cases) {
    test(exp.id + ' / ' + pr.name + (pr.demo ? '(観察用:不合格を検出)' : '(検証合格)'), () => {
      const v = R.validateParams(exp, Object.assign(R.defaults(exp), pr.params));
      assert.ok(v.ok, 'パラメータが不正: ' + JSON.stringify(v.errors));
      const r = exp.compute(v.values);
      assert.ok(Array.isArray(r.metrics) && r.metrics.length > 0);
      assert.ok(Array.isArray(r.plots) && r.plots.length >= 2, 'グラフが2つ以上');
      assert.ok(r.anim && typeof r.anim.draw === 'function' && r.anim.duration > 0, 'アニメーション');
      assert.ok(r.table && r.table.columns.length && r.table.rows.length, 'CSV 用の表');
      assert.ok(r.checks.length >= 1, '検証項目');
      for (const p of r.plots) for (const s of p.series || []) assert.equal(s.x.length, s.y.length, p.id + ' の系列長');
      const failed = r.checks.filter((c) => c.pass === false);
      if (pr.demo) assert.ok(failed.length >= 1, '観察用条件なのに誤差が検出されない');
      else assert.deepEqual(failed.map((c) => c.label + ' 誤差=' + c.error), [], '検証不合格');
    });
  }
}

test('MVP:単振動 RK4 の観測収束次数 ≈ 4、Euler ≈ 1', () => {
  const e = R.get('sho'); const r = e.compute(R.defaults(e));
  assert.ok(Math.abs(r.raw.conv.rk4.order - 4) < 0.2);
  assert.ok(Math.abs(r.raw.conv.heun.order - 2) < 0.2);
  assert.ok(Math.abs(r.raw.conv.euler.order - 1) < 0.35);
});

test('MVP:1/4車両モデルの固有振動数(既定値)', () => {
  const e = R.get('quartercar'); const r = e.compute(R.defaults(e));
  assert.ok(r.raw.fBody > 1.1 && r.raw.fBody < 1.4, 'ばね上 ' + r.raw.fBody);
  assert.ok(r.raw.fWheel > 11 && r.raw.fWheel < 12.5, 'ばね下 ' + r.raw.fWheel);
});

test('MVP:1/4車両の伝達関数は低周波で 1、高周波で 0 に近づく', () => {
  const p = R.defaults(R.get('quartercar'));
  assert.ok(Math.abs(SES.num.C.abs(SES.quarterCar.freqResp(p, 1e-4).zs) - 1) < 1e-6);
  assert.ok(SES.num.C.abs(SES.quarterCar.freqResp(p, 2 * Math.PI * 100).zs) < 1e-3);
});
