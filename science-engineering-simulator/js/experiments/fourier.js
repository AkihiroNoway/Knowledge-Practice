/* フーリエ級数とフーリエ変換(FFT) */
(function (global) {
  'use strict';
  const SES = global.SES; const N = SES.num, U = SES.util, CM = SES.common;

  /** 信号の定義:ideal(t) と解析的なフーリエ係数(正弦・余弦の振幅) */
  function signalDef(p) {
    const A = p.A, f0 = p.f0, w0 = 2 * Math.PI * f0;
    const frac = (x) => x - Math.floor(x);
    switch (p.signal) {
      case 'square': return { ideal: (t) => (frac(f0 * t) < 0.5 ? A : -A), harm: (n) => (n % 2 ? { a: 0, b: 4 * A / (n * Math.PI) } : { a: 0, b: 0 }), label: '矩形波' };
      case 'saw': return { ideal: (t) => 2 * A * (frac(f0 * t + 0.5) - 0.5), harm: (n) => ({ a: 0, b: 2 * A * (n % 2 ? 1 : -1) / (n * Math.PI) }), label: 'のこぎり波' };
      case 'triangle': return { ideal: (t) => { const x = frac(f0 * t); return A * (x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4); }, harm: (n) => (n % 2 ? { a: 0, b: 8 * A / (Math.PI * Math.PI * n * n) * (((n - 1) / 2) % 2 ? -1 : 1) } : { a: 0, b: 0 }), label: '三角波' };
      default: return { ideal: (t) => A * Math.sin(w0 * t) + 0.5 * A * Math.sin(3 * w0 * t + 0.7) + 0.25 * A * Math.cos(5 * w0 * t), harm: (n) => (n === 1 ? { a: 0, b: A } : n === 3 ? { a: 0.5 * A * Math.sin(0.7), b: 0.5 * A * Math.cos(0.7) } : n === 5 ? { a: 0.25 * A, b: 0 } : { a: 0, b: 0 }), label: '3成分の合成波' };
    }
  }

  SES.registry.define({
    id: 'fourier', order: 70, category: 'wave',
    title: 'フーリエ級数とフーリエ変換(FFT)',
    summary: '周期信号を正弦波の和に分解する。フーリエ級数の部分和とギブズ現象、FFT による振幅スペクトルを解析的な係数と比較し、標本化・エイリアシング・窓関数・漏れを学ぶ。',
    tags: ['信号処理', 'フーリエ級数', 'FFT', 'DFT', 'ギブズ現象', 'エイリアシング', '窓関数', '検証'],
    params: [
      { key: 'signal', label: '信号の種類', type: 'select', default: 'square', options: [{ value: 'square', label: '矩形波' }, { value: 'saw', label: 'のこぎり波' }, { value: 'triangle', label: '三角波' }, { value: 'multi', label: '3成分の合成波' }] },
      { key: 'f0', label: '基本周波数', symbol: 'f₀', unit: 'Hz', type: 'number', min: 0.1, max: 1000, step: 0.5, default: 4 },
      { key: 'A', label: '振幅', symbol: 'A', unit: '任意単位', type: 'number', min: 0.01, max: 100, step: 0.1, default: 1 },
      { key: 'K', label: '部分和の最大次数', symbol: 'K', unit: '—', type: 'number', integer: true, min: 1, max: 500, step: 1, default: 15 },
      { key: 'fs', label: 'サンプリング周波数', symbol: 'f_s', unit: 'Hz', type: 'number', min: 1, max: 100000, step: 1, default: 256 },
      { key: 'N', label: 'FFT 点数', type: 'select', default: '256', options: ['64', '128', '256', '512', '1024', '2048', '4096'].map((v) => ({ value: v, label: v + ' 点' })) },
      { key: 'window', label: '窓関数', type: 'select', default: 'rect', options: [{ value: 'rect', label: '矩形窓(窓なし)' }, { value: 'hann', label: 'ハン窓' }] },
      { key: 'noise', label: '加法ノイズの標準偏差', symbol: 'σ', unit: '任意単位', type: 'number', min: 0, max: 10, step: 0.01, default: 0 },
      { key: 'seed', label: '乱数シード', symbol: 'seed', unit: '—', type: 'number', integer: true, min: 1, max: 999999, step: 1, default: 7 },
    ],
    presets: [
      { name: '矩形波・同期サンプリング', params: { signal: 'square', f0: 4, A: 1, K: 15, fs: 256, N: '256', window: 'rect', noise: 0 } },
      { name: 'ギブズ現象(K=99)', params: { signal: 'square', f0: 4, A: 1, K: 99, fs: 256, N: '256', window: 'rect', noise: 0 } },
      { name: 'スペクトル漏れ(非同期、窓なし)', params: { signal: 'multi', f0: 4.3, A: 1, K: 5, fs: 256, N: '256', window: 'rect', noise: 0 } },
      { name: 'スペクトル漏れをハン窓で抑制', params: { signal: 'multi', f0: 4.3, A: 1, K: 5, fs: 256, N: '256', window: 'hann', noise: 0 } },
      { name: 'エイリアシング(f_s が低い)', params: { signal: 'multi', f0: 4, A: 1, K: 5, fs: 32, N: '256', window: 'rect', noise: 0 }, note: '5次(20 Hz)がナイキスト 16 Hz を超え 12 Hz に折り返す' },
      { name: 'ノイズに埋もれた信号', params: { signal: 'multi', f0: 4, A: 1, K: 5, fs: 256, N: '4096', window: 'hann', noise: 2 } },
    ],
    validate(p) {
      const w = []; if (p.signal !== 'multi' && p.f0 * 3 > p.fs / 2) w.push('高調波がナイキスト周波数 f_s/2 を超えています(エイリアシングが発生)。');
      if (p.signal === 'multi' && p.f0 * 5 > p.fs / 2) w.push('5次成分がナイキスト周波数 f_s/2 を超えています(エイリアシングが発生)。');
      if (p.f0 > p.fs / 2) return { errors: { f0: '基本周波数がナイキスト周波数 f_s/2 を超えています' } };
      if (p.K > 499) w.push('K が大きいと描画に時間がかかります。');
      return { warnings: w };
    },
    theory: `<h4>フーリエ級数(周期 T = 1/f₀ の信号)</h4>
<div class="eq">x(t) = a₀/2 + Σ<sub>n=1</sub><sup>∞</sup> [ a<sub>n</sub> cos(2πnf₀t) + b<sub>n</sub> sin(2πnf₀t) ]</div>
<div class="eq">a<sub>n</sub> = (2/T)∫₀<sup>T</sup> x(t) cos(2πnf₀t) dt,   b<sub>n</sub> = (2/T)∫₀<sup>T</sup> x(t) sin(2πnf₀t) dt</div>
<p>代表的な信号の係数(振幅 A):</p>
<div class="eq">矩形波:b<sub>n</sub> = 4A/(nπ)(n 奇数)  のこぎり波:b<sub>n</sub> = 2A(−1)<sup>n+1</sup>/(nπ)  三角波:|b<sub>n</sub>| = 8A/(π²n²)(n 奇数)</div>
<h4>ギブズ現象</h4><p>不連続点の近くでは部分和 S<sub>K</sub> が K を増やしても約 9% 行き過ぎる。矩形波の最大値は S<sub>K</sub> → (2/π)Si(π)·A ≈ 1.1790A。</p>
<h4>離散フーリエ変換(DFT)と FFT</h4>
<div class="eq">X<sub>k</sub> = Σ<sub>j=0</sub><sup>N−1</sup> x<sub>j</sub> e<sup>−i2πkj/N</sup>,   周波数 f<sub>k</sub> = k f<sub>s</sub>/N,   分解能 Δf = f<sub>s</sub>/N</div>
<p>FFT(Cooley–Tukey 法)は DFT を O(N²) から O(N log N) で計算する。片側振幅スペクトルは |X<sub>k</sub>|·2/(N·w̄)(w̄:窓の平均値)。</p>
<h4>標本化定理</h4><p>f<sub>s</sub>/2(ナイキスト周波数)を超える成分は、|f − m f<sub>s</sub>| に折り返して(エイリアシング)観測される。</p>
<h4>パーセバルの定理</h4><div class="eq">Σ<sub>j</sub> |x<sub>j</sub>|² = (1/N) Σ<sub>k</sub> |X<sub>k</sub>|²</div>`,
    assumptions: ['信号は周期的で、1周期で絶対可積分(ディリクレ条件を満たす)。', 'DFT は「観測区間 N/f_s の信号が無限に繰り返す」と暗に仮定する。', '標本化は等間隔・瞬時で、量子化誤差は無視する。', 'ノイズは平均0の白色ガウス雑音。'],
    conditions: { initial: '時間信号 x(t) を t = j/f_s(j = 0 … N−1)で標本化', boundary: 'DFT は周期境界条件(x_N = x_0)を仮定する。観測区間の端で信号が連続につながらないとスペクトル漏れが生じる。' },
    verification: `<ul><li>自作 FFT と直接計算の DFT(O(N²))の一致</li><li>パーセバルの定理の成立</li><li>同期サンプリング(f₀N/f_s が整数)かつエイリアシングがない場合:FFT の基本波振幅と解析的係数 √(a₁²+b₁²) の一致</li><li>矩形波で K ≥ 30 の場合:部分和の最大値とギブズ定数 1.1790A の比較</li></ul>`,
    limits: `<ul><li><b>スペクトル漏れ</b>:観測区間が周期の整数倍でないと、エネルギーが隣接ビンに漏れる。窓関数で漏れを抑えると主ローブが広がり、周波数分解能が下がる(トレードオフ)。</li>
<li><b>エイリアシング</b>:矩形波・のこぎり波は無限に高調波を含むため、どんな f<sub>s</sub> でも厳密には折り返しが生じる。実測ではアンチエイリアシングフィルタで帯域制限してから標本化する。</li>
<li><b>ピケットフェンス効果</b>:成分周波数がビンの中間にあると、ピーク振幅が過小評価される(矩形窓で最大 −36%)。</li>
<li><b>ギブズ現象</b>:不連続信号の有限項近似では避けられない。σ近似(Fejér 和)などで抑制できる。</li></ul>`,
    applications: ['回転機械の振動診断(回転次数成分・ベアリング欠陥周波数の検出)。', '音声・音楽信号処理(スペクトログラム、イコライザ、MP3 等の圧縮)。', '電力系統の高調波解析(インバータの電流ひずみ評価)。', '画像処理(JPEG の DCT、フィルタリング)。', '構造物の加速度記録から固有振動数を推定(→ 2自由度系の実験でも使用)。'],
    exercises: ['矩形波で K = 5, 15, 50, 150 と増やし、不連続点付近の行き過ぎ量が減らないことを確認せよ。', '同期サンプリング(f₀ = 4 Hz)と非同期(f₀ = 4.3 Hz)で、窓なしのスペクトルを比較し、漏れの原因を説明せよ。', 'f_s = 32 Hz で 3成分合成波の 5次(20 Hz)がどこに現れるかを計算し、グラフで確認せよ。', 'ノイズ σ = 2 のとき、N を 256 から 4096 に増やすと信号ピークとノイズフロアの比はどう変わるか。', 'のこぎり波の係数が 1/n、三角波が 1/n² で減衰する理由を、信号の滑らかさ(不連続の有無)と関連付けて説明せよ。'],
    compute(p) {
      const Np = parseInt(p.N, 10); const sig = signalDef(p); const R = N.rng(p.seed);
      const T = 1 / p.f0;
      // 部分和(2周期)
      const tt = N.linspace(0, 2 * T, 1200);
      const partial = (t) => { let s = 0; for (let n = 1; n <= p.K; n++) { const h = sig.harm(n); if (h.a || h.b) s += h.a * Math.cos(2 * Math.PI * n * p.f0 * t) + h.b * Math.sin(2 * Math.PI * n * p.f0 * t); } return s; };
      const ps = tt.map(partial);
      // 標本化と FFT
      const ts = [], xs = [];
      for (let j = 0; j < Np; j++) { const t = j / p.fs; ts.push(t); xs.push(sig.ideal(t) + p.noise * R.normal()); }
      const win = xs.map((_, j) => (p.window === 'hann' ? 0.5 - 0.5 * Math.cos(2 * Math.PI * j / Np) : 1));
      const wmean = N.mean(win);
      const re = xs.map((x, j) => x * win[j]), im = new Array(Np).fill(0);
      const t0 = Date.now(); N.fft(re, im); const tFFT = Date.now() - t0;
      const half = Np / 2; const fk = [], amp = [];
      for (let k = 0; k <= half; k++) { fk.push(k * p.fs / Np); amp.push(Math.hypot(re[k], im[k]) * (k === 0 || k === half ? 1 : 2) / (Np * wmean)); }
      const checks = [];
      if (Np <= 2048) { const d = N.dft(xs.map((x, j) => x * win[j])); let m = 0; for (let k = 0; k < Np; k++) m = Math.max(m, Math.hypot(d.re[k] - re[k], d.im[k] - im[k])); const sc = Math.max(...re.map(Math.abs), 1e-12); checks.push(U.check('FFT と直接 DFT の最大差(相対)', 0, m / sc, 1e-10, { kind: 'abs', note: '丸め誤差のみ' })); }
      const e1 = xs.reduce((s, x, j) => s + (x * win[j]) ** 2, 0), e2 = re.reduce((s, v, k) => s + v * v + im[k] * im[k], 0) / Np;
      checks.push(U.check('パーセバルの定理 Σx² と (1/N)Σ|X|²', e1, e2, 1e-10));
      const coherent = Math.abs(p.f0 * Np / p.fs - Math.round(p.f0 * Np / p.fs)) < 1e-9;
      const h1 = sig.harm(1); const a1 = Math.hypot(h1.a, h1.b); const kb = Math.round(p.f0 * Np / p.fs);
      if (coherent && p.window === 'rect' && p.noise === 0 && kb < half) checks.push(U.check('基本波振幅(FFT の該当ビン)', a1, amp[kb], 1e-2, { note: '同期サンプリング時。高調波の折り返しの影響を含む' }));
      else checks.push({ label: '基本波振幅(FFT)', analytic: a1, numeric: amp[kb] ?? NaN, error: NaN, tol: NaN, kind: 'rel', pass: null, note: '非同期サンプリング・窓関数・ノイズのいずれかがあるため判定対象外(漏れ・窓の影響を観察)' });
      if (p.signal === 'square' && p.K >= 30) { const mx = Math.max(...N.linspace(0, T / 2, 20000).map(partial)); checks.push(U.check('部分和の最大値 / A(ギブズ定数 1.17898)', 1.178979744, mx / p.A, 1e-2)); }
      // 解析的スペクトル(エイリアシング前)
      const nMax = Math.floor((p.fs / 2) / p.f0);
      const af = [], aa = []; for (let n = 1; n <= Math.max(nMax, 1); n++) { const h = sig.harm(n); const a = Math.hypot(h.a, h.b); if (a > 0) { af.push(n * p.f0); aa.push(a); } }
      const errPS = tt.map((t, i) => ps[i] - sig.ideal(t));
      return {
        metrics: [
          { label: '周波数分解能 Δf = f_s/N', value: p.fs / Np, unit: 'Hz' }, { label: 'ナイキスト周波数 f_s/2', value: p.fs / 2, unit: 'Hz' },
          { label: '観測時間 N/f_s', value: Np / p.fs, unit: 's' }, { label: '観測時間内の周期数', value: p.f0 * Np / p.fs, unit: '周期' },
          { label: '同期サンプリング', value: coherent ? 'はい' : 'いいえ(漏れが生じる)', unit: '' }, { label: '部分和の RMS 誤差(2周期)', value: N.rms(errPS), unit: '' },
          { label: 'FFT 計算時間', value: tFFT, unit: 'ms' },
        ],
        checks,
        plots: [
          { id: 'partial', title: 'フーリエ級数の部分和 S_K(K = ' + p.K + ')と元の信号', xLabel: '時間 t [s]', yLabel: 'x(t)', timeCursor: true, series: [{ name: '元の信号(' + sig.label + ')', x: tt, y: tt.map(sig.ideal), color: 0, width: 2 }, { name: '部分和 S_K', x: tt, y: ps, color: 2, dash: [6, 3] }] },
          { id: 'sampled', title: '標本化された信号(f_s = ' + p.fs + ' Hz、' + Np + ' 点)', xLabel: '時間 t [s]', yLabel: 'x', series: [{ name: '標本値', x: ts, y: xs, color: 1, type: Np > 512 ? undefined : 'points', marker: 'circle', markerSize: 2 }, { name: '窓関数 × A', x: ts, y: win.map((w) => w * p.A), color: 5, dash: [3, 3] }] },
          { id: 'spec', title: '片側振幅スペクトル(点:解析的係数)', xLabel: '周波数 f [Hz]', yLabel: '振幅', vlines: [{ x: p.fs / 2, label: 'ナイキスト' }], series: [{ name: 'FFT', x: fk, y: amp, color: 0 }, { name: '解析的係数 √(aₙ²+bₙ²)', x: af, y: aa, type: 'points', color: 2, marker: 'square', markerSize: 3.5 }] },
          { id: 'specdb', title: '振幅スペクトル(対数表示:漏れ・ノイズフロアの確認)', xLabel: '周波数 f [Hz]', yLabel: '振幅', yLog: true, series: [{ name: 'FFT', x: fk, y: amp.map((a) => Math.max(a, 1e-12)), color: 0 }, { name: '解析的係数', x: af, y: aa, type: 'points', color: 2, marker: 'square', markerSize: 3.5 }] },
        ],
        anim: {
          duration: 2 * T, rate: Math.min(1, 1 / (2 * T) * 4) || 1,
          draw(ctx, w, h, t) {
            const c = SES.draw.clear(ctx, w, h); const cx = w * 0.25, cy = h * 0.5; const amax = p.A * 1.3; const sc = (h * 0.38) / amax;
            let x = cx, y = cy; const nDraw = Math.min(p.K, 40);
            ctx.lineWidth = 1;
            for (let n = 1; n <= nDraw; n++) {
              const hn = sig.harm(n); const r = Math.hypot(hn.a, hn.b) * sc; if (!r) continue;
              const ang = 2 * Math.PI * n * p.f0 * t + Math.atan2(hn.a, hn.b);
              ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.stroke();
              const nx = x + r * Math.cos(ang), ny = y - r * Math.sin(ang); ctx.strokeStyle = c.accent; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(nx, ny); ctx.stroke(); x = nx; y = ny;
            }
            const gx = w * 0.5, gw = w * 0.46; ctx.strokeStyle = c.sub; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(gx, y); ctx.stroke(); ctx.setLineDash([]);
            ctx.strokeStyle = c.grid; ctx.beginPath(); ctx.moveTo(gx, cy); ctx.lineTo(gx + gw, cy); ctx.stroke();
            ctx.strokeStyle = c.main; ctx.lineWidth = 2; ctx.beginPath();
            const steps = 300; for (let i = 0; i <= steps; i++) { const tau = t - (i / steps) * 2 * T; if (tau < 0) break; let s = 0; for (let n = 1; n <= nDraw; n++) { const hn = sig.harm(n); s += hn.a * Math.cos(2 * Math.PI * n * p.f0 * tau) + hn.b * Math.sin(2 * Math.PI * n * p.f0 * tau); } const X = gx + gw * i / steps, Y = cy - s * sc; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
            ctx.stroke();
            SES.draw.text(ctx, '回転するベクトル(フェーザ)の和 = 部分和 S_K(' + nDraw + ' 次まで表示)', 10, 8, c);
            SES.draw.text(ctx, 't = ' + t.toFixed(4) + ' s', 10, 26, c);
          },
        },
        table: { columns: ['f [Hz]', 'amplitude'], rows: fk.map((f, i) => [f, amp[i]]) },
      };
    },
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
