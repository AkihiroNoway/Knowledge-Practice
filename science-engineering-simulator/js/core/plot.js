/*
 * plot.js  Canvas による軽量グラフ描画(外部ライブラリ不使用)
 *   - 線形/対数軸、凡例、破線・マーカー、棒(ヒストグラム)、ヒートマップ背景、時刻カーソル
 *   - 色だけに頼らない区別:解析解=実線、数値解=破線+マーカー などを系列ごとに指定
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  function niceStep(range, target) {
    const raw = range / Math.max(1, target); const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const r = raw / p; const m = r < 1.5 ? 1 : r < 3 ? 2 : r < 7 ? 5 : 10; return m * p;
  }
  function linTicks(lo, hi, target) {
    const st = niceStep(hi - lo, target); const out = [];
    for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-9; v += st) out.push(Math.abs(v) < st * 1e-9 ? 0 : v);
    return out;
  }
  function logTicks(lo, hi) {
    const out = []; const a = Math.floor(Math.log10(lo)), b = Math.ceil(Math.log10(hi));
    const step = Math.max(1, Math.ceil((b - a) / 8));
    for (let e = a; e <= b; e += step) { const v = Math.pow(10, e); if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v); }
    return out;
  }
  function tickLabel(v, log) {
    if (log) { const e = Math.round(Math.log10(v)); return e === 0 ? '1' : e === 1 ? '10' : '10^' + e; }
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e5 || a < 1e-3) return v.toExponential(1).replace('e+', 'e');
    return Number(v.toPrecision(6)).toString();
  }

  function themeColors() {
    const cs = global.getComputedStyle ? global.getComputedStyle(global.document.documentElement) : null;
    const g = (n, d) => (cs && cs.getPropertyValue(n).trim()) || d;
    return {
      bg: g('--plot-bg', '#ffffff'), grid: g('--plot-grid', '#e6e6e6'), axis: g('--plot-axis', '#404040'), text: g('--plot-text', '#404040'),
      series: [g('--s1', '#17365D'), g('--s2', '#0070C0'), g('--s3', '#D55E00'), g('--s4', '#009E73'), g('--s5', '#8E5BA8'), g('--s6', '#7F7F7F')],
      font: g('--plot-font', '"Meiryo UI", "Hiragino Sans", "Noto Sans JP", sans-serif'),
      dark: (cs && cs.getPropertyValue('--is-dark').trim() === '1'),
    };
  }

  // 知覚的に均等な配色(viridis 近似)と発散配色
  const VIRIDIS = [[68, 1, 84], [72, 40, 120], [62, 74, 137], [49, 104, 142], [38, 130, 142], [31, 158, 137], [53, 183, 121], [109, 205, 89], [180, 222, 44], [253, 231, 37]];
  const DIVERGE = [[33, 102, 172], [103, 169, 207], [209, 229, 240], [247, 247, 247], [253, 219, 199], [239, 138, 98], [178, 24, 43]];
  function cmap(t, name) {
    const L = name === 'div' ? DIVERGE : VIRIDIS; t = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
    const x = t * (L.length - 1); const i = Math.min(L.length - 2, Math.floor(x)); const f = x - i;
    return [0, 1, 2].map((k) => Math.round(L[i][k] + f * (L[i + 1][k] - L[i][k])));
  }

  function finiteRange(arrs, log) {
    let lo = Infinity, hi = -Infinity;
    for (const a of arrs) for (const v of a) { if (!Number.isFinite(v)) continue; if (log && v <= 0) continue; if (v < lo) lo = v; if (v > hi) hi = v; }
    return [lo, hi];
  }
  function padRange(lo, hi, log, pad = 0.05) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return log ? [1e-3, 1] : [0, 1];
    if (log) { if (lo === hi) { lo /= 10; hi *= 10; } const a = Math.log10(lo), b = Math.log10(hi); const p = (b - a) * pad; return [Math.pow(10, a - p), Math.pow(10, b + p)]; }
    if (lo === hi) { const d = Math.abs(lo) > 0 ? Math.abs(lo) * 0.5 : 1; return [lo - d, hi + d]; }
    const p = (hi - lo) * pad; return [lo - p, hi + p];
  }

  /**
   * グラフを描画する。
   * @param {HTMLCanvasElement} canvas
   * @param {object} spec  {title,xLabel,yLabel,xLog,yLog,series[],heatmap,vlines,hlines,xRange,yRange,equalAspect}
   * @param {object} extra {cursorX}
   */
  function render(canvas, spec, extra = {}) {
    const th = themeColors();
    const dpr = global.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 600, cssH = canvas.clientHeight || 300;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) { canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr); }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = th.bg; ctx.fillRect(0, 0, cssW, cssH);
    const series = (spec.series || []).filter((s) => s && s.x && s.y);
    const fontSm = '12px ' + th.font, fontMd = '13px ' + th.font;

    // 範囲
    let [x0, x1] = spec.xRange || padRange(...finiteRange(series.map((s) => s.x).concat(spec.heatmap ? [[spec.heatmap.xRange[0], spec.heatmap.xRange[1]]] : []), spec.xLog), spec.xLog, spec.heatmap ? 0 : 0.02);
    let [y0, y1] = spec.yRange || padRange(...finiteRange(series.map((s) => s.y).concat(spec.heatmap ? [[spec.heatmap.yRange[0], spec.heatmap.yRange[1]]] : []).concat(spec.includeZero ? [[0]] : []), spec.yLog), spec.yLog, spec.heatmap ? 0 : 0.08);
    if (spec.heatmap && !spec.xRange) { [x0, x1] = spec.heatmap.xRange; }
    if (spec.heatmap && !spec.yRange) { [y0, y1] = spec.heatmap.yRange; }

    const legendRows = series.filter((s) => s.name).length;
    const ml = 64, mr = spec.heatmap ? 64 : 14, mt = spec.title ? 26 : 10;
    const mb = 44;
    let pw = cssW - ml - mr, ph = cssH - mt - mb;
    let ox = ml, oy = mt;
    if (spec.equalAspect) {
      const sx = pw / (x1 - x0), sy = ph / (y1 - y0);
      if (sx > sy) { const cx = (x0 + x1) / 2, half = pw / sy / 2; x0 = cx - half; x1 = cx + half; }
      else { const cy = (y0 + y1) / 2, half = ph / sx / 2; y0 = cy - half; y1 = cy + half; }
    }
    const lx = (v) => spec.xLog ? Math.log10(v) : v, ly = (v) => spec.yLog ? Math.log10(v) : v;
    const X0 = lx(x0), X1 = lx(x1), Y0 = ly(y0), Y1 = ly(y1);
    const px = (v) => ox + (lx(v) - X0) / (X1 - X0) * pw;
    const py = (v) => oy + ph - (ly(v) - Y0) / (Y1 - Y0) * ph;
    canvas._xform = { ox, oy, pw, ph, X0, X1, Y0, Y1, xLog: !!spec.xLog, yLog: !!spec.yLog };

    // タイトル
    if (spec.title) { ctx.fillStyle = th.text; ctx.font = 'bold ' + fontMd; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(spec.title, ml, 6); }

    // ヒートマップ
    if (spec.heatmap) {
      const hm = spec.heatmap; const ny = hm.z.length, nx = hm.z[0].length;
      let zl = hm.zRange ? hm.zRange[0] : Infinity, zh = hm.zRange ? hm.zRange[1] : -Infinity;
      if (!hm.zRange) for (const r of hm.z) for (const v of r) if (Number.isFinite(v)) { if (v < zl) zl = v; if (v > zh) zh = v; }
      if (zh === zl) zh = zl + 1;
      const img = ctx.createImageData(nx, ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const c = cmap((hm.z[j][i] - zl) / (zh - zl), hm.cmap); const k = ((ny - 1 - j) * nx + i) * 4;
        img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
      }
      const off = global.document.createElement('canvas'); off.width = nx; off.height = ny; off.getContext('2d').putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = hm.smooth !== false;
      const ax = px(hm.xRange[0]), bx = px(hm.xRange[1]), ay = py(hm.yRange[1]), by = py(hm.yRange[0]);
      ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, pw, ph); ctx.clip();
      ctx.drawImage(off, ax, ay, bx - ax, by - ay); ctx.restore();
      // カラーバー
      const cbx = ox + pw + 12, cbw = 12;
      for (let i = 0; i < ph; i++) { const c = cmap(1 - i / ph, hm.cmap); ctx.fillStyle = 'rgb(' + c.join(',') + ')'; ctx.fillRect(cbx, oy + i, cbw, 1.5); }
      ctx.strokeStyle = th.axis; ctx.lineWidth = 1; ctx.strokeRect(cbx + 0.5, oy + 0.5, cbw, ph);
      ctx.fillStyle = th.text; ctx.font = '11px ' + th.font; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(tickLabel(zh, false), cbx + cbw + 3, oy + 4); ctx.fillText(tickLabel(zl, false), cbx + cbw + 3, oy + ph - 4);
      if (hm.zLabel) { ctx.save(); ctx.translate(cssW - 4, oy + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(hm.zLabel, 0, 0); ctx.restore(); }
    }

    // グリッドと目盛
    ctx.font = fontSm; ctx.lineWidth = 1;
    const xt = spec.xLog ? logTicks(x0, x1) : linTicks(x0, x1, Math.max(3, Math.floor(pw / 90)));
    const yt = spec.yLog ? logTicks(y0, y1) : linTicks(y0, y1, Math.max(3, Math.floor(ph / 50)));
    ctx.strokeStyle = th.grid; ctx.fillStyle = th.text;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of xt) { const x = Math.round(px(v)) + 0.5; if (!spec.heatmap) { ctx.beginPath(); ctx.moveTo(x, oy); ctx.lineTo(x, oy + ph); ctx.stroke(); } ctx.fillText(tickLabel(v, spec.xLog), x, oy + ph + 5); }
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of yt) { const y = Math.round(py(v)) + 0.5; if (!spec.heatmap) { ctx.beginPath(); ctx.moveTo(ox, y); ctx.lineTo(ox + pw, y); ctx.stroke(); } ctx.fillText(tickLabel(v, spec.yLog), ox - 6, y); }
    // ゼロ線
    if (!spec.yLog && y0 < 0 && y1 > 0 && !spec.heatmap) { ctx.strokeStyle = th.axis; ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(ox, Math.round(py(0)) + 0.5); ctx.lineTo(ox + pw, Math.round(py(0)) + 0.5); ctx.stroke(); ctx.globalAlpha = 1; }
    ctx.strokeStyle = th.axis; ctx.strokeRect(ox + 0.5, oy + 0.5, pw, ph);
    // 軸ラベル
    ctx.fillStyle = th.text; ctx.font = fontMd; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    if (spec.xLabel) ctx.fillText(spec.xLabel, ox + pw / 2, cssH - 4);
    if (spec.yLabel) { ctx.save(); ctx.translate(14, oy + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle'; ctx.fillText(spec.yLabel, 0, 0); ctx.restore(); }

    // 描画領域にクリップ
    ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, pw, ph); ctx.clip();
    // 補助線
    for (const h of spec.hlines || []) { if (spec.yLog && h.y <= 0) continue; ctx.strokeStyle = th.axis; ctx.setLineDash([2, 3]); ctx.beginPath(); const y = py(h.y); ctx.moveTo(ox, y); ctx.lineTo(ox + pw, y); ctx.stroke(); ctx.setLineDash([]); if (h.label) { ctx.fillStyle = th.text; ctx.font = '11px ' + th.font; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(h.label, ox + pw - 4, y - 2); } }
    for (const v of spec.vlines || []) { if (spec.xLog && v.x <= 0) continue; ctx.strokeStyle = th.axis; ctx.setLineDash([2, 3]); ctx.beginPath(); const x = px(v.x); ctx.moveTo(x, oy); ctx.lineTo(x, oy + ph); ctx.stroke(); ctx.setLineDash([]); if (v.label) { ctx.fillStyle = th.text; ctx.font = '11px ' + th.font; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(v.label, x + 3, oy + 3); } }

    // 系列
    series.forEach((s, si) => {
      const col = s.color !== undefined ? (typeof s.color === 'number' ? th.series[s.color % th.series.length] : s.color) : th.series[si % th.series.length];
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = s.width || 1.8;
      const n = Math.min(s.x.length, s.y.length);
      if (s.type === 'bar') {
        const w = s.barWidth; ctx.globalAlpha = s.alpha || 0.55;
        for (let i = 0; i < n; i++) { if (!Number.isFinite(s.y[i])) continue; const xa = px(s.x[i] - w / 2), xb = px(s.x[i] + w / 2), ya = py(Math.max(s.y[i], spec.yLog ? y0 : 0)), yb = py(spec.yLog ? y0 : 0); ctx.fillRect(xa, ya, Math.max(1, xb - xa - 1), yb - ya); }
        ctx.globalAlpha = 1; return;
      }
      if (s.type === 'stem') {
        for (let i = 0; i < n; i++) { if (!Number.isFinite(s.y[i]) || (spec.yLog && s.y[i] <= 0)) continue; const x = px(s.x[i]); ctx.beginPath(); ctx.moveTo(x, py(spec.yLog ? y0 : 0)); ctx.lineTo(x, py(s.y[i])); ctx.stroke(); ctx.beginPath(); ctx.arc(x, py(s.y[i]), 2.5, 0, 2 * Math.PI); ctx.fill(); }
        return;
      }
      if (s.type !== 'points') {
        ctx.setLineDash(s.dash || []); ctx.beginPath(); let pen = false;
        const stride = n > 6000 ? Math.ceil(n / 6000) : 1;
        for (let i = 0; i < n; i += (i + stride < n ? stride : Math.max(1, n - 1 - i))) {
          const xv = s.x[i], yv = s.y[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv) || (spec.xLog && xv <= 0) || (spec.yLog && yv <= 0)) { pen = false; continue; }
          let X = px(xv), Y = py(yv); Y = Math.max(-1e5, Math.min(1e5, Y));
          if (pen) ctx.lineTo(X, Y); else { ctx.moveTo(X, Y); pen = true; }
          if (i === n - 1) break;
        }
        ctx.stroke(); ctx.setLineDash([]);
      }
      if (s.marker || s.type === 'points') {
        const every = s.markerEvery || Math.max(1, Math.floor(n / 40));
        const r = s.markerSize || 3;
        for (let i = 0; i < n; i += s.type === 'points' ? 1 : every) {
          const xv = s.x[i], yv = s.y[i];
          if (!Number.isFinite(xv) || !Number.isFinite(yv) || (spec.xLog && xv <= 0) || (spec.yLog && yv <= 0)) continue;
          const X = px(xv), Y = py(yv);
          drawMarker(ctx, s.marker || 'circle', X, Y, r);
        }
      }
    });
    // 時刻カーソル
    if (spec.timeCursor && Number.isFinite(extra.cursorX)) { const x = px(extra.cursorX); ctx.strokeStyle = th.axis; ctx.lineWidth = 1; ctx.globalAlpha = 0.6; ctx.beginPath(); ctx.moveTo(x, oy); ctx.lineTo(x, oy + ph); ctx.stroke(); ctx.globalAlpha = 1; }
    if (extra.overlay) extra.overlay(ctx, px, py);
    ctx.restore();

    // 凡例(右上、白地+細罫線)
    if (legendRows) {
      ctx.font = fontSm; const named = series.filter((s) => s.name);
      const w = Math.min(pw - 10, Math.max(...named.map((s) => ctx.measureText(s.name).width)) + 46); const h = named.length * 17 + 6;
      const lxp = spec.legendPos === 'left' ? ox + 8 : ox + pw - w - 8, lyp = spec.legendPos === 'bottom' ? oy + ph - h - 8 : oy + 8;
      ctx.fillStyle = th.bg; ctx.globalAlpha = 0.92; ctx.fillRect(lxp, lyp, w, h); ctx.globalAlpha = 1;
      ctx.strokeStyle = th.grid; ctx.strokeRect(lxp + 0.5, lyp + 0.5, w, h);
      named.forEach((s, i) => {
        const si = series.indexOf(s);
        const col = s.color !== undefined ? (typeof s.color === 'number' ? th.series[s.color % th.series.length] : s.color) : th.series[si % th.series.length];
        const yy = lyp + 12 + i * 17; ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = s.width || 1.8;
        if (s.type === 'bar') { ctx.globalAlpha = 0.55; ctx.fillRect(lxp + 8, yy - 5, 24, 10); ctx.globalAlpha = 1; }
        else if (s.type !== 'points') { ctx.setLineDash(s.dash || []); ctx.beginPath(); ctx.moveTo(lxp + 8, yy); ctx.lineTo(lxp + 32, yy); ctx.stroke(); ctx.setLineDash([]); }
        if (s.marker || s.type === 'points' || s.type === 'stem') drawMarker(ctx, s.marker || 'circle', lxp + 20, yy, s.markerSize || 3);
        ctx.fillStyle = th.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(s.name, lxp + 38, yy);
      });
    }
  }

  function drawMarker(ctx, kind, X, Y, r) {
    ctx.beginPath();
    if (kind === 'square') ctx.rect(X - r, Y - r, 2 * r, 2 * r);
    else if (kind === 'cross') { ctx.moveTo(X - r, Y - r); ctx.lineTo(X + r, Y + r); ctx.moveTo(X + r, Y - r); ctx.lineTo(X - r, Y + r); ctx.stroke(); return; }
    else if (kind === 'triangle') { ctx.moveTo(X, Y - r * 1.2); ctx.lineTo(X + r, Y + r * 0.8); ctx.lineTo(X - r, Y + r * 0.8); ctx.closePath(); }
    else ctx.arc(X, Y, r, 0, 2 * Math.PI);
    if (kind === 'open') ctx.stroke(); else ctx.fill();
  }

  /** キャンバス座標 → データ座標 */
  function toData(canvas, cx, cy) {
    const f = canvas._xform; if (!f) return null;
    if (cx < f.ox || cx > f.ox + f.pw || cy < f.oy || cy > f.oy + f.ph) return null;
    let x = f.X0 + (cx - f.ox) / f.pw * (f.X1 - f.X0); let y = f.Y0 + (f.oy + f.ph - cy) / f.ph * (f.Y1 - f.Y0);
    if (f.xLog) x = Math.pow(10, x); if (f.yLog) y = Math.pow(10, y);
    return { x, y };
  }

  SES.plot = { render, toData, themeColors, cmap };
})(typeof globalThis !== 'undefined' ? globalThis : this);
