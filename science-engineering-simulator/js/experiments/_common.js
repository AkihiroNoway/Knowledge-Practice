/*
 * _common.js  複数の実験で共有する計算・描画の部品
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  /** 上向きゼロクロス(基準値 offset)の時刻を線形補間で求める */
  function upCrossings(t, x, offset = 0) {
    const out = [];
    for (let i = 1; i < x.length; i++) {
      const a = x[i - 1] - offset, b = x[i] - offset;
      if (a < 0 && b >= 0) out.push(t[i - 1] + (t[i] - t[i - 1]) * (-a) / (b - a));
    }
    return out;
  }
  function meanPeriod(cross) { if (cross.length < 2) return NaN; return (cross[cross.length - 1] - cross[0]) / (cross.length - 1); }

  /** 局所極大値(時刻と値) */
  function peaks(t, x) {
    const out = [];
    for (let i = 1; i < x.length - 1; i++) if (x[i] > x[i - 1] && x[i] >= x[i + 1]) {
      // 3点放物線補間
      const y0 = x[i - 1], y1 = x[i], y2 = x[i + 1]; const d = y0 - 2 * y1 + y2; const off = d !== 0 ? 0.5 * (y0 - y2) / d : 0;
      const h = t[i + 1] - t[i];
      out.push({ t: t[i] + off * h, x: y1 - 0.25 * (y0 - y2) * off });
    }
    return out;
  }

  /**
   * 収束性調査:複数の解法・刻み幅で解き、区間 [0, T] における最大誤差を求める。
   * exact(t) は比較対象成分の厳密解、comp は比較する状態成分の番号。
   */
  function convergenceStudy(f, y0, exact, T, dts, methods, opts = {}) {
    const comp = opts.comp || 0; const nPos = opts.nPos;
    const result = {};
    for (const m of methods) {
      const errs = [];
      for (const dt of dts) {
        let e;
        try {
          const r = SES.num.integrate(f, y0, { t0: 0, t1: T, dt, method: m, nPos });
          e = 0; for (let i = 0; i < r.t.length; i++) { const d = Math.abs(r.y[comp][i] - exact(r.t[i])); if (!(d <= e)) e = Number.isFinite(d) ? Math.max(e, d) : Infinity; }
        } catch (err) { e = NaN; }
        errs.push(e);
      }
      // 漸近域(誤差が丸め誤差に埋もれていない点)で傾きを推定
      const xs = [], ys = [];
      dts.forEach((dt, i) => { const e = errs[i]; if (Number.isFinite(e) && e > 1e-13 && e < 1) { xs.push(Math.log10(dt)); ys.push(Math.log10(e)); } });
      const order = xs.length >= 2 ? SES.num.slope(xs.slice(-4), ys.slice(-4)) : NaN;
      result[m] = { errs, order };
    }
    return result;
  }

  /** 収束性グラフの仕様 */
  function convergencePlot(dts, conv, currentDt, title) {
    const marks = { euler: 'square', symplectic: 'triangle', heun: 'circle', rk4: 'cross' };
    const series = Object.keys(conv).map((m, i) => ({ name: SES.num.ODE_METHODS[m].label.replace(/\(.*\)/, '') + '(観測次数 ' + (Number.isFinite(conv[m].order) ? conv[m].order.toFixed(2) : '—') + ')', x: dts, y: conv[m].errs, color: i + 1, marker: marks[m] || 'circle', markerEvery: 1 }));
    const e0 = conv[Object.keys(conv)[0]].errs.find((v) => Number.isFinite(v) && v > 0) || 1;
    return { id: 'conv', title: title || '収束性:刻み幅と最大誤差(両対数)', xLabel: '時間刻み Δt [s]', yLabel: '最大誤差', xLog: true, yLog: true, series,
      vlines: [{ x: currentDt, label: '現在のΔt' }], legendPos: 'bottom', _e0: e0 };
  }

  /** 1自由度振動系のアニメーション(壁-ばね-(ダンパー)-質量)。数値解を塗り、解析解を枠で表示 */
  function oscillatorAnim(t, xNum, xAna, opts = {}) {
    const amp = Math.max(1e-12, SES.num.maxAbs(xAna.concat(xNum.filter(Number.isFinite))));
    return {
      duration: t[t.length - 1],
      draw(ctx, w, h, tt) {
        const c = SES.draw.clear(ctx, w, h);
        const wallX = 40, y = h * 0.5, eqX = w * 0.52, scale = (w * 0.3) / amp;
        SES.draw.ground(ctx, wallX, y - 50, wallX, y + 50, 'left', c);
        SES.draw.ground(ctx, wallX, y + 32, w - 20, y + 32, 'down', c);
        const xn = SES.draw.sample(t, xNum, tt), xa = SES.draw.sample(t, xAna, tt);
        const xm = eqX + (Number.isFinite(xn) ? Math.max(-w, Math.min(w, xn * scale)) : 0);
        ctx.strokeStyle = c.line; ctx.lineWidth = 1.5;
        if (opts.damper) { SES.draw.spring(ctx, wallX, y - 12, xm - 30, y - 12, { coils: 8, width: 7 }); SES.draw.damper(ctx, wallX, y + 12, xm - 30, y + 12, { width: 7 }); }
        else SES.draw.spring(ctx, wallX, y, xm - 30, y, { coils: 10, width: 10 });
        SES.draw.mass(ctx, xm, y, 60, 60, 'm', c);
        // 解析解(枠)
        const xg = eqX + xa * scale; ctx.strokeStyle = c.warn; ctx.lineWidth = 2; ctx.setLineDash([5, 4]); ctx.strokeRect(xg - 30, y - 30, 60, 60); ctx.setLineDash([]);
        // 平衡位置
        ctx.strokeStyle = c.sub; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(eqX, y - 60); ctx.lineTo(eqX, y + 32); ctx.stroke();
        SES.draw.text(ctx, '平衡位置 x=0', eqX + 4, y - 62, c, { size: 11 });
        if (opts.force) { const F = opts.force(tt); const len = Math.max(-80, Math.min(80, F * opts.forceScale)); ctx.strokeStyle = c.accent; ctx.lineWidth = 2; SES.draw.arrow(ctx, xm, y - 44, xm + len, y - 44); SES.draw.text(ctx, 'F(t)', xm + len + 4, y - 52, c, { size: 11 }); }
        SES.draw.text(ctx, 't = ' + tt.toFixed(3) + ' s', 10, 8, c);
        SES.draw.text(ctx, '数値解 x = ' + SES.util.fmt(xn, 4) + ' m', 10, 26, c);
        SES.draw.text(ctx, '解析解 x = ' + SES.util.fmt(xa, 4) + ' m(破線枠)', 10, 44, c, { color: c.warn });
      },
    };
  }

  /** 時系列テーブル(CSV出力用)を作る。cols: [{name, data}] */
  function table(cols, maxRows = 5000) {
    const n = cols[0].data.length; const step = Math.max(1, Math.ceil(n / maxRows)); const rows = [];
    for (let i = 0; i < n; i += step) rows.push(cols.map((c) => c.data[i]));
    return { columns: cols.map((c) => c.name), rows };
  }

  SES.common = { upCrossings, meanPeriod, peaks, convergenceStudy, convergencePlot, oscillatorAnim, table };
})(typeof globalThis !== 'undefined' ? globalThis : this);
