/* 波動方程式(弦の振動)と2波源の干渉 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  function initShape(p) {
    if (p.shape === 'gauss') return (x) => Math.exp(-(((x - p.xc * p.L) / (p.width * p.L)) ** 2)) * p.amp;
    if (p.shape === 'pluck') return (x) => { const a = p.xc * p.L; return p.amp * (x <= a ? x / a : (p.L - x) / (p.L - a)); };
    return (x) => p.amp * Math.sin(p.mode * Math.PI * x / p.L);
  }
  /** ダランベール解(固定端 → 奇・周期 2L 拡張) */
  function dalembert(p, f) {
    const F = (s) => { const L2 = 2 * p.L; let r = ((s % L2) + L2) % L2; if (r <= p.L) return f(r); return -f(L2 - r); };
    return (x, t) => 0.5 * (F(x - p.c * t) + F(x + p.c * t));
  }
  function solveFDM(p, f, nx, C, tEnd, keepEvery) {
    const dx = p.L / nx, dt = C * dx / p.c, nt = Math.max(1, Math.round(tEnd / dt)); const dtA = tEnd / nt; const C2 = (p.c * dtA / dx) ** 2;
    const xs = N.linspace(0, p.L, nx + 1); let u0 = xs.map(f); u0[0] = 0; u0[nx] = 0;
    let u1 = u0.map((v, i) => (i === 0 || i === nx ? 0 : v + 0.5 * C2 * (u0[i + 1] - 2 * v + u0[i - 1])));
    const frames = [{ t: 0, u: u0.slice() }]; if (keepEvery && 1 % keepEvery === 0) frames.push({ t: dtA, u: u1.slice() });
    for (let n = 2; n <= nt; n++) {
      const u2 = new Array(nx + 1); u2[0] = 0; u2[nx] = 0;
      for (let i = 1; i < nx; i++) u2[i] = 2 * u1[i] - u0[i] + C2 * (u1[i + 1] - 2 * u1[i] + u1[i - 1]);
      u0 = u1; u1 = u2;
      if (keepEvery && (n % keepEvery === 0 || n === nt)) frames.push({ t: n * dtA, u: u1.slice() });
      if (!Number.isFinite(u1[nx >> 1]) || Math.abs(u1[nx >> 1]) > 1e6) { frames.push({ t: n * dtA, u: u1.slice(), diverged: true }); break; }
    }
    return { xs, u: u1, frames, dt: dtA, nt, C: p.c * dtA / dx };
  }

  SES.registry.define({
    id: 'wave1d', order: 80, category: 'wave',
    title: '波動方程式(弦の振動)',
    summary: '両端固定の弦を伝わる波を、差分法(中心差分・蛙跳び法)で解き、ダランベール解と比較する。クーラン数 C による安定性、数値分散、反射と定在波を調べる。',
    tags: ['波動', '偏微分方程式', '差分法', 'CFL条件', 'ダランベール解', '定在波', '検証'],
    params: [
      { key: 'L', label: '弦の長さ', symbol: 'L', unit: 'm', type: 'number', min: 0.1, max: 100, step: 0.1, default: 1 },
      { key: 'c', label: '波の速さ', symbol: 'c', unit: 'm/s', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'shape', label: '初期波形', type: 'select', default: 'gauss', options: [{ value: 'gauss', label: 'ガウス形パルス' }, { value: 'pluck', label: 'はじいた弦(三角形)' }, { value: 'mode', label: '固有モード sin(mπx/L)' }] },
      { key: 'amp', label: '初期振幅', symbol: 'a', unit: 'm', type: 'number', min: 1e-4, max: 1, step: 0.001, default: 0.01 },
      { key: 'xc', label: '中心・はじく位置(L に対する比)', symbol: 'x_c/L', unit: '—', type: 'number', min: 0.05, max: 0.95, step: 0.01, default: 0.3, showIf: (p) => p.shape !== 'mode' },
      { key: 'width', label: 'パルス幅(L に対する比)', symbol: 'w/L', unit: '—', type: 'number', min: 0.01, max: 0.5, step: 0.01, default: 0.05, showIf: (p) => p.shape === 'gauss' },
      { key: 'mode', label: 'モード番号', symbol: 'm', unit: '—', type: 'number', integer: true, min: 1, max: 20, step: 1, default: 2, showIf: (p) => p.shape === 'mode' },
      { key: 'nx', label: '空間分割数', symbol: 'N_x', unit: '—', type: 'number', integer: true, min: 10, max: 2000, step: 10, default: 200 },
      { key: 'C', label: 'クーラン数 cΔt/Δx', symbol: 'C', unit: '—', type: 'number', min: 0.05, max: 1.2, step: 0.01, default: 0.5 },
      { key: 'tPer', label: '計算時間(往復時間 2L/c の倍数)', symbol: 't_end·c/2L', unit: '—', type: 'number', min: 0.05, max: 10, step: 0.05, default: 1 },
    ],
    presets: [
      { name: 'ガウスパルスの伝播と反射(C=0.5)', params: { shape: 'gauss', C: 0.5, nx: 200, tPer: 1 } },
      { name: 'C = 1(魔法の時間刻み:差分解が厳密)', params: { shape: 'gauss', C: 1, nx: 200, tPer: 1 } },
      { name: 'CFL 条件違反(C = 1.05、不安定)', demo: true, params: { shape: 'gauss', C: 1.05, nx: 200, tPer: 0.5 } },
      { name: '粗い格子での数値分散', demo: true, params: { shape: 'gauss', C: 0.5, nx: 40, width: 0.05, tPer: 2 } },
      { name: '第3固有モード(定在波)', params: { shape: 'mode', mode: 3, C: 0.5, nx: 200, tPer: 1 } },
    ],
    validate(p) {
      const w = [];
      if (p.C > 1) w.push('クーラン数 C > 1 は CFL 条件に違反し、数値解は不安定(指数的に増大)になります。');
      const nt = p.tPer * 2 * p.L / p.c / (p.C * p.L / p.nx); if (nt * p.nx > 3e7) return { errors: { nx: '計算量が大きすぎます(N_x または計算時間を減らしてください)' } };
      if (p.shape === 'gauss' && p.width * p.nx < 4) w.push('パルス幅に対して格子が粗く(4点未満)、数値分散が顕著になります。');
      return { warnings: w };
    },
    theory: `<h4>支配方程式(1次元波動方程式)</h4>
<div class="eq">∂²u/∂t² = c² ∂²u/∂x²,   c = √(T/ρ<sub>l</sub>)(T:張力 [N]、ρ<sub>l</sub>:線密度 [kg/m])</div>
<h4>ダランベール解</h4>
<div class="eq">u(x, t) = ½ [ F(x − ct) + F(x + ct) ]   (初速度 0 の場合)</div>
<p>固定端 u(0,t) = u(L,t) = 0 を満たすため、F は初期波形 f を奇関数かつ周期 2L に拡張したもの。右向き・左向きの2つの波が重なり、端で位相が反転して反射する。</p>
<h4>固有モード(定在波)</h4><div class="eq">u = a sin(mπx/L) cos(ω<sub>m</sub>t),   ω<sub>m</sub> = mπc/L,   f<sub>m</sub> = mc/(2L)</div>
<h4>差分法(蛙跳び法・中心差分)</h4>
<div class="eq">u<sub>i</sub><sup>n+1</sup> = 2u<sub>i</sub><sup>n</sup> − u<sub>i</sub><sup>n−1</sup> + C² (u<sub>i+1</sub><sup>n</sup> − 2u<sub>i</sub><sup>n</sup> + u<sub>i−1</sub><sup>n</sup>),   C = cΔt/Δx</div>
<p>初期ステップ(初速度 0):u<sub>i</sub><sup>1</sup> = u<sub>i</sub><sup>0</sup> + (C²/2)(u<sub>i+1</sub><sup>0</sup> − 2u<sub>i</sub><sup>0</sup> + u<sub>i−1</sub><sup>0</sup>)。時間・空間とも2次精度。</p>
<h4>安定条件(CFL 条件)</h4><div class="eq">C = cΔt/Δx ≤ 1</div>`,
    assumptions: ['弦の変位は小さく(線形)、張力は一定、重力・曲げ剛性・空気抵抗を無視。', '波は横方向の1成分のみ。', '初速度は 0(静止状態から放す)。'],
    conditions: { initial: 'u(x, 0) = f(x)(初期波形)、∂u/∂t(x, 0) = 0', boundary: '両端固定(ディリクレ条件):u(0, t) = 0、u(L, t) = 0' },
    verification: `<ul><li>計算終了時刻の変位分布とダランベール解の最大誤差(初期振幅で正規化)</li><li>格子を細かくしたときの誤差の減少率(観測収束次数 ≈ 2)</li><li>C = 1 のとき差分解がダランベール解と(丸め誤差を除き)一致すること</li></ul>`,
    limits: `<ul><li><b>数値分散</b>:C &lt; 1 では波長の短い成分ほど遅く伝わり、パルスの後ろに振動の尾が生じる。1波長あたり 10〜20 格子点以上が目安。</li><li><b>CFL 条件</b>:情報が1ステップで1格子以上進むと不安定。C をわずかに超えるだけで高周波成分が指数的に増大する。</li><li>三角形(はじいた弦)の折れ点は2階微分が存在しないため、収束次数が低下する。</li><li>実際の弦は剛性による分散(高次倍音が高くなるインハーモニシティ)と減衰を持つ。</li></ul>`,
    applications: ['弦楽器の倍音構造(はじく位置で倍音の強さが変わる)。', '送電線・ケーブルの振動、橋梁ケーブルの風による振動。', '電気伝送線路の電圧波(電信方程式の無損失版)、反射とインピーダンス整合。', '地震波・音波・弾性波の数値シミュレーション(FDTD 法)の基礎。', '構造解析の陽解法における時間刻みの安定条件(CFL)。'],
    exercises: ['C = 0.5, 0.9, 1.0, 1.05 と変え、誤差と安定性を比較せよ。', 'N_x を 50, 100, 200, 400 と倍にして誤差の減少率を求め、2次精度であることを確かめよ。', '端で反射したパルスの符号が反転する理由を、奇関数拡張から説明せよ。', 'はじく位置を L/2 にすると偶数次の倍音が現れないことを、フーリエ係数から説明せよ。', '張力 T、線密度 ρ のギター弦(L = 0.65 m)の基本周波数を、c = √(T/ρ) から計算せよ。'],
    compute(p) {
      const f = initShape(p); const exact = dalembert(p, f);
      const tEnd = p.tPer * 2 * p.L / p.c;
      const nFrames = 150; const dx = p.L / p.nx; const dt0 = p.C * dx / p.c; const ntEst = Math.max(1, Math.round(tEnd / dt0));
      const sol = solveFDM(p, f, p.nx, p.C, tEnd, Math.max(1, Math.floor(ntEst / nFrames)));
      const xs = sol.xs; const ex = xs.map((x) => exact(x, sol.frames[sol.frames.length - 1].t));
      const err = sol.u.map((u, i) => u - ex[i]);
      const checks = []; const diverged = sol.frames[sol.frames.length - 1].diverged;
      checks.push(U.check('t_end での最大誤差 / 初期振幅', 0, N.maxAbs(err) / p.amp, 2e-2, { kind: 'abs', note: '許容 2%' }));
      // 収束性:周期の整数倍では誤差が打ち消し合う(超収束)ため、t = 0.3·(2L/c) で評価する
      const nxs = [50, 100, 200, 400, 800]; const conv = []; const tc = 0.3 * 2 * p.L / p.c;
      for (const n of nxs) { const s = solveFDM(p, f, n, Math.min(p.C, 0.9), tc, 0); const e = N.maxAbsDiff(s.u, s.xs.map((x) => exact(x, s.nt * s.dt))); conv.push(e / p.amp); }
      const order = -N.slope(nxs.slice(-3).map(Math.log10), conv.slice(-3).map(Math.log10));
      if (p.shape !== 'pluck' && Math.min(p.C, 0.9) < 0.99) checks.push(U.check('観測収束次数(C = ' + Math.min(p.C, 0.9) + ' 固定、t = 0.6L/c で評価)', 2, order, 0.35, { kind: 'abs', note: '理論 2次' }));
      if (Math.abs(sol.C - 1) < 1e-9) checks.push(U.check('C = 1 での差分解とダランベール解の一致', 0, N.maxAbs(err) / p.amp, 1e-9, { kind: 'abs', note: '丸め誤差程度' }));
      // x-t ヒートマップ
      const z = sol.frames.map((fr) => fr.u);
      const tArr = sol.frames.map((fr) => fr.t);
      return {
        metrics: [
          { label: 'Δx', value: dx, unit: 'm' }, { label: 'Δt', value: sol.dt, unit: 's' }, { label: '実際のクーラン数 C', value: sol.C, unit: '—' },
          { label: '時間ステップ数', value: sol.nt, unit: '回' }, { label: '基本振動数 f₁ = c/(2L)', value: p.c / (2 * p.L), unit: 'Hz' },
          { label: '最大誤差', value: N.maxAbs(err), unit: 'm' }, { label: '状態', value: diverged ? '発散(不安定)' : '安定', unit: '' },
        ],
        warnings: diverged ? ['数値解が発散したため計算を打ち切りました(CFL 条件違反)。'] : [],
        checks,
        plots: [
          { id: 'u', title: 't = ' + U.fmt(sol.frames[sol.frames.length - 1].t, 4) + ' s の変位分布', xLabel: '位置 x [m]', yLabel: '変位 u [m]', series: [{ name: 'ダランベール解', x: xs, y: ex, color: 0, width: 2 }, { name: '差分解', x: xs, y: sol.u, color: 2, dash: [6, 3], marker: 'circle', markerSize: 2 }, { name: '初期波形', x: xs, y: xs.map(f), color: 5, dash: [2, 3], width: 1 }] },
          { id: 'err', title: '誤差分布(差分解 − ダランベール解)', xLabel: '位置 x [m]', yLabel: '誤差 [m]', series: [{ name: '誤差', x: xs, y: err, color: 2 }] },
          { id: 'xt', title: '時空間図 u(x, t)(差分解)', xLabel: '位置 x [m]', yLabel: '時間 t [s]', heatmap: { z: z.map((r) => r.map((v) => (Number.isFinite(v) ? Math.max(-2 * p.amp, Math.min(2 * p.amp, v)) : 0))), xRange: [0, p.L], yRange: [0, tArr[tArr.length - 1] || tEnd], cmap: 'div', zRange: [-p.amp, p.amp], zLabel: 'u [m]' } },
          { id: 'conv', title: '収束性:格子分割数と誤差(両対数)', xLabel: '空間分割数 N_x', yLabel: '最大誤差 / 振幅', xLog: true, yLog: true, series: [{ name: '差分法 t=0.6L/c(観測次数 ' + (Number.isFinite(order) ? order.toFixed(2) : '—') + ')', x: nxs, y: conv, color: 0, marker: 'square', markerEvery: 1 }, { name: '2次の傾き(参考)', x: nxs, y: nxs.map((n) => conv[0] * (nxs[0] / n) ** 2), color: 5, dash: [3, 3] }] },
        ],
        anim: {
          duration: tArr[tArr.length - 1] || tEnd, rate: (tArr[tArr.length - 1] || tEnd) / 6,
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const k = Math.min(sol.frames.length - 1, Math.max(0, tArr.findIndex((v) => v >= t))); const fr = sol.frames[k < 0 ? sol.frames.length - 1 : k];
            const ox = 40, W = w - 80, cy = h / 2, sc = h * 0.35 / p.amp;
            ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.moveTo(ox, cy); ctx.lineTo(ox + W, cy); ctx.stroke();
            ctx.fillStyle = c.line; ctx.fillRect(ox - 6, cy - 30, 6, 60); ctx.fillRect(ox + W, cy - 30, 6, 60);
            ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.setLineDash([5, 4]); ctx.beginPath(); xs.forEach((x, i) => { const Y = cy - exact(x, fr.t) * sc; if (i) ctx.lineTo(ox + x / p.L * W, Y); else ctx.moveTo(ox, Y); }); ctx.stroke(); ctx.setLineDash([]);
            ctx.strokeStyle = c.main; ctx.lineWidth = 2; ctx.beginPath(); fr.u.forEach((u, i) => { const Y = cy - Math.max(-h, Math.min(h, u * sc)); if (i) ctx.lineTo(ox + xs[i] / p.L * W, Y); else ctx.moveTo(ox, Y); }); ctx.stroke();
            SES.draw.text(ctx, 't = ' + fr.t.toFixed(4) + ' s   実線:差分解  破線:ダランベール解', 10, 8, c);
          },
        },
        table: CM.table([{ name: 'x [m]', data: xs }, { name: 'u_fdm [m]', data: sol.u }, { name: 'u_exact [m]', data: ex }, { name: 'error [m]', data: err }]),
      };
    },
  });

  // ---------------------------------------------------------------- 2波源の干渉
  SES.registry.define({
    id: 'interference', order: 90, category: 'wave',
    title: '波の干渉(2つの点波源)',
    summary: '2つの点波源からの球面波の重ね合わせで干渉縞をつくる。厳密な重ね合わせとフラウンホーファー(遠方)近似の強度分布を比較し、近似が成り立つ条件を調べる。',
    tags: ['波動', '干渉', 'ヤングの実験', '重ね合わせの原理', '近似の妥当性', 'フラウンホーファー近似'],
    params: [
      { key: 'lambda', label: '波長', symbol: 'λ', unit: 'm', type: 'number', min: 1e-3, max: 10, step: 0.001, default: 0.05 },
      { key: 'd', label: '波源の間隔', symbol: 'd', unit: 'm', type: 'number', min: 1e-3, max: 10, step: 0.001, default: 0.2 },
      { key: 'D', label: 'スクリーンまでの距離', symbol: 'D', unit: 'm', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 2 },
      { key: 'Y', label: 'スクリーンの観測半幅', symbol: 'Y', unit: 'm', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1.5 },
      { key: 'dphi', label: '波源の位相差', symbol: 'Δφ', unit: '°', type: 'number', min: -180, max: 180, step: 5, default: 0 },
      { key: 'v', label: '波の速さ(アニメーション用)', symbol: 'v', unit: 'm/s', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 0.2 },
    ],
    presets: [
      { name: '標準(D/d = 10)', params: { lambda: 0.05, d: 0.2, D: 2, Y: 1.5, dphi: 0 } },
      { name: '遠方(D/d = 100、近似が良い)', params: { lambda: 0.05, d: 0.2, D: 20, Y: 3, dphi: 0 } },
      { name: '近距離(D/d = 2、近似が破綻)', demo: true, params: { lambda: 0.05, d: 0.2, D: 0.4, Y: 0.6, dphi: 0 } },
      { name: '逆位相の波源', params: { lambda: 0.05, d: 0.2, D: 2, Y: 1.5, dphi: 180 } },
    ],
    validate(p) { const w = []; if (p.d < p.lambda) w.push('d < λ のため明線は中央の1本(m=0)しか現れません。'); if (p.Y / p.lambda > 5e4 || p.D / p.lambda > 5e4) return { errors: { lambda: '波長に対して領域が大きすぎ、描画分解能が不足します' } }; return { warnings: w }; },
    theory: `<h4>重ね合わせの原理</h4><p>波源 S₁, S₂(位置 (0, ±d/2))からの球面波を足し合わせる(複素表示、k = 2π/λ)。</p>
<div class="eq">ψ(P) = e<sup>ikr₁</sup>/r₁ + e<sup>i(kr₂ + Δφ)</sup>/r₂,   強度 I = |ψ|²</div>
<h4>干渉条件(経路差)</h4><div class="eq">r₂ − r₁ = mλ − Δφλ/(2π) で強め合い(明線)、 (m + ½)λ − Δφλ/(2π) で弱め合い(暗線)</div>
<h4>フラウンホーファー(遠方)近似</h4><p>D ≫ d のとき r₂ − r₁ ≈ d sin θ、振幅 1/r₁ ≈ 1/r₂ とみなせ</p>
<div class="eq">I(θ) ≈ (4/r²) cos²( (π d sin θ)/λ + Δφ/2 ),  r = √(D² + y²)(中心で 4I₀、I₀ = 1/D²)、   明線間隔(小角) Δy ≈ λD/d</div>
<h4>単位</h4><p>λ, d, D, Y [m]、Δφ [°](計算では rad)、I は相対値(無次元)。</p>`,
    assumptions: ['2つの点波源は同じ振幅・同じ振動数で、位相差 Δφ が一定(コヒーレント)。', '3次元の球面波(振幅 ∝ 1/r)を仮定し、媒質による減衰や分散はない。', 'スクリーンは波源を結ぶ線の垂直二等分線方向に距離 D の平面。', 'スカラー波として扱い、偏光や回折(スリット幅)の効果は含まない。'],
    conditions: { initial: '定常状態(時間調和 e^(−iωt))を仮定するため初期条件はない。アニメーションは Re[ψ e^(−iωt)] を表示。', boundary: '無限空間(反射なし)。観測面はスクリーン x = D 上の −Y ≤ y ≤ Y。' },
    verification: `<ul><li>厳密な重ね合わせ強度から求めた明線の位置と、経路差条件 r₂ − r₁ = mλ を二分法で解いた位置の一致(数値計算の検証)</li><li>フラウンホーファー近似の強度と厳密強度の最大差(近似の妥当性の評価:D/d が小さいと大きくなる)</li></ul>`,
    limits: `<ul><li>フラウンホーファー近似は D ≫ d かつ D ≫ d²/λ(フラウンホーファー距離)で成り立つ。近距離では明線が曲がり(双曲線)、間隔も一定でなくなる。</li><li>小角近似 Δy ≈ λD/d は θ が小さいときのみ有効。大角度では tan θ と sin θ の差が大きくなる。</li><li>強度マップの格子が波長に比べて粗いと、縞がモアレ状に見える(エイリアシング)。</li><li>実際の光の干渉ではスリット幅による回折包絡線、光源のコヒーレンス長が縞の見え方を制限する。</li></ul>`,
    applications: ['ヤングの二重スリット実験(光の波動性の実証、波長の測定)。', 'マイケルソン干渉計・レーザー干渉計による精密測長、重力波検出。', 'フェーズドアレイアンテナ・超音波探触子のビーム形成(位相差で指向方向を制御)。', 'スピーカー配置による音の干渉、アクティブノイズキャンセリング。', '光学薄膜(反射防止膜)、ホログラフィ。'],
    exercises: ['D/d を 2, 10, 100 と変え、近似と厳密解の差がどう変わるか調べよ。', '明線間隔 λD/d を使い、縞の間隔から波長を逆算せよ。', '位相差 Δφ を 0 から 180° まで変えると、中央の明線はどちらに移動するか。', 'd < λ のとき干渉縞がほとんど現れない理由を、sin θ ≤ 1 から説明せよ。', 'フェーズドアレイで指向方向を 30° にするには、隣接素子の位相差をいくらにすればよいか。'],
    compute(p) {
      const k = 2 * Math.PI / p.lambda, ph = p.dphi * Math.PI / 180; const s1 = [0, p.d / 2], s2 = [0, -p.d / 2];
      const field = (x, y) => { const r1 = Math.hypot(x - s1[0], y - s1[1]), r2 = Math.hypot(x - s2[0], y - s2[1]); return { re: Math.cos(k * r1) / r1 + Math.cos(k * r2 + ph) / r2, im: Math.sin(k * r1) / r1 + Math.sin(k * r2 + ph) / r2, r1, r2 }; };
      const ny = 2001; const ys = N.linspace(-p.Y, p.Y, ny);
      const Iex = ys.map((y) => { const f = field(p.D, y); return f.re * f.re + f.im * f.im; });
      const I0 = 1 / (p.D * p.D);
      const IexN = Iex.map((v) => v / (4 * I0));
      const Ifr = ys.map((y) => { const th = Math.atan2(y, p.D); const r = Math.hypot(p.D, y); return (p.D / r) ** 2 * Math.cos(Math.PI * p.d * Math.sin(th) / p.lambda + ph / 2) ** 2; });
      // 明線位置:厳密強度の極大 vs 経路差条件
      const peaks = []; for (let i = 1; i < ny - 1; i++) if (IexN[i] > IexN[i - 1] && IexN[i] >= IexN[i + 1] && IexN[i] > 0.2) { const a = IexN[i - 1], b = IexN[i], c = IexN[i + 1]; const off = 0.5 * (a - c) / (a - 2 * b + c); peaks.push(ys[i] + off * (ys[1] - ys[0])); }
      const pd = (y) => Math.hypot(p.D, y + p.d / 2) - Math.hypot(p.D, y - p.d / 2); // r2 − r1
      const cond = []; for (let m = -50; m <= 50; m++) { const target = m * p.lambda - ph / (2 * Math.PI) * p.lambda; if (Math.abs(target) >= p.d) continue; let lo = -1e6, hi = 1e6; for (let it = 0; it < 200; it++) { const mid = (lo + hi) / 2; if (pd(mid) < target) lo = mid; else hi = mid; } const y = (lo + hi) / 2; if (Math.abs(y) < p.Y * 0.98) cond.push(y); }
      // 対応付け(中央付近:振幅差の影響が小さい明線)
      let maxDev = 0, cnt = 0; for (const y of cond) { if (!peaks.length) break; const near = peaks.reduce((a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a)); maxDev = Math.max(maxDev, Math.abs(near - y)); cnt++; }
      const spacing = p.lambda * p.D / p.d;
      const checks = [];
      if (cnt) checks.push(U.check('明線位置:強度の極大 と 経路差条件 r₂−r₁=mλ(' + cnt + '本)', 0, maxDev / spacing, 5e-2, { kind: 'abs', note: '明線間隔で正規化。近距離では 1/r の振幅差で極大位置がずれる' }));
      const apxErr = N.maxAbsDiff(IexN, Ifr);
      checks.push(U.check('フラウンホーファー近似の強度誤差(最大)', 0, apxErr, 0.05, { kind: 'abs', note: '近似の妥当性(D/d が小さいと不合格になる)' }));
      // 2次元強度マップ
      const nx = 220, nyy = 160; const X0 = -0.1 * p.D, X1 = p.D; const z = [];
      for (let j = 0; j < nyy; j++) { const y = -p.Y + 2 * p.Y * j / (nyy - 1); const row = []; for (let i = 0; i < nx; i++) { const x = X0 + (X1 - X0) * i / (nx - 1); const f = field(x, y); row.push(Math.log10(Math.min(1e6, (f.re * f.re + f.im * f.im) / (4 * I0)) + 1e-3)); } z.push(row); }
      const om = 2 * Math.PI * p.v / p.lambda;
      return {
        metrics: [
          { label: '明線間隔 λD/d(小角近似)', value: spacing, unit: 'm' }, { label: 'D/d', value: p.D / p.d, unit: '—' },
          { label: 'フラウンホーファー距離 d²/λ', value: p.d * p.d / p.lambda, unit: 'm' }, { label: '観測された明線の本数', value: peaks.length, unit: '本' },
          { label: '近似強度の最大誤差', value: apxErr, unit: '—' }, { label: '周波数 f = v/λ', value: p.v / p.lambda, unit: 'Hz' },
        ],
        checks,
        plots: [
          { id: 'screen', title: 'スクリーン上の強度分布(4I₀ で正規化)', xLabel: 'スクリーン上の位置 y [m]', yLabel: 'I / 4I₀ [−]', series: [{ name: '厳密な重ね合わせ', x: ys, y: IexN, color: 0, width: 2 }, { name: 'フラウンホーファー近似', x: ys, y: Ifr, color: 2, dash: [6, 3] }, { name: '経路差条件の明線位置', x: cond, y: cond.map(() => 1), type: 'points', color: 3, marker: 'triangle', markerSize: 4 }] },
          { id: 'diff', title: '近似誤差(厳密 − 近似)', xLabel: 'y [m]', yLabel: '差 [−]', series: [{ name: '差', x: ys, y: IexN.map((v, i) => v - Ifr[i]), color: 2 }] },
          { id: 'map', title: '強度マップ log₁₀(I/4I₀)(左端付近に波源、右端がスクリーン)', xLabel: 'x [m]', yLabel: 'y [m]', heatmap: { z, xRange: [X0, X1], yRange: [-p.Y, p.Y], zRange: [-2, 0.6], zLabel: 'log₁₀ I' } },
        ],
        anim: {
          duration: 4 * p.lambda / p.v, rate: 1,
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const gw = 200, gh = Math.round(gw * Math.min(1.2, (h / w))); const img = ctx.createImageData(gw, gh);
            const XL = Math.min(p.D, 12 * p.lambda + p.d), YL = XL * gh / gw / 2 * 1.0;
            for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
              const x = XL * (i + 0.5) / gw, y = YL - 2 * YL * (j + 0.5) / gh; const r1 = Math.hypot(x, y - p.d / 2), r2 = Math.hypot(x, y + p.d / 2);
              const v = Math.cos(k * r1 - om * t) / Math.sqrt(r1 / p.lambda + 0.3) + Math.cos(k * r2 + ph - om * t) / Math.sqrt(r2 / p.lambda + 0.3);
              const col = SES.plot.cmap(0.5 + v * 0.35, 'div'); const q = (j * gw + i) * 4; img.data[q] = col[0]; img.data[q + 1] = col[1]; img.data[q + 2] = col[2]; img.data[q + 3] = 255;
            }
            const off = document.createElement('canvas'); off.width = gw; off.height = gh; off.getContext('2d').putImageData(img, 0, 0);
            const dw = Math.min(w, h * gw / gh), dh = dw * gh / gw; ctx.imageSmoothingEnabled = true; ctx.drawImage(off, 0, (h - dh) / 2, dw, dh);
            SES.draw.text(ctx, '瞬時の波面 Re[ψ e^(−iωt)](振幅は表示のため 1/√r で調整)', dw + 10, 8, c, { size: 12 });
            SES.draw.text(ctx, 't = ' + t.toFixed(3) + ' s', dw + 10, 28, c);
            SES.draw.text(ctx, '表示範囲 x: 0〜' + U.fmt(XL, 3) + ' m', dw + 10, 48, c, { size: 11, color: c.sub });
          },
        },
        table: CM.table([{ name: 'y [m]', data: ys }, { name: 'I_exact/4I0', data: IexN }, { name: 'I_fraunhofer/4I0', data: Ifr }]),
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
