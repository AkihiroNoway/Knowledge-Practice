/* ばね・質量・ダンパー系(2自由度、モード解析・動吸振器) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common, Cx = N.C;

  function system(p) {
    const K = [[p.k1 + p.k2, -p.k2], [-p.k2, p.k2 + p.k3]];
    const Cm = [[p.c1 + p.c2, -p.c2], [-p.c2, p.c2 + p.c3]];
    const A = [[0, 0, 1, 0], [0, 0, 0, 1],
      [-K[0][0] / p.m1, -K[0][1] / p.m1, -Cm[0][0] / p.m1, -Cm[0][1] / p.m1],
      [-K[1][0] / p.m2, -K[1][1] / p.m2, -Cm[1][0] / p.m2, -Cm[1][1] / p.m2]];
    return { K, Cm, A };
  }

  SES.registry.define({
    id: 'msd2', order: 50, category: 'vibration',
    title: 'ばね・質量・ダンパー系(2自由度・モード解析)',
    summary: '2つの質量を3本のばね・ダンパーで結んだ系。固有振動数と固有モード、モード重ね合わせ・行列指数関数による厳密解、周波数応答(反共振・動吸振器)を数値解と比較する。',
    tags: ['振動', '多自由度', '固有値', 'モード解析', '動吸振器', '反共振', '検証'],
    params: [
      { key: 'm1', label: '質量 1', symbol: 'm₁', unit: 'kg', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'm2', label: '質量 2', symbol: 'm₂', unit: 'kg', type: 'number', min: 0.01, max: 1000, step: 0.1, default: 1 },
      { key: 'k1', label: 'ばね 1(壁–m₁)', symbol: 'k₁', unit: 'N/m', type: 'number', min: 0, max: 1e6, step: 1, default: 100 },
      { key: 'k2', label: 'ばね 2(m₁–m₂)', symbol: 'k₂', unit: 'N/m', type: 'number', min: 0.01, max: 1e6, step: 1, default: 50 },
      { key: 'k3', label: 'ばね 3(m₂–壁)', symbol: 'k₃', unit: 'N/m', type: 'number', min: 0, max: 1e6, step: 1, default: 100 },
      { key: 'c1', label: 'ダンパー 1', symbol: 'c₁', unit: 'N·s/m', type: 'number', min: 0, max: 1e4, step: 0.01, default: 0 },
      { key: 'c2', label: 'ダンパー 2', symbol: 'c₂', unit: 'N·s/m', type: 'number', min: 0, max: 1e4, step: 0.01, default: 0 },
      { key: 'c3', label: 'ダンパー 3', symbol: 'c₃', unit: 'N·s/m', type: 'number', min: 0, max: 1e4, step: 0.01, default: 0 },
      { key: 'x10', label: '初期変位 1', symbol: 'x₁(0)', unit: 'm', type: 'number', min: -1, max: 1, step: 0.01, default: 0.1 },
      { key: 'x20', label: '初期変位 2', symbol: 'x₂(0)', unit: 'm', type: 'number', min: -1, max: 1, step: 0.01, default: 0 },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'symplectic', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 0.5, step: 0.001, default: 0.005 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.1, max: 200, step: 1, default: 15 },
    ],
    presets: [
      { name: '対称系・m₁だけ変位(うなり状のエネルギー移動)', params: { m1: 1, m2: 1, k1: 100, k2: 10, k3: 100, c1: 0, c2: 0, c3: 0, x10: 0.1, x20: 0, method: 'rk4', dt: 0.005, tEnd: 30 } },
      { name: '1次モードのみ励起(同位相)', params: { m1: 1, m2: 1, k1: 100, k2: 50, k3: 100, c1: 0, c2: 0, c3: 0, x10: 0.1, x20: 0.1, method: 'rk4', dt: 0.005, tEnd: 10 } },
      { name: '2次モードのみ励起(逆位相)', params: { m1: 1, m2: 1, k1: 100, k2: 50, k3: 100, c1: 0, c2: 0, c3: 0, x10: 0.1, x20: -0.1, method: 'rk4', dt: 0.005, tEnd: 10 } },
      { name: '動吸振器(主系 m₁ に小さな m₂ を付加)', params: { m1: 10, m2: 1, k1: 1000, k2: 100, k3: 0, c1: 0, c2: 0.5, c3: 0, x10: 0.05, x20: 0, method: 'rk4', dt: 0.002, tEnd: 20 }, note: '周波数応答で m₁ の反共振が √(k₂/m₂)=10 rad/s に現れる' },
    ],
    validate(p) {
      if (p.k1 === 0 && p.k3 === 0) return { errors: { k1: 'k₁ と k₃ が共に 0 だと系が壁に固定されず剛体モード(ω=0)が生じます。少なくとも一方を正にしてください' } };
      if (p.tEnd / p.dt > 400000) return { errors: { dt: 'ステップ数が多すぎます' } };
      const { K } = system(p); const e = N.eig2Generalized(K, p.m1, p.m2); const w2 = Math.sqrt(e[1].w2);
      return { warnings: w2 * p.dt > 0.5 ? ['高次モードの ω₂Δt = ' + U.fmt(w2 * p.dt, 3) + ' が大きく、精度・安定性が低下します。'] : [] };
    },
    theory: `<h4>運動方程式(行列形式)</h4>
<div class="eq">M ẍ + C ẋ + K x = f(t),   x = [x₁, x₂]<sup>T</sup></div>
<div class="eq">M = diag(m₁, m₂),   K = [[k₁+k₂, −k₂], [−k₂, k₂+k₃]],   C = [[c₁+c₂, −c₂], [−c₂, c₂+c₃]]</div>
<h4>固有値問題(非減衰)</h4>
<div class="eq">(K − ω² M) φ = 0  ⇒  det(K − ω² M) = 0</div>
<div class="eq">m₁m₂ ω⁴ − (K₁₁m₂ + K₂₂m₁) ω² + (K₁₁K₂₂ − K₁₂²) = 0</div>
<p>2つの正の根 ω₁ &lt; ω₂ が固有角振動数、対応する φ₁, φ₂ が固有モード(振動形)。</p>
<h4>モード重ね合わせ(非減衰の自由振動)</h4>
<div class="eq">x(t) = Σ<sub>i</sub> φ<sub>i</sub> ( a<sub>i</sub> cos ω<sub>i</sub>t + (b<sub>i</sub>/ω<sub>i</sub>) sin ω<sub>i</sub>t ),   a<sub>i</sub> = φ<sub>i</sub><sup>T</sup>M x(0) / φ<sub>i</sub><sup>T</sup>Mφ<sub>i</sub></div>
<h4>減衰がある場合の厳密解</h4>
<div class="eq">y = [x; ẋ],   ẏ = A y,   y(t) = e<sup>At</sup> y(0)</div>
<h4>周波数応答(m₁ に F e<sup>jΩt</sup>)</h4>
<div class="eq">(K − Ω²M + jΩC) X = [F, 0]<sup>T</sup></div>
<p>m₁ の応答は Ω = √(k₂/m₂) で 0(反共振)になる(c₂ = 0 の場合)。これが動吸振器の原理である。</p>`,
    assumptions: ['質量は剛体の質点で、1方向の並進のみ。', 'ばね・ダンパーは線形で質量を持たない。', '自由振動を時間応答の対象とし、周波数応答では m₁ への調和外力を仮定する。', '減衰は各ばねと並列の粘性減衰(比例減衰とは限らない)。'],
    conditions: { initial: 'x₁(0), x₂(0) は入力値、ẋ₁(0) = ẋ₂(0) = 0', boundary: '両端は固定壁(k₁ または k₃ が 0 の場合はその側が自由端)。' },
    verification: `<ul><li>c = 0 のとき:モード重ね合わせによる解析解と数値解の最大誤差</li><li>減衰がある場合:行列指数関数 e<sup>At</sup> による厳密解との最大誤差</li><li>2つの方法(モード解析と e<sup>At</sup>)の一致(c = 0 のとき)</li><li>固有振動数:x₁ の時系列の FFT ピーク周波数と固有値計算の一致</li></ul>`,
    limits: `<ul><li>陽解法の安定性・精度は最も高い固有振動数 ω₂ で決まる。自由度が増える(FEM など)と、最高次モードが極めて高くなり Δt の制約が厳しくなる。</li><li>非比例減衰の場合、実モードでは対角化できず複素モードになる。</li><li>モード打切り:実際の構造物は無限自由度で、低次モードだけで近似するときは打切り誤差がある。</li><li>FFT によるピーク周波数の分解能は 1/t<sub>end</sub> [Hz] に制限される。</li></ul>`,
    applications: ['動吸振器(TMD):高層ビルの制振、送電線、エンジンのダンパープーリ。', '多層建物のせん断型モデル(各階を質点とみなす)。', '自動車のパワートレイン・車体の連成振動、エンジンマウントの防振設計。', '実験モード解析(打撃試験)による固有振動数・モード形状の同定。', '連成振り子・分子の振動モード(物理化学)。'],
    exercises: ['1次モード(同位相)と2次モード(逆位相)だけを励起する初期条件を固有ベクトルから作り、単一周波数で振動することを確認せよ。', '対称系で k₂ を小さくすると、エネルギーが m₁ と m₂ の間をゆっくり行き来する。その周期を ω₂ − ω₁ から予測せよ。', '動吸振器のプリセットで、周波数応答の反共振周波数が √(k₂/m₂) と一致することを確かめよ。c₂ を大きくするとどうなるか。', '前進Euler法・半陰的Euler法で Δt を大きくしたとき、どちらのモードから先に精度が崩れるか。', '3自由度に拡張すると固有値問題はどうなるか、行列の形を書け。'],
    compute(p) {
      const { K, A } = system(p);
      const eig = N.eig2Generalized(K, p.m1, p.m2);
      const w = eig.map((e) => Math.sqrt(e.w2));
      const f = (t, y) => { const d = N.matVec(A, y); return d; };
      const y0 = [p.x10, p.x20, 0, 0];
      const r = N.integrate(f, y0, { t1: p.tEnd, dt: p.dt, method: p.method, nPos: 2 });
      const t = r.t, x1 = r.y[0], x2 = r.y[1];
      const E = N.expm(N.matScale(A, r.h)); let s = y0.slice(); const e1 = [p.x10], e2 = [p.x20];
      for (let i = 1; i < t.length; i++) { s = N.matVec(E, s); e1.push(s[0]); e2.push(s[1]); }
      const scale = Math.max(Math.abs(p.x10), Math.abs(p.x20), 1e-12);
      const checks = [];
      const errM = Math.max(N.maxAbsDiff(x1, e1), N.maxAbsDiff(x2, e2));
      checks.push(U.check('最大誤差 / 初期変位(厳密解 e^(At) と比較)', 0, errM / scale, 1e-3, { kind: 'abs', note: '許容 0.1%' }));
      const undamped = p.c1 === 0 && p.c2 === 0 && p.c3 === 0;
      let modal = null;
      if (undamped) {
        const M = [p.m1, p.m2]; const x0 = [p.x10, p.x20];
        const coef = eig.map((e) => { const phi = e.phi; const num = phi[0] * M[0] * x0[0] + phi[1] * M[1] * x0[1]; const den = phi[0] * M[0] * phi[0] + phi[1] * M[1] * phi[1]; return num / den; });
        modal = (tt) => [0, 1].map((k) => eig.reduce((acc, e, i) => acc + e.phi[k] * coef[i] * Math.cos(w[i] * tt), 0));
        const mx = t.map((tt) => modal(tt));
        checks.push(U.check('モード重ね合わせ解と e^(At) の一致', 0, Math.max(N.maxAbsDiff(mx.map((v) => v[0]), e1), N.maxAbsDiff(mx.map((v) => v[1]), e2)) / scale, 1e-8, { kind: 'abs', note: '2つの解析手法の相互検証' }));
      }
      // FFT ピーク
      const nfft = N.nextPow2(Math.min(t.length, 65536)); const re = new Array(nfft).fill(0), im = new Array(nfft).fill(0);
      const stepIdx = Math.max(1, Math.floor(t.length / nfft)); let cnt = 0;
      for (let i = 0; i < t.length && cnt < nfft; i += stepIdx) { re[cnt] = (x1[i] + x2[i] * 0.37) * (0.5 - 0.5 * Math.cos(2 * Math.PI * cnt / (nfft - 1))); cnt++; }
      const dtS = r.h * stepIdx; N.fft(re, im);
      const half = nfft / 2; const amp = []; const fr = []; for (let k = 0; k < half; k++) { amp.push(Math.hypot(re[k], im[k]) * 2 / cnt); fr.push(k / (nfft * dtS)); }
      const fMax = w[1] / (2 * Math.PI) * 2.5;
      // 周波数応答(m1 加振)
      const Ws = N.linspace(0.01, w[1] * 2.2, 600);
      const frf = Ws.map((W) => { const jw = Cx.of(0, W); const { Cm } = system(p); const Mm = [[0, 1], [0, 1]].map((_, i) => [0, 1].map((j) => Cx.add(Cx.of(K[i][j] - (i === j ? (i ? p.m2 : p.m1) : 0) * W * W), Cx.mul(jw, Cx.of(Cm[i][j]))))); const X = N.solveComplex(Mm, [Cx.of(1), Cx.of(0)]); return [Cx.abs(X[0]), Cx.abs(X[1])]; });
      const Ef = t.map((_, i) => 0.5 * p.m1 * r.y[2][i] ** 2 + 0.5 * p.m2 * r.y[3][i] ** 2 + 0.5 * p.k1 * x1[i] ** 2 + 0.5 * p.k2 * (x2[i] - x1[i]) ** 2 + 0.5 * p.k3 * x2[i] ** 2);
      return {
        metrics: [
          { label: '1次固有角振動数 ω₁', value: w[0], unit: 'rad/s' }, { label: '2次固有角振動数 ω₂', value: w[1], unit: 'rad/s' },
          { label: '1次固有振動数 f₁', value: w[0] / 2 / Math.PI, unit: 'Hz' }, { label: '2次固有振動数 f₂', value: w[1] / 2 / Math.PI, unit: 'Hz' },
          { label: '1次モード φ₁ = [1, ·]', value: U.fmt(eig[0].phi[1], 4), unit: '' }, { label: '2次モード φ₂ = [1, ·]', value: U.fmt(eig[1].phi[1], 4), unit: '' },
          { label: '反共振 √(k₂/m₂)', value: Math.sqrt(p.k2 / p.m2), unit: 'rad/s' }, { label: 'ω₂Δt', value: w[1] * p.dt, unit: '—' },
        ],
        checks,
        plots: [
          { id: 'x', title: '変位 x₁, x₂(線:厳密解、破線:数値解)', xLabel: '時間 t [s]', yLabel: '変位 [m]', timeCursor: true, series: [
            { name: 'x₁ 厳密', x: t, y: e1, color: 0, width: 2 }, { name: 'x₁ 数値', x: t, y: x1, color: 2, dash: [6, 4] }, { name: 'x₂ 厳密', x: t, y: e2, color: 1, width: 2 }, { name: 'x₂ 数値', x: t, y: x2, color: 3, dash: [6, 4] }] },
          { id: 'err', title: '誤差(数値解 − 厳密解)', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: 'x₁', x: t, y: x1.map((v, i) => v - e1[i]), color: 2 }, { name: 'x₂', x: t, y: x2.map((v, i) => v - e2[i]), color: 3, dash: [5, 3] }] },
          { id: 'spec', title: '振幅スペクトル(FFT, Hann窓)と固有振動数', xLabel: '周波数 f [Hz]', yLabel: '振幅 [m]', xRange: [0, fMax], vlines: [{ x: w[0] / 2 / Math.PI, label: 'f₁' }, { x: w[1] / 2 / Math.PI, label: 'f₂' }], series: [{ name: 'x₁ + 0.37x₂ のスペクトル', x: fr.filter((v) => v <= fMax), y: amp.slice(0, fr.filter((v) => v <= fMax).length), color: 0 }] },
          { id: 'frf', title: '周波数応答:m₁ に単位力を加えたときの振幅', xLabel: '角振動数 Ω [rad/s]', yLabel: '|X| [m/N]', yLog: true, vlines: [{ x: w[0], label: 'ω₁' }, { x: w[1], label: 'ω₂' }, { x: Math.sqrt(p.k2 / p.m2), label: '√(k₂/m₂)' }], series: [{ name: '|X₁/F|', x: Ws, y: frf.map((v) => v[0]), color: 0 }, { name: '|X₂/F|', x: Ws, y: frf.map((v) => v[1]), color: 2, dash: [6, 3] }] },
          { id: 'energy', title: '力学的エネルギー', xLabel: '時間 t [s]', yLabel: 'E [J]', timeCursor: true, series: [{ name: '数値解', x: t, y: Ef, color: 2 }] },
        ],
        anim: {
          duration: p.tEnd,
          draw(ctx, wd, h, tt) {
            const c = SES.draw.clear(ctx, wd, h); const y = h * 0.55; const L = wd - 80; const xA = 40, xB = wd - 40;
            const amp = Math.max(scale, 1e-9); const sc = L * 0.12 / amp;
            SES.draw.ground(ctx, xA, y - 50, xA, y + 50, 'left', c); SES.draw.ground(ctx, xB, y - 50, xB, y + 50, 'right', c); SES.draw.ground(ctx, xA, y + 30, xB, y + 30, 'down', c);
            const a = SES.draw.sample(t, x1, tt), b = SES.draw.sample(t, x2, tt);
            const p1 = xA + L / 3 + a * sc, p2 = xA + 2 * L / 3 + b * sc; ctx.strokeStyle = c.line; ctx.lineWidth = 1.5;
            if (p.k1 > 0) SES.draw.spring(ctx, xA, y, p1 - 25, y, { coils: 8, width: 8 });
            SES.draw.spring(ctx, p1 + 25, y, p2 - 25, y, { coils: 8, width: 8 });
            if (p.k3 > 0) SES.draw.spring(ctx, p2 + 25, y, xB, y, { coils: 8, width: 8 });
            SES.draw.mass(ctx, p1, y, 50, 50, 'm₁', c); SES.draw.mass(ctx, p2, y, 50, 50, 'm₂', c);
            SES.draw.text(ctx, 't = ' + tt.toFixed(3) + ' s   x₁ = ' + U.fmt(a, 4) + ' m   x₂ = ' + U.fmt(b, 4) + ' m', 10, 8, c);
          },
        },
        table: CM.table([{ name: 't [s]', data: t }, { name: 'x1 [m]', data: x1 }, { name: 'x2 [m]', data: x2 }, { name: 'x1_exact [m]', data: e1 }, { name: 'x2_exact [m]', data: e2 }]),
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
