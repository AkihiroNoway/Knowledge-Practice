/* 確率分布と中心極限定理 / モンテカルロ法 */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  function distDef(p) {
    const D = N.dist;
    switch (p.dist) {
      case 'normal': return { label: '正規分布 N(μ, σ²)', discrete: false, mean: p.mu, var: p.sigma ** 2, draw: (R) => p.mu + p.sigma * R.normal(), pdf: (x) => D.normalPdf(x, p.mu, p.sigma), cdf: (x) => D.normalCdf(x, p.mu, p.sigma), range: [p.mu - 4.5 * p.sigma, p.mu + 4.5 * p.sigma] };
      case 'uniform': return { label: '一様分布 U(a, b)', discrete: false, mean: (p.a + p.b) / 2, var: (p.b - p.a) ** 2 / 12, draw: (R) => p.a + (p.b - p.a) * R.uniform(), pdf: (x) => (x >= p.a && x <= p.b ? 1 / (p.b - p.a) : 0), cdf: (x) => Math.min(1, Math.max(0, (x - p.a) / (p.b - p.a))), range: [p.a - 0.1 * (p.b - p.a), p.b + 0.1 * (p.b - p.a)] };
      case 'exp': return { label: '指数分布 Exp(λ)', discrete: false, mean: 1 / p.lambda, var: 1 / p.lambda ** 2, draw: (R) => R.exponential(p.lambda), pdf: (x) => (x < 0 ? 0 : p.lambda * Math.exp(-p.lambda * x)), cdf: (x) => (x < 0 ? 0 : 1 - Math.exp(-p.lambda * x)), range: [0, 7 / p.lambda] };
      case 'binom': return { label: '二項分布 B(n, p)', discrete: true, mean: p.nb * p.pb, var: p.nb * p.pb * (1 - p.pb), draw: (R) => R.binomial(p.nb, p.pb), pmf: (k) => D.binomPmf(k, p.nb, p.pb), range: [0, p.nb] };
      case 'poisson': return { label: 'ポアソン分布 Po(λ)', discrete: true, mean: p.lambda, var: p.lambda, draw: (R) => R.poisson(p.lambda), pmf: (k) => D.poissonPmf(k, p.lambda), range: [0, Math.ceil(p.lambda + 6 * Math.sqrt(p.lambda) + 5)] };
      default: { // 中心極限定理:一様分布 U(0,1) の n 個の平均
        const n = p.nClt; return { label: '一様分布 ' + n + ' 個の標本平均(中心極限定理)', discrete: false, mean: 0.5, var: 1 / (12 * n), draw: (R) => { let s = 0; for (let i = 0; i < n; i++) s += R.uniform(); return s / n; }, pdf: (x) => D.normalPdf(x, 0.5, Math.sqrt(1 / (12 * n))), cdf: (x) => D.normalCdf(x, 0.5, Math.sqrt(1 / (12 * n))), range: [0.5 - 4.5 * Math.sqrt(1 / (12 * n)), 0.5 + 4.5 * Math.sqrt(1 / (12 * n))], approx: true };
      }
    }
  }

  SES.registry.define({
    id: 'prob', order: 130, category: 'stat',
    title: '確率分布と中心極限定理',
    summary: '代表的な確率分布から乱数を生成し、ヒストグラム・経験分布関数を理論分布と比較する。標本平均・分散の収束(大数の法則)、KS 検定、中心極限定理を数値実験で確かめる。',
    tags: ['確率', '統計', '正規分布', '二項分布', 'ポアソン分布', '大数の法則', '中心極限定理', 'KS検定'],
    params: [
      { key: 'dist', label: '分布', type: 'select', default: 'normal', options: [{ value: 'normal', label: '正規分布' }, { value: 'uniform', label: '一様分布' }, { value: 'exp', label: '指数分布' }, { value: 'binom', label: '二項分布' }, { value: 'poisson', label: 'ポアソン分布' }, { value: 'clt', label: '中心極限定理(一様分布の標本平均)' }] },
      { key: 'mu', label: '平均', symbol: 'μ', unit: '—', type: 'number', min: -1e4, max: 1e4, step: 0.1, default: 0, showIf: (p) => p.dist === 'normal' },
      { key: 'sigma', label: '標準偏差', symbol: 'σ', unit: '—', type: 'number', min: 1e-4, max: 1e4, step: 0.1, default: 1, showIf: (p) => p.dist === 'normal' },
      { key: 'a', label: '下限', symbol: 'a', unit: '—', type: 'number', min: -1e4, max: 1e4, step: 0.1, default: 0, showIf: (p) => p.dist === 'uniform' },
      { key: 'b', label: '上限', symbol: 'b', unit: '—', type: 'number', min: -1e4, max: 1e4, step: 0.1, default: 1, showIf: (p) => p.dist === 'uniform' },
      { key: 'lambda', label: 'λ(率・平均回数)', symbol: 'λ', unit: '—', type: 'number', min: 0.01, max: 500, step: 0.1, default: 3, showIf: (p) => p.dist === 'exp' || p.dist === 'poisson' },
      { key: 'nb', label: '試行回数', symbol: 'n', unit: '回', type: 'number', integer: true, min: 1, max: 1000, step: 1, default: 20, showIf: (p) => p.dist === 'binom' },
      { key: 'pb', label: '成功確率', symbol: 'p', unit: '—', type: 'number', min: 0.001, max: 0.999, step: 0.01, default: 0.3, showIf: (p) => p.dist === 'binom' },
      { key: 'nClt', label: '平均をとる個数', symbol: 'n', unit: '個', type: 'number', integer: true, min: 1, max: 100, step: 1, default: 3, showIf: (p) => p.dist === 'clt' },
      { key: 'N', label: '標本の大きさ(乱数の数)', symbol: 'N', unit: '個', type: 'number', integer: true, min: 10, max: 200000, step: 10, default: 5000 },
      { key: 'bins', label: 'ヒストグラムの階級数', symbol: 'bins', unit: '—', type: 'number', integer: true, min: 5, max: 200, step: 1, default: 40 },
      { key: 'seed', label: '乱数シード', symbol: 'seed', unit: '—', type: 'number', integer: true, min: 1, max: 999999, step: 1, default: 12345 },
    ],
    presets: [
      { name: '標準正規分布(N = 5000)', params: { dist: 'normal', mu: 0, sigma: 1, N: 5000 } },
      { name: '小標本(N = 30)のばらつき', params: { dist: 'normal', mu: 0, sigma: 1, N: 30, bins: 10 } },
      { name: '中心極限定理 n = 1(一様)', params: { dist: 'clt', nClt: 1, N: 20000 } },
      { name: '中心極限定理 n = 12', params: { dist: 'clt', nClt: 12, N: 20000 } },
      { name: '二項分布 B(20, 0.3)', params: { dist: 'binom', nb: 20, pb: 0.3, N: 5000 } },
      { name: 'ポアソン分布 λ = 3(不良品数など)', params: { dist: 'poisson', lambda: 3, N: 5000 } },
      { name: '指数分布 λ = 0.5(故障間隔)', params: { dist: 'exp', lambda: 0.5, N: 5000 } },
    ],
    validate(p) { if (p.dist === 'uniform' && p.b <= p.a) return { errors: { b: '上限は下限より大きくしてください' } }; return { warnings: p.N < 50 ? ['標本が小さく、統計量のばらつきが大きくなります。'] : [] }; },
    theory: `<h4>確率密度関数・確率質量関数</h4>
<div class="eq">正規:f(x) = (1/(σ√(2π))) exp(−(x−μ)²/(2σ²))    指数:f(x) = λe<sup>−λx</sup> (x ≥ 0)    一様:f(x) = 1/(b−a)</div>
<div class="eq">二項:P(k) = C(n,k) p<sup>k</sup>(1−p)<sup>n−k</sup>    ポアソン:P(k) = λ<sup>k</sup>e<sup>−λ</sup>/k!</div>
<h4>期待値と分散</h4>
<div class="eq">正規 μ, σ²  一様 (a+b)/2, (b−a)²/12  指数 1/λ, 1/λ²  二項 np, np(1−p)  ポアソン λ, λ</div>
<h4>大数の法則と標準誤差</h4><div class="eq">X̄<sub>N</sub> → μ (N → ∞),   標準誤差 SE = σ/√N</div>
<h4>中心極限定理</h4><p>独立同分布(平均 μ、分散 σ²)の n 個の平均は、n が大きいと N(μ, σ²/n) に近づく。U(0,1) の平均なら N(1/2, 1/(12n))。</p>
<h4>コルモゴロフ–スミルノフ(KS)統計量</h4><div class="eq">D<sub>N</sub> = sup<sub>x</sub> |F<sub>N</sub>(x) − F(x)|,   有意水準 5% の棄却限界 ≈ 1.36/√N(連続分布)</div>
<h4>乱数生成</h4><p>一様乱数は mulberry32(32 ビット、シード指定で再現可能)、正規乱数はボックス–ミュラー法、指数乱数は逆関数法 −ln(1−U)/λ、ポアソン乱数はクヌースの方法で生成する。</p>`,
    assumptions: ['標本は互いに独立で同一の分布に従う(i.i.d.)。', '擬似乱数は統計的に十分ランダムとみなす(暗号用途には不適)。', 'ヒストグラムの密度は 度数 /(N × 階級幅)で正規化する。'],
    conditions: { initial: '乱数シード seed で乱数列を初期化(同じシードなら同じ結果を再現)。', boundary: '(該当なし)ヒストグラムは表示範囲外の標本を数えない。' },
    verification: `<ul><li>標本平均と理論平均の差が標準誤差の 4 倍以内か(偶然この範囲を外れる確率は約 0.006%)</li><li>標本分散と理論分散の相対差</li><li>KS 統計量 D<sub>N</sub> が 5% 棄却限界以下か(連続分布・中心極限定理以外)</li><li>中心極限定理では、正規近似との KS 距離を参考値として示す</li></ul><p>確率的な検証のため、シードによっては有意水準 5% の KS 判定が不合格になることがある(それ自体が統計的検定の性質)。</p>`,
    limits: `<ul><li>標本統計量のばらつきは 1/√N でしか減らない。精度を10倍にするには標本を100倍にする必要がある。</li><li>ヒストグラムは階級数の選び方で見え方が変わる(スタージェスの公式 k ≈ 1 + log₂N などの目安)。</li><li>中心極限定理の収束の速さは元の分布の歪みに依存し、裾の重い分布(コーシー分布など分散が存在しない分布)では成り立たない。</li><li>擬似乱数の周期・相関は大規模なモンテカルロ計算で問題になることがある。</li></ul>`,
    applications: ['品質管理:不良品数(二項・ポアソン)、管理図(正規分布の ±3σ)。', '信頼性工学:故障間隔(指数分布)、MTBF の推定。', '計測の不確かさ評価(標準誤差、正規分布による信頼区間)。', '待ち行列(コールセンター・サーバの到着数はポアソン分布)。', '機械学習・データ分析の前提(分布の確認、正規性の検定)。'],
    exercises: ['N を 30, 300, 3000, 30000 と変え、標本平均の誤差が 1/√N で減ることを確認せよ。', 'シードを変えて KS 検定を 20 回行うと、約何回不合格になると期待されるか。実際に試せ。', '中心極限定理で n = 1, 2, 3, 12 と変え、分布の形の変化を観察せよ。', '二項分布 B(n, p) で n を大きく、p を小さく(np 一定)すると、ポアソン分布に近づくことを確かめよ。', '指数分布の「無記憶性」P(X > s + t | X > s) = P(X > t) を、生成した標本で確かめる方法を考えよ。'],
    compute(p) {
      const d = distDef(p); const R = N.rng(p.seed); const xs = new Array(p.N); for (let i = 0; i < p.N; i++) xs[i] = d.draw(R);
      const m = N.mean(xs), v = N.variance(xs); const se = Math.sqrt(d.var / p.N);
      const checks = [U.check('標本平均(理論平均と比較、許容 4×標準誤差)', d.mean, m, 4 * se, { kind: 'abs', note: 'SE = ' + U.fmt(se, 3) })];
      checks.push(U.check('標本分散(理論分散と比較)', d.var, v, Math.max(0.05, 6 / Math.sqrt(p.N)), { note: '許容値は N に応じて設定' }));
      const sorted = xs.slice().sort((a, b) => a - b);
      let ks = NaN;
      if (!d.discrete) { ks = 0; for (let i = 0; i < p.N; i++) { const F = d.cdf(sorted[i]); ks = Math.max(ks, Math.abs((i + 1) / p.N - F), Math.abs(i / p.N - F)); }
        if (!d.approx) checks.push(U.checkValue('KS 統計量 D_N(5% 棄却限界 1.36/√N)', ks, 1.36 / Math.sqrt(p.N), { note: '理論分布に適合すると判定できれば合格' }));
        else checks.push({ label: 'KS 距離(正規近似との差、参考)', analytic: null, numeric: ks, error: ks, tol: 1.36 / Math.sqrt(p.N), kind: 'abs', pass: null, note: '正規分布は近似のため判定しない' }); }
      const plots = [];
      if (d.discrete) {
        const ks0 = []; for (let k = d.range[0]; k <= d.range[1]; k++) ks0.push(k);
        const cnt = new Map(); for (const x of xs) cnt.set(x, (cnt.get(x) || 0) + 1);
        plots.push({ id: 'hist', title: '相対度数と理論確率(' + d.label + ')', xLabel: 'k', yLabel: '確率', includeZero: true, series: [{ name: '相対度数(標本)', x: ks0, y: ks0.map((k) => (cnt.get(k) || 0) / p.N), type: 'bar', barWidth: 0.8, color: 1 }, { name: '理論 P(k)', x: ks0, y: ks0.map(d.pmf), type: 'points', marker: 'square', markerSize: 3.5, color: 2 }] });
        let maxD = 0, Fe = 0, Ft = 0; for (const k of ks0) { Fe += (cnt.get(k) || 0) / p.N; Ft += d.pmf(k); maxD = Math.max(maxD, Math.abs(Fe - Ft)); } ks = maxD;
      } else {
        const h = N.histogram(xs, d.range[0], d.range[1], p.bins); const xx = N.linspace(d.range[0], d.range[1], 400);
        plots.push({ id: 'hist', title: 'ヒストグラム(密度)と理論 PDF(' + d.label + ')', xLabel: 'x', yLabel: '確率密度', includeZero: true, series: [{ name: '標本の密度', x: h.centers, y: h.counts.map((c) => c / (p.N * h.width)), type: 'bar', barWidth: h.width, color: 1 }, { name: d.approx ? '正規近似 N(1/2, 1/(12n))' : '理論 PDF', x: xx, y: xx.map(d.pdf), color: 2, width: 2 }] });
        plots.push({ id: 'cdf', title: '経験分布関数と理論 CDF(KS 統計量 = ' + U.fmt(ks, 3) + ')', xLabel: 'x', yLabel: 'F(x)', series: [{ name: '経験分布関数 F_N', x: sorted.filter((_, i) => i % Math.max(1, Math.floor(p.N / 2000)) === 0), y: sorted.map((_, i) => (i + 1) / p.N).filter((_, i) => i % Math.max(1, Math.floor(p.N / 2000)) === 0), color: 1 }, { name: '理論 CDF', x: xx, y: xx.map(d.cdf), color: 2, dash: [6, 3] }] });
      }
      const ns = [], runMean = []; let s = 0; for (let i = 0; i < p.N; i++) { s += xs[i]; if (i < 100 || i % Math.max(1, Math.floor(p.N / 800)) === 0 || i === p.N - 1) { ns.push(i + 1); runMean.push(s / (i + 1)); } }
      const sd = Math.sqrt(d.var);
      plots.push({ id: 'lln', title: '大数の法則:標本平均の推移と ±2σ/√n', xLabel: '標本数 n', yLabel: '標本平均', xLog: true, series: [{ name: '標本平均', x: ns, y: runMean, color: 0 }, { name: '理論平均', x: [1, p.N], y: [d.mean, d.mean], color: 5, dash: [4, 3] }, { name: '±2σ/√n', x: ns, y: ns.map((n) => d.mean + 2 * sd / Math.sqrt(n)), color: 2, dash: [2, 3] }, { x: ns, y: ns.map((n) => d.mean - 2 * sd / Math.sqrt(n)), color: 2, dash: [2, 3] }] });
      return {
        metrics: [{ label: '理論平均', value: d.mean, unit: '' }, { label: '標本平均', value: m, unit: '' }, { label: '理論分散', value: d.var, unit: '' }, { label: '標本分散(不偏)', value: v, unit: '' }, { label: '標準誤差 σ/√N', value: se, unit: '' }, { label: 'KS 統計量 D_N', value: ks, unit: '' }, { label: '5% 棄却限界 1.36/√N', value: 1.36 / Math.sqrt(p.N), unit: '' }],
        checks, plots,
        anim: {
          duration: 1, rate: 0.15, loop: false, timeLabel: (t) => 'n = ' + Math.max(1, Math.round(t * p.N)) + ' 個',
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const n = Math.max(1, Math.round(t * p.N)); const nb = d.discrete ? d.range[1] - d.range[0] + 1 : p.bins;
            const lo = d.discrete ? d.range[0] - 0.5 : d.range[0], hi = d.discrete ? d.range[1] + 0.5 : d.range[1]; const hist = N.histogram(xs.slice(0, n), lo, hi, nb);
            const dens = hist.counts.map((cn) => cn / (n * hist.width)); const peak = d.discrete ? Math.max(...Array.from({ length: nb }, (_, k) => d.pmf(d.range[0] + k))) : Math.max(...N.linspace(d.range[0], d.range[1], 200).map(d.pdf));
            const top = Math.max(peak * 1.3, 1e-12); const ox = 40, W = w - 60, oy = h - 30, H = h - 70;
            ctx.fillStyle = c.accent; dens.forEach((dv, i) => { const bh = Math.min(H, dv / top * H); ctx.fillRect(ox + W * i / nb + 1, oy - bh, W / nb - 2, bh); });
            ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i <= 200; i++) { const x = lo + (hi - lo) * i / 200; const y = d.discrete ? d.pmf(Math.round(x)) : d.pdf(x); const Y = oy - y / top * H; if (i) ctx.lineTo(ox + W * i / 200, Y); else ctx.moveTo(ox, Y); } ctx.stroke();
            ctx.strokeStyle = c.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + W, oy); ctx.stroke();
            SES.draw.text(ctx, '標本数 n = ' + n + '   標本平均 = ' + U.fmt(N.mean(xs.slice(0, n)), 4) + '(理論 ' + U.fmt(d.mean, 4) + ')   棒:標本  曲線:理論', 10, 8, c);
          },
        },
        table: { columns: ['i', 'x'], rows: xs.slice(0, 5000).map((x, i) => [i + 1, x]) },
      };
    },
  });

  // ---------------------------------------------------------------- モンテカルロ法
  function problem(p) {
    if (p.problem === 'pi') return { label: '円周率 π(4分の1円の面積 × 4)', exact: Math.PI, dim: 2, sample: (R) => { const x = R.uniform(), y = R.uniform(); return { v: x * x + y * y <= 1 ? 4 : 0, pt: [x, y] }; } };
    if (p.problem === 'gauss') return { label: '積分 ∫₀¹ e^(−x²) dx', exact: Math.sqrt(Math.PI) / 2 * N.erf(1), dim: 1, f: (x) => Math.exp(-x * x), sample: (R) => { const x = R.uniform(); return { v: Math.exp(-x * x), pt: [x, R.uniform()] }; } };
    const d = p.dim; const vol = Math.pow(Math.PI, d / 2) / Math.exp(N.lgamma(d / 2 + 1));
    return { label: d + ' 次元単位球の体積', exact: vol, dim: d, sample: (R) => { let s = 0; const pt = []; for (let i = 0; i < d; i++) { const x = 2 * R.uniform() - 1; pt.push(x); s += x * x; } return { v: s <= 1 ? Math.pow(2, d) : 0, pt: [(pt[0] + 1) / 2, ((pt[1] ?? 0) + 1) / 2] }; } };
  }

  SES.registry.define({
    id: 'montecarlo', order: 140, category: 'stat',
    title: 'モンテカルロ法',
    summary: '乱数を用いて円周率・定積分・高次元の体積を推定する。推定値の収束、誤差 ∝ 1/√N の法則、信頼区間、次元によらない収束率と決定論的数値積分の比較を行う。',
    tags: ['モンテカルロ法', '乱数', '数値積分', '信頼区間', '次元の呪い', '収束率', '検証'],
    params: [
      { key: 'problem', label: '問題', type: 'select', default: 'pi', options: [{ value: 'pi', label: '円周率 π の推定' }, { value: 'gauss', label: '定積分 ∫₀¹ e^(−x²) dx' }, { value: 'sphere', label: 'd 次元単位球の体積' }] },
      { key: 'dim', label: '次元', symbol: 'd', unit: '—', type: 'number', integer: true, min: 2, max: 20, step: 1, default: 6, showIf: (p) => p.problem === 'sphere' },
      { key: 'N', label: '試行回数', symbol: 'N', unit: '回', type: 'number', integer: true, min: 100, max: 2000000, step: 100, default: 20000 },
      { key: 'runs', label: '独立な繰返し回数(誤差評価用)', symbol: 'M', unit: '回', type: 'number', integer: true, min: 5, max: 200, step: 1, default: 30 },
      { key: 'seed', label: '乱数シード', symbol: 'seed', unit: '—', type: 'number', integer: true, min: 1, max: 999999, step: 1, default: 2024 },
    ],
    presets: [
      { name: '円周率(N = 20,000)', params: { problem: 'pi', N: 20000 } },
      { name: '円周率(N = 1,000,000)', params: { problem: 'pi', N: 1000000, runs: 10 } },
      { name: '定積分 e^(−x²)', params: { problem: 'gauss', N: 20000 } },
      { name: '10 次元球の体積(次元の呪い)', params: { problem: 'sphere', dim: 10, N: 200000, runs: 20 } },
    ],
    validate(p) { if (p.N * p.runs > 2e7) return { errors: { runs: '試行回数 × 繰返し回数 が 2×10⁷ を超えます' } }; return { warnings: [] }; },
    theory: `<h4>原理</h4><p>求めたい量を確率変数の期待値として表し、乱数による標本平均で近似する。</p>
<div class="eq">I = ∫<sub>Ω</sub> f(x) dx = |Ω| E[f(X)],   Î<sub>N</sub> = (|Ω|/N) Σ<sub>i=1</sub><sup>N</sup> f(X<sub>i</sub>),   X<sub>i</sub> ~ U(Ω)</div>
<h4>誤差(中心極限定理)</h4><div class="eq">Î<sub>N</sub> − I ≈ N(0, σ²/N),   標準誤差 σ/√N,   95% 信頼区間 Î<sub>N</sub> ± 1.96 s/√N</div>
<p>誤差は次元 d によらず N<sup>−1/2</sup> で減る。格子点による積分(台形則など)は誤差 N<sup>−2/d</sup> 程度なので、高次元ではモンテカルロ法が有利になる。</p>
<h4>例題</h4>
<div class="eq">π:単位正方形の点が x² + y² ≤ 1 に入る割合 × 4(当たりの確率 p = π/4、σ² = 16 p(1−p))</div>
<div class="eq">d 次元単位球の体積 V<sub>d</sub> = π<sup>d/2</sup> / Γ(d/2 + 1)</div>
<div class="eq">∫₀¹ e<sup>−x²</sup> dx = (√π/2) erf(1) ≈ 0.746824</div>`,
    assumptions: ['乱数は独立な一様乱数とみなす(擬似乱数 mulberry32)。', '被積分関数の分散が有限である。', '標本数 N が十分大きく、中心極限定理による正規近似が成り立つ。'],
    conditions: { initial: '乱数シード seed、繰返し m 回目はシード seed + m を使用。', boundary: '積分領域 Ω:単位正方形 [0,1]²、区間 [0,1]、立方体 [−1,1]^d。' },
    verification: `<ul><li>推定値と厳密値の差が 4 標準誤差以内か</li><li>独立に M 回繰り返した RMS 誤差の、N に対する傾き(理論 −1/2)</li><li>95% 信頼区間が厳密値を含む割合(理論 95%)</li></ul>`,
    limits: `<ul><li>収束が遅い(誤差を 1/10 にするには 100 倍の試行が必要)。低次元・滑らかな被積分関数では決定論的積分のほうがはるかに高精度。</li><li>高次元の球の体積のように「当たり」の確率が極端に小さいと、相対誤差が大きくなる(分散低減法:重点サンプリング、層別抽出、準乱数の利用)。</li><li>擬似乱数の品質が結果に影響する場合がある。</li></ul>`,
    applications: ['金融工学:オプション価格・VaR の計算。', '放射線輸送・遮蔽計算(粒子の確率的な追跡)。', '信頼性・リスク評価(ばらつきを持つ設計パラメータの影響、公差解析)。', '統計物理(イジング模型のメトロポリス法)、ベイズ統計(MCMC)。', 'コンピュータグラフィックス(パストレーシングによる光の積分)。'],
    exercises: ['N を 100 倍にすると誤差は何分の1になるか。グラフの傾きで確かめよ。', '信頼区間が厳密値を含む割合が約 95% になることを、繰返し回数を増やして確認せよ。', '次元 d を 2, 5, 10, 15 と変え、球の体積の相対誤差がどう変わるか。その理由を「当たりの確率」から説明せよ。', '円周率推定の分散 σ² = 16p(1−p) を導き、必要な N を見積もって π を小数第3位まで(誤差 0.0005 以内、95%)求めるには何回必要か計算せよ。', '1次元の積分では、同じ評価回数の台形則と比べてどちらが高精度か。'],
    compute(p) {
      const pr = problem(p);
      const runOnce = (seed, keep) => { const R = N.rng(seed); let s = 0, s2 = 0; const trace = [], pts = []; const stride = Math.max(1, Math.floor(p.N / 1000));
        for (let i = 1; i <= p.N; i++) { const r = pr.sample(R); s += r.v; s2 += r.v * r.v; if (keep) { if (i % stride === 0 || i < 50) { const m = s / i; const sd = Math.sqrt(Math.max(0, s2 / i - m * m)); trace.push([i, m, sd / Math.sqrt(i)]); } if (i <= 3000) pts.push([r.pt[0], r.pt[1], r.v > 0]); } }
        const m = s / p.N; const sd = Math.sqrt(Math.max(0, s2 / p.N - m * m)); return { m, se: sd / Math.sqrt(p.N), trace, pts }; };
      const main = runOnce(p.seed, true);
      const checks = [U.check('推定値(許容 4×標準誤差)', pr.exact, main.m, 4 * main.se, { kind: 'abs', note: 'SE = ' + U.fmt(main.se, 3) })];
      // 収束率:N_k = N/4^j の各段で M 回の RMS 誤差
      const Ns = []; for (let n = p.N; n >= 100 && Ns.length < 6; n = Math.floor(n / 4)) Ns.unshift(n);
      const rmsErr = Ns.map((n) => { let e2 = 0; for (let m = 0; m < p.runs; m++) { const R = N.rng(p.seed + 1000 + m * 7919); let s = 0; for (let i = 0; i < n; i++) s += pr.sample(R).v; e2 += (s / n - pr.exact) ** 2; } return Math.sqrt(e2 / p.runs); });
      const slope = N.slope(Ns.map(Math.log10), rmsErr.map(Math.log10));
      if (Ns.length >= 3) checks.push(U.check('RMS 誤差の傾き(理論 −1/2)', -0.5, slope, 0.15, { kind: 'abs', note: '繰返し ' + p.runs + ' 回による推定(統計的ばらつきあり)' }));
      let cover = 0; for (let m = 0; m < p.runs; m++) { const r = runOnce(p.seed + 1 + m, false); if (Math.abs(r.m - pr.exact) <= 1.96 * r.se) cover++; }
      checks.push({ label: '95% 信頼区間が厳密値を含む割合', analytic: 0.95, numeric: cover / p.runs, error: Math.abs(cover / p.runs - 0.95), tol: 2.5 * Math.sqrt(0.95 * 0.05 / p.runs), kind: 'abs', unit: '', pass: Math.abs(cover / p.runs - 0.95) <= 2.5 * Math.sqrt(0.95 * 0.05 / p.runs), note: p.runs + ' 回中 ' + cover + ' 回(二項分布のばらつきを考慮した許容値)' });
      let trap = null; if (pr.f) { const xs = N.linspace(0, 1, p.N + 1); trap = Math.abs(N.trapz(xs.map(pr.f), xs) - pr.exact); }
      const tr = main.trace;
      return {
        metrics: [{ label: '厳密値', value: pr.exact, unit: '' }, { label: '推定値', value: main.m, unit: '' }, { label: '誤差', value: main.m - pr.exact, unit: '' }, { label: '標準誤差', value: main.se, unit: '' }, { label: '95% 信頼区間', value: U.fmt(main.m - 1.96 * main.se, 6) + ' 〜 ' + U.fmt(main.m + 1.96 * main.se, 6), unit: '' }, { label: '同じ評価回数の台形則の誤差', value: trap === null ? '(該当なし)' : trap, unit: '' }],
        checks,
        plots: [
          { id: 'trace', title: '推定値の推移と 95% 信頼区間(' + pr.label + ')', xLabel: '試行回数 n', yLabel: '推定値', xLog: true, series: [{ name: '推定値', x: tr.map((q) => q[0]), y: tr.map((q) => q[1]), color: 0 }, { name: '厳密値', x: [1, p.N], y: [pr.exact, pr.exact], color: 5, dash: [4, 3] }, { name: '±1.96 SE', x: tr.map((q) => q[0]), y: tr.map((q) => q[1] + 1.96 * q[2]), color: 2, dash: [2, 3] }, { x: tr.map((q) => q[0]), y: tr.map((q) => q[1] - 1.96 * q[2]), color: 2, dash: [2, 3] }] },
          { id: 'rate', title: '収束率:RMS 誤差と N(両対数、繰返し ' + p.runs + ' 回)', xLabel: '試行回数 N', yLabel: 'RMS 誤差', xLog: true, yLog: true, series: [{ name: 'モンテカルロ(傾き ' + slope.toFixed(2) + ')', x: Ns, y: rmsErr, color: 0, marker: 'square', markerEvery: 1 }, { name: 'N^(−1/2) 参考線', x: Ns, y: Ns.map((n) => rmsErr[0] * Math.sqrt(Ns[0] / n)), color: 5, dash: [3, 3] }] },
        ],
        anim: {
          duration: 1, rate: 0.2, loop: false, timeLabel: (t) => Math.max(1, Math.round(t * main.pts.length)) + ' 点',
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const n = Math.max(1, Math.round(t * main.pts.length)); const S = Math.min(w * 0.55, h - 40); const ox = 20, oy = 20;
            ctx.strokeStyle = c.line; ctx.strokeRect(ox + 0.5, oy + 0.5, S, S);
            if (p.problem === 'pi') { ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(ox, oy + S, S, -Math.PI / 2, 0); ctx.stroke(); }
            if (p.problem === 'gauss') { ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.beginPath(); for (let i = 0; i <= 100; i++) { const x = i / 100; const Y = oy + S - pr.f(x) * S; if (i) ctx.lineTo(ox + x * S, Y); else ctx.moveTo(ox, Y); } ctx.stroke(); }
            for (let i = 0; i < n; i++) { const q = main.pts[i]; ctx.fillStyle = q[2] ? c.accent : c.sub; const X = ox + q[0] * S, Y = oy + S - q[1] * S; if (p.problem === 'gauss') { ctx.fillStyle = q[1] <= pr.f(q[0]) ? c.accent : c.sub; } ctx.fillRect(X - 1, Y - 1, 2.5, 2.5); }
            const hits = main.pts.slice(0, n).filter((q) => (p.problem === 'gauss' ? q[1] <= pr.f(q[0]) : q[2])).length;
            const est = p.problem === 'pi' ? 4 * hits / n : p.problem === 'gauss' ? hits / n : Math.pow(2, p.dim) * hits / n;
            SES.draw.text(ctx, '点の数 n = ' + n, ox + S + 20, oy, c); SES.draw.text(ctx, '当たり = ' + hits, ox + S + 20, oy + 20, c); SES.draw.text(ctx, '推定値 = ' + U.fmt(est, 5), ox + S + 20, oy + 40, c); SES.draw.text(ctx, '厳密値 = ' + U.fmt(pr.exact, 6), ox + S + 20, oy + 60, c);
            if (p.problem === 'sphere') SES.draw.text(ctx, '(表示は最初の2座標への射影)', ox + S + 20, oy + 84, c, { size: 11, color: c.sub });
            if (p.problem === 'gauss') SES.draw.text(ctx, '(表示は「曲線の下の点の割合」による推定)', ox + S + 20, oy + 84, c, { size: 11, color: c.sub });
          },
        },
        table: { columns: ['n', 'estimate', 'std_error'], rows: tr },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
