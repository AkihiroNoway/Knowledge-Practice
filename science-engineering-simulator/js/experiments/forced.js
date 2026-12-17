/* 強制振動 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  /** m x'' + c x' + k x = F0 cos(Ωt) の解析解(一般解 = 同次解 + 特解) */
  function forcedSolution(p) {
    const W = p.W;
    const D = Math.hypot(p.k - p.m * W * W, p.c * W);
    const X = p.F0 / D; const phi = Math.atan2(p.c * W, p.k - p.m * W * W);
    const xp = (t) => X * Math.cos(W * t - phi);
    const vp = (t) => -X * W * Math.sin(W * t - phi);
    const h = N.dampedFree(p.m, p.c, p.k, p.x0 - xp(0), p.v0 - vp(0));
    return { X, phi, xp, x: (t) => h.x(t) + xp(t), v: (t) => h.v(t) + vp(t), hom: h };
  }

  SES.registry.define({
    id: 'forced', order: 30, category: 'vibration',
    title: '強制振動と共振',
    summary: '調和外力を受けるばね-質量-ダンパー系。過渡応答を含む解析解と数値解を比較し、振幅倍率・位相遅れ・共振・うなりを調べる。',
    tags: ['振動', '共振', '周波数応答', '振幅倍率', '位相', 'うなり', '検証'],
    params: [
      { key: 'm', label: '質量', symbol: 'm', unit: 'kg', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'c', label: '減衰係数', symbol: 'c', unit: 'N·s/m', type: 'number', min: 0, max: 1e5, step: 0.1, default: 0.6 },
      { key: 'k', label: 'ばね定数', symbol: 'k', unit: 'N/m', type: 'number', min: 0.01, max: 1e6, step: 1, default: 10 },
      { key: 'F0', label: '外力振幅', symbol: 'F₀', unit: 'N', type: 'number', min: 0, max: 1e5, step: 0.1, default: 1 },
      { key: 'W', label: '外力の角振動数', symbol: 'Ω', unit: 'rad/s', type: 'number', min: 0.01, max: 1000, step: 0.01, default: 2.8 },
      { key: 'x0', label: '初期変位', symbol: 'x₀', unit: 'm', type: 'number', min: -10, max: 10, step: 0.01, default: 0 },
      { key: 'v0', label: '初速度', symbol: 'v₀', unit: 'm/s', type: 'number', min: -100, max: 100, step: 0.01, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'symplectic', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 1, step: 0.001, default: 0.01 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.1, max: 500, step: 1, default: 40 },
    ],
    presets: [
      { name: '共振付近(Ω≈ωₙ, ζ≈0.095)', params: { m: 1, c: 0.6, k: 10, F0: 1, W: 3.1, x0: 0, v0: 0, method: 'rk4', dt: 0.01, tEnd: 40 } },
      { name: 'うなり(減衰なし、Ω≈ωₙ)', params: { m: 1, c: 0, k: 10, F0: 1, W: 2.8, x0: 0, v0: 0, method: 'rk4', dt: 0.01, tEnd: 60 }, note: '固有振動と強制振動の重ね合わせで振幅がゆっくり変化' },
      { name: '低周波加振(準静的)', params: { m: 1, c: 0.6, k: 10, F0: 1, W: 0.5, x0: 0, v0: 0, method: 'rk4', dt: 0.01, tEnd: 60 } },
      { name: '高周波加振(慣性支配)', params: { m: 1, c: 0.6, k: 10, F0: 1, W: 15, x0: 0, v0: 0, method: 'rk4', dt: 0.005, tEnd: 20 } },
    ],
    validate(p) {
      const warnings = []; const wn = Math.sqrt(p.k / p.m); const zeta = p.c / (2 * Math.sqrt(p.k * p.m));
      if (p.tEnd / p.dt > 400000) return { errors: { dt: 'ステップ数が 400,000 を超えます' } };
      if (p.c === 0 && Math.abs(p.W - wn) / wn < 1e-6) return { errors: { W: '減衰なしで Ω = ωₙ ちょうどでは振幅が時間に比例して増大し、本アプリの解析解式は使えません(Ω を少しずらしてください)' } };
      if (p.W * p.dt > 0.5) warnings.push('外力1周期あたりの刻み数が約 ' + Math.round(2 * Math.PI / (p.W * p.dt)) + ' と少なく、精度が低下します。');
      if (zeta === 0) warnings.push('減衰がないため過渡成分が消えず、定常状態に達しません。');
      return { warnings };
    },
    theory: `
<h4>支配方程式</h4>
<div class="eq">m · d²x/dt² + c · dx/dt + k · x = F₀ cos Ωt</div>
<p>一般解 = 同次方程式の一般解(過渡応答)+ 特解(定常応答)。</p>
<h4>定常応答(特解)</h4>
<div class="eq">x<sub>p</sub>(t) = X cos(Ωt − φ),   X = F₀ / √( (k − mΩ²)² + (cΩ)² ),   tan φ = cΩ / (k − mΩ²)</div>
<p>振動数比 r = Ω/ω<sub>n</sub>、静たわみ X<sub>st</sub> = F₀/k を用いると</p>
<div class="eq">振幅倍率 M = X/X<sub>st</sub> = 1 / √( (1 − r²)² + (2ζr)² ),   φ = atan2(2ζr, 1 − r²)</div>
<p>ピーク(共振)は r<sub>peak</sub> = √(1 − 2ζ²)(ζ &lt; 1/√2)で、M<sub>max</sub> = 1 / (2ζ√(1 − ζ²))。</p>
<h4>過渡応答</h4>
<p>初期条件 x(0) = x₀, v(0) = v₀ を満たすよう、同次解の初期値を x₀ − x<sub>p</sub>(0), v₀ − ẋ<sub>p</sub>(0) として「減衰振動」の解析解を用いる。</p>
<h4>うなり(c = 0)</h4>
<div class="eq">x(t) = (2X<sub>st</sub>/(1 − r²)) sin((ω<sub>n</sub> − Ω)t/2) sin((ω<sub>n</sub> + Ω)t/2)   (x₀ = v₀ = 0)</div>
<h4>単位</h4><p>F₀ [N]、Ω, ω<sub>n</sub> [rad/s]、X [m]、φ [rad]、M・r・ζ は無次元。</p>`,
    assumptions: ['線形のばね・粘性減衰を持つ1自由度系。', '外力は振幅・振動数一定の調和外力(正弦波)。', '外力は質量に直接作用する(力加振)。基礎加振・不釣合い加振は式の右辺が異なる。', 'パラメータは時間に依存しない。'],
    conditions: { initial: 'x(0) = x₀ [m],  v(0) = v₀ [m/s]', boundary: '初期値問題のため境界条件はない。外力 F(t) = F₀ cos Ωt が強制項として与えられる。' },
    verification: `<ol><li>過渡応答を含む解析解と数値解の最大誤差(定常振幅で正規化)</li><li>計算終盤(過渡が十分減衰した区間)の数値解の振幅と解析的な定常振幅 X</li><li>観測収束次数</li></ol><p>周波数応答グラフでは、複数の ζ に対する振幅倍率曲線上に現在の条件(点)を示す。</p>`,
    limits: `<ul><li>減衰が小さいと過渡応答が長く残り、「定常振幅」の比較には十分長い計算時間が必要(目安:5/(ζω<sub>n</sub>) 以上)。</li>
<li>共振付近では応答が初期条件・減衰に敏感で、わずかなパラメータ誤差が大きな振幅差になる。</li>
<li>Ω が大きい(高周波)ほど1周期あたりの刻み数が減り、位相誤差が増える。Δt は外力周期と固有周期の両方に対して十分小さくする。</li>
<li>実構造では共振振幅が大きくなると、ばねの非線形性・摩擦・材料の降伏が現れ、線形モデルは成り立たない。</li></ul>`,
    applications: ['回転機械(モータ・ポンプ)の運転速度と固有振動数の分離(共振回避)。', '防振ゴム・防振架台の設計(振動伝達率 r > √2 で絶縁効果)。', 'エンジンマウント、洗濯機の脱水時の共振通過。', '加振試験(スイープ試験)による固有振動数・減衰比の同定(半値幅法 ζ ≈ Δω/(2ωₙ))。', '電気回路の共振(RLC 回路、ラジオの選局)。'],
    exercises: ['Ω を 0.5 から 15 rad/s まで変え、定常振幅の変化を表にまとめよ。最大になる Ω は ωₙ と一致するか。', 'ζ = 0.05 と 0.3 で共振ピークの高さと鋭さを比較し、半値幅法で ζ を推定せよ。', '位相遅れ φ が r = 1 で 90° になることを、アニメーション(外力の矢印と変位)で確認せよ。', '減衰なしのうなりで、うなりの周期 2π/|ωₙ − Ω| を数値結果から読み取り理論値と比較せよ。', '低周波・共振・高周波の各領域で、外力とつり合う主要な力(ばね力・減衰力・慣性力)はそれぞれ何か。'],
    compute(p) {
      const wn = Math.sqrt(p.k / p.m), zeta = p.c / (2 * Math.sqrt(p.k * p.m));
      const sol = forcedSolution(p);
      const F = (t) => p.F0 * Math.cos(p.W * t);
      const f = (t, y) => [y[1], (F(t) - p.c * y[1] - p.k * y[0]) / p.m];
      const r = N.integrate(f, [p.x0, p.v0], { t1: p.tEnd, dt: p.dt, method: p.method, nPos: 1 });
      const t = r.t, x = r.y[0];
      const xA = t.map(sol.x), err = x.map((v, i) => v - xA[i]);
      const scale = Math.max(sol.X, Math.abs(p.x0), 1e-300);
      const checks = [U.check('最大誤差 / 定常振幅(過渡を含む解析解と比較)', 0, N.maxAbs(err) / scale, 1e-2, { kind: 'abs', note: '許容 1%' })];
      const tTr = zeta > 0 ? 7 / (zeta * wn) : Infinity;
      const Tf = 2 * Math.PI / p.W;
      if (p.tEnd - 2 * Tf > tTr && p.F0 > 0) {
        const tail = x.filter((_, i) => t[i] >= p.tEnd - 2 * Tf);
        checks.push(U.check('定常振幅 X(計算終盤の数値解)', sol.X, (Math.max(...tail) - Math.min(...tail)) / 2, 1e-2, { note: '過渡成分 e^(−ζωₙt) が十分小さい区間で比較' }));
      } else checks.push({ label: '定常振幅 X', analytic: sol.X, numeric: null, error: NaN, tol: NaN, pass: null, kind: 'rel', note: '過渡応答が残る(t_end < 7/(ζωₙ))ため判定保留' });
      const dts = [10, 20, 40, 80, 160, 320].map((n) => 2 * Math.PI / Math.max(wn, p.W) / n);
      const conv = CM.convergenceStudy(f, [p.x0, p.v0], sol.x, Math.min(p.tEnd, 20), dts, ['euler', 'heun', 'rk4'], { nPos: 1 });
      if (conv[p.method]) checks.push(U.check('観測収束次数(選択した解法)', { euler: 1, heun: 2, rk4: 4 }[p.method], conv[p.method].order, 0.3, { kind: 'abs' }));
      const rs = N.logspace(-1, 1, 400); const zl = [0.05, 0.1, 0.2, 0.5, 1];
      const M = (rr, z) => 1 / Math.hypot(1 - rr * rr, 2 * z * rr);
      const ph = (rr, z) => Math.atan2(2 * z * rr, 1 - rr * rr) * 180 / Math.PI;
      const rNow = p.W / wn;
      return {
        metrics: [
          { label: '固有角振動数 ωₙ', value: wn, unit: 'rad/s' }, { label: '減衰比 ζ', value: zeta, unit: '—' },
          { label: '振動数比 r = Ω/ωₙ', value: rNow, unit: '—' }, { label: '定常振幅 X', value: sol.X, unit: 'm' },
          { label: '振幅倍率 M = X/(F₀/k)', value: sol.X / (p.F0 / p.k), unit: '—' }, { label: '位相遅れ φ', value: sol.phi * 180 / Math.PI, unit: '°' },
          { label: '過渡応答の減衰時間 7/(ζωₙ)', value: tTr, unit: 's' },
        ],
        checks,
        plots: [
          { id: 'x', title: '変位 x(t):解析解と数値解', xLabel: '時間 t [s]', yLabel: '変位 x [m]', timeCursor: true, series: [
            { name: '解析解(過渡+定常)', x: t, y: xA, color: 0, width: 2 }, { name: '数値解', x: t, y: x, color: 2, dash: [6, 4], marker: 'circle', markerSize: 2.5 }, { name: '定常解 x_p', x: t, y: t.map(sol.xp), color: 5, dash: [2, 3], width: 1 }] },
          { id: 'err', title: '誤差 x_num − x_exact', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: '誤差', x: t, y: err, color: 2 }] },
          { id: 'mag', title: '振幅倍率 M(r, ζ)', xLabel: '振動数比 r = Ω/ωₙ', yLabel: 'M [−]', xLog: true, yLog: true, vlines: [{ x: 1, label: 'r = 1' }],
            series: zl.map((z, i) => ({ name: 'ζ = ' + z, x: rs, y: rs.map((rr) => M(rr, z)), color: i + 1, dash: i % 2 ? [5, 3] : [] })).concat([{ name: '現在の条件', x: [rNow], y: [M(rNow, zeta)], type: 'points', color: 0, marker: 'square', markerSize: 5 }]) },
          { id: 'phase', title: '位相遅れ φ(r, ζ)', xLabel: '振動数比 r', yLabel: 'φ [°]', xLog: true, yRange: [-5, 185],
            series: zl.map((z, i) => ({ name: 'ζ = ' + z, x: rs, y: rs.map((rr) => ph(rr, z)), color: i + 1, dash: i % 2 ? [5, 3] : [] })).concat([{ name: '現在', x: [rNow], y: [ph(rNow, zeta)], type: 'points', color: 0, marker: 'square', markerSize: 5 }]) },
          CM.convergencePlot(dts, conv, p.dt),
        ],
        anim: CM.oscillatorAnim(t, x, xA, { damper: p.c > 0, force: F, forceScale: 60 / Math.max(p.F0, 1e-12) }),
        table: CM.table([{ name: 't [s]', data: t }, { name: 'F [N]', data: t.map(F) }, { name: 'x_num [m]', data: x }, { name: 'x_exact [m]', data: xA }, { name: 'error [m]', data: err }]),
      };
    },
  });
  SES.forcedSolution = forcedSolution;
})(typeof globalThis !== 'undefined' ? globalThis : this);
