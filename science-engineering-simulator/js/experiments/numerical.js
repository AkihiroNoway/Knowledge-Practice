/* 微分方程式の数値解法 / 最適化 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  // ---------------------------------------------------------------- 微分方程式の数値解法
  const PROBLEMS = {
    decay: { label: '指数減衰 dy/dt = −λy', f: (p) => (t, y) => [-p.lam * y[0]], y0: () => [1], exact: (p) => (t) => Math.exp(-p.lam * t), T: (p) => p.T },
    logistic: { label: 'ロジスティック方程式 dy/dt = r y(1 − y/K)', f: (p) => (t, y) => [p.lam * y[0] * (1 - y[0] / 10)], y0: () => [0.1], exact: (p) => (t) => 10 / (1 + 99 * Math.exp(-p.lam * t)), T: (p) => p.T },
    forced: { label: '非自励系 dy/dt = −y + sin t', f: () => (t, y) => [-y[0] + Math.sin(t)], y0: () => [1], exact: () => (t) => 1.5 * Math.exp(-t) + 0.5 * (Math.sin(t) - Math.cos(t)), T: (p) => p.T },
  };
  const IMPLICIT = { beuler: '後退Euler法(陰解法, 1次)', trap: '台形則(陰解法, 2次)' };
  function solveImplicit(p, method) {
    // 線形問題 dy/dt = −λy のみ陰解法を解析的に適用(教育用)。それ以外は Newton 反復
    const pr = PROBLEMS[p.problem]; const f = pr.f(p); const T = pr.T(p); const n = Math.max(1, Math.round(T / p.dt)); const h = T / n;
    const t = [0], y = [pr.y0()[0]];
    for (let i = 1; i <= n; i++) {
      const tn = (i - 1) * h, yn = y[i - 1]; const fn = f(tn, [yn])[0];
      let z = yn; // Newton 反復
      for (let it = 0; it < 30; it++) {
        const g = method === 'beuler' ? z - yn - h * f(tn + h, [z])[0] : z - yn - 0.5 * h * (fn + f(tn + h, [z])[0]);
        const e = 1e-7 * Math.max(1, Math.abs(z)); const dg = ((method === 'beuler' ? (z + e) - yn - h * f(tn + h, [z + e])[0] : (z + e) - yn - 0.5 * h * (fn + f(tn + h, [z + e])[0])) - g) / e;
        const dz = g / dg; z -= dz; if (Math.abs(dz) < 1e-14 * Math.max(1, Math.abs(z))) break;
      }
      t.push(i * h); y.push(z);
    }
    return { t, y: [y], steps: n, h };
  }

  SES.registry.define({
    id: 'odesolver', order: 150, category: 'numerical',
    title: '微分方程式の数値解法(精度と安定性)',
    summary: '解析解のわかる1階常微分方程式で、前進Euler・Heun・RK4・後退Euler・台形則・適応刻み(Dormand–Prince)を比較する。局所・大域誤差、収束次数、安定領域、硬い問題を学ぶ。',
    tags: ['数値解析', '常微分方程式', 'Euler法', 'Runge–Kutta法', '陰解法', '安定性', '硬い問題', '適応刻み', '検証'],
    params: [
      { key: 'problem', label: '問題', type: 'select', default: 'decay', options: Object.entries(PROBLEMS).map(([k, v]) => ({ value: k, label: v.label })) },
      { key: 'lam', label: 'λ(減衰率・増殖率)', symbol: 'λ', unit: '1/s', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 2, showIf: (p) => p.problem !== 'forced' },
      { key: 'method', label: '数値解法', type: 'select', default: 'rk4', options: U.methodOptions(['euler', 'heun', 'rk4']).concat(Object.entries(IMPLICIT).map(([k, v]) => ({ value: k, label: v }))).concat([{ value: 'dp45', label: 'Dormand–Prince 5(4)(適応刻み)' }]) },
      { key: 'dt', label: '時間刻み(固定刻み解法)', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 10, step: 0.01, default: 0.1, showIf: (p) => p.method !== 'dp45' },
      { key: 'rtol', label: '相対許容誤差(適応刻み)', symbol: 'rtol', unit: '—', type: 'number', min: 1e-12, max: 1e-1, step: 1e-6, default: 1e-6, showIf: (p) => p.method === 'dp45' },
      { key: 'T', label: '計算時間', symbol: 'T', unit: 's', type: 'number', min: 0.1, max: 100, step: 0.5, default: 5 },
    ],
    presets: [
      { name: 'RK4・Δt = 0.1(高精度)', params: { problem: 'decay', lam: 2, method: 'rk4', dt: 0.1, T: 5 } },
      { name: '前進Euler・Δt = 0.1(1次の誤差)', demo: true, params: { problem: 'decay', lam: 2, method: 'euler', dt: 0.1, T: 5 } },
      { name: '硬い問題で前進Euler が不安定(λΔt = 2.5)', demo: true, params: { problem: 'decay', lam: 50, method: 'euler', dt: 0.05, T: 2 } },
      { name: '同じ条件で後退Euler は安定', demo: true, params: { problem: 'decay', lam: 50, method: 'beuler', dt: 0.05, T: 2 } },
      { name: 'ロジスティック方程式(適応刻み)', params: { problem: 'logistic', lam: 1.5, method: 'dp45', rtol: 1e-6, T: 10 } },
      { name: '非自励系(Heun 法)', demo: true, params: { problem: 'forced', method: 'heun', dt: 0.2, T: 15 } },
    ],
    validate(p) { if (p.method !== 'dp45' && p.T / p.dt > 400000) return { errors: { dt: 'ステップ数が多すぎます' } }; const w = []; const lam = p.problem === 'forced' ? 1 : p.lam; if (['euler', 'heun', 'rk4'].includes(p.method) && p.problem === 'decay' && lam * p.dt > { euler: 2, heun: 2, rk4: 2.785 }[p.method]) w.push('λΔt = ' + U.fmt(lam * p.dt, 3) + ' が安定領域の外にあり、数値解は発散します。'); return { warnings: w }; },
    theory: `<h4>初期値問題</h4><div class="eq">dy/dt = f(t, y),   y(0) = y₀</div>
<h4>解法</h4>
<div class="eq">前進Euler:y<sub>n+1</sub> = y<sub>n</sub> + h f(t<sub>n</sub>, y<sub>n</sub>)        後退Euler:y<sub>n+1</sub> = y<sub>n</sub> + h f(t<sub>n+1</sub>, y<sub>n+1</sub>)</div>
<div class="eq">Heun:k₁ = f(t<sub>n</sub>, y<sub>n</sub>), k₂ = f(t<sub>n</sub>+h, y<sub>n</sub>+hk₁), y<sub>n+1</sub> = y<sub>n</sub> + (h/2)(k₁+k₂)</div>
<div class="eq">RK4:y<sub>n+1</sub> = y<sub>n</sub> + (h/6)(k₁ + 2k₂ + 2k₃ + k₄)    台形則:y<sub>n+1</sub> = y<sub>n</sub> + (h/2)(f<sub>n</sub> + f<sub>n+1</sub>)</div>
<p>陰解法は各ステップで非線形方程式を Newton 法で解く。</p>
<h4>誤差と次数</h4><p>局所打切り誤差 O(h<sup>p+1</sup>)、大域誤差 O(h<sup>p</sup>)。p:前進/後退Euler 1、Heun・台形則 2、RK4 4、DP45 5(誤差推定に4次を使用)。</p>
<h4>安定性(テスト方程式 y' = −λy、z = −λh)</h4>
<div class="eq">増幅率 R(z):前進Euler 1 + z、後退Euler 1/(1 − z)、台形則 (1 + z/2)/(1 − z/2)、Heun 1 + z + z²/2、RK4 Σ<sub>k=0</sub><sup>4</sup> z<sup>k</sup>/k!</div>
<p>|R(z)| ≤ 1 が安定。実軸上の安定限界:Euler・Heun λh ≤ 2、RK4 λh ≤ 2.785、後退Euler・台形則は常に安定(A-安定)。</p>
<h4>解析解</h4><div class="eq">指数減衰 y = e<sup>−λt</sup>   ロジスティック y = K/(1 + (K/y₀ − 1)e<sup>−rt</sup>)(K = 10, y₀ = 0.1)   非自励系 y = 1.5e<sup>−t</sup> + ½(sin t − cos t)</div>`,
    assumptions: ['f は十分滑らか(解法の次数に必要な回数だけ微分可能)。', '浮動小数点の丸め誤差は打切り誤差に比べ小さい(極端に小さい h を除く)。', 'ロジスティック方程式の環境収容力 K = 10、初期値 0.1 は固定。'],
    conditions: { initial: 'y(0) = 1(指数減衰・非自励系)、y(0) = 0.1(ロジスティック)', boundary: '初期値問題のため境界条件はない。' },
    verification: `<ul><li>大域誤差(最大誤差)が許容値以内か</li><li>h を半分ずつにしたときの観測収束次数と理論次数の一致</li><li>適応刻み:要求した許容誤差と実際の誤差の関係、関数評価回数</li></ul>`,
    limits: `<ul><li>硬い問題(速い成分と遅い成分が共存)では、陽解法の刻み幅が精度ではなく安定性で制限される。陰解法・適応刻みの硬い問題用解法(BDF など)を使う。</li><li>台形則は A-安定だが、λh が大きいと R → −1 となり振動が残る(L-安定でない)。後退Euler は R → 0 で強く減衰させる。</li><li>適応刻みは局所誤差を制御するもので、大域誤差が rtol 以下になる保証はない。</li><li>h を極端に小さくすると丸め誤差が蓄積し、誤差が逆に増える。</li></ul>`,
    applications: ['回路シミュレータ(SPICE)は硬い方程式のため陰解法(台形則・Gear 法)を使う。', '化学反応速度論(反応速度の桁が大きく異なる硬い系)。', '軌道計算・天体力学(高次・適応刻み、シンプレクティック解法)。', 'MATLAB ode45・SciPy solve_ivp(RK45)の内部で使われる Dormand–Prince 法。', '制御系・マルチボディシミュレーションの時間積分。'],
    exercises: ['RK4 で h を半分にすると誤差は約何分の1になるか。グラフで確かめよ。', '前進Euler法が λh > 2 で振動しながら発散する理由を、増幅率 1 − λh から説明せよ。', '後退Euler 法と台形則で λh = 10 のとき、1ステップ後の値を手計算で比較せよ。', '適応刻みで rtol を 10⁻³, 10⁻⁶, 10⁻⁹ と変え、関数評価回数と誤差の関係を調べよ。', 'ロジスティック方程式で刻み幅が自動的に大きく・小さくなる時間帯はどこか、その理由は何か。'],
    compute(p) {
      const pr = PROBLEMS[p.problem]; const f = pr.f(p); const ex = pr.exact(p); const T = pr.T(p);
      let r, info = '';
      if (p.method === 'dp45') { r = N.integrateAdaptive(f, pr.y0(), { t1: T, rtol: p.rtol, atol: p.rtol * 1e-3, h0: T / 100 }); info = '採択 ' + r.steps + ' 回、棄却 ' + r.nreject + ' 回、関数評価 ' + r.nfev + ' 回'; }
      else if (IMPLICIT[p.method]) r = solveImplicit(p, p.method);
      else r = N.integrate(f, pr.y0(), { t1: T, dt: p.dt, method: p.method });
      const t = r.t, y = r.y[0]; const yE = t.map(ex); const err = y.map((v, i) => v - yE[i]);
      const scale = Math.max(...yE.map(Math.abs));
      const checks = [U.check('最大誤差 / max|y|', 0, N.maxAbs(err) / scale, 1e-3, { kind: 'abs', note: '許容 0.1%' })];
      // 収束性
      const dts = [8, 16, 32, 64, 128, 256, 512].map((k) => T / k / (p.problem === 'decay' ? Math.max(1, p.lam / 4) : 1));
      const meths = ['euler', 'heun', 'rk4', 'beuler', 'trap'];
      const conv = {}; for (const m of meths) { const errs = dts.map((h) => { try { const rr = IMPLICIT[m] ? solveImplicit(Object.assign({}, p, { dt: h }), m) : N.integrate(f, pr.y0(), { t1: T, dt: h, method: m }); return N.maxAbs(rr.y[0].map((v, i) => v - ex(rr.t[i]))) / scale; } catch (e) { return NaN; } }); const xs = [], ys = []; dts.forEach((h, i) => { if (errs[i] > 1e-13 && errs[i] < 0.1) { xs.push(Math.log10(h)); ys.push(Math.log10(errs[i])); } }); conv[m] = { errs, order: xs.length >= 2 ? N.slope(xs.slice(-4), ys.slice(-4)) : NaN }; }
      const theo = { euler: 1, heun: 2, rk4: 4, beuler: 1, trap: 2 };
      if (conv[p.method]) checks.push(U.check('観測収束次数(選択した解法)', theo[p.method], conv[p.method].order, 0.3, { kind: 'abs' }));
      if (p.method === 'dp45') { const tols = [1e-3, 1e-5, 1e-7, 1e-9]; const res = tols.map((tl) => { const rr = N.integrateAdaptive(f, pr.y0(), { t1: T, rtol: tl, atol: tl * 1e-3, h0: T / 100 }); return { e: N.maxAbs(rr.y[0].map((v, i) => v - ex(rr.t[i]))) / scale, n: rr.nfev }; }); conv.dp45 = res; }
      // 安定領域(実軸上の増幅率)
      const zs = N.linspace(-6, 0.5, 300); const Rf = { euler: (z) => 1 + z, heun: (z) => 1 + z + z * z / 2, rk4: (z) => 1 + z + z * z / 2 + z ** 3 / 6 + z ** 4 / 24, beuler: (z) => 1 / (1 - z), trap: (z) => (1 + z / 2) / (1 - z / 2) };
      const hs = p.method === 'dp45' ? t.slice(1).map((tt, i) => tt - t[i]) : null;
      const plots = [
        { id: 'y', title: '解 y(t):' + pr.label, xLabel: '時間 t [s]', yLabel: 'y', timeCursor: true, series: [{ name: '解析解', x: N.linspace(0, T, 600), y: N.linspace(0, T, 600).map(ex), color: 0, width: 2 }, { name: '数値解', x: t, y, color: 2, dash: [6, 3], marker: 'circle', markerSize: 2.5, markerEvery: Math.max(1, Math.floor(t.length / 60)) }] },
        { id: 'err', title: '大域誤差 y_num − y_exact', xLabel: '時間 t [s]', yLabel: '誤差', timeCursor: true, series: [{ name: '誤差', x: t, y: err, color: 2 }] },
        { id: 'conv', title: '収束性:刻み幅と最大誤差(両対数)', xLabel: '時間刻み h [s]', yLabel: '最大誤差 / max|y|', xLog: true, yLog: true, vlines: p.method !== 'dp45' ? [{ x: p.dt, label: '現在' }] : [], legendPos: 'bottom',
          series: meths.map((m, i) => ({ name: (N.ODE_METHODS[m] ? N.ODE_METHODS[m].label : IMPLICIT[m]).replace(/\(.*\)/, '') + '(次数 ' + (Number.isFinite(conv[m].order) ? conv[m].order.toFixed(2) : '—') + ')', x: dts, y: conv[m].errs, color: i + 1, marker: ['square', 'circle', 'cross', 'triangle', 'open'][i], markerEvery: 1, dash: i >= 3 ? [5, 3] : [] })) },
        { id: 'stab', title: '安定性:実軸上の増幅率 |R(z)|(z = −λh、|R| ≤ 1 で安定)', xLabel: 'z = −λh', yLabel: '|R(z)|', yRange: [0, 2], hlines: [{ y: 1, label: '|R| = 1' }], vlines: p.problem === 'decay' && p.method !== 'dp45' ? [{ x: -p.lam * p.dt, label: '現在' }] : [], series: meths.map((m, i) => ({ name: (N.ODE_METHODS[m] ? N.ODE_METHODS[m].label : IMPLICIT[m]).replace(/\(.*\)/, ''), x: zs, y: zs.map((z) => Math.abs(Rf[m](z))), color: i + 1, dash: i >= 3 ? [5, 3] : [] })) },
      ];
      if (hs) plots.push({ id: 'h', title: '適応刻み:採択された刻み幅 h(t)', xLabel: '時間 t [s]', yLabel: 'h [s]', yLog: true, series: [{ name: 'h', x: t.slice(1), y: hs, color: 0, marker: 'circle', markerSize: 2 }] });
      if (conv.dp45) plots.push({ id: 'tol', title: '適応刻み:許容誤差と実際の誤差・関数評価回数', xLabel: '関数評価回数', yLabel: '最大誤差', xLog: true, yLog: true, series: [{ name: 'DP45(rtol = 10⁻³…10⁻⁹)', x: conv.dp45.map((q) => q.n), y: conv.dp45.map((q) => q.e), color: 0, marker: 'square', markerEvery: 1 }] });
      return {
        metrics: [{ label: '解法', value: (N.ODE_METHODS[p.method] || {}).label || IMPLICIT[p.method] || 'Dormand–Prince 5(4)', unit: '' }, { label: 'ステップ数', value: t.length - 1, unit: '回' }, { label: 'λh(指数減衰)', value: p.problem === 'decay' && p.method !== 'dp45' ? p.lam * p.dt : NaN, unit: '—' }, { label: '最大誤差', value: N.maxAbs(err), unit: '' }, { label: '終端値(数値/解析)', value: U.fmt(y[y.length - 1], 6) + ' / ' + U.fmt(yE[yE.length - 1], 6), unit: '' }].concat(info ? [{ label: '適応刻みの統計', value: info, unit: '' }] : []),
        checks, plots,
        anim: {
          duration: T, rate: T / 6,
          draw(ctx, w, h, tt) {
            const c = SES.draw.clear(ctx, w, h); const ox = 50, W = w - 70, oy = h - 30, H = h - 60; const all = y.concat(yE).filter(Number.isFinite); let lo = Math.min(...all), hi = Math.max(...all); if (hi - lo > 1e3 * scale) { lo = -3 * scale; hi = 3 * scale; } if (hi === lo) hi = lo + 1;
            const X = (v) => ox + v / T * W, Y = (v) => oy - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * H;
            ctx.strokeStyle = c.grid; ctx.strokeRect(ox, oy - H, W, H);
            ctx.strokeStyle = c.main; ctx.lineWidth = 2; ctx.beginPath(); N.linspace(0, T, 300).forEach((s, i) => (i ? ctx.lineTo(X(s), Y(ex(s))) : ctx.moveTo(X(s), Y(ex(s))))); ctx.stroke();
            const k = t.findIndex((v) => v > tt); const n = k < 0 ? t.length : k;
            ctx.strokeStyle = c.warn; ctx.lineWidth = 1.5; for (let i = 1; i < n; i++) { const slope = f(t[i - 1], [y[i - 1]])[0]; const dtl = t[i] - t[i - 1]; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(X(t[i - 1]), Y(y[i - 1])); ctx.lineTo(X(t[i - 1] + dtl), Y(y[i - 1] + slope * dtl)); ctx.stroke(); ctx.setLineDash([]); }
            ctx.fillStyle = c.warn; for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.arc(X(t[i]), Y(y[i]), 3, 0, 2 * Math.PI); ctx.fill(); }
            SES.draw.text(ctx, '実線:解析解  点:数値解  破線:各ステップ始点での傾き f(tₙ, yₙ) の接線(Euler 法の1ステップ)', 10, 8, c, { size: 12 });
          },
        },
        table: CM.table([{ name: 't', data: t }, { name: 'y_num', data: y }, { name: 'y_exact', data: yE }, { name: 'error', data: err }]),
      };
    },
  });

  // ---------------------------------------------------------------- 最適化
  const FUNCS = {
    rosen: { label: 'ローゼンブロック関数', f: ([x, y]) => (1 - x) ** 2 + 100 * (y - x * x) ** 2, g: ([x, y]) => [-2 * (1 - x) - 400 * x * (y - x * x), 200 * (y - x * x)], H: ([x, y]) => [[2 - 400 * (y - 3 * x * x), -400 * x], [-400 * x, 200]], opt: [1, 1], range: [[-2, 2], [-1, 3]], x0: [-1.2, 1] },
    quad: { label: '楕円形の2次関数(条件数可変)', f: ([x, y], p) => 0.5 * (x * x + p.kappa * y * y), g: ([x, y], p) => [x, p.kappa * y], H: (_, p) => [[1, 0], [0, p.kappa]], opt: [0, 0], range: [[-3, 3], [-2, 2]], x0: [2.5, 1.5] },
    himmel: { label: 'ヒンメルブラウ関数(極小が4つ)', f: ([x, y]) => (x * x + y - 11) ** 2 + (x + y * y - 7) ** 2, g: ([x, y]) => [4 * x * (x * x + y - 11) + 2 * (x + y * y - 7), 2 * (x * x + y - 11) + 4 * y * (x + y * y - 7)], H: ([x, y]) => [[12 * x * x + 4 * y - 42, 4 * x + 4 * y], [4 * x + 4 * y, 4 * x + 12 * y * y - 26]], opt: null, minima: [[3, 2], [-2.805118, 3.131312], [-3.779310, -3.283186], [3.584428, -1.848126]], range: [[-5, 5], [-5, 5]], x0: [0, 0] },
  };

  SES.registry.define({
    id: 'optim', order: 160, category: 'numerical',
    title: '最適化(勾配法・Newton 法・Nelder–Mead 法)',
    summary: '2変数関数の最小化を、最急降下法・モーメンタム法・Newton 法・Nelder–Mead 法で比較する。等高線上の探索経路、収束の速さ、学習率と条件数の影響、局所最適解を調べる。',
    tags: ['最適化', '勾配降下法', 'Newton法', 'Nelder–Mead法', '条件数', '学習率', '局所最適', '検証'],
    params: [
      { key: 'func', label: '目的関数', type: 'select', default: 'quad', options: Object.entries(FUNCS).map(([k, v]) => ({ value: k, label: v.label })) },
      { key: 'kappa', label: '条件数(y 方向の曲率)', symbol: 'κ', unit: '—', type: 'number', min: 1, max: 1000, step: 1, default: 10, showIf: (p) => p.func === 'quad' },
      { key: 'method', label: '手法', type: 'select', default: 'gd', options: [{ value: 'gd', label: '最急降下法(固定学習率)' }, { value: 'mom', label: 'モーメンタム法(重球法)' }, { value: 'newton', label: 'Newton 法' }, { value: 'nm', label: 'Nelder–Mead 法(勾配不要)' }] },
      { key: 'alpha', label: '学習率(ステップ幅)', symbol: 'α', unit: '—', type: 'number', min: 1e-5, max: 2.5, step: 0.001, default: 0.15, showIf: (p) => p.method === 'gd' || p.method === 'mom' },
      { key: 'beta', label: 'モーメンタム係数', symbol: 'β', unit: '—', type: 'number', min: 0, max: 0.999, step: 0.01, default: 0.9, showIf: (p) => p.method === 'mom' },
      { key: 'x0', label: '初期点 x', symbol: 'x₀', unit: '—', type: 'number', min: -5, max: 5, step: 0.1, default: 2.5 },
      { key: 'y0', label: '初期点 y', symbol: 'y₀', unit: '—', type: 'number', min: -5, max: 5, step: 0.1, default: 1.5 },
      { key: 'maxIter', label: '最大反復回数', symbol: 'k_max', unit: '回', type: 'number', integer: true, min: 1, max: 50000, step: 10, default: 500 },
      { key: 'tol', label: '収束判定(勾配ノルム・関数値差)', symbol: 'ε', unit: '—', type: 'number', min: 1e-14, max: 1e-1, step: 1e-8, default: 1e-8 },
    ],
    presets: [
      { name: '2次関数 κ=10・最急降下法', params: { func: 'quad', kappa: 10, method: 'gd', alpha: 0.15, x0: 2.5, y0: 1.5, maxIter: 500 } },
      { name: '学習率が大きすぎて発散(α > 2/κ)', demo: true, params: { func: 'quad', kappa: 10, method: 'gd', alpha: 0.21, x0: 2.5, y0: 1.5, maxIter: 100 } },
      { name: '条件数が大きい(κ=100)とジグザグ', params: { func: 'quad', kappa: 100, method: 'gd', alpha: 0.0199, x0: 2.5, y0: 1.5, maxIter: 2000 } },
      { name: 'κ=100 でもモーメンタム法は速い', params: { func: 'quad', kappa: 100, method: 'mom', alpha: 0.01, beta: 0.8, x0: 2.5, y0: 1.5, maxIter: 2000 } },
      { name: 'ローゼンブロック・Newton 法', params: { func: 'rosen', method: 'newton', x0: -1.2, y0: 1, maxIter: 100 } },
      { name: 'ローゼンブロック・最急降下法(遅い)', params: { func: 'rosen', method: 'gd', alpha: 0.001, x0: -1.2, y0: 1, maxIter: 20000 } },
      { name: 'ヒンメルブラウ・Nelder–Mead(初期点で行き先が変わる)', params: { func: 'himmel', method: 'nm', x0: -1, y0: -1, maxIter: 500 } },
    ],
    validate(p) { const w = []; if (p.func === 'quad' && (p.method === 'gd') && p.alpha > 2 / p.kappa) w.push('学習率 α = ' + p.alpha + ' が安定限界 2/κ = ' + U.fmt(2 / p.kappa, 3) + ' を超えるため、最急降下法は発散します。'); return { warnings: w }; },
    theory: `<h4>問題</h4><div class="eq">min<sub>x∈ℝ²</sub> f(x),   最適性の必要条件 ∇f(x*) = 0、十分条件 ∇²f(x*) が正定値</div>
<h4>手法</h4>
<div class="eq">最急降下法:x<sub>k+1</sub> = x<sub>k</sub> − α ∇f(x<sub>k</sub>)</div>
<div class="eq">モーメンタム法:v<sub>k+1</sub> = βv<sub>k</sub> − α∇f(x<sub>k</sub>),   x<sub>k+1</sub> = x<sub>k</sub> + v<sub>k+1</sub></div>
<div class="eq">Newton 法:x<sub>k+1</sub> = x<sub>k</sub> − [∇²f(x<sub>k</sub>)]<sup>−1</sup> ∇f(x<sub>k</sub>)</div>
<p>Nelder–Mead 法は3点の単体(三角形)を反射・拡大・収縮させて、関数値だけで最小点を探す。</p>
<h4>2次関数での収束解析</h4><p>f = ½(x² + κy²) のとき、最急降下法の各成分は (1 − αλ<sub>i</sub>) 倍ずつ縮む(λ<sub>i</sub> ∈ {1, κ})。</p>
<div class="eq">安定条件 0 &lt; α &lt; 2/κ、最適な α* = 2/(1 + κ) のとき収束率 (κ − 1)/(κ + 1)</div>
<p>条件数 κ が大きいほど収束が遅い。モーメンタム法の最適条件での収束率は (√κ − 1)/(√κ + 1)。Newton 法は2次関数を1回で解き、一般に解の近くで2次収束する。</p>
<h4>目的関数</h4><div class="eq">ローゼンブロック:f = (1 − x)² + 100(y − x²)²(最小 (1, 1)、細長い曲がった谷)</div><div class="eq">ヒンメルブラウ:f = (x² + y − 11)² + (x + y² − 7)²(4つの極小、いずれも f = 0)</div>`,
    assumptions: ['目的関数は滑らかで、勾配・ヘッセ行列は解析的に計算する。', '制約条件はない(無制約最適化)。', '学習率 α・モーメンタム β は一定(直線探索は行わない)。', 'Newton 法でヘッセ行列が正定値でない点では、小さな最急降下ステップに切り替える。'],
    conditions: { initial: '初期点 x₀ = (x₀, y₀)', boundary: '無制約。終了条件:勾配ノルム < ε(Nelder–Mead は単体内の関数値差 < ε)、または最大反復回数。' },
    verification: `<ul><li>2次関数:最急降下法の k 回目の解析解 x<sub>k</sub> = (1 − α)<sup>k</sup>x₀、y<sub>k</sub> = (1 − ακ)<sup>k</sup>y₀ との一致</li><li>得られた解と既知の最適解(またはヒンメルブラウの最寄りの極小)の距離</li><li>最終点での勾配ノルム</li></ul>`,
    limits: `<ul><li>勾配法は局所最適解にしか収束しない(ヒンメルブラウでは初期点で行き先が変わる)。大域最適化には多点スタートや確率的手法が必要。</li><li>固定学習率は問題のスケール(条件数)に敏感。実用では直線探索・信頼領域法・Adam などの適応的手法を使う。</li><li>Newton 法はヘッセ行列の計算と逆行列(O(n³))が必要で、大規模問題では準Newton 法(BFGS)や共役勾配法を使う。</li><li>Nelder–Mead 法は低次元では頑健だが、高次元では非常に遅く、収束の保証も弱い。</li></ul>`,
    applications: ['機械学習のパラメータ学習(確率的勾配降下法・モーメンタム・Adam)。', '構造最適化(軽量化しつつ応力・変位の制約を満たす形状・寸法の決定)。', 'サスペンションのばね・減衰の最適化(乗り心地と操縦安定性の多目的最適化)。', '実験データへのモデルのフィッティング(非線形最小二乗法、Gauss–Newton・Levenberg–Marquardt)。', '制御器のゲイン調整、生産計画・物流の最適化。'],
    exercises: ['2次関数 κ = 10 で α を 0.05, 0.15, 0.18, 0.2, 0.21 と変え、収束の速さと発散の境界を確かめよ。最適な α* = 2/(1+κ) と比較せよ。', 'κ = 1, 10, 100 で最急降下法の反復回数を比較し、(κ−1)/(κ+1) の理論と照合せよ。', 'ローゼンブロック関数で Newton 法と最急降下法の反復回数を比較し、谷の形と関連付けて説明せよ。', 'ヒンメルブラウ関数で初期点を変え、4つの極小のどれに収束するかの領域を調べよ。', '1/4車両モデルのダンパー減衰係数を、ランダム路面での RMS 加速度を最小化するように選ぶ問題を、この実験の考え方で定式化せよ。'],
    compute(p) {
      const F = FUNCS[p.func]; const f = (x) => F.f(x, p), g = (x) => F.g(x, p), H = (x) => F.H(x, p);
      const x0 = [p.x0, p.y0]; let res;
      const o = { alpha: p.alpha, beta: p.beta, maxIter: p.maxIter, tol: p.tol };
      if (p.method === 'gd') res = N.opt.gradientDescent(f, g, x0, o);
      else if (p.method === 'mom') res = N.opt.momentum(f, g, x0, o);
      else if (p.method === 'newton') res = N.opt.newton(f, g, H, x0, { maxIter: p.maxIter, tol: p.tol, alpha: 1 });
      else res = N.opt.nelderMead(f, x0, o);
      const path = res.path; const xf = res.x; const fv = path.map(f);
      const target = F.opt || F.minima.reduce((a, b) => (Math.hypot(b[0] - xf[0], b[1] - xf[1]) < Math.hypot(a[0] - xf[0], a[1] - xf[1]) ? b : a));
      const dist = Math.hypot(xf[0] - target[0], xf[1] - target[1]);
      const checks = [U.check('最適解までの距離 ‖x − x*‖', 0, dist, 1e-3, { kind: 'abs', note: F.opt ? '既知の最小点 (' + target.join(', ') + ')' : '最寄りの極小 (' + target.map((v) => v.toFixed(3)).join(', ') + ')' })];
      checks.push(U.checkValue('最終点の勾配ノルム ‖∇f‖', Math.hypot(...g(xf)), p.method === 'nm' ? 1e-2 : 1e-3, { note: p.method === 'nm' ? 'Nelder–Mead は関数値で収束判定するため緩い基準' : '' }));
      if (p.func === 'quad' && p.method === 'gd') { const k = Math.min(path.length - 1, 20); const ex = [x0[0] * Math.pow(1 - p.alpha, k), x0[1] * Math.pow(1 - p.alpha * p.kappa, k)]; checks.push(U.check('k = ' + k + ' 回目の位置(解析解 (1−αλ)^k x₀ と比較)', 0, Math.hypot(path[k][0] - ex[0], path[k][1] - ex[1]) / Math.hypot(...x0), 1e-10, { kind: 'abs', note: '反復式の実装検証' })); }
      // 等高線ヒートマップ
      const [[xa, xb], [ya, yb]] = F.range; const nx = 160, ny = 120; const z = []; let fmin = Infinity;
      for (let j = 0; j < ny; j++) { const row = []; for (let i = 0; i < nx; i++) { const v = f([xa + (xb - xa) * i / (nx - 1), ya + (yb - ya) * j / (ny - 1)]); fmin = Math.min(fmin, v); row.push(v); } z.push(row); }
      const zl = z.map((r) => r.map((v) => Math.log10(v - fmin + 1e-3)));
      const pathIn = path.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
      const gn = path.map((q) => Math.hypot(...g(q)));
      const fopt = f(target);
      return {
        metrics: [{ label: '反復回数', value: path.length - 1, unit: '回' }, { label: '最終点 x', value: xf[0], unit: '' }, { label: '最終点 y', value: xf[1], unit: '' }, { label: '最終の関数値 f', value: f(xf), unit: '' }, { label: '最適解までの距離', value: dist, unit: '' }].concat(p.func === 'quad' ? [{ label: '最適学習率 2/(1+κ)', value: 2 / (1 + p.kappa), unit: '' }, { label: '理論収束率 (κ−1)/(κ+1)', value: (p.kappa - 1) / (p.kappa + 1), unit: '' }] : []),
        warnings: !xf.every(Number.isFinite) || Math.abs(f(xf)) > 1e50 ? ['反復が発散しました(学習率が大きすぎる可能性)。'] : [],
        checks,
        plots: [
          { id: 'contour', title: '探索経路(背景:log₁₀(f − f_min)、' + F.label + ')', xLabel: 'x', yLabel: 'y', heatmap: { z: zl, xRange: [xa, xb], yRange: [ya, yb], zLabel: 'log₁₀ f' }, series: [{ name: '探索経路', x: pathIn.map((q) => q[0]), y: pathIn.map((q) => q[1]), color: '#ffffff', width: 1.5, marker: 'circle', markerSize: 2.5, markerEvery: Math.max(1, Math.floor(pathIn.length / 80)) }, { name: '最適解', x: (F.opt ? [F.opt] : F.minima).map((q) => q[0]), y: (F.opt ? [F.opt] : F.minima).map((q) => q[1]), type: 'points', color: '#D55E00', marker: 'cross', markerSize: 6 }] },
          { id: 'conv', title: '収束履歴:f(x_k) − f* と ‖∇f(x_k)‖', xLabel: '反復回数 k', yLabel: '値(対数)', yLog: true, series: [{ name: 'f(x_k) − f*', x: fv.map((_, i) => i), y: fv.map((v) => Math.max(v - fopt, 1e-300)), color: 0 }, { name: '‖∇f(x_k)‖', x: gn.map((_, i) => i), y: gn.map((v) => Math.max(v, 1e-300)), color: 2, dash: [5, 3] }] },
        ],
        anim: {
          duration: Math.max(1, path.length - 1), rate: Math.max(1, (path.length - 1) / 8), loop: false, timeLabel: (t) => 'k = ' + Math.min(path.length - 1, Math.floor(t)),
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const k = Math.min(path.length - 1, Math.floor(t)); const S = Math.min(w * 0.6, (h - 20) * (xb - xa) / (yb - ya)); const Hh = S * (yb - ya) / (xb - xa);
            const off = document.createElement('canvas'); off.width = nx; off.height = ny; const img = off.getContext('2d').createImageData(nx, ny); let lo = Infinity, hi = -Infinity; zl.forEach((r) => r.forEach((v) => { lo = Math.min(lo, v); hi = Math.max(hi, v); }));
            for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const col = SES.plot.cmap((zl[j][i] - lo) / (hi - lo)); const q = ((ny - 1 - j) * nx + i) * 4; img.data[q] = col[0]; img.data[q + 1] = col[1]; img.data[q + 2] = col[2]; img.data[q + 3] = 255; }
            off.getContext('2d').putImageData(img, 0, 0); ctx.drawImage(off, 10, 10, S, Hh);
            const X = (v) => 10 + (v - xa) / (xb - xa) * S, Y = (v) => 10 + Hh - (v - ya) / (yb - ya) * Hh;
            ctx.save(); ctx.beginPath(); ctx.rect(10, 10, S, Hh); ctx.clip(); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.beginPath(); for (let i = 0; i <= k; i++) { const q = path[i]; if (!q.every(Number.isFinite)) break; if (i) ctx.lineTo(X(q[0]), Y(q[1])); else ctx.moveTo(X(q[0]), Y(q[1])); } ctx.stroke();
            ctx.fillStyle = '#D55E00'; const q = path[k]; if (q.every(Number.isFinite)) { ctx.beginPath(); ctx.arc(X(q[0]), Y(q[1]), 5, 0, 2 * Math.PI); ctx.fill(); } ctx.restore();
            SES.draw.text(ctx, '反復 k = ' + k, S + 24, 14, c); SES.draw.text(ctx, 'x = ' + U.fmt(q[0], 6), S + 24, 34, c); SES.draw.text(ctx, 'y = ' + U.fmt(q[1], 6), S + 24, 54, c); SES.draw.text(ctx, 'f = ' + U.fmt(f(q), 6), S + 24, 74, c);
          },
        },
        table: { columns: ['k', 'x', 'y', 'f', '|grad|'], rows: path.map((q, i) => [i, q[0], q[1], fv[i], gn[i]]) },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
