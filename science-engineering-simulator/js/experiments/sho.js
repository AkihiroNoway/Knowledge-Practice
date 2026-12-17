/* 単振動(調和振動子) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  SES.registry.define({
    id: 'sho', order: 10, category: 'vibration',
    title: '単振動(調和振動子)',
    summary: 'ばね-質量系の自由振動。解析解と各種数値解法(Euler・半陰的Euler・Heun・RK4)を比較し、誤差・エネルギー保存・収束次数を検証する。',
    tags: ['振動', '調和振動子', 'ODE', '収束次数', 'エネルギー保存', '検証'],
    params: [
      { key: 'm', label: '質量', symbol: 'm', unit: 'kg', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'k', label: 'ばね定数', symbol: 'k', unit: 'N/m', type: 'number', min: 0.01, max: 1e6, step: 1, default: 10 },
      { key: 'x0', label: '初期変位', symbol: 'x₀', unit: 'm', type: 'number', min: -10, max: 10, step: 0.01, default: 0.1 },
      { key: 'v0', label: '初速度', symbol: 'v₀', unit: 'm/s', type: 'number', min: -100, max: 100, step: 0.01, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'symplectic', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 1, step: 0.001, default: 0.01 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.1, max: 500, step: 1, default: 20 },
    ],
    presets: [
      { name: '標準(RK4, Δt=0.01 s)', params: { m: 1, k: 10, x0: 0.1, v0: 0, method: 'rk4', dt: 0.01, tEnd: 20 }, note: '解析解とほぼ一致することを確認する基準条件' },
      { name: '前進Euler法でのエネルギー増大', demo: true, params: { m: 1, k: 10, x0: 0.1, v0: 0, method: 'euler', dt: 0.02, tEnd: 20 }, note: '振幅が指数的に増え、エネルギーが保存しない' },
      { name: '半陰的Euler法(長時間)', demo: true, params: { m: 1, k: 10, x0: 0.1, v0: 0, method: 'symplectic', dt: 0.05, tEnd: 200 }, note: '1次精度でもエネルギー誤差が有界に留まる' },
      { name: '粗い刻み(Δt が周期の1/6)', demo: true, params: { m: 1, k: 10, x0: 0.1, v0: 0, method: 'rk4', dt: 0.33, tEnd: 20 }, note: 'RK4 でも刻みが粗いと振幅・位相誤差が目立つ' },
    ],
    validate(p) {
      const w = Math.sqrt(p.k / p.m), T = 2 * Math.PI / w; const warnings = [];
      if (p.x0 === 0 && p.v0 === 0) warnings.push('x₀ と v₀ が共に 0 のため運動が生じません(静止解)。');
      if (p.dt > T / 4) warnings.push('Δt が周期 T=' + U.fmt(T, 3) + ' s の 1/4 を超えています。数値解の精度・安定性が大きく損なわれます。');
      if (p.tEnd / p.dt > 400000) return { errors: { dt: 'ステップ数が 400,000 を超えます。Δt を大きくするか計算時間を短くしてください' } };
      if (p.method === 'euler') warnings.push('前進Euler法は調和振動子に対して常に不安定(振幅増大)です。');
      return { warnings };
    },
    theory: `
<h4>支配方程式</h4>
<p>質量 <var>m</var> の物体が、ばね定数 <var>k</var> の線形ばねに結ばれて摩擦のない水平面上を運動する。ニュートンの運動方程式(運動の第2法則)とフックの法則 <var>F</var> = −<var>k x</var> から</p>
<div class="eq">m · d²x/dt² + k · x = 0  ⇔  d²x/dt² + ω<sub>n</sub>² x = 0,   ω<sub>n</sub> = √(k/m)</div>
<p>1階連立形(数値解法で用いる状態方程式):</p>
<div class="eq">dx/dt = v,   dv/dt = −(k/m) x</div>
<h4>解析解</h4>
<div class="eq">x(t) = x₀ cos ω<sub>n</sub>t + (v₀/ω<sub>n</sub>) sin ω<sub>n</sub>t,   v(t) = −x₀ω<sub>n</sub> sin ω<sub>n</sub>t + v₀ cos ω<sub>n</sub>t</div>
<div class="eq">振幅 A = √(x₀² + (v₀/ω<sub>n</sub>)²),   周期 T = 2π/ω<sub>n</sub>,   固有振動数 f<sub>n</sub> = ω<sub>n</sub>/(2π)</div>
<h4>力学的エネルギー</h4>
<div class="eq">E = ½ m v² + ½ k x² = 一定(= ½ k A²)</div>
<p>エネルギー保存は、数値解の品質を測る重要な指標になる。</p>
<h4>単位</h4>
<table class="units"><tr><th>量</th><th>記号</th><th>SI単位</th></tr>
<tr><td>変位</td><td>x</td><td>m</td></tr><tr><td>速度</td><td>v</td><td>m/s</td></tr><tr><td>質量</td><td>m</td><td>kg</td></tr>
<tr><td>ばね定数</td><td>k</td><td>N/m = kg/s²</td></tr><tr><td>固有角振動数</td><td>ω<sub>n</sub></td><td>rad/s</td></tr><tr><td>エネルギー</td><td>E</td><td>J = N·m</td></tr></table>`,
    assumptions: [
      '質点近似:物体の大きさ・回転を無視し、1方向(x軸)の並進のみを考える。',
      'ばねは線形(フックの法則)で質量を持たない。大変形・塑性・疲労は考えない。',
      '摩擦・空気抵抗などのエネルギー散逸はない(保存系)。',
      '外力は作用しない(自由振動)。重力方向の振動の場合も、静的つり合い位置を原点に取れば同じ式になる。',
    ],
    conditions: {
      initial: 'x(0) = x₀ [m],  v(0) = dx/dt(0) = v₀ [m/s]',
      boundary: '常微分方程式の初期値問題のため境界条件はない(空間方向の境界は存在しない)。',
    },
    verification: `
<p>解析解が既知であるため、数値解の誤差を直接評価できる。次の4項目で検証する。</p>
<ol><li>変位の最大誤差 max|x<sub>num</sub> − x<sub>exact</sub>| を振幅 A で割った相対誤差</li>
<li>ゼロクロス時刻から求めた周期と解析値 2π/ω<sub>n</sub> の差</li>
<li>力学的エネルギーの相対変動 max|E/E₀ − 1|</li>
<li>Δt を半分にしていったときの誤差の減少率(観測収束次数)が理論次数(Euler 1, Heun 2, RK4 4)と一致するか</li></ol>
<p>判定の許容値は教育用の目安であり、用途に応じて変更すべきものである。</p>`,
    limits: `
<h4>誤差の種類</h4>
<ul><li><b>打切り誤差</b>:テイラー展開を有限項で打ち切ることによる誤差。局所誤差 O(Δt<sup>p+1</sup>)、大域誤差 O(Δt<sup>p</sup>)(p は解法の次数)。</li>
<li><b>丸め誤差</b>:倍精度浮動小数点(有効数字約16桁)の誤差。Δt を極端に小さくするとステップ数が増え、丸め誤差が蓄積して誤差が下げ止まる。</li>
<li><b>位相誤差と振幅誤差</b>:振動問題では周期のずれ(位相誤差)と振幅の増減(数値減衰・数値励振)に分けて考えると理解しやすい。</li></ul>
<h4>解法ごとの性質</h4>
<ul><li>前進Euler法:増幅率 |1 + iω<sub>n</sub>Δt| = √(1 + ω<sub>n</sub>²Δt²) > 1 のため、どんな小さな Δt でも振幅が増大する(不安定)。</li>
<li>半陰的Euler法:シンプレクティック(相空間の面積を保存)で、エネルギー誤差が長時間でも有界に留まる。ω<sub>n</sub>Δt &lt; 2 で安定。</li>
<li>Heun法:わずかに振幅が増大する。RK4:わずかに振幅が減衰する(ω<sub>n</sub>Δt &lt; 2.83 で安定)。</li></ul>
<h4>モデルの適用限界</h4>
<ul><li>実際のばねは大振幅で非線形(硬化・軟化)となり、周期が振幅に依存する。</li>
<li>実際の系には必ず減衰があり、長時間の挙動は「減衰振動」モデルで扱う必要がある。</li>
<li>振り子は小振幅(sin θ ≈ θ)の範囲でのみ単振動とみなせる。</li></ul>`,
    applications: [
      '機械・建築構造の固有振動数の概算(1自由度近似):共振回避設計の第一歩。',
      '水晶振動子・MEMS 共振器:時計・センサの基準周波数。',
      'LC 回路:L·d²q/dt² + q/C = 0 は同じ形の方程式(電気-機械アナロジー)。',
      '分子振動(調和近似):赤外分光の振動数の推定。',
      '構造解析ソフト(FEM)の時間積分法選定:長時間のエネルギー保存が重要な場合はシンプレクティック解法が選ばれる。',
    ],
    exercises: [
      'm を 4 倍にすると周期は何倍になるか。予想してから数値実験で確認せよ。',
      '前進Euler法で Δt = 0.01, 0.02, 0.04 s と変えたとき、20 s 後のエネルギーがどう変わるか。増幅率 √(1+ω²Δt²) から説明せよ。',
      '半陰的Euler法は1次精度なのに、長時間のエネルギー誤差が Heun 法(2次)より小さくなる場合がある。その理由を「保存量」と「誤差の蓄積」の観点で説明せよ。',
      '収束性グラフで、RK4 の誤差が Δt を小さくしても 10⁻¹² 付近で下げ止まる理由を説明せよ。',
      '位相図(x–v 平面)で解析解が楕円になる理由を、エネルギー保存の式から示せ。',
    ],
    compute(p) {
      const w = Math.sqrt(p.k / p.m), T = 2 * Math.PI / w;
      const xa = (t) => p.x0 * Math.cos(w * t) + (p.v0 / w) * Math.sin(w * t);
      const va = (t) => -p.x0 * w * Math.sin(w * t) + p.v0 * Math.cos(w * t);
      const f = (t, y) => [y[1], -(p.k / p.m) * y[0]];
      const r = N.integrate(f, [p.x0, p.v0], { t1: p.tEnd, dt: p.dt, method: p.method, nPos: 1 });
      const t = r.t, x = r.y[0], v = r.y[1];
      const xA = t.map(xa), vA = t.map(va);
      const err = x.map((xi, i) => xi - xA[i]);
      const E0 = 0.5 * p.m * p.v0 ** 2 + 0.5 * p.k * p.x0 ** 2;
      const E = x.map((xi, i) => 0.5 * p.m * v[i] ** 2 + 0.5 * p.k * xi ** 2);
      const Erel = E.map((e) => E0 > 0 ? e / E0 : NaN);
      const A = Math.sqrt(p.x0 ** 2 + (p.v0 / w) ** 2);
      const maxErr = N.maxAbs(err);
      const cross = CM.upCrossings(t, x); const Tnum = CM.meanPeriod(cross);
      const Edrift = N.maxAbs(Erel.map((e) => e - 1));

      // 収束性:5周期分を基準に、Δt = T/10 … T/2560
      const Tc = Math.min(5 * T, p.tEnd > 0 ? Math.max(T, p.tEnd) : 5 * T);
      const dts = [10, 20, 40, 80, 160, 320, 640, 1280, 2560].map((n) => T / n);
      const conv = CM.convergenceStudy(f, [p.x0, p.v0], xa, Tc, dts, ['euler', 'symplectic', 'heun', 'rk4'], { nPos: 1 });
      Object.values(conv).forEach((c) => { c.errs = c.errs.map((e) => A > 0 ? e / A : e); });
      const theo = { euler: 1, symplectic: 1, heun: 2, rk4: 4 }[p.method];

      const checks = [];
      if (A > 0) {
        checks.push(U.check('変位の最大誤差 / 振幅', 0, maxErr / A, 1e-2, { kind: 'abs', note: '許容 1%' }));
        if (Number.isFinite(Tnum)) checks.push(U.check('周期 T [s](ゼロクロス平均)', T, Tnum, 1e-3, { note: '相対誤差 0.1% 以内' }));
        checks.push(U.checkValue('エネルギー相対変動 max|E/E₀−1|', Edrift, 1e-2, { note: '許容 1%' }));
        checks.push(U.check('観測収束次数(選択した解法)', theo, conv[p.method].order, 0.3, { kind: 'abs', note: '理論次数 ±0.3' }));
      }

      return {
        metrics: [
          { label: '固有角振動数 ωₙ', value: w, unit: 'rad/s' },
          { label: '固有振動数 fₙ', value: w / (2 * Math.PI), unit: 'Hz' },
          { label: '周期 T(解析)', value: T, unit: 's' },
          { label: '振幅 A', value: A, unit: 'm' },
          { label: 'ωₙΔt', value: w * p.dt, unit: '—' },
          { label: '最大誤差', value: maxErr, unit: 'm' },
          { label: 'ステップ数', value: r.steps, unit: '回' },
        ],
        checks,
        plots: [
          { id: 'x', title: '変位 x(t):解析解と数値解', xLabel: '時間 t [s]', yLabel: '変位 x [m]', timeCursor: true,
            series: [{ name: '解析解', x: t, y: xA, color: 0, width: 2 }, { name: '数値解(' + N.ODE_METHODS[p.method].label.replace(/\(.*\)/, '') + ')', x: t, y: x, color: 2, dash: [6, 4], marker: 'circle', markerSize: 2.5 }] },
          { id: 'err', title: '誤差 x_num − x_exact', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: '誤差', x: t, y: err, color: 2 }] },
          { id: 'energy', title: '力学的エネルギー比 E/E₀', xLabel: '時間 t [s]', yLabel: 'E / E₀ [−]', timeCursor: true,
            series: [{ name: '数値解', x: t, y: Erel, color: 2 }, { name: '厳密(保存)', x: [0, p.tEnd], y: [1, 1], color: 0, dash: [4, 3] }] },
          CM.convergencePlot(dts, conv, p.dt, '収束性:Δt と最大誤差/振幅(5周期以上の区間)'),
          { id: 'phase', title: '位相図(x–v 平面)', xLabel: '変位 x [m]', yLabel: '速度 v [m/s]',
            series: [{ name: '解析解', x: xA, y: vA, color: 0, width: 2 }, { name: '数値解', x, y: v, color: 2, dash: [5, 4] }] },
        ],
        anim: CM.oscillatorAnim(t, x, xA),
        table: CM.table([{ name: 't [s]', data: t }, { name: 'x_num [m]', data: x }, { name: 'v_num [m/s]', data: v }, { name: 'x_exact [m]', data: xA }, { name: 'v_exact [m/s]', data: vA }, { name: 'error [m]', data: err }, { name: 'E/E0 [-]', data: Erel }]),
        raw: { conv, T, w, maxErr },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
