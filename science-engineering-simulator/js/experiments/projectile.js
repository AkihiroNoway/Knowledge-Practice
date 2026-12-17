/* 運動方程式:空気抵抗のある放物運動 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  function analytic(p, model) {
    const th = p.angle * Math.PI / 180, u0 = p.v0 * Math.cos(th), w0 = p.v0 * Math.sin(th), g = p.g;
    if (model === 'none') return { x: (t) => u0 * t, y: (t) => w0 * t - 0.5 * g * t * t, vx: () => u0, vy: (t) => w0 - g * t };
    const b = p.kLin / p.m; const e = (t) => Math.exp(-b * t);
    return { x: (t) => u0 / b * (1 - e(t)), y: (t) => (w0 + g / b) / b * (1 - e(t)) - g * t / b, vx: (t) => u0 * e(t), vy: (t) => (w0 + g / b) * e(t) - g / b };
  }
  function rhs(p, model) {
    return (t, s) => {
      const vx = s[2], vy = s[3]; let ax = 0, ay = -p.g;
      if (model === 'linear') { ax -= p.kLin / p.m * vx; ay -= p.kLin / p.m * vy; }
      else if (model === 'quad') { const v = Math.hypot(vx, vy); const k = 0.5 * p.rho * p.Cd * p.A / p.m; ax -= k * v * vx; ay -= k * v * vy; }
      return [vx, vy, ax, ay];
    };
  }
  /** 着地点(y=0)を線形補間で求める */
  function landing(t, x, y) {
    for (let i = 1; i < y.length; i++) if (y[i] < 0 && y[i - 1] >= 0) { const s = y[i - 1] / (y[i - 1] - y[i]); return { t: t[i - 1] + s * (t[i] - t[i - 1]), x: x[i - 1] + s * (x[i] - x[i - 1]), i }; }
    return null;
  }

  SES.registry.define({
    id: 'projectile', order: 40, category: 'vibration',
    title: '運動方程式:空気抵抗のある放物運動',
    summary: 'ニュートンの運動方程式を数値的に解く基本例。真空中・速度比例抵抗(解析解あり)・速度の2乗に比例する抵抗(解析解なし)を比較し、飛距離・到達時間・終端速度を調べる。',
    tags: ['力学', 'ニュートンの法則', '空気抵抗', '終端速度', 'ODE', '検証'],
    params: [
      { key: 'model', label: '抵抗モデル(数値解の対象)', type: 'select', default: 'quad', options: [{ value: 'none', label: '抵抗なし(真空)' }, { value: 'linear', label: '速度比例抵抗 F = −b v' }, { value: 'quad', label: '速度2乗抵抗 F = −½ρC_dA|v|v' }] },
      { key: 'm', label: '質量', symbol: 'm', unit: 'kg', type: 'number', min: 0.001, max: 100, step: 0.01, default: 0.145 },
      { key: 'v0', label: '初速', symbol: 'v₀', unit: 'm/s', type: 'number', min: 0.1, max: 500, step: 0.5, default: 40 },
      { key: 'angle', label: '発射角', symbol: 'θ', unit: '°', type: 'number', min: 1, max: 89, step: 1, default: 45 },
      { key: 'g', label: '重力加速度', symbol: 'g', unit: 'm/s²', type: 'number', min: 0.1, max: 30, step: 0.01, default: 9.81 },
      { key: 'kLin', label: '線形抵抗係数', symbol: 'b', unit: 'kg/s', type: 'number', min: 1e-5, max: 10, step: 0.001, default: 0.02 },
      { key: 'Cd', label: '抗力係数', symbol: 'C_d', unit: '—', type: 'number', min: 0.01, max: 2, step: 0.01, default: 0.35 },
      { key: 'A', label: '前面投影面積', symbol: 'A', unit: 'm²', type: 'number', min: 1e-5, max: 10, step: 0.0001, default: 0.0042 },
      { key: 'rho', label: '空気密度', symbol: 'ρ', unit: 'kg/m³', type: 'number', min: 0, max: 10, step: 0.01, default: 1.2 },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 0.5, step: 0.001, default: 0.01 },
    ],
    presets: [
      { name: '野球ボール(速度2乗抵抗)', params: { model: 'quad', m: 0.145, v0: 40, angle: 45, g: 9.81, Cd: 0.35, A: 0.0042, rho: 1.2, method: 'rk4', dt: 0.01 } },
      { name: '速度比例抵抗(解析解と比較)', params: { model: 'linear', m: 0.145, v0: 40, angle: 45, g: 9.81, kLin: 0.02, method: 'rk4', dt: 0.01 } },
      { name: '真空中(前進Euler法の誤差)', demo: true, params: { model: 'none', m: 1, v0: 40, angle: 45, g: 9.81, method: 'euler', dt: 0.05 } },
      { name: 'ピンポン玉(抵抗が支配的)', params: { model: 'quad', m: 0.0027, v0: 20, angle: 30, g: 9.81, Cd: 0.5, A: 0.00126, rho: 1.2, method: 'rk4', dt: 0.002 } },
    ],
    validate(p) { const T = 2 * p.v0 / p.g; if (T / p.dt > 400000) return { errors: { dt: 'ステップ数が多すぎます' } }; return { warnings: T / p.dt < 30 ? ['飛行時間に対して Δt が粗く、着地点の精度が低下します。'] : [] }; },
    theory: `<h4>支配方程式(ニュートンの第2法則)</h4>
<div class="eq">m dv/dt = m g + F<sub>D</sub>,   dr/dt = v,   g = (0, −g)</div>
<p>抗力 F<sub>D</sub> のモデル:</p>
<div class="eq">真空:F<sub>D</sub> = 0    線形抵抗:F<sub>D</sub> = −b v    2乗抵抗:F<sub>D</sub> = −½ ρ C<sub>d</sub> A |v| v</div>
<h4>解析解</h4>
<p>真空:x = v₀cosθ·t、y = v₀sinθ·t − ½gt²、飛距離 R = v₀² sin2θ / g</p>
<p>線形抵抗(β = b/m):</p>
<div class="eq">x(t) = (u₀/β)(1 − e<sup>−βt</sup>),   y(t) = ((w₀ + g/β)/β)(1 − e<sup>−βt</sup>) − (g/β) t</div>
<p>2乗抵抗は x, y 方向が |v| を通じて結合する非線形方程式で、一般の初期角度では閉じた解析解がない。</p>
<h4>終端速度</h4>
<div class="eq">線形:v<sub>t</sub> = mg/b    2乗:v<sub>t</sub> = √( 2mg / (ρ C<sub>d</sub> A) )</div>
<h4>レイノルズ数(抵抗則の目安)</h4>
<div class="eq">Re = ρ v D / μ(μ:空気の粘性係数 ≈ 1.8×10⁻⁵ Pa·s)</div>
<p>Re ≲ 1 では線形抵抗(ストークス抵抗)、10³ ≲ Re ≲ 2×10⁵ では2乗抵抗(C<sub>d</sub> ≈ 一定)が良い近似になる。</p>`,
    assumptions: ['物体は質点とし、回転(マグヌス効果)や揚力を無視する。', '重力加速度は一定・一様、地球の自転(コリオリ力)と曲率は無視。', '風はなく、空気密度 ρ と抗力係数 C_d は一定。', '地面は y = 0 の平面で、着地で計算を終了する。'],
    conditions: { initial: 'x(0) = 0, y(0) = 0 [m],  vx(0) = v₀ cos θ, vy(0) = v₀ sin θ [m/s]', boundary: '終了条件:y = 0(地面への着地)を線形補間で検出。' },
    verification: `<ul><li>真空・線形抵抗:解析解と数値解の位置誤差、着地時刻・飛距離の誤差</li><li>2乗抵抗:解析解がないため、Dormand–Prince 法(相対許容誤差 10⁻¹¹)による高精度参照解と比較</li><li>2乗抵抗:鉛直落下させたときの最終速度が終端速度の理論値に収束するか(別計算)</li></ul>`,
    limits: `<ul><li>着地点は刻み内の線形補間で求めるため、Δt が粗いと O(Δt²) の補間誤差が加わる。</li><li>前進Euler法では、真空中でも y の誤差が O(Δt) で生じる(放物線より高く飛ぶ)。</li><li>実際の球技では回転による揚力(マグヌス力)や C<sub>d</sub> の Re 依存性(ドラッグクライシス)が大きく影響する。</li><li>高速・長距離の弾道では高度による空気密度変化、音速付近の抵抗増大を考慮する必要がある。</li></ul>`,
    applications: ['スポーツ工学(打球・投球・ゴルフボールの飛距離)。', '散水・消火ノズルの水滴到達距離。', '落下物の安全評価(終端速度)。', '粒子の沈降(線形抵抗:サイクロン集塵機、沈殿槽の設計)。', 'ロケット・ドローンの運動シミュレーションの基礎。'],
    exercises: ['真空中で飛距離が最大になる角度は 45°。2乗抵抗では最適角度はどう変わるか、角度を変えて調べよ。', '野球ボールの終端速度を計算し、初速 40 m/s との比から抵抗の重要性を評価せよ。', '前進Euler法で Δt を半分にすると、着地点の誤差は何分の1になるか。', '線形抵抗の解析解で b → 0 の極限をとると真空の式に戻ることを示せ。', 'ピンポン玉のように抵抗が大きいと、軌道が左右非対称になる理由を説明せよ。'],
    compute(p) {
      const th = p.angle * Math.PI / 180; const s0 = [0, 0, p.v0 * Math.cos(th), p.v0 * Math.sin(th)];
      const Tmax = 2 * p.v0 * Math.sin(th) / p.g * 1.5 + 1;
      const run = (model, method, dt) => N.integrate(rhs(p, model), s0, { t1: Tmax, dt, method, stopIf: (t, y) => y[1] < 0 && t > 0 });
      const r = run(p.model, p.method, p.dt);
      const t = r.t, x = r.y[0], y = r.y[1];
      const L = landing(t, x, y);
      const checks = []; let ref = null; const series = [];
      if (p.model !== 'quad') {
        const a = analytic(p, p.model);
        const ex = t.map(a.x), ey = t.map(a.y);
        const errPos = t.map((_, i) => Math.hypot(x[i] - ex[i], y[i] - ey[i]));
        const scale = Math.max(...ex.map(Math.abs), 1e-9);
        checks.push(U.check('位置の最大誤差 / 水平到達距離', 0, N.maxAbs(errPos) / scale, 1e-3, { kind: 'abs', note: '許容 0.1%' }));
        // 着地時刻(解析解):二分法
        let lo = 1e-9, hi = Tmax * 4; for (let k = 0; k < 200; k++) { const mid = (lo + hi) / 2; if (a.y(mid) > 0) lo = mid; else hi = mid; }
        if (L) { checks.push(U.check('飛行時間 [s]', lo, L.t, 1e-3)); checks.push(U.check('飛距離 [m]', a.x(lo), L.x, 1e-3)); }
        const ta = N.linspace(0, lo, 300); ref = { x: ta.map(a.x), y: ta.map(a.y), name: '解析解' };
      } else {
        const rr = N.integrateAdaptive(rhs(p, 'quad'), s0, { t1: Tmax, rtol: 1e-11, atol: 1e-12, stopIf: (tt, yy) => yy[1] < 0 });
        const Lr = landing(rr.t, rr.y[0], rr.y[1]);
        // 着地を高精度に:最後の区間を細かく再積分
        if (Lr && L) {
          const fine = N.integrate(rhs(p, 'quad'), s0, { t1: Tmax, dt: 1e-4, method: 'rk4', stopIf: (tt, yy) => yy[1] < 0 });
          const Lf = landing(fine.t, fine.y[0], fine.y[1]);
          checks.push(U.check('飛距離 [m](参照解:RK4 Δt=10⁻⁴)', Lf.x, L.x, 2e-3));
          checks.push(U.check('飛行時間 [s](参照解)', Lf.t, L.t, 2e-3));
          checks.push(U.check('参照解どうしの一致(RK4 微小刻み と DP45)', Lf.x, Lr.x, 1e-5, { note: '参照解の信頼性' }));
        }
        ref = { x: rr.y[0], y: rr.y[1], name: '高精度参照解(DP45)' };
        // 終端速度の検証:鉛直落下
        if (p.rho > 0) {
          const vt = Math.sqrt(2 * p.m * p.g / (p.rho * p.Cd * p.A)); const tau = vt / p.g;
          const fall = N.integrate((tt, s) => { const k = 0.5 * p.rho * p.Cd * p.A / p.m; return [s[1], -p.g + k * s[1] * s[1]]; }, [0, 0], { t1: 12 * tau, dt: tau / 200, method: 'rk4' });
          checks.push(U.check('鉛直落下の最終速度 → 終端速度 v_t [m/s]', vt, -fall.y[1][fall.y[1].length - 1], 1e-4));
        }
      }
      const vac = analytic(p, 'none'); const Tv = 2 * p.v0 * Math.sin(th) / p.g; const tv = N.linspace(0, Tv, 200);
      series.push({ name: '真空(解析)', x: tv.map(vac.x), y: tv.map(vac.y), color: 5, dash: [2, 3] });
      if (p.model === 'quad' || p.model === 'none') { const rl = run('linear', 'rk4', 0.005); series.push({ name: '線形抵抗(b=' + p.kLin + ')', x: rl.y[0], y: rl.y[1], color: 3, dash: [8, 3] }); }
      series.push({ name: ref.name, x: ref.x, y: ref.y, color: 0, width: 2 });
      series.push({ name: '数値解(' + { none: '真空', linear: '線形抵抗', quad: '2乗抵抗' }[p.model] + ')', x, y, color: 2, dash: [6, 4], marker: 'circle', markerSize: 2.5 });
      const speed = t.map((_, i) => Math.hypot(r.y[2][i], r.y[3][i]));
      const vtQ = p.rho > 0 ? Math.sqrt(2 * p.m * p.g / (p.rho * p.Cd * p.A)) : Infinity;
      const Re = p.rho * p.v0 * 2 * Math.sqrt(p.A / Math.PI) / 1.8e-5;
      const maxH = Math.max(...y); const tEnd = L ? L.t : t[t.length - 1];
      return {
        metrics: [
          { label: '飛距離', value: L ? L.x : NaN, unit: 'm' }, { label: '飛行時間', value: L ? L.t : NaN, unit: 's' },
          { label: '最高到達高さ', value: maxH, unit: 'm' }, { label: '真空中の飛距離 v₀²sin2θ/g', value: p.v0 ** 2 * Math.sin(2 * th) / p.g, unit: 'm' },
          { label: '2乗抵抗の終端速度 v_t', value: vtQ, unit: 'm/s' }, { label: '線形抵抗の終端速度 mg/b', value: p.m * p.g / p.kLin, unit: 'm/s' },
          { label: '初速でのレイノルズ数 Re(球と仮定)', value: Re, unit: '—' },
        ],
        checks,
        plots: [
          { id: 'traj', title: '軌道 y(x)', xLabel: '水平距離 x [m]', yLabel: '高さ y [m]', equalAspect: false, yRange: [0, Math.max(maxH, Math.max(...series[0].y)) * 1.1], series },
          { id: 'speed', title: '速さ |v|(t)', xLabel: '時間 t [s]', yLabel: '速さ [m/s]', timeCursor: true, series: [{ name: '数値解', x: t, y: speed, color: 2 }].concat(Number.isFinite(vtQ) && p.model === 'quad' ? [{ name: '終端速度 v_t', x: [0, tEnd], y: [vtQ, vtQ], color: 5, dash: [4, 3] }] : []) },
        ],
        anim: {
          duration: tEnd,
          draw(ctx, w, h, tt) {
            const c = SES.draw.clear(ctx, w, h); const X1 = Math.max(...series.map((s) => Math.max(...s.x.filter(Number.isFinite)))) * 1.05; const Y1 = Math.max(maxH, Math.max(...series[0].y)) * 1.15;
            const sc = Math.min((w - 60) / X1, (h - 60) / Y1); const ox = 30, oy = h - 30;
            SES.draw.ground(ctx, 10, oy, w - 10, oy, 'down', c);
            ctx.lineWidth = 1; ctx.strokeStyle = c.sub; ctx.setLineDash([2, 3]); ctx.beginPath(); series[series.length - 2].x.forEach((xx, i) => { const yy = series[series.length - 2].y[i]; if (i) ctx.lineTo(ox + xx * sc, oy - yy * sc); else ctx.moveTo(ox + xx * sc, oy - yy * sc); }); ctx.stroke(); ctx.setLineDash([]);
            const k = t.findIndex((v) => v >= tt); const n = k < 0 ? t.length - 1 : k;
            ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i <= n; i++) { if (i) ctx.lineTo(ox + x[i] * sc, oy - y[i] * sc); else ctx.moveTo(ox, oy); } ctx.stroke();
            const xx = SES.draw.sample(t, x, tt), yy = Math.max(0, SES.draw.sample(t, y, tt)); const vx = SES.draw.sample(t, r.y[2], tt), vy = SES.draw.sample(t, r.y[3], tt);
            ctx.fillStyle = c.main; ctx.beginPath(); ctx.arc(ox + xx * sc, oy - yy * sc, 6, 0, 2 * Math.PI); ctx.fill();
            ctx.strokeStyle = c.accent; SES.draw.arrow(ctx, ox + xx * sc, oy - yy * sc, ox + xx * sc + vx * 1.5, oy - yy * sc - vy * 1.5);
            SES.draw.text(ctx, 't = ' + tt.toFixed(3) + ' s   x = ' + U.fmt(xx, 4) + ' m   y = ' + U.fmt(yy, 4) + ' m   |v| = ' + U.fmt(Math.hypot(vx, vy), 4) + ' m/s', 10, 8, c);
            SES.draw.text(ctx, '矢印:速度ベクトル  点線:参照解の軌道', 10, 26, c, { size: 11, color: c.sub });
          },
        },
        table: CM.table([{ name: 't [s]', data: t }, { name: 'x [m]', data: x }, { name: 'y [m]', data: y }, { name: 'vx [m/s]', data: r.y[2] }, { name: 'vy [m/s]', data: r.y[3] }]),
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
