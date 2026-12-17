/*
 * numerics.js  数値計算コアライブラリ(外部依存なし)
 * ブラウザ(classic script)と Node.js(require)の両方で動作する。
 *   - 常微分方程式(ODE)ソルバ:Euler / 半陰的(シンプレクティック)Euler / Heun / RK4 / Dormand-Prince(RK45)
 *   - FFT / DFT
 *   - 線形代数:三重対角ソルバ、ガウス消去、行列指数関数 expm
 *   - 複素数演算、乱数(シード付き)、統計関数、特殊関数
 *   - 最適化:勾配降下・モーメンタム・Newton・Nelder–Mead
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  // ------------------------------------------------------------------ 基本ユーティリティ
  function linspace(a, b, n) {
    const out = new Array(n);
    if (n === 1) { out[0] = a; return out; }
    const h = (b - a) / (n - 1);
    for (let i = 0; i < n; i++) out[i] = a + h * i;
    return out;
  }
  function logspace(a, b, n) { return linspace(a, b, n).map((e) => Math.pow(10, e)); }
  function maxAbs(arr) { let m = 0; for (const v of arr) { const a = Math.abs(v); if (a > m) m = a; } return m; }
  function maxAbsDiff(a, b) { let m = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) { const d = Math.abs(a[i] - b[i]); if (d > m || Number.isNaN(d)) m = Number.isNaN(d) ? Infinity : d; } return m; }
  function rms(arr) { if (!arr.length) return 0; let s = 0; for (const v of arr) s += v * v; return Math.sqrt(s / arr.length); }
  function mean(arr) { if (!arr.length) return NaN; let s = 0; for (const v of arr) s += v; return s / arr.length; }
  function variance(arr, ddof = 1) { const n = arr.length; if (n - ddof <= 0) return NaN; const m = mean(arr); let s = 0; for (const v of arr) s += (v - m) * (v - m); return s / (n - ddof); }
  function trapz(y, x) { let s = 0; for (let i = 1; i < y.length; i++) s += 0.5 * (y[i] + y[i - 1]) * (x[i] - x[i - 1]); return s; }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function interp(x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    const n = xs.length; if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
    const t = (x - xs[lo]) / (xs[hi] - xs[lo]);
    return ys[lo] + t * (ys[hi] - ys[lo]);
  }
  /** 最小二乗直線 y = a + b x の傾き b を返す(収束次数の推定に使用) */
  function slope(xs, ys) {
    const n = xs.length; const mx = mean(xs), my = mean(ys);
    let sxy = 0, sxx = 0;
    for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); }
    return sxy / sxx;
  }

  // ------------------------------------------------------------------ ODE ソルバ
  const ODE_METHODS = {
    euler: { label: '前進Euler法(1次)', order: 1 },
    symplectic: { label: '半陰的Euler法(シンプレクティック, 1次)', order: 1 },
    heun: { label: 'Heun法(2次Runge–Kutta)', order: 2 },
    rk4: { label: '古典的Runge–Kutta法(4次)', order: 4 },
  };

  function axpy(y, h, k) { const o = new Array(y.length); for (let i = 0; i < y.length; i++) o[i] = y[i] + h * k[i]; return o; }

  /** 1ステップ進める。f(t, y) -> dy/dt(配列)。nPos は半陰的Euler用の位置成分数。 */
  function odeStep(method, f, t, y, h, nPos) {
    switch (method) {
      case 'euler': return axpy(y, h, f(t, y));
      case 'symplectic': {
        // 状態 y = [位置(nPos個), 速度(nPos個), その他...] を仮定。速度を先に更新し、新しい速度で位置を更新。
        const n = nPos || Math.floor(y.length / 2);
        const k = f(t, y);
        const out = y.slice();
        for (let i = n; i < y.length; i++) out[i] = y[i] + h * k[i];
        for (let i = 0; i < n; i++) out[i] = y[i] + h * out[n + i];
        return out;
      }
      case 'heun': {
        const k1 = f(t, y);
        const k2 = f(t + h, axpy(y, h, k1));
        const o = new Array(y.length);
        for (let i = 0; i < y.length; i++) o[i] = y[i] + 0.5 * h * (k1[i] + k2[i]);
        return o;
      }
      case 'rk4': {
        const k1 = f(t, y);
        const k2 = f(t + h / 2, axpy(y, h / 2, k1));
        const k3 = f(t + h / 2, axpy(y, h / 2, k2));
        const k4 = f(t + h, axpy(y, h, k3));
        const o = new Array(y.length);
        for (let i = 0; i < y.length; i++) o[i] = y[i] + (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
        return o;
      }
      default: throw new Error('未知の解法: ' + method);
    }
  }

  /**
   * 固定刻みで積分する。
   * @returns {{t:number[], y:number[][], steps:number, nfev:number}}  y[k] は成分 k の時系列
   */
  function integrate(f, y0, opts) {
    const { t0 = 0, t1, dt, method = 'rk4', nPos, maxSteps = 2e6, stopIf } = opts;
    if (!(dt > 0)) throw new Error('時間刻み dt は正でなければなりません');
    if (!(t1 > t0)) throw new Error('終了時刻は開始時刻より大きくなければなりません');
    const N = Math.max(1, Math.round((t1 - t0) / dt));
    if (N > maxSteps) throw new Error('ステップ数が上限(' + maxSteps + ')を超えます。dt を大きくするか終了時刻を短くしてください');
    const h = (t1 - t0) / N;
    const m = y0.length;
    const ts = new Array(N + 1);
    const ys = []; for (let k = 0; k < m; k++) { ys.push(new Array(N + 1)); ys[k][0] = y0[k]; }
    ts[0] = t0;
    let y = y0.slice(), n = N;
    let nfev = 0; const fc = (t, yy) => { nfev++; return f(t, yy); };
    for (let i = 1; i <= N; i++) {
      const t = t0 + (i - 1) * h;
      y = odeStep(method, fc, t, y, h, nPos);
      ts[i] = t0 + i * h;
      for (let k = 0; k < m; k++) ys[k][i] = y[k];
      if (stopIf && stopIf(ts[i], y)) { n = i; break; }
    }
    if (n < N) { ts.length = n + 1; for (let k = 0; k < m; k++) ys[k].length = n + 1; }
    return { t: ts, y: ys, steps: n, h, nfev };
  }

  /** Dormand–Prince 5(4) 適応刻み */
  function integrateAdaptive(f, y0, opts) {
    const { t0 = 0, t1, rtol = 1e-8, atol = 1e-10, h0, hmax = Infinity, maxSteps = 200000, stopIf } = opts;
    const c = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1];
    const a = [[], [1 / 5], [3 / 40, 9 / 40], [44 / 45, -56 / 15, 32 / 9],
      [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
      [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
      [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]];
    const b5 = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0];
    const b4 = [5179 / 57600, 0, 7571 / 16695, 393 / 640, -92097 / 339200, 187 / 2100, 1 / 40];
    const m = y0.length;
    let t = t0, y = y0.slice(), h = h0 || (t1 - t0) / 1000;
    const ts = [t0]; const ys = y0.map((v) => [v]);
    let nfev = 0, nreject = 0, steps = 0;
    while (t < t1 && steps < maxSteps) {
      if (h > hmax) h = hmax;
      if (t + h > t1) h = t1 - t;
      const k = [];
      for (let s = 0; s < 7; s++) {
        const yy = y.slice();
        for (let j = 0; j < s; j++) for (let i = 0; i < m; i++) yy[i] += h * a[s][j] * k[j][i];
        k.push(f(t + c[s] * h, yy)); nfev++;
      }
      const y5 = y.slice(), y4 = y.slice();
      for (let i = 0; i < m; i++) for (let s = 0; s < 7; s++) { y5[i] += h * b5[s] * k[s][i]; y4[i] += h * b4[s] * k[s][i]; }
      let err = 0;
      for (let i = 0; i < m; i++) { const sc = atol + rtol * Math.max(Math.abs(y[i]), Math.abs(y5[i])); err = Math.max(err, Math.abs(y5[i] - y4[i]) / sc); }
      if (!Number.isFinite(err)) throw new Error('適応刻み積分で数値が発散しました');
      if (err <= 1) {
        t += h; y = y5; steps++;
        ts.push(t); for (let i = 0; i < m; i++) ys[i].push(y[i]);
        if (stopIf && stopIf(t, y)) break;
      } else nreject++;
      const fac = err === 0 ? 5 : clamp(0.9 * Math.pow(err, -1 / 5), 0.2, 5);
      h *= fac;
      if (h < 1e-14 * Math.max(1, Math.abs(t))) throw new Error('刻み幅が小さくなりすぎました(硬い問題の可能性)');
    }
    return { t: ts, y: ys, steps, nfev, nreject };
  }

  // ------------------------------------------------------------------ 複素数
  const C = {
    of: (re, im = 0) => ({ re, im }),
    add: (a, b) => ({ re: a.re + b.re, im: a.im + b.im }),
    sub: (a, b) => ({ re: a.re - b.re, im: a.im - b.im }),
    mul: (a, b) => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }),
    div: (a, b) => { const d = b.re * b.re + b.im * b.im; return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d }; },
    abs: (a) => Math.hypot(a.re, a.im),
    arg: (a) => Math.atan2(a.im, a.re),
    exp: (a) => { const e = Math.exp(a.re); return { re: e * Math.cos(a.im), im: e * Math.sin(a.im) }; },
    scale: (a, s) => ({ re: a.re * s, im: a.im * s }),
  };
  /** 複素連立一次方程式(小規模)をガウス消去で解く。A: 複素行列, b: 複素ベクトル */
  function solveComplex(A, b) {
    const n = b.length; const M = A.map((r) => r.slice()); const v = b.slice();
    for (let p = 0; p < n; p++) {
      let piv = p; for (let i = p + 1; i < n; i++) if (C.abs(M[i][p]) > C.abs(M[piv][p])) piv = i;
      [M[p], M[piv]] = [M[piv], M[p]]; [v[p], v[piv]] = [v[piv], v[p]];
      for (let i = p + 1; i < n; i++) {
        const f = C.div(M[i][p], M[p][p]);
        for (let j = p; j < n; j++) M[i][j] = C.sub(M[i][j], C.mul(f, M[p][j]));
        v[i] = C.sub(v[i], C.mul(f, v[p]));
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = v[i]; for (let j = i + 1; j < n; j++) s = C.sub(s, C.mul(M[i][j], x[j]));
      x[i] = C.div(s, M[i][i]);
    }
    return x;
  }

  // ------------------------------------------------------------------ 線形代数
  function zeros(n, m) { const A = []; for (let i = 0; i < n; i++) A.push(new Array(m).fill(0)); return A; }
  function eye(n) { const A = zeros(n, n); for (let i = 0; i < n; i++) A[i][i] = 1; return A; }
  function matMul(A, B) { const n = A.length, m = B[0].length, k = B.length; const O = zeros(n, m); for (let i = 0; i < n; i++) for (let p = 0; p < k; p++) { const a = A[i][p]; if (a === 0) continue; for (let j = 0; j < m; j++) O[i][j] += a * B[p][j]; } return O; }
  function matVec(A, x) { return A.map((r) => r.reduce((s, a, j) => s + a * x[j], 0)); }
  function matAdd(A, B, s = 1) { return A.map((r, i) => r.map((a, j) => a + s * B[i][j])); }
  function matScale(A, s) { return A.map((r) => r.map((a) => a * s)); }
  function norm1(A) { let m = 0; for (let j = 0; j < A[0].length; j++) { let s = 0; for (let i = 0; i < A.length; i++) s += Math.abs(A[i][j]); m = Math.max(m, s); } return m; }
  /** 行列指数関数:スケーリング&スクエアリング + Taylor 展開(小規模行列用) */
  function expm(A) {
    const n = A.length; const nrm = norm1(A);
    const s = nrm > 0.5 ? Math.max(0, Math.ceil(Math.log2(nrm / 0.5))) : 0;
    const As = matScale(A, Math.pow(2, -s));
    let E = eye(n), term = eye(n);
    for (let k = 1; k <= 20; k++) { term = matScale(matMul(term, As), 1 / k); E = matAdd(E, term); }
    for (let i = 0; i < s; i++) E = matMul(E, E);
    return E;
  }
  /** 実行列の連立一次方程式(部分ピボット付きガウス消去) */
  function solve(A, b) {
    const n = b.length; const M = A.map((r) => r.slice()); const v = b.slice();
    for (let p = 0; p < n; p++) {
      let piv = p; for (let i = p + 1; i < n; i++) if (Math.abs(M[i][p]) > Math.abs(M[piv][p])) piv = i;
      if (Math.abs(M[piv][p]) < 1e-300) throw new Error('係数行列が特異です');
      [M[p], M[piv]] = [M[piv], M[p]]; [v[p], v[piv]] = [v[piv], v[p]];
      for (let i = p + 1; i < n; i++) { const f = M[i][p] / M[p][p]; for (let j = p; j < n; j++) M[i][j] -= f * M[p][j]; v[i] -= f * v[p]; }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = v[i]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
    return x;
  }
  /** 三重対角行列ソルバ(Thomas法)。a:下対角(a[0]未使用) b:対角 c:上対角(c[n-1]未使用) d:右辺 */
  function solveTridiagonal(a, b, c, d) {
    const n = d.length; const cp = new Array(n), dp = new Array(n);
    cp[0] = c[0] / b[0]; dp[0] = d[0] / b[0];
    for (let i = 1; i < n; i++) { const m = b[i] - a[i] * cp[i - 1]; cp[i] = c[i] / m; dp[i] = (d[i] - a[i] * dp[i - 1]) / m; }
    const x = new Array(n); x[n - 1] = dp[n - 1];
    for (let i = n - 2; i >= 0; i--) x[i] = dp[i] - cp[i] * x[i + 1];
    return x;
  }
  /** 一般化固有値問題 K φ = ω² M φ(2自由度、M対角)を解く。ω²の昇順で返す */
  function eig2Generalized(K, m1, m2) {
    // det(K - λM) = 0 → m1 m2 λ² - (K11 m2 + K22 m1) λ + (K11 K22 - K12 K21) = 0
    const a = m1 * m2, b = -(K[0][0] * m2 + K[1][1] * m1), c = K[0][0] * K[1][1] - K[0][1] * K[1][0];
    const disc = Math.sqrt(Math.max(0, b * b - 4 * a * c));
    const l1 = (-b - disc) / (2 * a), l2 = (-b + disc) / (2 * a);
    const vec = (l) => { const r = -(K[0][0] - l * m1) / K[0][1]; return Number.isFinite(r) ? [1, r] : [0, 1]; };
    return [{ w2: l1, phi: vec(l1) }, { w2: l2, phi: vec(l2) }];
  }

  // ------------------------------------------------------------------ FFT
  function nextPow2(n) { let p = 1; while (p < n) p <<= 1; return p; }
  /** 基数2 Cooley–Tukey FFT(in-place)。re, im は長さ 2^k の配列。inverse=true で逆変換(1/N 付き) */
  function fft(re, im, inverse = false) {
    const n = re.length;
    if (n & (n - 1)) throw new Error('FFT の点数は 2 のべき乗でなければなりません');
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const ur = re[i + k], ui = im[i + k];
          const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
          const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
          re[i + k] = ur + vr; im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }
  /** 直接 DFT(O(N²)、検証用) */
  function dft(x) {
    const n = x.length; const re = new Array(n).fill(0), im = new Array(n).fill(0);
    for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) { const a = -2 * Math.PI * k * j / n; re[k] += x[j] * Math.cos(a); im[k] += x[j] * Math.sin(a); }
    return { re, im };
  }

  // ------------------------------------------------------------------ 乱数・確率
  /** シード付き擬似乱数(mulberry32)。再現性のある数値実験のために使用 */
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    const uniform = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    let spare = null;
    const normal = () => {
      if (spare !== null) { const s = spare; spare = null; return s; }
      let u = 0, v = 0; while (u === 0) u = uniform(); v = uniform();
      const r = Math.sqrt(-2 * Math.log(u)); spare = r * Math.sin(2 * Math.PI * v); return r * Math.cos(2 * Math.PI * v);
    };
    const exponential = (lam) => -Math.log(1 - uniform()) / lam;
    const poisson = (lam) => { // Knuth法(λ<30)/ 正規近似を避け、λ>=30 は分割
      if (lam > 30) { let s = 0, rest = lam; while (rest > 30) { s += poisson(30); rest -= 30; } return s + poisson(rest); }
      const L = Math.exp(-lam); let k = 0, p = 1; do { k++; p *= uniform(); } while (p > L); return k - 1;
    };
    const binomial = (n, p) => { let s = 0; for (let i = 0; i < n; i++) if (uniform() < p) s++; return s; };
    return { uniform, normal, exponential, poisson, binomial };
  }
  function erf(x) { // Abramowitz & Stegun 7.1.26 より高精度な級数/連分数の組合せ
    const sign = x < 0 ? -1 : 1; x = Math.abs(x);
    if (x < 3) { // Taylor 級数
      let sum = x, term = x; const x2 = x * x;
      for (let n = 1; n < 200; n++) { term *= -x2 / n; const add = term / (2 * n + 1); sum += add; if (Math.abs(add) < 1e-17 * Math.abs(sum)) break; }
      return sign * 2 / Math.sqrt(Math.PI) * sum;
    }
    // 連分数(erfc)
    let f = 0; for (let n = 60; n >= 1; n--) f = (n / 2) / (x + f);
    const erfc = Math.exp(-x * x) / Math.sqrt(Math.PI) / (x + f);
    return sign * (1 - erfc);
  }
  function lgamma(z) { // Lanczos 近似
    const g = 7; const p = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    if (z < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * z))) - lgamma(1 - z);
    z -= 1; let x = p[0]; for (let i = 1; i < g + 2; i++) x += p[i] / (z + i);
    const t = z + g + 0.5; return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }
  const dist = {
    normalPdf: (x, mu, s) => Math.exp(-0.5 * ((x - mu) / s) ** 2) / (s * Math.sqrt(2 * Math.PI)),
    normalCdf: (x, mu, s) => 0.5 * (1 + erf((x - mu) / (s * Math.SQRT2))),
    binomPmf: (k, n, p) => (k < 0 || k > n) ? 0 : Math.exp(lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1) + k * Math.log(p) + (n - k) * Math.log1p(-p)),
    poissonPmf: (k, lam) => k < 0 ? 0 : Math.exp(k * Math.log(lam) - lam - lgamma(k + 1)),
  };
  function histogram(data, lo, hi, bins) {
    const counts = new Array(bins).fill(0); const w = (hi - lo) / bins;
    for (const v of data) { if (v < lo || v > hi) continue; let i = Math.floor((v - lo) / w); if (i === bins) i--; counts[i]++; }
    const centers = counts.map((_, i) => lo + (i + 0.5) * w);
    return { counts, centers, width: w };
  }

  // ------------------------------------------------------------------ 最適化
  function gradNorm(g) { return Math.hypot(...g); }
  const opt = {
    /** 固定ステップ勾配降下法 */
    gradientDescent(f, grad, x0, { alpha, maxIter, tol }) {
      const path = [x0.slice()]; let x = x0.slice();
      for (let k = 0; k < maxIter; k++) {
        const g = grad(x); if (gradNorm(g) < tol) break;
        x = x.map((xi, i) => xi - alpha * g[i]); path.push(x.slice());
        if (!x.every(Number.isFinite) || Math.abs(f(x)) > 1e100) break;
      }
      return { x, path };
    },
    /** 重球(モーメンタム)法 */
    momentum(f, grad, x0, { alpha, beta = 0.9, maxIter, tol }) {
      const path = [x0.slice()]; let x = x0.slice(); let v = x0.map(() => 0);
      for (let k = 0; k < maxIter; k++) {
        const g = grad(x); if (gradNorm(g) < tol) break;
        v = v.map((vi, i) => beta * vi - alpha * g[i]); x = x.map((xi, i) => xi + v[i]); path.push(x.slice());
        if (!x.every(Number.isFinite) || Math.abs(f(x)) > 1e100) break;
      }
      return { x, path };
    },
    /** Newton 法(ヘッセ行列が正定値でない場合は勾配方向にフォールバック) */
    newton(f, grad, hess, x0, { maxIter, tol, alpha = 1 }) {
      const path = [x0.slice()]; let x = x0.slice();
      for (let k = 0; k < maxIter; k++) {
        const g = grad(x); if (gradNorm(g) < tol) break;
        const H = hess(x); let d;
        const det = H[0][0] * H[1][1] - H[0][1] * H[1][0];
        if (H[0][0] > 0 && det > 0) d = solve(H, g.map((v) => -v)); else d = g.map((v) => -v * 1e-3);
        x = x.map((xi, i) => xi + alpha * d[i]); path.push(x.slice());
        if (!x.every(Number.isFinite)) break;
      }
      return { x, path };
    },
    /** Nelder–Mead 単体法(2次元) */
    nelderMead(f, x0, { maxIter, tol, scale = 0.5 }) {
      let S = [x0.slice(), [x0[0] + scale, x0[1]], [x0[0], x0[1] + scale]].map((p) => ({ p, v: f(p) }));
      const path = [x0.slice()];
      for (let k = 0; k < maxIter; k++) {
        S.sort((a, b) => a.v - b.v);
        path.push(S[0].p.slice());
        if (Math.abs(S[2].v - S[0].v) < tol && Math.hypot(S[2].p[0] - S[0].p[0], S[2].p[1] - S[0].p[1]) < Math.sqrt(tol)) break;
        const c = [(S[0].p[0] + S[1].p[0]) / 2, (S[0].p[1] + S[1].p[1]) / 2];
        const pt = (t) => [c[0] + t * (S[2].p[0] - c[0]), c[1] + t * (S[2].p[1] - c[1])];
        const r = pt(-1), fr = f(r);
        if (fr < S[0].v) { const e = pt(-2), fe = f(e); S[2] = fe < fr ? { p: e, v: fe } : { p: r, v: fr }; }
        else if (fr < S[1].v) S[2] = { p: r, v: fr };
        else {
          const ct = fr < S[2].v ? pt(-0.5) : pt(0.5), fc = f(ct);
          if (fc < Math.min(fr, S[2].v)) S[2] = { p: ct, v: fc };
          else S = S.map((s, i) => i === 0 ? s : (() => { const p = [(s.p[0] + S[0].p[0]) / 2, (s.p[1] + S[0].p[1]) / 2]; return { p, v: f(p) }; })());
        }
      }
      S.sort((a, b) => a.v - b.v);
      return { x: S[0].p, path };
    },
  };

  // ------------------------------------------------------------------ 減衰1自由度系の解析解(複数実験で共有)
  /**
   * m x'' + c x' + k x = 0, x(0)=x0, x'(0)=v0 の解析解を返す関数を生成する。
   * 不足減衰・臨界減衰・過減衰を自動判別。
   */
  function dampedFree(m, c, k, x0, v0) {
    const wn = Math.sqrt(k / m); const zeta = c / (2 * Math.sqrt(k * m));
    const tolCrit = 1e-9;
    if (zeta < 1 - tolCrit) {
      const wd = wn * Math.sqrt(1 - zeta * zeta); const s = zeta * wn;
      const A = x0, B = (v0 + s * x0) / wd;
      return { regime: zeta === 0 ? '非減衰' : '不足減衰', wn, zeta, wd,
        x: (t) => Math.exp(-s * t) * (A * Math.cos(wd * t) + B * Math.sin(wd * t)),
        v: (t) => Math.exp(-s * t) * ((-s * A + wd * B) * Math.cos(wd * t) + (-s * B - wd * A) * Math.sin(wd * t)) };
    }
    if (zeta <= 1 + tolCrit) {
      const A = x0, B = v0 + wn * x0;
      return { regime: '臨界減衰', wn, zeta, wd: 0,
        x: (t) => (A + B * t) * Math.exp(-wn * t),
        v: (t) => (B - wn * (A + B * t)) * Math.exp(-wn * t) };
    }
    const r = wn * Math.sqrt(zeta * zeta - 1); const s1 = -zeta * wn + r, s2 = -zeta * wn - r;
    const C1 = (v0 - s2 * x0) / (s1 - s2), C2 = x0 - C1;
    return { regime: '過減衰', wn, zeta, wd: 0,
      x: (t) => C1 * Math.exp(s1 * t) + C2 * Math.exp(s2 * t),
      v: (t) => C1 * s1 * Math.exp(s1 * t) + C2 * s2 * Math.exp(s2 * t) };
  }

  SES.num = {
    linspace, logspace, maxAbs, maxAbsDiff, rms, mean, variance, trapz, clamp, interp, slope,
    ODE_METHODS, odeStep, integrate, integrateAdaptive,
    C, solveComplex, zeros, eye, matMul, matVec, matAdd, matScale, expm, solve, solveTridiagonal, eig2Generalized,
    nextPow2, fft, dft, rng, erf, lgamma, dist, histogram, opt, dampedFree,
  };
  if (typeof module === 'object' && module.exports) module.exports = SES.num;
})(typeof globalThis !== 'undefined' ? globalThis : this);
