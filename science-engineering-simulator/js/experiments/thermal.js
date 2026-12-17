/* 熱力学(理想気体サイクル)と熱伝導(1次元非定常) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;
  const Rg = 8.314462618; // 気体定数 [J/(mol·K)]

  // ---------------------------------------------------------------- 熱力学サイクル
  function buildCycle(p) {
    const g = p.gamma, n = p.n, Cv = Rg / (g - 1), Cp = Cv + Rg;
    const V1 = n * Rg * p.T1 / (p.P1 * 1e3);
    const procs = []; let st = [];
    const ad = (Va, Ta, Vb) => ({ kind: '断熱', Va, Vb, T: (V) => Ta * Math.pow(Va / V, g - 1) });
    const iso = (Va, Vb, T) => ({ kind: '等温', Va, Vb, T: () => T });
    const ichor = (V, Ta, Tb) => ({ kind: '等積', Va: V, Vb: V, Ta, Tb });
    const ibar = (Va, Vb, P) => ({ kind: '等圧', Va, Vb, T: (V) => P * V / (n * Rg) });
    let eta;
    if (p.cycle === 'carnot') {
      const Tc = p.T1, Th = p.Tmax; const V2 = V1 * Math.pow(Tc / Th, 1 / (g - 1)); const V3 = V2 * p.rIso; const V4 = V1 * p.rIso;
      procs.push(ad(V1, Tc, V2), iso(V2, V3, Th), ad(V3, Th, V4), iso(V4, V1, Tc));
      st = [[V1, Tc], [V2, Th], [V3, Th], [V4, Tc]]; eta = 1 - Tc / Th;
    } else if (p.cycle === 'otto') {
      const V2 = V1 / p.r; const T2 = p.T1 * Math.pow(p.r, g - 1); const T3 = p.Tmax; const T4 = T3 / Math.pow(p.r, g - 1);
      procs.push(ad(V1, p.T1, V2), ichor(V2, T2, T3), ad(V2, T3, V1), ichor(V1, T4, p.T1));
      st = [[V1, p.T1], [V2, T2], [V2, T3], [V1, T4]]; eta = 1 - Math.pow(p.r, 1 - g);
    } else {
      const V2 = V1 / p.r; const T2 = p.T1 * Math.pow(p.r, g - 1); const T3 = p.Tmax; const V3 = V2 * T3 / T2; const rho = V3 / V2; const T4 = T3 * Math.pow(V3 / V1, g - 1);
      const P2 = n * Rg * T2 / V2;
      procs.push(ad(V1, p.T1, V2), ibar(V2, V3, P2), ad(V3, T3, V1), ichor(V1, T4, p.T1));
      st = [[V1, p.T1], [V2, T2], [V3, T3], [V1, T4]]; eta = 1 - (Math.pow(rho, g) - 1) / (g * (rho - 1) * Math.pow(p.r, g - 1));
    }
    // 解析的な Q_in(吸熱過程の熱量の和)
    let Qin = 0;
    for (const pr of procs) {
      if (pr.kind === '等温') { const T = pr.T(); const q = n * Rg * T * Math.log(pr.Vb / pr.Va); if (q > 0) Qin += q; }
      else if (pr.kind === '等積') { const q = n * Cv * (pr.Tb - pr.Ta); if (q > 0) Qin += q; }
      else if (pr.kind === '等圧') { const q = n * Cp * (pr.T(pr.Vb) - pr.T(pr.Va)); if (q > 0) Qin += q; }
    }
    return { procs, st, eta, Qin, Wth: eta * Qin, Cv, Cp, V1 };
  }
  function discretize(cyc, p, Np) {
    const n = p.n, Cv = cyc.Cv; const V = [], T = [], P = [], proc = [];
    cyc.procs.forEach((pr, k) => {
      for (let i = 0; i <= Np; i++) {
        if (k > 0 && i === 0) continue;
        let v, t;
        if (pr.kind === '等積') { v = pr.Va; t = pr.Ta + (pr.Tb - pr.Ta) * i / Np; }
        else { v = pr.Va * Math.pow(pr.Vb / pr.Va, i / Np); t = pr.T(v); } // 体積は対数等間隔
        V.push(v); T.push(t); P.push(n * Rg * t / v); proc.push(k);
      }
    });
    let W = 0, Qin = 0, dU = 0, dS = 0;
    for (let i = 1; i < V.length; i++) {
      const dW = 0.5 * (P[i] + P[i - 1]) * (V[i] - V[i - 1]); const du = n * Cv * (T[i] - T[i - 1]);
      W += dW; dU += du; const dq = du + dW; if (dq > 0) Qin += dq;
      dS += n * Cv * Math.log(T[i] / T[i - 1]) + n * Rg * Math.log(V[i] / V[i - 1]);
    }
    const S = []; let s = 0; S.push(0); for (let i = 1; i < V.length; i++) { s += n * Cv * Math.log(T[i] / T[i - 1]) + n * Rg * Math.log(V[i] / V[i - 1]); S.push(s); }
    return { V, T, P, S, proc, W, Qin, dU, dS };
  }

  SES.registry.define({
    id: 'thermo', order: 100, category: 'thermal',
    title: '熱力学:理想気体の熱機関サイクル',
    summary: 'カルノー・オットー・ディーゼルサイクルの P–V 線図と T–S 線図を描く。周回積分 ∮P dV を数値積分して仕事と熱効率を求め、理論効率の式と比較する。',
    tags: ['熱力学', '熱効率', 'カルノーサイクル', 'オットーサイクル', 'ディーゼルサイクル', 'エントロピー', '数値積分', '検証'],
    params: [
      { key: 'cycle', label: 'サイクル', type: 'select', default: 'otto', options: [{ value: 'carnot', label: 'カルノーサイクル' }, { value: 'otto', label: 'オットーサイクル(ガソリン機関)' }, { value: 'diesel', label: 'ディーゼルサイクル' }] },
      { key: 'n', label: '物質量', symbol: 'n', unit: 'mol', type: 'number', min: 1e-4, max: 100, step: 0.001, default: 0.02 },
      { key: 'gamma', label: '比熱比', symbol: 'γ', unit: '—', type: 'number', min: 1.05, max: 1.67, step: 0.01, default: 1.4 },
      { key: 'T1', label: '最低温度(状態1)', symbol: 'T₁', unit: 'K', type: 'number', min: 100, max: 1000, step: 1, default: 300 },
      { key: 'P1', label: '圧力(状態1)', symbol: 'P₁', unit: 'kPa', type: 'number', min: 1, max: 1000, step: 1, default: 100 },
      { key: 'Tmax', label: '最高温度', symbol: 'T_max', unit: 'K', type: 'number', min: 200, max: 4000, step: 10, default: 2000 },
      { key: 'r', label: '圧縮比 V₁/V₂', symbol: 'ε', unit: '—', type: 'number', min: 1.1, max: 30, step: 0.1, default: 9, showIf: (p) => p.cycle !== 'carnot' },
      { key: 'rIso', label: '等温膨張比', symbol: 'V₃/V₂', unit: '—', type: 'number', min: 1.05, max: 20, step: 0.05, default: 2, showIf: (p) => p.cycle === 'carnot' },
      { key: 'Np', label: '各過程の分割数(数値積分)', symbol: 'N_p', unit: '—', type: 'number', integer: true, min: 2, max: 20000, step: 1, default: 200 },
    ],
    presets: [
      { name: 'ガソリン機関相当(ε=9)', params: { cycle: 'otto', r: 9, Tmax: 2000 } },
      { name: 'ディーゼル機関相当(ε=18)', params: { cycle: 'diesel', r: 18, Tmax: 2200 } },
      { name: 'カルノー(300 K–600 K)', params: { cycle: 'carnot', T1: 300, Tmax: 600, rIso: 2 } },
      { name: '数値積分が粗い(N_p=4)', demo: true, params: { cycle: 'otto', r: 9, Tmax: 2000, Np: 4 } },
    ],
    validate(p) {
      const errors = {}; const T2 = p.T1 * Math.pow(p.r, p.gamma - 1);
      if (p.Tmax <= p.T1) errors.Tmax = '最高温度は T₁ より高くしてください';
      else if (p.cycle !== 'carnot' && p.Tmax <= T2) errors.Tmax = '最高温度が圧縮後の温度 T₂ = ' + U.fmt(T2, 4) + ' K 以下です(加熱できません)';
      else if (p.cycle === 'diesel') { const V3oV2 = p.Tmax / T2; if (V3oV2 >= p.r) errors.Tmax = '締切比 V₃/V₂ が圧縮比以上になります。T_max を下げるか ε を上げてください'; }
      return { errors, warnings: p.Tmax > 2800 ? ['高温では解離や比熱の温度依存性が大きく、理想気体・比熱一定の仮定が成り立ちにくくなります。'] : [] };
    },
    theory: `<h4>理想気体の状態方程式と内部エネルギー</h4>
<div class="eq">PV = nRT,   U = n C<sub>v</sub> T,   C<sub>v</sub> = R/(γ−1),   C<sub>p</sub> = C<sub>v</sub> + R   (R = 8.314 J/(mol·K))</div>
<h4>熱力学第1法則</h4><div class="eq">δQ = dU + δW = n C<sub>v</sub> dT + P dV,   ∮dU = 0 ⇒ W<sub>net</sub> = ∮P dV = Q<sub>in</sub> − Q<sub>out</sub></div>
<h4>各過程</h4>
<div class="eq">断熱:PV<sup>γ</sup> = 一定、TV<sup>γ−1</sup> = 一定    等温:W = nRT ln(V<sub>b</sub>/V<sub>a</sub>)    等積:Q = nC<sub>v</sub>ΔT    等圧:Q = nC<sub>p</sub>ΔT</div>
<h4>エントロピー(理想気体)</h4><div class="eq">ΔS = n C<sub>v</sub> ln(T<sub>b</sub>/T<sub>a</sub>) + nR ln(V<sub>b</sub>/V<sub>a</sub>),   可逆サイクルでは ∮dS = 0</div>
<h4>理論熱効率 η = W<sub>net</sub>/Q<sub>in</sub></h4>
<div class="eq">カルノー:η = 1 − T<sub>L</sub>/T<sub>H</sub>    オットー:η = 1 − ε<sup>1−γ</sup>    ディーゼル:η = 1 − (ρ<sup>γ</sup> − 1) / (γ(ρ − 1) ε<sup>γ−1</sup>)</div>
<p>ε:圧縮比 V₁/V₂、ρ:締切比 V₃/V₂。</p>`,
    assumptions: ['作動流体は比熱一定の理想気体(空気標準サイクル)。', '各過程は準静的(可逆)で、摩擦・熱損失・漏れはない。', '燃焼は外部からの加熱、排気は等積放熱で置き換える。', '吸排気行程(ポンプ損失)は無視する閉じたサイクル。'],
    conditions: { initial: '状態1:T₁, P₁ から V₁ = nRT₁/P₁ を決める。サイクルは 1→2→3→4→1 の順に一周する。', boundary: '周期境界:状態4から状態1に戻り閉じる(∮dU = 0、∮dS = 0)。' },
    verification: `<ul><li>数値積分(台形則)による熱効率 W/Q<sub>in</sub> と理論式の比較</li><li>正味仕事:∮P dV の数値積分と解析値 η·Q<sub>in</sub></li><li>サイクルの閉合:∮dU = 0、∮dS = 0</li><li>分割数を倍にしたときの仕事の誤差の減少率(台形則:2次)</li></ul>`,
    limits: `<ul><li>実際の機関の効率は理論値よりかなり低い(ガソリン機関で理論 ≈ 58%、実際 ≈ 30〜40%)。熱損失、燃焼時間の有限性、ポンプ損失、摩擦、比熱の温度依存性が原因。</li><li>カルノー効率は同じ高温・低温熱源の間で働くあらゆる熱機関の上限(第2法則)。</li><li>台形則は区間内の曲線を直線で近似するため、分割が粗いと断熱線の曲率による誤差が大きい(本実験では体積を対数等間隔に分割)。</li></ul>`,
    applications: ['自動車用エンジンの圧縮比と効率の関係(高圧縮比化、ノッキングの制約)。', 'ディーゼル機関が高効率な理由(高い圧縮比)。', '発電所(ランキン・ブレイトンサイクル)、ヒートポンプ・冷凍機(逆サイクル、成績係数 COP)。', 'P–V 線図(インジケータ線図)による実機の図示仕事の評価。'],
    exercises: ['オットーサイクルで圧縮比を 6, 9, 12 と変え、効率の伸びが小さくなっていくことを確かめよ。', '同じ圧縮比でオットーとディーゼルの効率を比較し、どちらが高いか、その理由を述べよ。', 'γ を 1.4 から 1.3 にすると効率はどう変わるか。実際の燃焼ガスとの関係を考察せよ。', 'N_p を 4, 8, 16, … と倍にして仕事の誤差を記録し、台形則が2次精度であることを確認せよ。', 'T–S 線図で囲まれた面積が正味仕事に等しい理由を説明せよ。'],
    compute(p) {
      const cyc = buildCycle(p); const d = discretize(cyc, p, p.Np);
      const etaNum = d.W / d.Qin;
      const checks = [
        U.check('熱効率 η(数値積分 W/Q_in と理論式)', cyc.eta, etaNum, 1e-3, { note: '相対誤差 0.1% 以内' }),
        U.check('正味仕事 ∮P dV [J]', cyc.Wth, d.W, 1e-3),
        U.check('∮dU = 0(第1法則・閉合)', 0, d.dU, 1e-9 * Math.abs(cyc.Qin), { kind: 'abs', unit: 'J' }),
        U.check('∮dS = 0(可逆サイクル)', 0, d.dS, 1e-9, { kind: 'abs', unit: 'J/K' }),
      ];
      const nps = [4, 8, 16, 32, 64, 128, 256, 512]; const errs = nps.map((np) => Math.abs(discretize(cyc, p, np).W - cyc.Wth) / Math.abs(cyc.Wth));
      const ordr = -N.slope(nps.slice(-4).map(Math.log10), errs.slice(-4).map(Math.log10));
      checks.push(U.check('台形則の観測収束次数', 2, ordr, 0.2, { kind: 'abs' }));
      const kPa = d.P.map((v) => v / 1e3), L = d.V.map((v) => v * 1e3);
      const colors = [0, 2, 1, 3];
      const seg = (arrX, arrY) => [0, 1, 2, 3].map((k) => { const idx = d.proc.map((q, i) => (q === k ? i : -1)).filter((i) => i >= 0); if (k > 0) idx.unshift(idx[0] - 1); return { name: (k + 1) + '→' + ((k + 1) % 4 + 1) + ' ' + cyc.procs[k].kind, x: idx.map((i) => arrX[i]), y: idx.map((i) => arrY[i]), color: colors[k], width: 2, dash: k % 2 ? [6, 3] : [] }; });
      // 1→ 始点を含めるため最終点(=状態1)を補う
      const total = d.V.length;
      const etaC = 1 - p.T1 / p.Tmax;
      return {
        metrics: [
          { label: '理論熱効率 η', value: cyc.eta * 100, unit: '%' }, { label: '数値積分による η', value: etaNum * 100, unit: '%' },
          { label: '同温度範囲のカルノー効率', value: etaC * 100, unit: '%' }, { label: '吸熱量 Q_in', value: cyc.Qin, unit: 'J' },
          { label: '正味仕事 W', value: d.W, unit: 'J' }, { label: '行程容積 V₁ − V_min', value: (cyc.V1 - Math.min(...d.V)) * 1e6, unit: 'cm³' },
          { label: '最高圧力', value: Math.max(...kPa), unit: 'kPa' },
        ],
        checks,
        plots: [
          { id: 'pv', title: 'P–V 線図(囲まれた面積 = 正味仕事)', xLabel: '体積 V [L]', yLabel: '圧力 P [kPa]', series: seg(L, kPa).concat([{ name: '状態点', x: cyc.st.map((s) => s[0] * 1e3), y: cyc.st.map((s) => p.n * Rg * s[1] / s[0] / 1e3), type: 'points', color: 5, marker: 'square', markerSize: 4 }]) },
          { id: 'ts', title: 'T–S 線図(状態1を基準)', xLabel: 'エントロピー S − S₁ [J/K]', yLabel: '温度 T [K]', series: seg(d.S, d.T) },
          { id: 'conv', title: '数値積分(台形則)の収束性', xLabel: '各過程の分割数 N_p', yLabel: '仕事の相対誤差', xLog: true, yLog: true, vlines: [{ x: p.Np, label: '現在' }], series: [{ name: '台形則(観測次数 ' + ordr.toFixed(2) + ')', x: nps, y: errs, color: 0, marker: 'square', markerEvery: 1 }] },
          { id: 'eta', title: '圧縮比と理論熱効率(γ = ' + p.gamma + ')', xLabel: '圧縮比 ε', yLabel: 'η [%]', vlines: p.cycle !== 'carnot' ? [{ x: p.r, label: '現在' }] : [], series: [{ name: 'オットー', x: N.linspace(1.1, 25, 200), y: N.linspace(1.1, 25, 200).map((r) => 100 * (1 - Math.pow(r, 1 - p.gamma))), color: 0 }] },
        ],
        anim: {
          duration: 4, rate: 0.8, timeLabel: (t) => '過程 ' + (Math.min(3, Math.floor(t)) + 1) + '→' + ((Math.min(3, Math.floor(t)) + 1) % 4 + 1) + '(' + cyc.procs[Math.min(3, Math.floor(t))].kind + ')',
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const k = Math.min(3, Math.floor(t)); const frac = t - k;
            const idxs = d.proc.map((q, i) => (q === k ? i : -1)).filter((i) => i >= 0); if (k > 0) idxs.unshift(idxs[0] - 1);
            const i = idxs[Math.min(idxs.length - 1, Math.round(frac * (idxs.length - 1)))];
            const Vmax = Math.max(...d.V), Vmin = Math.min(...d.V);
            // シリンダ
            const cx = 60, cw = 120, top = 40, H = h - 80; ctx.strokeStyle = c.line; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, top + H); ctx.moveTo(cx + cw, top); ctx.lineTo(cx + cw, top + H); ctx.moveTo(cx, top); ctx.lineTo(cx + cw, top); ctx.stroke();
            const py = top + H * (d.V[i] / Vmax) * 0.95;
            const Tn = (d.T[i] - p.T1) / (Math.max(...d.T) - p.T1 + 1e-9); const col = SES.plot.cmap(Tn, 'seq');
            ctx.fillStyle = 'rgb(' + col.join(',') + ')'; ctx.fillRect(cx + 1, top + 1, cw - 2, py - top - 1);
            ctx.fillStyle = c.main; ctx.fillRect(cx + 2, py, cw - 4, 18); ctx.fillRect(cx + cw / 2 - 5, py + 18, 10, top + H - py - 18);
            SES.draw.text(ctx, 'T = ' + U.fmt(d.T[i], 4) + ' K', cx + cw + 12, top, c); SES.draw.text(ctx, 'P = ' + U.fmt(d.P[i] / 1e3, 4) + ' kPa', cx + cw + 12, top + 18, c); SES.draw.text(ctx, 'V = ' + U.fmt(d.V[i] * 1e6, 4) + ' cm³', cx + cw + 12, top + 36, c);
            // 小さな PV 図
            const gx = w * 0.45, gw = w * 0.5, gy = 30, gh = h - 60; const Pm = Math.max(...d.P);
            ctx.strokeStyle = c.grid; ctx.lineWidth = 1; ctx.strokeRect(gx, gy, gw, gh);
            const X = (v) => gx + (v - Vmin) / (Vmax - Vmin) * gw, Y = (pp) => gy + gh - pp / Pm * gh;
            ctx.strokeStyle = c.sub; ctx.beginPath(); d.V.forEach((v, j) => (j ? ctx.lineTo(X(v), Y(d.P[j])) : ctx.moveTo(X(v), Y(d.P[j])))); ctx.stroke();
            ctx.fillStyle = c.warn; ctx.beginPath(); ctx.arc(X(d.V[i]), Y(d.P[i]), 6, 0, 2 * Math.PI); ctx.fill();
            SES.draw.text(ctx, 'P–V 線図上の現在の状態', gx + 4, gy + 4, c, { size: 11, color: c.sub });
          },
        },
        table: { columns: ['V [m3]', 'P [Pa]', 'T [K]', 'S-S1 [J/K]', 'process'], rows: d.V.map((v, j) => [v, d.P[j], d.T[j], d.S[j], d.proc[j] + 1]) },
      };
    },
  });

  // ---------------------------------------------------------------- 熱伝導
  function heatExact(p) {
    const L = p.L, a = p.alpha; const Ts = (x) => p.TL + (p.TR - p.TL) * x / L;
    if (p.init === 'sine') return (x, t) => Ts(x) + p.A * Math.sin(p.m * Math.PI * x / L) * Math.exp(-a * (p.m * Math.PI / L) ** 2 * t);
    const terms = 400;
    return (x, t) => {
      let s = Ts(x);
      for (let n = 1; n <= terms; n++) {
        const decay = Math.exp(-a * (n * Math.PI / L) ** 2 * t); if (decay < 1e-16) break;
        const bn = 2 / (n * Math.PI) * ((p.T0 - p.TL) * (1 - (n % 2 ? -1 : 1)) - (p.TR - p.TL) * (n % 2 ? 1 : -1));
        s += bn * Math.sin(n * Math.PI * x / L) * decay;
      }
      return s;
    };
  }
  function heatSolve(p, nx, dt, tEnd, method, nSnap) {
    const L = p.L, dx = L / nx, nt = Math.max(1, Math.round(tEnd / dt)), h = tEnd / nt, r = p.alpha * h / (dx * dx);
    const xs = N.linspace(0, L, nx + 1);
    let u = xs.map((x, i) => (i === 0 ? p.TL : i === nx ? p.TR : p.init === 'sine' ? p.TL + (p.TR - p.TL) * x / L + p.A * Math.sin(p.m * Math.PI * x / L) : p.T0));
    const snaps = [{ t: 0, u: u.slice() }]; const every = nSnap ? Math.max(1, Math.floor(nt / nSnap)) : 0;
    const m = nx - 1; const th = method === 'cn' ? 0.5 : method === 'btcs' ? 1 : 0;
    const aa = new Array(m).fill(-th * r), bb = new Array(m).fill(1 + 2 * th * r), cc = new Array(m).fill(-th * r);
    for (let n = 1; n <= nt; n++) {
      const un = new Array(nx + 1); un[0] = p.TL; un[nx] = p.TR;
      if (th === 0) { for (let i = 1; i < nx; i++) un[i] = u[i] + r * (u[i + 1] - 2 * u[i] + u[i - 1]); }
      else {
        const d = new Array(m);
        for (let i = 1; i < nx; i++) d[i - 1] = u[i] + (1 - th) * r * (u[i + 1] - 2 * u[i] + u[i - 1]);
        d[0] += th * r * p.TL; d[m - 1] += th * r * p.TR;
        const sol = N.solveTridiagonal(aa, bb, cc, d); for (let i = 1; i < nx; i++) un[i] = sol[i - 1];
      }
      u = un;
      if (every && (n % every === 0 || n === nt)) snaps.push({ t: n * h, u: u.slice() });
      if (!Number.isFinite(u[nx >> 1]) || Math.abs(u[nx >> 1]) > 1e9) { snaps.push({ t: n * h, u: u.slice(), diverged: true }); break; }
    }
    return { xs, u, snaps, r, h, nt };
  }

  SES.registry.define({
    id: 'heat', order: 110, category: 'thermal',
    title: '熱伝導(1次元非定常)',
    summary: '棒の温度分布の時間変化を熱伝導方程式で解く。陽解法(FTCS)・陰解法(後退差分)・クランク–ニコルソン法をフーリエ級数による解析解と比較し、安定条件 r ≤ 1/2 と精度を調べる。',
    tags: ['熱伝導', '拡散方程式', '偏微分方程式', '差分法', '安定性', 'フーリエ級数', 'クランク–ニコルソン', '検証'],
    params: [
      { key: 'L', label: '棒の長さ', symbol: 'L', unit: 'm', type: 'number', min: 0.001, max: 10, step: 0.01, default: 0.1 },
      { key: 'alpha', label: '温度拡散率', symbol: 'α', unit: 'm²/s', type: 'number', min: 1e-8, max: 1e-2, step: 1e-6, default: 1.11e-4, help: '銅 1.11×10⁻⁴、アルミ 9.7×10⁻⁵、鋼 1.2×10⁻⁵、水 1.4×10⁻⁷ m²/s' },
      { key: 'init', label: '初期温度分布', type: 'select', default: 'uniform', options: [{ value: 'uniform', label: '一様温度 T₀' }, { value: 'sine', label: '正弦波分布(単一モード)' }] },
      { key: 'T0', label: '初期温度', symbol: 'T₀', unit: '°C', type: 'number', min: -273, max: 3000, step: 1, default: 100, showIf: (p) => p.init === 'uniform' },
      { key: 'A', label: '正弦波の振幅', symbol: 'A', unit: 'K', type: 'number', min: -1000, max: 1000, step: 1, default: 50, showIf: (p) => p.init === 'sine' },
      { key: 'm', label: 'モード番号', symbol: 'm', unit: '—', type: 'number', integer: true, min: 1, max: 20, step: 1, default: 1, showIf: (p) => p.init === 'sine' },
      { key: 'TL', label: '左端温度', symbol: 'T_L', unit: '°C', type: 'number', min: -273, max: 3000, step: 1, default: 0 },
      { key: 'TR', label: '右端温度', symbol: 'T_R', unit: '°C', type: 'number', min: -273, max: 3000, step: 1, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', default: 'cn', options: [{ value: 'ftcs', label: '陽解法 FTCS(1次/2次)' }, { value: 'btcs', label: '陰解法 後退差分(1次/2次)' }, { value: 'cn', label: 'クランク–ニコルソン法(2次/2次)' }] },
      { key: 'nx', label: '空間分割数', symbol: 'N_x', unit: '—', type: 'number', integer: true, min: 4, max: 1000, step: 1, default: 50 },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 100, step: 0.001, default: 0.01 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.01, max: 1e5, step: 1, default: 20 },
    ],
    presets: [
      { name: '銅棒の冷却(CN法)', params: { init: 'uniform', T0: 100, TL: 0, TR: 0, method: 'cn', nx: 50, dt: 0.01, tEnd: 20 } },
      { name: 'FTCS 安定(r ≈ 0.28)', params: { init: 'uniform', method: 'ftcs', nx: 50, dt: 0.01, tEnd: 20 } },
      { name: 'FTCS 不安定(r ≈ 0.55)', demo: true, params: { init: 'uniform', method: 'ftcs', nx: 50, dt: 0.02, tEnd: 5 }, note: 'r > 1/2 で振動しながら発散' },
      { name: '陰解法は大きな Δt でも安定', params: { init: 'uniform', method: 'btcs', nx: 50, dt: 0.5, tEnd: 20 } },
      { name: '両端温度が異なる(定常の直線分布へ)', params: { init: 'uniform', T0: 20, TL: 100, TR: 0, method: 'cn', nx: 50, dt: 0.01, tEnd: 60 } },
      { name: '単一モードの減衰', params: { init: 'sine', A: 50, m: 2, TL: 0, TR: 0, method: 'cn', nx: 50, dt: 0.01, tEnd: 5 } },
    ],
    validate(p) {
      const dx = p.L / p.nx, r = p.alpha * p.dt / (dx * dx); const w = [];
      if (p.tEnd / p.dt * p.nx > 3e7) return { errors: { dt: '計算量が大きすぎます(Δt を大きく、N_x を小さく、または計算時間を短く)' } };
      if (p.method === 'ftcs' && r > 0.5) w.push('拡散数 r = αΔt/Δx² = ' + U.fmt(r, 3) + ' > 1/2 のため FTCS は不安定です。');
      if (p.method === 'cn' && r > 1) w.push('r = ' + U.fmt(r, 3) + ' が大きく、クランク–ニコルソン法では不連続な初期分布から非物理的な振動が生じることがあります。');
      return { warnings: w };
    },
    theory: `<h4>支配方程式(1次元熱伝導方程式・拡散方程式)</h4>
<div class="eq">∂T/∂t = α ∂²T/∂x²,   α = k/(ρ c<sub>p</sub>)  [m²/s]</div>
<p>k:熱伝導率 [W/(m·K)]、ρ:密度 [kg/m³]、c<sub>p</sub>:比熱 [J/(kg·K)]。フーリエの法則 q = −k ∂T/∂x とエネルギー保存から導かれる。</p>
<h4>解析解(変数分離・フーリエ級数)</h4>
<p>定常解 T<sub>s</sub>(x) = T<sub>L</sub> + (T<sub>R</sub> − T<sub>L</sub>)x/L を引いた u = T − T<sub>s</sub> は同次境界条件を満たし</p>
<div class="eq">T(x, t) = T<sub>s</sub>(x) + Σ<sub>n=1</sub><sup>∞</sup> b<sub>n</sub> sin(nπx/L) exp(−α(nπ/L)² t)</div>
<div class="eq">一様初期温度 T₀:b<sub>n</sub> = (2/(nπ)) [ (T₀ − T<sub>L</sub>)(1 − (−1)<sup>n</sup>) − (T<sub>R</sub> − T<sub>L</sub>)(−1)<sup>n+1</sup> ]</div>
<p>高次モードほど速く減衰する(減衰時定数 τ<sub>n</sub> = L²/(αn²π²))。</p>
<h4>差分法(θ 法)</h4>
<div class="eq">(T<sub>i</sub><sup>n+1</sup> − T<sub>i</sub><sup>n</sup>) = r [ θ δ²T<sup>n+1</sup> + (1−θ) δ²T<sup>n</sup> ]<sub>i</sub>,   r = αΔt/Δx²,   δ²T<sub>i</sub> = T<sub>i+1</sub> − 2T<sub>i</sub> + T<sub>i−1</sub></div>
<p>θ = 0:FTCS(陽解法、安定条件 r ≤ 1/2)、θ = 1:後退差分(無条件安定)、θ = ½:クランク–ニコルソン(無条件安定・時間2次精度)。陰解法は三重対角行列の連立方程式(Thomas 法)を毎ステップ解く。</p>`,
    assumptions: ['物性値(α)は一定で温度に依存しない。', '熱は棒の軸方向にのみ流れる(側面は断熱、断面内の温度は一様)。', '内部発熱はない。', '端の温度は瞬時に設定値になり、一定に保たれる。'],
    conditions: { initial: 'T(x, 0) = T₀(一様)または T_s(x) + A sin(mπx/L)', boundary: 'ディリクレ条件:T(0, t) = T_L、T(L, t) = T_R(一定温度)' },
    verification: `<ul><li>計算終了時の温度分布とフーリエ級数解(最大 400 項)の最大誤差</li><li>棒の中央温度の時間変化と解析解の比較(グラフ)</li><li>r を一定に保ち格子を細分したときの観測収束次数(空間2次)</li></ul><p>一様初期温度は端で不連続なため、t = 0 付近は級数の収束が遅い(ギブズ現象)。比較は t &gt; 0 で行う。</p>`,
    limits: `<ul><li>FTCS の安定条件 r ≤ 1/2 は Δt ≤ Δx²/(2α) を意味し、格子を半分にすると Δt は 1/4 にしなければならない。細かい格子では陰解法が有利。</li><li>クランク–ニコルソン法は無条件安定だが、r が大きいと不連続な初期分布から減衰の遅い振動が生じる(L-安定でない)。後退差分は振動しないが1次精度。</li><li>実際の伝熱では側面からの対流・放射、温度依存の物性、接触熱抵抗が影響する。</li><li>端の温度条件(ディリクレ)以外に、熱流束指定(ノイマン)や対流境界(ロビン)がある。</li></ul>`,
    applications: ['電子機器のヒートシンク・基板の過渡温度解析。', '焼入れ・溶接など熱処理時の温度履歴の予測。', '建物の壁体の非定常伝熱(断熱設計)。', '地中温度の季節変化(熱拡散長 √(αt))、凍結深度。', '拡散方程式としての応用:物質拡散(半導体のドーピング)、ブラック–ショールズ方程式。'],
    exercises: ['FTCS で r を 0.4, 0.5, 0.55 と変え、安定・不安定の境界を確かめよ。不安定時に誤差が格子ごとに符号を変える理由を考えよ。', '銅と鋼で、中央温度が初期値の 10% になるまでの時間を比較し、L²/α との関係を説明せよ。', '後退差分とクランク–ニコルソン法で Δt を大きくしたときの誤差を比較せよ。', '解析解で n = 1 の項だけを残した近似は、どの時刻以降なら誤差 1% 以内になるか。', '両端温度が異なる場合、十分時間が経つと温度分布が直線になる理由を、定常状態の方程式から説明せよ。'],
    compute(p) {
      const ex = heatExact(p);
      const sol = heatSolve(p, p.nx, p.dt, p.tEnd, p.method, 120);
      const last = sol.snaps[sol.snaps.length - 1];
      const tLast = last.t; const exU = sol.xs.map((x) => ex(x, tLast)); const err = last.u.map((u, i) => u - exU[i]);
      const scale = Math.max(Math.abs(p.init === 'sine' ? p.A : p.T0 - (p.TL + p.TR) / 2), Math.abs(p.TR - p.TL), 1e-9);
      const checks = [U.check('t = ' + U.fmt(tLast, 4) + ' s での最大誤差 / 温度差', 0, N.maxAbs(err) / scale, 1e-2, { kind: 'abs', note: '許容 1%' })];
      // 収束性(r 固定で格子細分):評価時刻は第1モードの時定数の 0.5 倍
      const tau1 = p.L * p.L / (p.alpha * Math.PI * Math.PI); const te = Math.min(p.tEnd, 0.5 * tau1);
      const nxs = [10, 20, 40, 80]; const rFix = p.method === 'ftcs' ? 0.4 : 0.4;
      const conv = nxs.map((n) => { const dx = p.L / n; const s = heatSolve(p, n, rFix * dx * dx / p.alpha, te, p.method, 0); return N.maxAbsDiff(s.u, s.xs.map((x) => ex(x, te))) / scale; });
      const ordr = -N.slope(nxs.slice(-3).map(Math.log10), conv.slice(-3).map(Math.log10));
      checks.push(U.check('観測収束次数(r = 0.4 固定で格子細分)', 2, ordr, 0.3, { kind: 'abs', note: '空間2次(時間誤差も Δx² に比例)' }));
      const diverged = last.diverged;
      const pick = [0, 0.05, 0.15, 0.4, 1].map((f) => sol.snaps[Math.min(sol.snaps.length - 1, Math.round(f * (sol.snaps.length - 1)))]);
      const series = []; pick.forEach((s, k) => { if (k === 0 && p.init === 'uniform') return; series.push({ name: 't = ' + U.fmt(s.t, 3) + ' s 解析', x: sol.xs, y: sol.xs.map((x) => ex(x, s.t)), color: k % 6, width: 1.6 }); series.push({ x: sol.xs, y: s.u, color: k % 6, dash: [2, 3], marker: 'circle', markerSize: 2, markerEvery: Math.max(1, Math.floor(p.nx / 12)) }); });
      const mid = Math.round(p.nx / 2); const tSn = sol.snaps.map((s) => s.t);
      const Tmin = Math.min(p.TL, p.TR, p.init === 'uniform' ? p.T0 : p.TL - Math.abs(p.A)), Tmax = Math.max(p.TL, p.TR, p.init === 'uniform' ? p.T0 : p.TL + Math.abs(p.A));
      return {
        metrics: [
          { label: '拡散数 r = αΔt/Δx²', value: sol.r, unit: '—' }, { label: 'FTCS の安定限界 Δt_max = Δx²/(2α)', value: (p.L / p.nx) ** 2 / (2 * p.alpha), unit: 's' },
          { label: '第1モードの時定数 L²/(απ²)', value: tau1, unit: 's' }, { label: '中央温度(数値)', value: last.u[mid], unit: '°C' },
          { label: '中央温度(解析)', value: exU[mid], unit: '°C' }, { label: '状態', value: diverged ? '発散(不安定)' : '安定', unit: '' },
        ],
        warnings: diverged ? ['数値解が発散したため計算を打ち切りました。'] : [],
        checks,
        plots: [
          { id: 'prof', title: '温度分布の時間変化(線:解析解、点線+点:数値解)', xLabel: '位置 x [m]', yLabel: '温度 T [°C]', yRange: diverged ? [Tmin - 0.2 * (Tmax - Tmin), Tmax + 0.2 * (Tmax - Tmin)] : undefined, series },
          { id: 'mid', title: '中央 x = L/2 の温度', xLabel: '時間 t [s]', yLabel: '温度 [°C]', timeCursor: true, series: [{ name: '解析解', x: tSn, y: tSn.map((t) => ex(sol.xs[mid], t)), color: 0, width: 2 }, { name: '数値解', x: tSn, y: sol.snaps.map((s) => s.u[mid]), color: 2, dash: [6, 3], marker: 'circle', markerSize: 2 }] },
          { id: 'err', title: '最終時刻の誤差分布', xLabel: '位置 x [m]', yLabel: '誤差 [K]', series: [{ name: '数値 − 解析', x: sol.xs, y: err, color: 2 }] },
          { id: 'xt', title: '時空間図 T(x, t)(数値解)', xLabel: '位置 x [m]', yLabel: '時間 t [s]', heatmap: { z: sol.snaps.map((s) => s.u.map((v) => (Number.isFinite(v) ? Math.max(Tmin, Math.min(Tmax, v)) : Tmin))), xRange: [0, p.L], yRange: [0, tLast || p.tEnd], zRange: [Tmin, Tmax], zLabel: 'T [°C]', smooth: true } },
          { id: 'conv', title: '収束性:格子分割数と誤差', xLabel: 'N_x', yLabel: '最大誤差 / 温度差', xLog: true, yLog: true, series: [{ name: '観測次数 ' + ordr.toFixed(2), x: nxs, y: conv, color: 0, marker: 'square', markerEvery: 1 }] },
        ],
        anim: {
          duration: tLast || p.tEnd, rate: (tLast || p.tEnd) / 8,
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const k = Math.max(0, Math.min(sol.snaps.length - 1, tSn.findIndex((v) => v >= t))); const s = sol.snaps[k];
            const ox = 40, W = w - 80, ry = 50, rh = 40;
            for (let i = 0; i < sol.xs.length - 1; i++) { const col = SES.plot.cmap((s.u[i] - Tmin) / (Tmax - Tmin || 1), 'seq'); ctx.fillStyle = 'rgb(' + col.join(',') + ')'; ctx.fillRect(ox + W * i / p.nx, ry, W / p.nx + 1, rh); }
            ctx.strokeStyle = c.line; ctx.strokeRect(ox, ry, W, rh);
            const gy = ry + rh + 30, gh = h - gy - 20; const Y = (T) => gy + gh - (T - Tmin) / (Tmax - Tmin || 1) * gh;
            ctx.strokeStyle = c.grid; ctx.strokeRect(ox, gy, W, gh);
            ctx.strokeStyle = c.warn; ctx.setLineDash([5, 4]); ctx.lineWidth = 2; ctx.beginPath(); sol.xs.forEach((x, i) => { const yy = Y(ex(x, s.t)); if (i) ctx.lineTo(ox + W * i / p.nx, yy); else ctx.moveTo(ox, yy); }); ctx.stroke(); ctx.setLineDash([]);
            ctx.strokeStyle = c.main; ctx.beginPath(); s.u.forEach((u, i) => { const yy = Math.max(gy - 20, Math.min(gy + gh + 20, Y(u))); if (i) ctx.lineTo(ox + W * i / p.nx, yy); else ctx.moveTo(ox, yy); }); ctx.stroke();
            SES.draw.text(ctx, 't = ' + s.t.toFixed(3) + ' s   棒の色:温度(数値解)  実線:数値解  破線:解析解', 10, 8, c);
            SES.draw.text(ctx, U.fmt(Tmax, 4) + ' °C', ox + 4, gy + 2, c, { size: 11, color: c.sub }); SES.draw.text(ctx, U.fmt(Tmin, 4) + ' °C', ox + 4, gy + gh - 14, c, { size: 11, color: c.sub });
          },
        },
        table: { columns: ['x [m]', 'T_num [C]', 'T_exact [C]', 'error [K]'], rows: sol.xs.map((x, i) => [x, last.u[i], exU[i], err[i]]) },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
