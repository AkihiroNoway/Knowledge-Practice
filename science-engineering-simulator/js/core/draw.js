/*
 * draw.js  アニメーション用の機械要素描画(ばね・ダンパー・質量・地面・矢印)
 * いずれも直線と矩形を基本とする簡潔な図記号で描く。
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  function colors() {
    const t = SES.plot.themeColors();
    return { bg: t.bg, line: t.axis, text: t.text, grid: t.grid, main: t.series[0], accent: t.series[1], warn: t.series[2], ok: t.series[3], sub: t.series[5], font: t.font, dark: t.dark };
  }
  function clear(ctx, w, h) { const c = colors(); ctx.fillStyle = c.bg; ctx.fillRect(0, 0, w, h); return c; }

  /** (x1,y1)→(x2,y2) のばね(ジグザグ) */
  function spring(ctx, x1, y1, x2, y2, opt = {}) {
    const coils = opt.coils || 8, width = opt.width || 10, lead = opt.lead || 0.12;
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy); if (L < 1e-6) return;
    const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    ctx.beginPath(); ctx.moveTo(x1, y1);
    const a = L * lead, b = L * (1 - lead); ctx.lineTo(x1 + ux * a, y1 + uy * a);
    const segs = coils * 2;
    for (let i = 1; i < segs; i++) { const s = a + (b - a) * i / segs; const side = i % 2 ? 1 : -1; ctx.lineTo(x1 + ux * s + nx * width * side, y1 + uy * s + ny * width * side); }
    ctx.lineTo(x1 + ux * b, y1 + uy * b); ctx.lineTo(x2, y2); ctx.stroke();
  }
  /** ダンパー(シリンダとピストン) */
  function damper(ctx, x1, y1, x2, y2, opt = {}) {
    const w = opt.width || 9; const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy); if (L < 1e-6) return;
    const ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
    const cylStart = L * 0.25, cylEnd = L * 0.7, pist = L * 0.55;
    const P = (s, o) => [x1 + ux * s + nx * o, y1 + uy * s + ny * o];
    ctx.beginPath();
    ctx.moveTo(x1, y1); ctx.lineTo(...P(cylStart, 0));
    ctx.moveTo(...P(cylStart, -w)); ctx.lineTo(...P(cylStart, w));
    ctx.moveTo(...P(cylStart, -w)); ctx.lineTo(...P(cylEnd, -w));
    ctx.moveTo(...P(cylStart, w)); ctx.lineTo(...P(cylEnd, w));
    ctx.moveTo(...P(pist, -w * 0.75)); ctx.lineTo(...P(pist, w * 0.75));
    ctx.moveTo(...P(pist, 0)); ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  function mass(ctx, cx, cy, w, h, label, c) {
    ctx.fillStyle = c.main; ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
    ctx.strokeStyle = c.line; ctx.strokeRect(cx - w / 2 + 0.5, cy - h / 2 + 0.5, w, h);
    if (label) { ctx.fillStyle = '#ffffff'; ctx.font = '13px ' + c.font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, cx, cy); }
  }
  /** 地面・壁のハッチング。dir: 'down'|'left'|'right'|'up' */
  function ground(ctx, x1, y1, x2, y2, dir, c) {
    ctx.strokeStyle = c.line; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.lineWidth = 1; const L = Math.hypot(x2 - x1, y2 - y1), n = Math.floor(L / 10);
    const ox = dir === 'left' ? -8 : dir === 'right' ? 8 : -6, oy = dir === 'down' ? 8 : dir === 'up' ? -8 : 6;
    ctx.beginPath();
    for (let i = 0; i <= n; i++) { const x = x1 + (x2 - x1) * i / n, y = y1 + (y2 - y1) * i / n; ctx.moveTo(x, y); ctx.lineTo(x + ox, y + oy); }
    ctx.stroke();
  }
  function arrow(ctx, x1, y1, x2, y2, head = 7) {
    const a = Math.atan2(y2 - y1, x2 - x1); const L = Math.hypot(x2 - x1, y2 - y1); if (L < 1) return;
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - head * Math.cos(a - 0.4), y2 - head * Math.sin(a - 0.4));
    ctx.moveTo(x2, y2); ctx.lineTo(x2 - head * Math.cos(a + 0.4), y2 - head * Math.sin(a + 0.4));
    ctx.stroke();
  }
  function text(ctx, s, x, y, c, opt = {}) {
    ctx.fillStyle = opt.color || c.text; ctx.font = (opt.size || 12) + 'px ' + c.font; ctx.textAlign = opt.align || 'left'; ctx.textBaseline = opt.baseline || 'top'; ctx.fillText(s, x, y);
  }
  /** 時系列 t[], v[] から時刻 tt の値を線形補間 */
  function sample(t, v, tt) { return SES.num.interp(tt, t, v); }

  SES.draw = { colors, clear, spring, damper, mass, ground, arrow, text, sample };
})(typeof globalThis !== 'undefined' ? globalThis : this);
