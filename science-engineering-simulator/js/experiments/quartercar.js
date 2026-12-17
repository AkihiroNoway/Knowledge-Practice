/* 1/4車両モデル(乗り心地) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common, Cx = N.C;

  const ROAD_CLASS = { A: 16e-6, B: 64e-6, C: 256e-6, D: 1024e-6, E: 4096e-6 }; // Gd(n0) [m^3], n0 = 0.1 cycle/m(ISO 8608 の各クラス幾何平均)
  const TW = 10;      // ランダム路面の解析窓 [s](周波数を 1/TW の整数倍に取り、窓内で厳密に直交させる)
  const TTRANS = 6;   // 過渡応答の減衰待ち時間 [s]

  function matrices(p) {
    const { ms, mu, ks, cs, kt } = p;
    const A = [[0, 0, 1, 0], [0, 0, 0, 1], [-ks / ms, ks / ms, -cs / ms, cs / ms], [ks / mu, -(ks + kt) / mu, cs / mu, -cs / mu]];
    return { A };
  }
  /** 周波数応答(路面変位 zr → 各量)。返り値は複素数 */
  function freqResp(p, w) {
    const { ms, mu, ks, cs, kt } = p;
    const jw = Cx.of(0, w);
    const M = [[Cx.add(Cx.of(ks - ms * w * w), Cx.mul(jw, Cx.of(cs))), Cx.sub(Cx.of(-ks), Cx.mul(jw, Cx.of(cs)))],
      [Cx.sub(Cx.of(-ks), Cx.mul(jw, Cx.of(cs))), Cx.add(Cx.of(ks + kt - mu * w * w), Cx.mul(jw, Cx.of(cs)))]];
    const [Zs, Zu] = N.solveComplex(M, [Cx.of(0), Cx.of(kt)]);
    return { zs: Zs, zu: Zu, acc: Cx.scale(Zs, -w * w), susp: Cx.sub(Zs, Zu), tire: Cx.sub(Zu, Cx.of(1)) };
  }
  function roadFn(p) {
    const V = p.V / 3.6; const t0 = 0.2;
    if (p.input === 'step') return { f: (t) => (t >= 0 ? p.h : 0), comps: null, desc: '段差 h(t ≥ 0)' };
    if (p.input === 'bump') { const tau = p.Lb / V; return { f: (t) => { const s = t - t0; return s >= 0 && s <= tau ? p.h / 2 * (1 - Math.cos(2 * Math.PI * s / tau)) : 0; }, comps: null, desc: '1−cos 形突起(長さ ' + p.Lb + ' m, 通過時間 ' + U.fmt(tau, 3) + ' s)' }; }
    if (p.input === 'sine') { const w = 2 * Math.PI * p.fIn; return { f: (t) => p.h * Math.sin(w * t), comps: [{ a: p.h, w, phi: -Math.PI / 2 }], desc: '正弦波 ' + p.fIn + ' Hz' }; }
    // ランダム路面(ISO 8608):Gd(n) = Gd(n0)(n/n0)^-2 を周波数 f_i = i/TW の正弦波の和で合成
    const Gd0 = ROAD_CLASS[p.roadClass]; const R = N.rng(p.seed); const comps = [];
    const df = 1 / TW, dn = df / V;
    for (let i = 1; ; i++) {
      const f = i * df, n = f / V; if (n > 2.83 || f > 40) break; if (n < 0.05) continue;
      const G = Gd0 * Math.pow(n / 0.1, -2); comps.push({ a: Math.sqrt(2 * G * dn), w: 2 * Math.PI * f, phi: 2 * Math.PI * R.uniform() });
    }
    const raw = (t) => { let s = 0; for (const c of comps) s += c.a * Math.cos(c.w * t + c.phi); return s; };
    // RK 系の段で必要になる時刻(Δt/2 の整数倍)の値をキャッシュして高速化
    const hh = (p.dt || 0.001) / 2, cache = new Map();
    const fn = (t) => { const k = Math.round(t / hh); if (Math.abs(t - k * hh) > 1e-9 * hh) return raw(t); let v = cache.get(k); if (v === undefined) { v = raw(k * hh); cache.set(k, v); } return v; };
    return { f: fn, comps, desc: 'ISO 8608 クラス ' + p.roadClass + '(' + comps.length + ' 成分)' };
  }

  SES.registry.define({
    id: 'quartercar', order: 60, category: 'vehicle',
    title: '1/4車両モデル(乗り心地)',
    summary: 'ばね上・ばね下の2自由度で自動車の上下振動を表す。段差・突起・正弦波・ランダム路面(ISO 8608)を入力し、行列指数関数による厳密解・周波数応答(伝達関数)と数値解を比較する。',
    tags: ['自動車', '乗り心地', 'サスペンション', '2自由度', '周波数応答', '伝達関数', 'ISO 8608', '検証'],
    params: [
      { key: 'ms', label: 'ばね上質量(車体の1/4)', symbol: 'm_s', unit: 'kg', type: 'number', min: 50, max: 2000, step: 10, default: 300 },
      { key: 'mu', label: 'ばね下質量(タイヤ・ホイール等)', symbol: 'm_u', unit: 'kg', type: 'number', min: 5, max: 300, step: 1, default: 40 },
      { key: 'ks', label: 'サスペンションばね定数', symbol: 'k_s', unit: 'N/m', type: 'number', min: 1000, max: 500000, step: 1000, default: 20000 },
      { key: 'cs', label: 'ダンパー減衰係数', symbol: 'c_s', unit: 'N·s/m', type: 'number', min: 0, max: 50000, step: 50, default: 1500 },
      { key: 'kt', label: 'タイヤ縦ばね定数', symbol: 'k_t', unit: 'N/m', type: 'number', min: 10000, max: 2000000, step: 10000, default: 200000 },
      { key: 'input', label: '路面入力', type: 'select', default: 'step', options: [
        { value: 'step', label: '段差(ステップ)' }, { value: 'bump', label: '突起(1−cos形)' }, { value: 'sine', label: '正弦波路面' }, { value: 'random', label: 'ランダム路面(ISO 8608)' }] },
      { key: 'h', label: '段差高さ・振幅', symbol: 'h', unit: 'm', type: 'number', min: 0.001, max: 0.3, step: 0.005, default: 0.05, showIf: (p) => p.input !== 'random' },
      { key: 'Lb', label: '突起の長さ', symbol: 'L_b', unit: 'm', type: 'number', min: 0.05, max: 20, step: 0.05, default: 0.5, showIf: (p) => p.input === 'bump' },
      { key: 'fIn', label: '加振周波数', symbol: 'f', unit: 'Hz', type: 'number', min: 0.1, max: 40, step: 0.1, default: 1.2, showIf: (p) => p.input === 'sine' },
      { key: 'roadClass', label: '路面クラス', type: 'select', default: 'C', options: [{ value: 'A', label: 'A(非常に良い)' }, { value: 'B', label: 'B(良い)' }, { value: 'C', label: 'C(普通)' }, { value: 'D', label: 'D(悪い)' }, { value: 'E', label: 'E(非常に悪い)' }], showIf: (p) => p.input === 'random' },
      { key: 'seed', label: '乱数シード', symbol: 'seed', unit: '—', type: 'number', integer: true, min: 1, max: 999999, step: 1, default: 1, showIf: (p) => p.input === 'random' },
      { key: 'V', label: '車速', symbol: 'V', unit: 'km/h', type: 'number', min: 1, max: 200, step: 1, default: 40, showIf: (p) => p.input === 'bump' || p.input === 'random' },
      { key: 'method', label: '数値解法', type: 'select', options: U.methodOptions(['euler', 'symplectic', 'heun', 'rk4']), default: 'rk4' },
      { key: 'dt', label: '時間刻み', symbol: 'Δt', unit: 's', type: 'number', min: 1e-5, max: 0.05, step: 0.0005, default: 0.001 },
      { key: 'tEnd', label: '計算時間', symbol: 't_end', unit: 's', type: 'number', min: 0.5, max: 60, step: 0.5, default: 3, showIf: (p) => p.input !== 'random' },
    ],
    presets: [
      { name: '乗用車・段差 5 cm', params: { ms: 300, mu: 40, ks: 20000, cs: 1500, kt: 200000, input: 'step', h: 0.05, method: 'rk4', dt: 0.001, tEnd: 3 } },
      { name: '減衰を強く(c_s=4000)', params: { ms: 300, mu: 40, ks: 20000, cs: 4000, kt: 200000, input: 'step', h: 0.05, method: 'rk4', dt: 0.001, tEnd: 3 }, note: 'ばね上共振は抑えられるが高周波の加速度が増える' },
      { name: 'ばね上共振付近の正弦波路面', params: { ms: 300, mu: 40, ks: 20000, cs: 1500, kt: 200000, input: 'sine', h: 0.01, fIn: 1.2, method: 'rk4', dt: 0.001, tEnd: 10 } },
      { name: 'ばね下共振(ホイールホップ)付近', params: { ms: 300, mu: 40, ks: 20000, cs: 1500, kt: 200000, input: 'sine', h: 0.005, fIn: 11.5, method: 'rk4', dt: 0.0005, tEnd: 5 } },
      { name: 'スピードバンプ 30 km/h', params: { ms: 300, mu: 40, ks: 20000, cs: 1500, kt: 200000, input: 'bump', h: 0.08, Lb: 1.0, V: 30, method: 'rk4', dt: 0.001, tEnd: 3 } },
      { name: 'ランダム路面 クラスC 60 km/h', params: { ms: 300, mu: 40, ks: 20000, cs: 1500, kt: 200000, input: 'random', roadClass: 'C', seed: 1, V: 60, method: 'rk4', dt: 0.001 } },
    ],
    validate(p) {
      const warnings = []; const errors = {};
      const T = p.input === 'random' ? TTRANS + TW : p.tEnd;
      if (T / p.dt > 400000) errors.dt = 'ステップ数が 400,000 を超えます。Δt を大きくしてください';
      const wMax = Math.sqrt((p.ks + p.kt) / p.mu) + p.cs / p.mu;
      if (wMax * p.dt > 2) warnings.push('ばね下系の |λ|Δt ≈ ' + U.fmt(wMax * p.dt, 3) + ' が大きく、陽解法が不安定になります。Δt を小さくしてください。');
      if (p.method === 'euler') warnings.push('前進Euler法は減衰の小さい振動系で振幅が増大しやすい解法です。');
      if (p.input === 'sine' && p.fIn > 1 / (10 * p.dt)) warnings.push('1周期あたりの刻み数が 10 未満です。');
      return { errors, warnings };
    },
    theory: `
<h4>モデル</h4>
<p>車両の1輪分を、ばね上質量 m<sub>s</sub>(車体)とばね下質量 m<sub>u</sub>(タイヤ・ホイール・ブレーキ・アーム等)の2自由度で表す。z<sub>s</sub>, z<sub>u</sub> は静的つり合い位置からの上向き変位、z<sub>r</sub> は路面変位。</p>
<div class="eq">m<sub>s</sub> z̈<sub>s</sub> = −k<sub>s</sub>(z<sub>s</sub> − z<sub>u</sub>) − c<sub>s</sub>(ż<sub>s</sub> − ż<sub>u</sub>)</div>
<div class="eq">m<sub>u</sub> z̈<sub>u</sub> = k<sub>s</sub>(z<sub>s</sub> − z<sub>u</sub>) + c<sub>s</sub>(ż<sub>s</sub> − ż<sub>u</sub>) − k<sub>t</sub>(z<sub>u</sub> − z<sub>r</sub>)</div>
<h4>状態方程式</h4>
<div class="eq">ẋ = A x + B z<sub>r</sub>,   x = [z<sub>s</sub>, z<sub>u</sub>, ż<sub>s</sub>, ż<sub>u</sub>]<sup>T</sup>,   B = [0, 0, 0, k<sub>t</sub>/m<sub>u</sub>]<sup>T</sup></div>
<div class="eq">A = [[0, 0, 1, 0], [0, 0, 0, 1], [−k<sub>s</sub>/m<sub>s</sub>, k<sub>s</sub>/m<sub>s</sub>, −c<sub>s</sub>/m<sub>s</sub>, c<sub>s</sub>/m<sub>s</sub>], [k<sub>s</sub>/m<sub>u</sub>, −(k<sub>s</sub>+k<sub>t</sub>)/m<sub>u</sub>, c<sub>s</sub>/m<sub>u</sub>, −c<sub>s</sub>/m<sub>u</sub>]]</div>
<h4>厳密解(段差入力)</h4>
<p>z<sub>r</sub> = h(一定)のとき平衡点は x<sub>eq</sub> = [h, h, 0, 0]。行列指数関数を用いて</p>
<div class="eq">x(t) = x<sub>eq</sub> + e<sup>At</sup> (x(0) − x<sub>eq</sub>)</div>
<h4>周波数応答(伝達関数)</h4>
<p>z<sub>r</sub> = Z<sub>r</sub>e<sup>jωt</sup> とおくと</p>
<div class="eq">[ k<sub>s</sub> − ω²m<sub>s</sub> + jωc<sub>s</sub>    −k<sub>s</sub> − jωc<sub>s</sub> ;  −k<sub>s</sub> − jωc<sub>s</sub>    k<sub>s</sub> + k<sub>t</sub> − ω²m<sub>u</sub> + jωc<sub>s</sub> ] [Z<sub>s</sub>; Z<sub>u</sub>] = [0; k<sub>t</sub>Z<sub>r</sub>]</div>
<p>ばね上加速度 = −ω²Z<sub>s</sub>、サスペンションストローク = Z<sub>s</sub> − Z<sub>u</sub>、タイヤ変形 = Z<sub>u</sub> − Z<sub>r</sub>。</p>
<h4>近似固有振動数</h4>
<div class="eq">ばね上共振 f<sub>body</sub> ≈ (1/2π)√( k<sub>s</sub>k<sub>t</sub>/(k<sub>s</sub>+k<sub>t</sub>) / m<sub>s</sub> ),   ばね下共振 f<sub>wheel</sub> ≈ (1/2π)√( (k<sub>s</sub>+k<sub>t</sub>)/m<sub>u</sub> )</div>
<h4>ランダム路面(ISO 8608)</h4>
<div class="eq">G<sub>d</sub>(n) = G<sub>d</sub>(n₀)(n/n₀)<sup>−2</sup>,  n₀ = 0.1 cycle/m,  時間周波数 f = nV</div>
<p>周波数 f<sub>i</sub> = i/T<sub>w</sub>(T<sub>w</sub> = ${TW} s)の正弦波の和 z<sub>r</sub> = Σ a<sub>i</sub> cos(2πf<sub>i</sub>t + φ<sub>i</sub>)、a<sub>i</sub> = √(2G<sub>d</sub>(n<sub>i</sub>)Δn) で合成する。このとき定常応答の RMS は解析的に</p>
<div class="eq">σ<sub>a</sub> = √( Σ ½ (a<sub>i</sub> |H<sub>a</sub>(jω<sub>i</sub>)|)² )</div>`,
    assumptions: [
      '車体のピッチ・ロール、前後輪の連成を無視し、1輪分の上下運動のみを扱う(1/4車両)。',
      'ばね・ダンパー・タイヤは線形。ダンパーの伸び/縮みの非対称性、バンプストッパ、ばねの非線形性を無視する。',
      'タイヤは点接触の線形ばねで、タイヤ減衰は無視する。タイヤは路面から離れない(z_u − z_r の引張側でも力を伝えると仮定)。',
      '変位は静的つり合い位置から測るため、重力は式から消える。',
      'ランダム路面は ISO 8608 の傾き −2 のべき乗則に従う定常ガウス過程を正弦波の和で近似する。',
    ],
    conditions: {
      initial: 'z_s(0) = z_u(0) = 0 [m],  ż_s(0) = ż_u(0) = 0 [m/s](静的つり合い状態から走行開始)',
      boundary: '路面変位 z_r(t) が外部入力(強制変位境界)として与えられる。段差:z_r = h (t ≥ 0)、突起:z_r = (h/2)(1 − cos 2πs/τ)、τ = L_b/V、正弦波:z_r = h sin 2πft、ランダム:ISO 8608。',
    },
    verification: `
<ul><li><b>段差入力</b>:行列指数関数 e<sup>At</sup>(スケーリング&スクエアリング + Taylor展開)による厳密解と数値解の最大誤差を比較する。最終値が h に収束することも確認する。</li>
<li><b>正弦波入力</b>:過渡応答が減衰した後の定常振幅と、伝達関数 |Z<sub>s</sub>/Z<sub>r</sub>|·h を比較する。</li>
<li><b>ランダム路面</b>:解析窓 T<sub>w</sub> の RMS ばね上加速度と、伝達関数から求めた解析 RMS を比較する(周波数が 1/T<sub>w</sub> の整数倍なので窓内で厳密に直交する)。</li>
<li><b>突起入力</b>:解析解がないため、Dormand–Prince 法(相対許容誤差 10⁻¹⁰)による高精度参照解と比較する。</li>
<li><b>周波数応答グラフ</b>:複数の加振周波数で時間積分を行い、定常振幅(点)が伝達関数(線)に乗ることを確認する。</li></ul>`,
    limits: `
<h4>数値計算上の注意</h4>
<ul><li>ばね下共振(約10〜15 Hz)の固有値は大きく、陽解法の安定条件はこちらで決まる。前進Euler法や粗い Δt では、ばね下が発散する。</li>
<li>段差入力は不連続であり、ちょうど不連続点をまたぐステップでは高次解法でも局所的に精度が落ちる(本実験では t=0 に置くことで回避)。</li>
<li>ランダム路面の RMS は解析窓の長さ・成分数・乱数シードによって変動する(統計的ばらつき)。</li></ul>
<h4>モデルの適用限界</h4>
<ul><li>タイヤ動的荷重 k<sub>t</sub>(z<sub>u</sub> − z<sub>r</sub>) が静荷重 (m<sub>s</sub>+m<sub>u</sub>)g を超えて引張側になると、実際にはタイヤが浮き(接地喪失)、線形モデルは成り立たない。本アプリはこの比を「タイヤ荷重変動率」として表示する。</li>
<li>サスペンションストロークには物理的な上限(バンプストッパ)があり、大入力では非線形になる。</li>
<li>乗り心地の評価には人体感度を考慮した周波数重み付け(ISO 2631-1)が必要。ここでは重み付けなしの RMS 加速度を示す。</li>
<li>ピッチ・ロール・シート・人体の共振、タイヤの包み込み特性(短波長のフィルタリング)は含まない。</li></ul>`,
    applications: [
      'サスペンションばね・ダンパーの初期設計:ばね上共振 1〜1.5 Hz、ばね下共振 10〜15 Hz の配置。',
      '乗り心地(ばね上加速度)とロードホールディング(タイヤ荷重変動)・サスペンションストロークの3者のトレードオフ評価。',
      'セミアクティブ/アクティブサスペンション(スカイフック制御など)の制御設計の基礎モデル。',
      'ばね下質量の軽量化(アルミホイール、インホイールモータの影響評価)。',
      '鉄道車両・建設機械・オートバイなど、他の車両の上下振動解析への展開。',
    ],
    exercises: [
      'c<sub>s</sub> を 500〜6000 N·s/m で変え、周波数応答の「ばね上共振付近」と「5〜10 Hz 帯」のばね上加速度ゲインがどう変わるか比較せよ。乗り心地上の最適な減衰はあるか。',
      'ばね下質量 m<sub>u</sub> を 40 kg から 60 kg に増やしたとき、ランダム路面でのタイヤ荷重変動率と RMS 加速度はどう変わるか。',
      '近似式で求めたばね上・ばね下の固有振動数と、周波数応答のピーク周波数を比較し、近似の妥当性を説明せよ。',
      '段差入力で前進Euler法を使い、安定に計算できる Δt の上限を調べ、ばね下の固有角振動数との関係を説明せよ。',
      '車速を 20, 60, 100 km/h と変えたとき、同じ路面クラスで RMS 加速度がどう変わるか。G<sub>d</sub>(n) ∝ n<sup>−2</sup> と f = nV の関係から説明せよ。',
    ],
    compute(p) {
      const P = Object.assign({}, p);
      const { A } = matrices(P);
      const road = roadFn(P);
      const zr = road.f;
      const f = (t, y) => {
        const fs = P.ks * (y[0] - y[1]) + P.cs * (y[2] - y[3]);
        return [y[2], y[3], -fs / P.ms, (fs - P.kt * (y[1] - zr(t))) / P.mu];
      };
      const tEnd = P.input === 'random' ? TTRANS + TW : P.tEnd;
      const r = N.integrate(f, [0, 0, 0, 0], { t1: tEnd, dt: P.dt, method: P.method, nPos: 2 });
      const t = r.t, zs = r.y[0], zu = r.y[1], vs = r.y[2], vu = r.y[3];
      const zrv = t.map(zr);
      const acc = t.map((ti, i) => -(P.ks * (zs[i] - zu[i]) + P.cs * (vs[i] - vu[i])) / P.ms);
      const susp = zs.map((z, i) => z - zu[i]);
      const tire = zu.map((z, i) => z - zrv[i]);
      const g = 9.81, staticLoad = (P.ms + P.mu) * g;
      const tireLoadRatio = tire.map((d) => P.kt * d / staticLoad);

      // 固有振動数
      const K = [[P.ks, -P.ks], [-P.ks, P.ks + P.kt]];
      const eig = N.eig2Generalized(K, P.ms, P.mu);
      const fBody = Math.sqrt(eig[0].w2) / (2 * Math.PI), fWheel = Math.sqrt(eig[1].w2) / (2 * Math.PI);
      const fBodyApprox = Math.sqrt(P.ks * P.kt / (P.ks + P.kt) / P.ms) / (2 * Math.PI), fWheelApprox = Math.sqrt((P.ks + P.kt) / P.mu) / (2 * Math.PI);
      const zetaBody = P.cs / (2 * Math.sqrt(P.ks * P.ms));

      const checks = []; const series1 = [
        { name: '路面 z_r', x: t, y: zrv, color: 5, width: 1.5 },
        { name: 'ばね上 z_s(数値)', x: t, y: zs, color: 0, width: 2 },
        { name: 'ばね下 z_u(数値)', x: t, y: zu, color: 2, width: 1.5 },
      ];
      let errPlot = null; let refLabel = '';
      if (P.input === 'step') {
        const E = N.expm(N.matScale(A, r.h)); let s = [-P.h, -P.h, 0, 0]; const zsEx = [0], zuEx = [0];
        for (let i = 1; i < t.length; i++) { s = N.matVec(E, s); zsEx.push(s[0] + P.h); zuEx.push(s[1] + P.h); }
        series1.push({ name: 'ばね上 厳密解 e^(At)', x: t, y: zsEx, color: 1, dash: [6, 4], marker: 'circle', markerSize: 2.5 });
        const e1 = zs.map((z, i) => z - zsEx[i]), e2 = zu.map((z, i) => z - zuEx[i]);
        checks.push(U.check('ばね上変位の最大誤差 / h(厳密解 e^(At) と比較)', 0, N.maxAbs(e1) / P.h, 1e-3, { kind: 'abs', note: '許容 0.1%' }));
        checks.push(U.check('ばね下変位の最大誤差 / h', 0, N.maxAbs(e2) / P.h, 1e-3, { kind: 'abs', note: '許容 0.1%' }));
        if (tEnd > 8 / (zetaBody * 2 * Math.PI * fBody)) checks.push(U.check('最終値 z_s(t_end) → h', P.h, zs[zs.length - 1], 1e-2));
        errPlot = { id: 'err', title: '誤差(数値解 − 厳密解)', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: 'ばね上', x: t, y: e1, color: 0 }, { name: 'ばね下', x: t, y: e2, color: 2, dash: [5, 3] }] };
        refLabel = '行列指数関数による厳密解';
      } else if (P.input === 'bump') {
        const ref = N.integrateAdaptive(f, [0, 0, 0, 0], { t1: tEnd, rtol: 1e-10, atol: 1e-13, h0: 1e-4, hmax: P.Lb / (P.V / 3.6) / 20 });
        const zsRef = t.map((ti) => N.interp(ti, ref.t, ref.y[0]));
        // 補間誤差を避けるため、参照解を同じ格子で再積分(RK4、Δt/10)
        const fine = N.integrate(f, [0, 0, 0, 0], { t1: tEnd, dt: P.dt / 10, method: 'rk4' });
        const zsFine = t.map((_, i) => fine.y[0][i * 10]);
        const e1 = zs.map((z, i) => z - zsFine[i]);
        series1.push({ name: 'ばね上 高精度参照解', x: t, y: zsRef, color: 1, dash: [6, 4] });
        checks.push(U.check('ばね上変位の最大誤差 / h(参照解:RK4, Δt/10)', 0, N.maxAbs(e1) / P.h, 1e-3, { kind: 'abs', note: '許容 0.1%' }));
        checks.push(U.check('参照解どうしの一致(RK4 Δt/10 と DP45)', 0, N.maxAbsDiff(zsFine, zsRef) / P.h, 1e-4, { kind: 'abs', note: '参照解自体の信頼性確認' }));
        errPlot = { id: 'err', title: '誤差(数値解 − 参照解)', xLabel: '時間 t [s]', yLabel: '誤差 [m]', timeCursor: true, series: [{ name: 'ばね上', x: t, y: e1, color: 0 }] };
        refLabel = '高精度参照解(解析解なし)';
      } else if (P.input === 'sine') {
        const w = 2 * Math.PI * P.fIn; const H = freqResp(P, w); const ampTh = Cx.abs(H.zs) * P.h;
        const Tp = 1 / P.fIn; const tailStart = tEnd - Math.max(2 * Tp, 0.5);
        const tail = zs.filter((_, i) => t[i] >= tailStart);
        const ampNum = (Math.max(...tail) - Math.min(...tail)) / 2;
        const decay = 1 / (zetaBody * 2 * Math.PI * fBody);
        if (tailStart > 5 * decay) checks.push(U.check('定常振幅 |z_s|(伝達関数 |H|h と比較)', ampTh, ampNum, 1e-2, { note: '相対誤差 1% 以内' }));
        else checks.push({ label: '定常振幅の比較', analytic: ampTh, numeric: ampNum, error: NaN, tol: NaN, kind: 'rel', unit: 'm', pass: null, note: '計算時間が短く過渡応答が残るため判定保留(t_end を延ばす)' });
        const zsSS = t.map((ti) => Cx.abs(H.zs) * P.h * Math.sin(w * ti + Cx.arg(H.zs)));
        series1.push({ name: 'ばね上 定常解(伝達関数)', x: t, y: zsSS, color: 1, dash: [6, 4] });
        refLabel = '伝達関数による定常解';
      } else {
        const tw = t.map((ti, i) => i).filter((i) => t[i] >= TTRANS);
        const rmsNum = N.rms(tw.slice(0, -1).map((i) => acc[i]));
        let s2 = 0; for (const c of road.comps) { const H = freqResp(P, c.w); s2 += 0.5 * (c.a * Cx.abs(H.acc)) ** 2; }
        const rmsTh = Math.sqrt(s2);
        checks.push(U.check('RMS ばね上加速度(解析窓 ' + TW + ' s)', rmsTh, rmsNum, 1e-2, { unit: 'm/s²', note: '相対誤差 1% 以内' }));
        let ss2 = 0, ts2 = 0; for (const c of road.comps) { const H = freqResp(P, c.w); ss2 += 0.5 * (c.a * Cx.abs(H.susp)) ** 2; ts2 += 0.5 * (c.a * Cx.abs(H.tire)) ** 2; }
        checks.push(U.check('RMS サスペンションストローク', Math.sqrt(ss2), N.rms(tw.slice(0, -1).map((i) => susp[i])), 1e-2, { unit: 'm' }));
        checks.push(U.check('RMS タイヤ変形', Math.sqrt(ts2), N.rms(tw.slice(0, -1).map((i) => tire[i])), 1e-2, { unit: 'm' }));
        refLabel = '伝達関数による解析 RMS';
      }

      // 周波数応答(解析)と数値点
      const fs = N.logspace(-1, Math.log10(50), 300);
      const resp = fs.map((fq) => freqResp(P, 2 * Math.PI * fq));
      const numF = [0.5, 0.8, 1, 1.2, 1.5, 2, 3, 5, 8, 10, 12, 15, 20];
      const numAmp = numF.map((fq) => {
        const w = 2 * Math.PI * fq; const fsn = (tt, y) => { const fsp = P.ks * (y[0] - y[1]) + P.cs * (y[2] - y[3]); return [y[2], y[3], -fsp / P.ms, (fsp - P.kt * (y[1] - Math.sin(w * tt))) / P.mu]; };
        const Tt = Math.max(8 / (zetaBody * 2 * Math.PI * fBody + 1e-9), 6) ; const Te = Math.min(Tt, 40) + 2 / fq;
        const dtn = Math.min(1 / (fq * 60), 0.002);
        try { const rr = N.integrate(fsn, [0, 0, 0, 0], { t1: Te, dt: dtn, method: 'rk4', maxSteps: 400000 }); const ts = Te - 2 / fq; const tail = rr.y[0].filter((_, i) => rr.t[i] >= ts); return (Math.max(...tail) - Math.min(...tail)) / 2; } catch (e) { return NaN; }
      });
      const fNumErr = N.maxAbs(numF.map((fq, i) => (numAmp[i] - Cx.abs(freqResp(P, 2 * Math.PI * fq).zs)) / Cx.abs(freqResp(P, 2 * Math.PI * fq).zs)));
      checks.push(U.check('周波数応答 |z_s/z_r|:数値(' + numF.length + '点)と伝達関数の最大相対差', 0, fNumErr, 1e-2, { kind: 'abs', note: '許容 1%(RK4・定常振幅)' }));

      const rmsAcc = N.rms(acc.filter((_, i) => P.input !== 'random' || t[i] >= TTRANS));
      const maxLoad = N.maxAbs(tireLoadRatio);
      const V = P.V / 3.6;
      return {
        metrics: [
          { label: 'ばね上固有振動数(非減衰)', value: fBody, unit: 'Hz' },
          { label: 'ばね下固有振動数(非減衰)', value: fWheel, unit: 'Hz' },
          { label: '近似式 f_body / f_wheel', value: U.fmt(fBodyApprox, 3) + ' / ' + U.fmt(fWheelApprox, 3), unit: 'Hz' },
          { label: 'ばね上減衰比 ζ ≈ c_s/(2√(k_s m_s))', value: zetaBody, unit: '—' },
          { label: 'RMS ばね上加速度', value: rmsAcc, unit: 'm/s²' },
          { label: '最大ばね上加速度', value: N.maxAbs(acc), unit: 'm/s²' },
          { label: '最大サスペンションストローク', value: N.maxAbs(susp), unit: 'm' },
          { label: '最大タイヤ荷重変動率 k_t|z_u−z_r|/((m_s+m_u)g)', value: maxLoad, unit: '—' },
          { label: '路面入力', value: road.desc, unit: '' },
          { label: '比較基準', value: refLabel, unit: '' },
        ],
        warnings: maxLoad > 1 ? ['タイヤ荷重変動率が 1 を超えました。実際にはタイヤが路面から離れ(接地喪失)、線形モデルの仮定が成り立ちません。'] : [],
        checks,
        plots: [
          { id: 'disp', title: '変位応答(' + road.desc + ')', xLabel: '時間 t [s]', yLabel: '変位 [m]', timeCursor: true, series: series1 },
          { id: 'acc', title: 'ばね上加速度(乗り心地の指標)', xLabel: '時間 t [s]', yLabel: '加速度 [m/s²]', timeCursor: true, series: [{ name: 'ばね上加速度', x: t, y: acc, color: 0 }] },
          { id: 'susp', title: 'サスペンションストロークとタイヤ変形', xLabel: '時間 t [s]', yLabel: '変位 [m]', timeCursor: true, series: [{ name: 'ストローク z_s − z_u', x: t, y: susp, color: 1 }, { name: 'タイヤ変形 z_u − z_r', x: t, y: tire, color: 2, dash: [5, 3] }] },
          { id: 'frf', title: '周波数応答:路面変位 → 各変位(線:伝達関数、点:数値積分の定常振幅)', xLabel: '周波数 f [Hz]', yLabel: '振幅比 [−]', xLog: true, yLog: true,
            vlines: [{ x: fBody, label: 'ばね上 ' + U.fmt(fBody, 3) + ' Hz' }, { x: fWheel, label: 'ばね下 ' + U.fmt(fWheel, 3) + ' Hz' }].concat(P.input === 'sine' ? [{ x: P.fIn, label: '入力' }] : []),
            series: [{ name: '|z_s/z_r| ばね上', x: fs, y: resp.map((q) => Cx.abs(q.zs)), color: 0, width: 2 }, { name: '|z_u/z_r| ばね下', x: fs, y: resp.map((q) => Cx.abs(q.zu)), color: 2 },
              { name: '数値積分 |z_s/z_r|', x: numF, y: numAmp, type: 'points', color: 1, marker: 'square', markerSize: 3.5 }] },
          { id: 'frf2', title: '周波数応答:設計トレードオフ(路面変位 1 m あたり)', xLabel: '周波数 f [Hz]', yLabel: 'ゲイン', xLog: true, yLog: true,
            series: [{ name: 'ばね上加速度 [m/s²/m]', x: fs, y: resp.map((q) => Cx.abs(q.acc)), color: 0 }, { name: 'ストローク [m/m]', x: fs, y: resp.map((q) => Cx.abs(q.susp)), color: 1, dash: [6, 3] }, { name: 'タイヤ変形 [m/m]', x: fs, y: resp.map((q) => Cx.abs(q.tire)), color: 2, dash: [2, 3] }] },
        ].concat(errPlot ? [errPlot] : []),
        anim: {
          duration: tEnd,
          draw(ctx, w, h, tt) {
            const c = SES.draw.clear(ctx, w, h);
            const amp = Math.max(1e-6, N.maxAbs(zrv), N.maxAbs(zs), N.maxAbs(zu));
            const sc = Math.min(60 / amp, 2000); // 変位の表示倍率 [px/m]
            const groundY = h * 0.82, wx = w * 0.42, pxPerM = 80;
            const Vv = P.input === 'sine' ? 0 : V;
            // 路面:位置 xw+d の路面は時刻 tt + d/V に車輪が通過する(正弦波は時間入力として表示)
            ctx.strokeStyle = c.line; ctx.lineWidth = 2; ctx.beginPath();
            for (let X = 0; X <= w; X += 3) { const d = (X - wx) / pxPerM; const tq = Vv > 0 ? tt + d / Vv : tt; const yv = groundY - (Vv > 0 || Math.abs(X - wx) < 1e9 ? zr(Vv > 0 ? tq : tt) : 0) * sc; if (X === 0) ctx.moveTo(X, yv); else ctx.lineTo(X, yv); }
            ctx.stroke();
            const zrNow = zr(tt), zuNow = SES.draw.sample(t, zu, tt), zsNow = SES.draw.sample(t, zs, tt);
            const R = 28, wheelY = groundY - zrNow * sc - R - (zuNow - zrNow) * sc;
            const tireTop = groundY - zrNow * sc;
            // タイヤ(ばね)
            ctx.strokeStyle = c.line; ctx.lineWidth = 1.5; SES.draw.spring(ctx, wx, tireTop, wx, wheelY + 12, { coils: 3, width: 6, lead: 0.15 });
            ctx.beginPath(); ctx.arc(wx, wheelY, R, 0, 2 * Math.PI); ctx.stroke();
            SES.draw.mass(ctx, wx, wheelY, 46, 24, 'm_u', c);
            const bodyY = wheelY - 110 - (zsNow - zuNow) * sc;
            SES.draw.spring(ctx, wx - 22, wheelY - 12, wx - 22, bodyY + 22, { coils: 6, width: 8 });
            SES.draw.damper(ctx, wx + 22, wheelY - 12, wx + 22, bodyY + 22, { width: 8 });
            SES.draw.mass(ctx, wx, bodyY, 150, 44, 'm_s(車体)', c);
            // 基準線
            ctx.strokeStyle = c.sub; ctx.setLineDash([3, 4]); ctx.lineWidth = 1; const body0 = groundY - R - 110 - 0; ctx.beginPath(); ctx.moveTo(wx + 90, body0 + 0); ctx.lineTo(wx + 150, body0); ctx.stroke(); ctx.setLineDash([]);
            SES.draw.text(ctx, '初期位置', wx + 92, body0 - 14, c, { size: 11 });
            SES.draw.text(ctx, 't = ' + tt.toFixed(3) + ' s', 10, 8, c);
            SES.draw.text(ctx, 'z_s = ' + U.fmt(zsNow * 1000, 3) + ' mm,  z_u = ' + U.fmt(zuNow * 1000, 3) + ' mm,  z_r = ' + U.fmt(zrNow * 1000, 3) + ' mm', 10, 26, c);
            SES.draw.text(ctx, '変位の表示倍率 ×' + U.fmt(sc / pxPerM, 3) + '(路面の水平方向は 1 m = ' + pxPerM + ' px)', 10, 44, c, { size: 11, color: c.sub });
          },
        },
        table: CM.table([{ name: 't [s]', data: t }, { name: 'z_r [m]', data: zrv }, { name: 'z_s [m]', data: zs }, { name: 'z_u [m]', data: zu }, { name: 'a_s [m/s2]', data: acc }, { name: 'stroke [m]', data: susp }, { name: 'tire_defl [m]', data: tire }]),
        raw: { fBody, fWheel, rmsAcc },
      };
    },
  });
  SES.quarterCar = { freqResp, matrices };
})(typeof globalThis !== 'undefined' ? globalThis : this);
