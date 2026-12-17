/* 減衰振動 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  SES.registry.define({
    id: 'damped', order: 20, category: 'vibration',
    title: '減衰振動(粘性減衰)',
    summary: 'ばね-質量-ダンパー系の自由振動。減衰比 ζ による不足減衰・臨界減衰・過減衰の違い、対数減衰率、エネルギー散逸を解析解と比較して検証する。',
    tags: ['振動', '減衰比', '対数減衰率', '臨界減衰', 'エネルギー散逸', '検証'],
    params: [
      { key: 'm', label: '質量', symbol: 'm', unit: 'kg', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'c', label: '減衰係数', symbol: 'c', unit: 'N·s/m', type: 'number', min: 0, max: 1e5, step: 0.1, default: 0.6 },
      { key: 'k', label: 'ばね定数', symbol: 'k', unit: 'N/m', type: 'number', min: 0.01, max: 1e6, step: 1, default: 10 },
      { key: 'x0', label: '初期変位', symbol: 'x₀', unit: 'm', type: 'number', min: -10, max: 10, step: 0.01, default: 0.1 },
      { key: 'v0', label: '初速度', symbol: 'v₀', unit: 'm/s', type: 'number', min: -100, max: 100, step: 0.01, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'symplectic', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 1, step: 0.001, default: 0.01 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.1, max: 500, step: 1, default: 20 },
    ],
    presets: [
      { name: '不足減衰 ζ≈0.095', params: { m: 1, c: 0.6, k: 10, x0: 0.1, v0: 0, method: 'rk4', dt: 0.01, tEnd: 20 } },
      { name: '臨界減衰 ζ=1', params: { m: 1, c: 6.32455532, k: 10, x0: 0.1, v0: 0, method: 'rk4', dt: 0.01, tEnd: 5 }, note: 'c = 2√(km) で最も速く振動せずに収束' },
      { name: '過減衰 ζ=3', params: { m: 1, c: 18.97366596, k: 10, x0: 0.1, v0: 0, method: 'rk4', dt: 0.01, tEnd: 10 } },
      { name: '自動車ダンパー相当 ζ≈0.3', params: { m: 300, c: 1500, k: 20000, x0: 0.05, v0: 0, method: 'rk4', dt: 0.002, tEnd: 4 }, note: '1/4車両のばね上を1自由度近似' },
    ],
    validate(p) {
      const wn = Math.sqrt(p.k / p.m); const warnings = [];
      if (p.x0 === 0 && p.v0 === 0) warnings.push('x₀ と v₀ が共に 0 のため運動が生じません。');
      if (p.tEnd / p.dt > 400000) return { errors: { dt: 'ステップ数が 400,000 を超えます' } };
      const zeta = p.c / (2 * Math.sqrt(p.k * p.m));
      const lamMax = zeta > 1 ? wn * (zeta + Math.sqrt(zeta * zeta - 1)) : wn;
      if (lamMax * p.dt > 2) warnings.push('最大固有値 |λ|Δt = ' + U.fmt(lamMax * p.dt, 3) + ' が大きく、陽解法が不安定になる可能性があります(過減衰で c が大きいと「硬い」問題になる)。');
      return { warnings };
    },
    theory: `
<h4>支配方程式</h4>
<p>速度に比例する粘性減衰力 −<var>c v</var> を加えると</p>
<div class="eq">m · d²x/dt² + c · dx/dt + k · x = 0  ⇔  d²x/dt² + 2ζω<sub>n</sub> dx/dt + ω<sub>n</sub>² x = 0</div>
<div class="eq">ω<sub>n</sub> = √(k/m),   ζ = c / (2√(km)) = c / c<sub>c</sub>(減衰比),   c<sub>c</sub> = 2√(km)(臨界減衰係数)</div>
<h4>解析解(特性方程式 s² + 2ζω<sub>n</sub>s + ω<sub>n</sub>² = 0 の根で分類)</h4>
<p><b>不足減衰(0 ≤ ζ &lt; 1)</b>:減衰固有角振動数 ω<sub>d</sub> = ω<sub>n</sub>√(1−ζ²)</p>
<div class="eq">x(t) = e<sup>−ζω<sub>n</sub>t</sup> [ x₀ cos ω<sub>d</sub>t + ((v₀ + ζω<sub>n</sub>x₀)/ω<sub>d</sub>) sin ω<sub>d</sub>t ]</div>
<p><b>臨界減衰(ζ = 1)</b></p>
<div class="eq">x(t) = [ x₀ + (v₀ + ω<sub>n</sub>x₀) t ] e<sup>−ω<sub>n</sub>t</sup></div>
<p><b>過減衰(ζ &gt; 1)</b>:s<sub>1,2</sub> = −ζω<sub>n</sub> ± ω<sub>n</sub>√(ζ²−1)</p>
<div class="eq">x(t) = C₁ e<sup>s₁t</sup> + C₂ e<sup>s₂t</sup>,   C₁ = (v₀ − s₂x₀)/(s₁ − s₂),   C₂ = x₀ − C₁</div>
<h4>対数減衰率</h4>
<div class="eq">δ = ln(x<sub>i</sub> / x<sub>i+1</sub>) = 2πζ / √(1−ζ²)  (隣り合う極大値の比)</div>
<h4>エネルギー収支</h4>
<div class="eq">dE/dt = −c v²  ⇒  E(0) − E(t) = ∫₀<sup>t</sup> c v² dt</div>`,
    assumptions: [
      '減衰力は速度に比例する線形粘性減衰とする(クーロン摩擦・構造減衰・2乗抵抗は含まない)。',
      'ばね・ダンパーは質量を持たず、パラメータ m, c, k は一定(温度・振幅に依存しない)。',
      '1自由度の並進運動のみを扱う。',
      '外力のない自由振動(初期条件だけで運動が決まる)。',
    ],
    conditions: { initial: 'x(0) = x₀ [m],  v(0) = v₀ [m/s]', boundary: '初期値問題のため境界条件はない。' },
    verification: `
<p>減衰比 ζ に応じた解析解(3つの場合分け)と数値解を比較し、次の項目を検証する。</p>
<ol><li>変位の最大誤差(初期振幅で正規化)</li>
<li>不足減衰の場合:極大値列から求めた対数減衰率 δ と理論値 2πζ/√(1−ζ²)</li>
<li>不足減衰の場合:ゼロクロスから求めた減衰周期と 2π/ω<sub>d</sub></li>
<li>エネルギー収支:E₀ − E(t<sub>end</sub>) と散逸エネルギー ∫c v² dt(台形則)の一致</li>
<li>観測収束次数と理論次数の一致</li></ol>`,
    limits: `
<h4>数値計算上の注意</h4>
<ul><li>過減衰で c が大きいと、固有値 s₁, s₂ の大きさが大きく異なる「硬い(stiff)」問題になる。陽解法の安定条件は |s₂|Δt で決まり、ゆっくりした成分 s₁ に比べて極端に小さな Δt が必要になる。陰解法(後退Euler法など)が有利になる。</li>
<li>極大値から対数減衰率を求める場合、時間刻みが粗いと極大値を取り逃がす。本アプリは3点放物線補間で補正している。</li>
<li>臨界減衰(ζ=1)は解析解の形が切り替わる特異点であり、ζ がわずかにずれると解の式が変わる(値は連続的に変化する)。</li></ul>
<h4>モデルの適用限界</h4>
<ul><li>実構造物の減衰の多くは粘性減衰ではない(材料内部減衰・接合部の摩擦)。等価粘性減衰として扱えるのは、減衰が小さく(ζ ≪ 1)、共振付近の応答に注目する場合である。</li>
<li>自動車のショックアブソーバは伸び側と縮み側で減衰力が異なる非線形特性を持つ。</li>
<li>乾性摩擦(クーロン摩擦)では振幅が指数的ではなく直線的に減少する。</li></ul>`,
    applications: [
      '自動車のショックアブソーバの減衰力設定(乗り心地 ζ≈0.2〜0.4 と操縦安定性のトレードオフ)。',
      '建築物の制振ダンパー・免震装置の減衰設計。',
      '計測器(指針・加速度センサ)は臨界減衰付近(ζ≈0.7)に設定し、オーバーシュートと応答速度を両立させる。',
      'ドアクローザ:過減衰〜臨界減衰でゆっくり静かに閉まるよう設計。',
      '打撃試験(ハンマリング試験)の自由減衰波形から対数減衰率を測り、構造の減衰比を同定する。',
      'RLC 直列回路:L q̈ + R q̇ + q/C = 0 は同形で、ζ = (R/2)√(C/L)。',
    ],
    exercises: [
      'c を変えて ζ = 0.1, 0.5, 1, 2 の応答を比較し、x が最も速く 0 付近(初期値の2%以内)に収まる ζ を数値実験で探せ。理論との関係を考察せよ。',
      '極大値の比から対数減衰率 δ を手計算し、ζ ≈ δ/(2π)(ζ が小さい場合の近似)の誤差を評価せよ。',
      '過減衰(ζ=20)で前進Euler法・RK4 を用い、安定に計算できる最大の Δt を探せ。|s₂|Δt との関係を説明せよ。',
      'エネルギー収支のチェックで、散逸エネルギーの積分(台形則)の誤差は Δt に対して何次で減るか。',
      '自動車のサスペンションで ζ を大きくしすぎると乗り心地が悪化する理由を、強制振動(振動伝達率)の観点から予想せよ(→強制振動・1/4車両モデルで確認)。',
    ],
    compute(p) {
      const sol = N.dampedFree(p.m, p.c, p.k, p.x0, p.v0);
      const { wn, zeta, wd } = sol;
      const f = (t, y) => [y[1], -(p.c * y[1] + p.k * y[0]) / p.m];
      const r = N.integrate(f, [p.x0, p.v0], { t1: p.tEnd, dt: p.dt, method: p.method, nPos: 1 });
      const t = r.t, x = r.y[0], v = r.y[1];
      const xA = t.map(sol.x), vA = t.map(sol.v);
      const err = x.map((xi, i) => xi - xA[i]);
      const scale = Math.max(Math.abs(p.x0), Math.abs(p.v0) / wn, 1e-300);
      const E = x.map((xi, i) => 0.5 * p.m * v[i] ** 2 + 0.5 * p.k * xi ** 2);
      const EA = xA.map((xi, i) => 0.5 * p.m * vA[i] ** 2 + 0.5 * p.k * xi ** 2);
      const Pd = v.map((vi) => p.c * vi * vi);
      const dissip = []; let acc = 0; dissip.push(0); for (let i = 1; i < t.length; i++) { acc += 0.5 * (Pd[i] + Pd[i - 1]) * (t[i] - t[i - 1]); dissip.push(acc); }
      const E0 = E[0];

      const checks = [];
      const maxErr = N.maxAbs(err);
      checks.push(U.check('変位の最大誤差 / 初期振幅', 0, maxErr / scale, 1e-2, { kind: 'abs', note: '許容 1%' }));
      let deltaNum = NaN, deltaTh = NaN, Td = NaN, TdNum = NaN;
      if (zeta > 0 && zeta < 1) {
        deltaTh = 2 * Math.PI * zeta / Math.sqrt(1 - zeta * zeta);
        const pk = CM.peaks(t, x).filter((q) => q.x > 0);
        if (pk.length >= 2) {
          const ln = []; for (let i = 0; i + 1 < Math.min(pk.length, 6); i++) if (pk[i + 1].x > 0) ln.push(Math.log(pk[i].x / pk[i + 1].x));
          deltaNum = N.mean(ln);
          checks.push(U.check('対数減衰率 δ(極大値比の平均)', deltaTh, deltaNum, 1e-2, { note: '相対誤差 1% 以内' }));
        }
        Td = 2 * Math.PI / wd; const cr = CM.upCrossings(t, x);
        if (cr.length >= 2) { TdNum = CM.meanPeriod(cr); checks.push(U.check('減衰周期 T_d [s]', Td, TdNum, 1e-3)); }
      }
      if (E0 > 0) checks.push(U.check('エネルギー収支 (E₀−E_end) と ∫cv²dt', E0 - E[E.length - 1], dissip[dissip.length - 1], 1e-3 * E0, { kind: 'abs', unit: 'J', note: 'E₀ の 0.1% 以内' }));
      const Tconv = Math.min(p.tEnd, 5 * 2 * Math.PI / wn);
      const dts = [10, 20, 40, 80, 160, 320, 640].map((n) => 2 * Math.PI / wn / n);
      const conv = CM.convergenceStudy(f, [p.x0, p.v0], sol.x, Tconv, dts, ['euler', 'heun', 'rk4'], { nPos: 1 });
      Object.values(conv).forEach((c) => { c.errs = c.errs.map((e) => e / scale); });
      if (conv[p.method]) checks.push(U.check('観測収束次数(選択した解法)', { euler: 1, heun: 2, rk4: 4 }[p.method], conv[p.method].order, 0.3, { kind: 'abs', note: '理論次数 ±0.3' }));

      // 減衰比による比較(同じ ωn・初期条件)
      const tz = N.linspace(0, Math.max(5 * 2 * Math.PI / wn, 1e-6), 600);
      const zs = [0.1, 0.5, 1, 2];
      const cmp = zs.map((z, i) => { const s = N.dampedFree(1, 2 * z * wn, wn * wn, 1, 0); return { name: 'ζ = ' + z, x: tz, y: tz.map(s.x), color: i + 1, dash: i % 2 ? [6, 3] : [] }; });
      const env = zeta < 1 ? t.map((ti) => Math.hypot(p.x0, (p.v0 + zeta * wn * p.x0) / (wd || 1)) * Math.exp(-zeta * wn * ti)) : null;

      const series = [{ name: '解析解(' + sol.regime + ')', x: t, y: xA, color: 0, width: 2 }, { name: '数値解', x: t, y: x, color: 2, dash: [6, 4], marker: 'circle', markerSize: 2.5 }];
      if (env && zeta > 0) { series.push({ name: '包絡線 ±A·e^(−ζωₙt)', x: t, y: env, color: 5, dash: [2, 3], width: 1 }); series.push({ x: t, y: env.map((e) => -e), color: 5, dash: [2, 3], width: 1 }); }
      return {
        metrics: [
          { label: '減衰比 ζ', value: zeta, unit: '—' },
          { label: '状態', value: sol.regime, unit: '' },
          { label: '固有角振動数 ωₙ', value: wn, unit: 'rad/s' },
          { label: '減衰固有角振動数 ω_d', value: zeta < 1 ? wd : NaN, unit: 'rad/s' },
          { label: '臨界減衰係数 c_c', value: 2 * Math.sqrt(p.k * p.m), unit: 'N·s/m' },
          { label: '対数減衰率 δ(理論)', value: deltaTh, unit: '—' },
          { label: '最大誤差', value: maxErr, unit: 'm' },
        ],
        checks,
        plots: [
          { id: 'x', title: '変位 x(t):解析解と数値解', xLabel: '時間 t [s]', yLabel: '変位 x [m]', timeCursor: true, series },
          { id: 'err', title: '誤差 x_num − x_exact', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: '誤差', x: t, y: err, color: 2 }] },
          { id: 'energy', title: 'エネルギー収支', xLabel: '時間 t [s]', yLabel: 'エネルギー [J]', timeCursor: true,
            series: [{ name: '力学的エネルギー E(数値)', x: t, y: E, color: 2, dash: [6, 4] }, { name: 'E(解析)', x: t, y: EA, color: 0 }, { name: '散逸エネルギー ∫cv²dt', x: t, y: dissip, color: 3 }, { name: 'E + 散逸(= E₀ が理想)', x: t, y: E.map((e, i) => e + dissip[i]), color: 4, dash: [2, 3] }] },
          { id: 'zeta', title: '減衰比による応答の違い(x₀=1, v₀=0, 同じ ωₙ)', xLabel: '時間 t [s]', yLabel: 'x / x₀ [−]', series: cmp },
          CM.convergencePlot(dts, conv, p.dt, '収束性:Δt と最大誤差/初期振幅'),
          { id: 'phase', title: '位相図(x–v 平面)', xLabel: '変位 x [m]', yLabel: '速度 v [m/s]', series: [{ name: '解析解', x: xA, y: vA, color: 0, width: 2 }, { name: '数値解', x, y: v, color: 2, dash: [5, 4] }] },
        ],
        anim: CM.oscillatorAnim(t, x, xA, { damper: true }),
        table: CM.table([{ name: 't [s]', data: t }, { name: 'x_num [m]', data: x }, { name: 'v_num [m/s]', data: v }, { name: 'x_exact [m]', data: xA }, { name: 'error [m]', data: err }, { name: 'E [J]', data: E }, { name: 'dissipated [J]', data: dissip }]),
        raw: { conv, zeta, deltaNum, deltaTh },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
