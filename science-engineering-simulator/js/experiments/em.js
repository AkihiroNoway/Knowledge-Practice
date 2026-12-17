/* 電磁気学:一様な電場・磁場中の荷電粒子の運動(ローレンツ力) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;
  const PARTICLES = { proton: { q: 1.602176634e-19, m: 1.67262192e-27, label: '陽子' }, electron: { q: -1.602176634e-19, m: 9.1093837e-31, label: '電子' }, alpha: { q: 3.204353268e-19, m: 6.6446573e-27, label: 'α粒子' } };

  /** Boris 法(粒子シミュレーションの標準解法) */
  function boris(qm, E, B, x0, v0, dt, nSteps) {
    const xs = [x0.slice()], vs = [v0.slice()]; let x = x0.slice(), v = v0.slice();
    const t = B.map((b) => qm * b * dt / 2); const t2 = t[0] ** 2 + t[1] ** 2 + t[2] ** 2; const s = t.map((ti) => 2 * ti / (1 + t2));
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    for (let n = 0; n < nSteps; n++) {
      const vm = v.map((vi, i) => vi + qm * E[i] * dt / 2);
      const vp1 = cross(vm, t).map((c, i) => vm[i] + c);
      const vp = cross(vp1, s).map((c, i) => vm[i] + c);
      v = vp.map((vi, i) => vi + qm * E[i] * dt / 2);
      x = x.map((xi, i) => xi + v[i] * dt);
      xs.push(x.slice()); vs.push(v.slice());
    }
    return { xs, vs };
  }

  SES.registry.define({
    id: 'lorentz', order: 120, category: 'em',
    title: '電磁気学:電場・磁場中の荷電粒子(ローレンツ力)',
    summary: '一様な磁場中のサイクロトロン運動と、電場を加えたときの E×B ドリフトを、解析解と数値解(RK4・Boris 法)で比較する。エネルギー保存と長時間精度の違いを調べる。',
    tags: ['電磁気', 'ローレンツ力', 'サイクロトロン運動', 'E×Bドリフト', 'Boris法', 'ODE', '検証'],
    params: [
      { key: 'particle', label: '粒子', type: 'select', default: 'proton', options: Object.entries(PARTICLES).map(([k, v]) => ({ value: k, label: v.label + '(q = ' + U.fmt(v.q, 4) + ' C)' })) },
      { key: 'B', label: '磁束密度(z 方向)', symbol: 'B_z', unit: 'T', type: 'number', min: 1e-6, max: 20, step: 0.001, default: 0.1 },
      { key: 'Ex', label: '電場 x 成分', symbol: 'E_x', unit: 'V/m', type: 'number', min: -1e7, max: 1e7, step: 100, default: 0 },
      { key: 'Ey', label: '電場 y 成分', symbol: 'E_y', unit: 'V/m', type: 'number', min: -1e7, max: 1e7, step: 100, default: 2000 },
      { key: 'Ez', label: '電場 z 成分', symbol: 'E_z', unit: 'V/m', type: 'number', min: -1e7, max: 1e7, step: 100, default: 0 },
      { key: 'vx0', label: '初速度 x', symbol: 'v_x0', unit: 'm/s', type: 'number', min: -1e7, max: 1e7, step: 1000, default: 1e5 },
      { key: 'vy0', label: '初速度 y', symbol: 'v_y0', unit: 'm/s', type: 'number', min: -1e7, max: 1e7, step: 1000, default: 0 },
      { key: 'vz0', label: '初速度 z', symbol: 'v_z0', unit: 'm/s', type: 'number', min: -1e7, max: 1e7, step: 1000, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', default: 'boris', options: [{ value: 'boris', label: 'Boris 法(2次、位相空間体積保存)' }, { value: 'rk4', label: '古典的Runge–Kutta法(4次)' }, { value: 'euler', label: '前進Euler法(1次)' }] },
      { key: 'nPer', label: '計算する周回数', symbol: 'N_rev', unit: '周', type: 'number', min: 0.5, max: 500, step: 0.5, default: 5 },
      { key: 'spp', label: '1周あたりの刻み数', symbol: 'T_c/Δt', unit: '—', type: 'number', integer: true, min: 4, max: 10000, step: 1, default: 100 },
    ],
    presets: [
      { name: 'サイクロトロン運動(E = 0)', params: { particle: 'proton', B: 0.1, Ex: 0, Ey: 0, Ez: 0, vx0: 1e5, vy0: 0, vz0: 0, method: 'boris', nPer: 5, spp: 100 } },
      { name: 'E×B ドリフト', params: { particle: 'proton', B: 0.1, Ex: 0, Ey: 2000, Ez: 0, vx0: 1e5, vy0: 0, vz0: 0, method: 'boris', nPer: 5, spp: 100 } },
      { name: '長時間:RK4 のエネルギー減衰', demo: true, params: { particle: 'proton', B: 0.1, Ex: 0, Ey: 0, Ez: 0, vx0: 1e5, vy0: 0, vz0: 0, method: 'rk4', nPer: 300, spp: 12 } },
      { name: '長時間:Boris 法(速さを厳密に保存)', demo: true, params: { particle: 'proton', B: 0.1, Ex: 0, Ey: 0, Ez: 0, vx0: 1e5, vy0: 0, vz0: 0, method: 'boris', nPer: 300, spp: 12 } },
      { name: '電子のらせん運動(v_z ≠ 0)', params: { particle: 'electron', B: 0.001, Ex: 0, Ey: 0, Ez: 0, vx0: 1e6, vy0: 0, vz0: 3e5, method: 'boris', nPer: 5, spp: 100 } },
    ],
    validate(p) {
      const n = p.nPer * p.spp; if (n > 300000) return { errors: { spp: 'ステップ数(周回数 × 刻み数)が 300,000 を超えます' } };
      const w = []; const vd = Math.hypot(p.Ex, p.Ey) / p.B; if (vd > 3e7) w.push('E×B ドリフト速度が光速の 10% を超えます(非相対論の仮定が破綻)。');
      if (Math.hypot(p.vx0, p.vy0, p.vz0) > 3e7) w.push('初速が光速の 10% を超えます(相対論的効果を無視しています)。');
      if (p.method === 'euler') w.push('前進Euler法は磁場中の回転運動で速さ(エネルギー)が必ず増大します。');
      return { warnings: w };
    },
    theory: `<h4>運動方程式(ローレンツ力)</h4>
<div class="eq">m dv/dt = q (E + v × B),   dr/dt = v</div>
<p>磁場の力は常に速度に垂直なので仕事をせず、E = 0 なら速さ |v| が保存する。</p>
<h4>サイクロトロン運動(B = B ẑ、E = 0)</h4>
<div class="eq">ω<sub>c</sub> = qB/m,   T<sub>c</sub> = 2π/|ω<sub>c</sub>|,   ラーマー半径 r<sub>L</sub> = m v<sub>⊥</sub> / (|q| B)</div>
<div class="eq">v<sub>x</sub> + i v<sub>y</sub> = (v<sub>x0</sub> + i v<sub>y0</sub>) e<sup>−iω<sub>c</sub>t</sup>,   v<sub>z</sub> = v<sub>z0</sub>(らせん運動)</div>
<h4>E×B ドリフト(E ⊥ B)</h4>
<div class="eq">v<sub>d</sub> = E × B / B² = (E<sub>y</sub>/B, −E<sub>x</sub>/B, 0)</div>
<p>ドリフト速度で動く座標系では電場が消え、純粋な円運動になる。解析解:</p>
<div class="eq">u = v<sub>⊥</sub> − v<sub>d</sub>:u<sub>x</sub> + iu<sub>y</sub> = (u₀) e<sup>−iω<sub>c</sub>t</sup>,   x + iy = (x₀ + iy₀) + v<sub>d</sub>t + (u₀/(−iω<sub>c</sub>))(e<sup>−iω<sub>c</sub>t</sup> − 1)</div>
<div class="eq">z = v<sub>z0</sub>t + ½(q/m)E<sub>z</sub>t²</div>
<h4>Boris 法</h4><p>電場による半ステップ加速 → 磁場による回転(厳密に速さを保つ)→ 電場による半ステップ加速、の順に更新する2次精度の解法。位相空間の体積を保存し、長時間でもエネルギー誤差が蓄積しない。</p>`,
    assumptions: ['電場・磁場は一様かつ時間変化しない(B は z 方向)。', '非相対論的(速さ ≪ 光速)。', '粒子が作る場(自己場)と放射による損失を無視する。', '重力は電磁力に比べて無視できる。'],
    conditions: { initial: 'r(0) = (0, 0, 0) [m]、v(0) = (v_x0, v_y0, v_z0) [m/s]', boundary: '無限空間(壁・境界なし)。' },
    verification: `<ul><li>位置の最大誤差(ラーマー半径で正規化)</li><li>E = 0 の場合:速さ |v| の相対変動(厳密には保存)</li><li>E ≠ 0 の場合:ガイディングセンター(1周期平均の位置)の移動速度と v<sub>d</sub> = E×B/B² の比較</li></ul>`,
    limits: `<ul><li>RK4 は短時間では非常に高精度だが、1周あたりの刻み数が少ないとエネルギーが単調に減少し、長時間で軌道が縮む。</li><li>Boris 法は速さを丸め誤差の範囲で保存するが、位相(回転角)に O((ω<sub>c</sub>Δt)²) の誤差がある。ω<sub>c</sub>Δt &lt; 2 が安定性の目安。</li><li>高エネルギー粒子(加速器・宇宙線)では相対論的運動方程式が必要。</li><li>実際のプラズマでは粒子間の衝突や集団的な電磁場(プラズマ振動)が重要になる。</li></ul>`,
    applications: ['サイクロトロン加速器、質量分析計(r_L から m/q を求める)。', 'ブラウン管・電子顕微鏡の電子ビームの偏向と集束。', '核融合プラズマの磁場閉じ込め、地球磁気圏(ヴァン・アレン帯)。', 'ホール効果(導体内のキャリアの E×B 運動)とホールセンサ、ホールスラスタ。', 'プラズマ粒子シミュレーション(PIC 法)の粒子更新アルゴリズム。'],
    exercises: ['B を2倍にするとラーマー半径と周期はどう変わるか。理論式から予想して確認せよ。', '陽子と電子で回転方向が逆になる理由を説明せよ。', 'E×B ドリフトの速度が粒子の電荷・質量によらない理由を説明せよ。', '周回数 300、刻み数 12 で RK4 と Boris 法を比較し、エネルギー誤差の振る舞いの違いを述べよ。', 'ホール効果の測定原理を、E×B ドリフトとつり合いの観点で説明せよ。'],
    compute(p) {
      const P = PARTICLES[p.particle]; const qm = P.q / P.m; const wc = qm * p.B; const Tc = 2 * Math.PI / Math.abs(wc);
      const dt = Tc / p.spp; const nSteps = Math.round(p.nPer * p.spp); const tEnd = nSteps * dt;
      const E = [p.Ex, p.Ey, p.Ez], B = [0, 0, p.B]; const v0 = [p.vx0, p.vy0, p.vz0];
      const vd = [p.Ey / p.B, -p.Ex / p.B];
      const u0 = { re: p.vx0 - vd[0], im: p.vy0 - vd[1] };
      const exact = (t) => { const c = Math.cos(wc * t), s = Math.sin(wc * t); const er = c - 1, ei = -s; // e^{-iwt} - 1
        const k = { re: 0, im: 1 / wc }; // u0/(−iω) = u0 · i/ω
        const fac = N.C.mul(N.C.mul(u0, k), { re: er, im: ei });
        return [vd[0] * t + fac.re, vd[1] * t + fac.im, p.vz0 * t + 0.5 * qm * p.Ez * t * t]; };
      let xs, vs, spRaw = null;
      if (p.method === 'boris') {
        // Boris 法は速度を半整数時刻で持つ(リープフロッグ)。v(−Δt/2) を解析解から与えて初期化し、表示用の整数時刻の速度は平均で求める
        const th = wc * dt / 2; const c = Math.cos(th), sn = Math.sin(th);
        const vh = [vd[0] + u0.re * c - u0.im * sn, vd[1] + u0.re * sn + u0.im * c, p.vz0 - qm * p.Ez * dt / 2];
        const r = boris(qm, E, B, [0, 0, 0], vh, dt, nSteps); spRaw = r.vs.map((v) => Math.hypot(...v)); xs = r.xs; vs = r.vs.map((v, i) => (i < r.vs.length - 1 ? v.map((vi, k) => 0.5 * (vi + r.vs[i + 1][k])) : v)); vs[0] = v0.slice();
      }
      else {
        const f = (t, y) => { const v = [y[3], y[4], y[5]]; return [v[0], v[1], v[2], qm * (E[0] + v[1] * B[2] - v[2] * B[1]), qm * (E[1] + v[2] * B[0] - v[0] * B[2]), qm * (E[2] + v[0] * B[1] - v[1] * B[0])]; };
        const r = N.integrate(f, [0, 0, 0, ...v0], { t1: tEnd, dt, method: p.method }); xs = r.t.map((_, i) => [r.y[0][i], r.y[1][i], r.y[2][i]]); vs = r.t.map((_, i) => [r.y[3][i], r.y[4][i], r.y[5][i]]);
      }
      const t = xs.map((_, i) => i * dt);
      const ex = t.map(exact);
      const rL = Math.hypot(u0.re, u0.im) / Math.abs(wc);
      const err = xs.map((x, i) => Math.hypot(x[0] - ex[i][0], x[1] - ex[i][1], x[2] - ex[i][2]));
      const sp = vs.map((v) => Math.hypot(...v)); const sp0 = Math.hypot(...v0);
      const checks = [U.check('位置の最大誤差 / ラーマー半径', 0, N.maxAbs(err) / Math.max(rL, 1e-30), 2e-2, { kind: 'abs', note: '許容 2%' })];
      if (p.Ex === 0 && p.Ey === 0 && p.Ez === 0) checks.push(U.checkValue('速さの相対変動 max||v|/|v₀| − 1|', N.maxAbs((spRaw || sp).map((s) => s / sp0 - 1)), 1e-6, { note: spRaw ? '磁場は仕事をしない(Boris 法は半整数時刻の速度で評価)' : '磁場は仕事をしない' }));
      else if (p.nPer >= 2) {
        // ガイディングセンター:最初と最後の整数周期の平均位置
        const per = p.spp; const avg = (a, b) => [0, 1].map((k) => N.mean(xs.slice(a, b).map((x) => x[k])));
        const nF = Math.floor(nSteps / per); const g1 = avg(0, per), g2 = avg((nF - 1) * per, nF * per); const vdN = [(g2[0] - g1[0]) / ((nF - 1) * per * dt), (g2[1] - g1[1]) / ((nF - 1) * per * dt)];
        if (nF >= 2) checks.push(U.check('ドリフト速度 |v_d| [m/s](E×B/B²)', Math.hypot(...vd), Math.hypot(...vdN), 1e-2));
      }
      const tPer = t.map((x) => x / Tc);
      return {
        metrics: [
          { label: 'サイクロトロン角振動数 ω_c', value: wc, unit: 'rad/s' }, { label: '周期 T_c', value: Tc, unit: 's' }, { label: 'ラーマー半径 r_L(ドリフト系)', value: rL, unit: 'm' },
          { label: 'E×B ドリフト速度', value: Math.hypot(...vd), unit: 'm/s' }, { label: 'ω_c Δt', value: Math.abs(wc) * dt, unit: 'rad' }, { label: '最終の速さ / 初速', value: sp[sp.length - 1] / sp0, unit: '—' },
        ],
        checks,
        plots: [
          { id: 'xy', title: '軌道(x–y 平面、B は紙面手前向き)', xLabel: 'x [m]', yLabel: 'y [m]', equalAspect: true, series: [{ name: '解析解', x: ex.map((v) => v[0]), y: ex.map((v) => v[1]), color: 0, width: 2 }, { name: '数値解', x: xs.map((v) => v[0]), y: xs.map((v) => v[1]), color: 2, dash: [5, 4] }] },
          { id: 'err', title: '位置誤差 / ラーマー半径', xLabel: '時間 t / T_c [周]', yLabel: '誤差 [−]', series: [{ name: '数値解', x: tPer, y: err.map((e) => e / rL), color: 2 }] },
          { id: 'speed', title: '速さの相対変化 |v|/|v₀| − 1', xLabel: '時間 t / T_c [周]', yLabel: '[−]', series: [{ name: '数値解', x: tPer, y: (spRaw || sp).map((s) => s / sp0 - 1), color: 2 }].concat(p.Ex || p.Ey || p.Ez ? [{ name: '解析解', x: tPer, y: ex.map((_, i) => { const tt = t[i]; const c = Math.cos(wc * tt), s = Math.sin(wc * tt); const vx = vd[0] + u0.re * c + u0.im * s, vy = vd[1] - u0.re * s + u0.im * c; return Math.hypot(vx, vy, p.vz0 + qm * p.Ez * tt) / sp0 - 1; }), color: 0, dash: [4, 3] }] : []) },
          { id: 'z', title: 'z 方向の運動', xLabel: '時間 t / T_c [周]', yLabel: 'z [m]', series: [{ name: '解析解', x: tPer, y: ex.map((v) => v[2]), color: 0 }, { name: '数値解', x: tPer, y: xs.map((v) => v[2]), color: 2, dash: [5, 4] }] },
        ],
        anim: {
          duration: tEnd, rate: tEnd / 8, timeLabel: (tt) => 't = ' + U.fmt(tt, 4) + ' s(' + (tt / Tc).toFixed(2) + ' 周)',
          draw(ctx, w, h, tt) {
            const c = SES.draw.clear(ctx, w, h); const X = xs.map((v) => v[0]), Y = xs.map((v) => v[1]);
            const x0 = Math.min(...X, ...ex.map((v) => v[0])), x1 = Math.max(...X, ...ex.map((v) => v[0])), y0 = Math.min(...Y, ...ex.map((v) => v[1])), y1 = Math.max(...Y, ...ex.map((v) => v[1]));
            const sc = Math.min((w - 40) / (x1 - x0 || 1), (h - 60) / (y1 - y0 || 1)); const ox = 20 - x0 * sc + ((w - 40) - (x1 - x0) * sc) / 2, oy = h - 20 + y0 * sc - ((h - 60) - (y1 - y0) * sc) / 2;
            const k = Math.min(xs.length - 1, Math.round(tt / dt));
            ctx.strokeStyle = c.grid; ctx.lineWidth = 1; ctx.beginPath(); ex.forEach((v, i) => (i ? ctx.lineTo(ox + v[0] * sc, oy - v[1] * sc) : ctx.moveTo(ox + v[0] * sc, oy - v[1] * sc))); ctx.stroke();
            ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i <= k; i++) (i ? ctx.lineTo(ox + X[i] * sc, oy - Y[i] * sc) : ctx.moveTo(ox + X[i] * sc, oy - Y[i] * sc)); ctx.stroke();
            ctx.fillStyle = c.main; ctx.beginPath(); ctx.arc(ox + X[k] * sc, oy - Y[k] * sc, 6, 0, 2 * Math.PI); ctx.fill();
            ctx.strokeStyle = c.accent; const v = vs[k]; const vl = Math.hypot(v[0], v[1]) || 1; SES.draw.arrow(ctx, ox + X[k] * sc, oy - Y[k] * sc, ox + X[k] * sc + v[0] / vl * 30, oy - Y[k] * sc - v[1] / vl * 30);
            SES.draw.text(ctx, 'B ⊙(紙面手前向き)  灰線:解析解  橙線:数値解の軌跡  矢印:速度の向き', 10, 8, c, { size: 12 });
          },
        },
        table: CM.table([{ name: 't [s]', data: t }, { name: 'x [m]', data: xs.map((v) => v[0]) }, { name: 'y [m]', data: xs.map((v) => v[1]) }, { name: 'z [m]', data: xs.map((v) => v[2]) }, { name: 'x_exact [m]', data: ex.map((v) => v[0]) }, { name: 'y_exact [m]', data: ex.map((v) => v[1]) }, { name: '|v| [m/s]', data: sp }]),
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
