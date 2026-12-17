// ビュー間で共有する表示部品。
import { h, pct } from '../ui.js';

export function pageHead(title, lead, ...actions) {
  return h('div', { class: 'page-head' },
    h('div', {}, h('h1', {}, title), lead ? h('p', { class: 'lead detail-only' }, lead) : null),
    h('div', { class: 'toolbar', style: 'margin:0' }, ...actions));
}

export function metric(label, value, note, primary = false) {
  return h('div', { class: `metric${primary ? ' primary' : ''}` },
    h('div', { class: 'metric-label' }, label),
    h('div', { class: 'metric-value' }, value),
    note ? h('div', { class: 'metric-note' }, note) : null);
}

export function rate(v) {
  return pct(v);
}

// 横棒グラフ (値ラベル付き)。rows: [{label, value, note}]
export function hbars(rows, { max, format = (v) => String(v) } = {}) {
  const m = max ?? Math.max(1, ...rows.map((r) => r.value || 0));
  return h('div', { class: 'hbars' }, rows.map((r) => h('div', { class: 'hbar' },
    h('span', { title: r.note || '' }, r.label),
    h('span', { class: 'track' }, h('span', { class: 'bar', style: `display:block;width:${((r.value || 0) / m * 100).toFixed(1)}%` })),
    h('span', { class: 'n' }, format(r.value)))));
}

// 段階分布の積み上げ帯 (凡例に件数を併記し、色だけに依存しない)
export function stageStack(counts, enumList, prefix = 'st') {
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const bar = h('div', { class: 'stack-bar', role: 'img', 'aria-label': enumList.map((e, i) => `${e.label} ${counts[i]}`).join('、') },
    counts.map((c, i) => h('span', { class: `${prefix}-${i}`, title: `${enumList[i].label}: ${c}`, style: `width:${(c / total * 100).toFixed(2)}%` })));
  const legend = h('div', { class: 'legend' }, enumList.map((e, i) => h('span', {}, h('span', { class: `tag ${prefix}-${i}` }, `${e.value} ${e.label}`), ` ${counts[i]}`)));
  return h('div', {}, bar, legend);
}

// 縦棒グラフ (SVG)。series: [{key, label, cls}]
export function columnChart(rows, series, { height = 180, labelKey = 'period', formatLabel = (s) => s } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const w = Math.max(360, rows.length * (series.length * 12 + 18) + 50);
  const pad = { l: 36, r: 8, t: 12, b: 34 };
  const max = Math.max(1, ...rows.flatMap((r) => series.map((s) => r[s.key] || 0)));
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'chart');
  svg.setAttribute('width', w);
  svg.setAttribute('height', height);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', series.map((s) => s.label).join('・') + 'の推移');
  const el = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    svg.appendChild(e);
    return e;
  };
  const ih = height - pad.t - pad.b;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + ih - (ih * i) / 4;
    el('line', { class: 'grid', x1: pad.l, x2: w - pad.r, y1: y, y2: y });
    el('text', { x: pad.l - 4, y: y + 3, 'text-anchor': 'end' }, String(Math.round((max * i) / 4)));
  }
  const gw = (w - pad.l - pad.r) / Math.max(1, rows.length);
  const bw = Math.min(14, (gw - 6) / series.length);
  rows.forEach((r, i) => {
    const x0 = pad.l + i * gw + (gw - bw * series.length) / 2;
    series.forEach((s, j) => {
      const v = r[s.key] || 0;
      const bh = (v / max) * ih;
      const rect = el('rect', { class: s.cls, x: x0 + j * bw, y: pad.t + ih - bh, width: bw - 1, height: Math.max(0, bh) });
      const t = document.createElementNS(NS, 'title');
      t.textContent = `${formatLabel(r[labelKey])} ${s.label}: ${v}`;
      rect.appendChild(t);
      if (v) el('text', { class: 'val', x: x0 + j * bw + bw / 2, y: pad.t + ih - bh - 2, 'text-anchor': 'middle' }, String(v));
    });
    if (rows.length <= 16 || i % Math.ceil(rows.length / 16) === 0) {
      el('text', { x: pad.l + i * gw + gw / 2, y: height - pad.b + 14, 'text-anchor': 'middle' }, formatLabel(r[labelKey]));
    }
  });
  el('line', { class: 'axis', x1: pad.l, x2: w - pad.r, y1: pad.t + ih, y2: pad.t + ih });
  const legend = h('div', { class: 'legend' }, series.map((s) => h('span', {},
    h('svg', { width: 12, height: 12, class: 'chart' }), ` ${s.label}`)));
  // 凡例の色見本 (SVG を h で作ると名前空間が異なるため作り直す)
  legend.querySelectorAll('svg').forEach((sv, i) => {
    const ns = document.createElementNS(NS, 'svg');
    ns.setAttribute('width', 12); ns.setAttribute('height', 12); ns.setAttribute('class', 'chart');
    const rc = document.createElementNS(NS, 'rect');
    rc.setAttribute('width', 12); rc.setAttribute('height', 12); rc.setAttribute('class', series[i].cls);
    ns.appendChild(rc);
    sv.replaceWith(ns);
  });
  return h('div', {}, legend, h('div', { class: 'graph-wrap', style: 'max-height:none' }, svg));
}
