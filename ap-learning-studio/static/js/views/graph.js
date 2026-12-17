// 前提マップ: 概念の前提関係を左(前提)→右(発展)の層状グラフで可視化する。
import { api, h, levelTag } from '../ui.js';
import { go, nodeOptions, sampleParam, state } from '../app.js';
import { pageHead } from './common.js';

const NS = 'http://www.w3.org/2000/svg';
const NODE_W = 168;
const NODE_H = 34;
const GAP_X = 70;
const GAP_Y = 14;

export async function render(root, parts, query) {
  const all = await api('GET', `/api/concepts?${sampleParam()}`);
  const byId = new Map(all.map((c) => [c.id, c]));
  root.appendChild(pageHead('前提マップ', '矢印は「前提 → 発展」を表します。左から右へ学ぶ順に並びます。ノードを選ぶと、その概念の前提と発展先を強調表示します。'));

  const focusSel = h('select', { 'aria-label': '中心にする概念' }, h('option', { value: '' }, '(概念を選んで中心に表示)'),
    all.slice().sort((a, b) => a.name.localeCompare(b.name, 'ja')).map((c) => h('option', { value: c.id }, c.name)));
  const sylSel = h('select', { 'aria-label': '分類で絞り込み' }, h('option', { value: '' }, 'すべての分類'),
    nodeOptions(['major', 'middle']).map((o) => h('option', { value: o.value }, o.label)));
  const depthSel = h('select', { 'aria-label': 'たどる段数' }, [1, 2, 3, 5, 99].map((d) => h('option', { value: d }, d === 99 ? 'すべての段' : `${d}段まで`)));
  focusSel.value = query.focus || '';
  sylSel.value = query.syllabus || '';
  depthSel.value = query.depth || '99';
  const info = h('div', { class: 'panel', style: 'margin-top:12px' }, h('p', { class: 'muted small' }, 'ノードをクリック(またはTabで選んでEnter)すると、ここに概要を表示します。'));
  const zoomSel = h('select', { 'aria-label': '表示倍率' }, [100, 80, 60, 40].map((z) => h('option', { value: z }, `${z}%`)));
  zoomSel.value = localStorage.getItem('apls.mapZoom') || '100';
  zoomSel.addEventListener('change', () => { localStorage.setItem('apls.mapZoom', zoomSel.value); applyZoom(); });
  function applyZoom() {
    const svg = wrap.querySelector('svg');
    if (!svg) return;
    const z = Number(zoomSel.value) / 100;
    const w = Number(svg.dataset.w); const hgt = Number(svg.dataset.h);
    svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
    svg.setAttribute('width', Math.round(w * z));
    svg.setAttribute('height', Math.round(hgt * z));
  }
  root.appendChild(h('div', { class: 'toolbar' }, h('label', {}, '中心'), focusSel, depthSel, h('label', {}, '分類'), sylSel, h('label', {}, '倍率'), zoomSel,
    h('button', { class: 'btn', onclick: () => { focusSel.value = ''; sylSel.value = ''; update(); } }, 'クリア')));
  root.appendChild(h('div', { class: 'legend' }, '理解度:', state.meta.understanding_levels.map((l) => levelTag(l.value, state.meta.understanding_levels, 'lv')),
    h('span', {}, '／ 赤い破線枠 = 中心概念の未習得の前提(理解度2未満)'), h('span', {}, '／ 太枠 = 中心概念')));
  const wrap = h('div', { class: 'graph-wrap' });
  root.appendChild(wrap);
  root.appendChild(info);

  function select() {
    const ids = new Set();
    const focus = Number(focusSel.value) || null;
    const depth = Number(depthSel.value);
    if (focus && byId.has(focus)) {
      ids.add(focus);
      walk(focus, (c) => c.prereq_ids, depth, ids);
      walk(focus, (c) => c.dependent_ids, depth, ids);
    } else if (sylSel.value) {
      const inNode = all.filter((c) => isUnder(c.syllabus_id, sylSel.value));
      inNode.forEach((c) => ids.add(c.id));
      inNode.forEach((c) => c.prereq_ids.forEach((p) => ids.add(p))); // 分類外の前提も表示
    } else {
      all.forEach((c) => ids.add(c.id));
    }
    return { ids, focus };
  }

  function walk(start, next, depth, ids) {
    let frontier = [start];
    for (let d = 0; d < depth && frontier.length; d++) {
      const nf = [];
      for (const id of frontier) {
        const c = byId.get(id);
        if (!c) continue;
        for (const n of next(c)) if (!ids.has(n) && byId.has(n)) { ids.add(n); nf.push(n); }
      }
      frontier = nf;
    }
  }

  function update() {
    const { ids, focus } = select();
    const params = new URLSearchParams();
    if (focusSel.value) params.set('focus', focusSel.value);
    if (sylSel.value) params.set('syllabus', sylSel.value);
    if (depthSel.value !== '99') params.set('depth', depthSel.value);
    history.replaceState(null, '', `#/map${params.toString() ? '?' + params : ''}`);
    while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
    if (!ids.size) {
      wrap.appendChild(h('p', { class: 'muted', style: 'padding:16px' }, '表示する概念がありません。概念を登録し、前提概念を設定してください。'));
      return;
    }
    const unmet = new Set();
    if (focus) {
      const anc = new Set();
      walk(focus, (c) => c.prereq_ids, 99, anc);
      anc.forEach((a) => { if (byId.get(a).understanding < 2) unmet.add(a); });
    }
    wrap.appendChild(drawGraph([...ids].map((i) => byId.get(i)), focus, unmet, (c) => showInfo(c), (c) => go(`concepts/${c.id}`)));
    applyZoom();
  }

  function showInfo(c) {
    while (info.firstChild) info.removeChild(info.firstChild);
    info.append(
      h('h2', { class: 'panel-title' }, c.name),
      h('p', {}, levelTag(c.understanding, state.meta.understanding_levels, 'lv'), ' ', h('span', { class: 'small muted' }, c.syllabus_label)),
      h('p', { class: 'small' }, c.summary || '要約なし'),
      h('p', { class: 'small' }, `前提: ${c.prereq_ids.map((p) => byId.get(p)?.name).filter(Boolean).join('、') || 'なし'}`),
      h('p', { class: 'small' }, `発展: ${c.dependent_ids.map((p) => byId.get(p)?.name).filter(Boolean).join('、') || 'なし'}`),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn btn-primary', onclick: () => go(`concepts/${c.id}`) }, '詳細を開く'),
        h('button', { class: 'btn', onclick: () => { focusSel.value = c.id; sylSel.value = ''; update(); } }, 'この概念を中心に表示')));
  }

  [focusSel, sylSel, depthSel].forEach((x) => x.addEventListener('change', () => {
    if (x === sylSel && sylSel.value) focusSel.value = '';
    if (x === focusSel && focusSel.value) sylSel.value = '';
    update();
  }));
  update();
  if (focusSel.value && byId.has(Number(focusSel.value))) showInfo(byId.get(Number(focusSel.value)));
}

function isUnder(nodeId, ancestor) {
  let cur = state.meta.nodes.find((n) => n.id === nodeId);
  while (cur) {
    if (cur.id === ancestor) return true;
    cur = state.meta.nodes.find((n) => n.id === cur.parent_id);
  }
  return false;
}

// 層状レイアウト: 層 = 表示対象内での最長前提経路長。層内の順序は重心法で交差を減らす。
export function layout(nodes) {
  const ids = new Set(nodes.map((n) => n.id));
  const prereqs = new Map(nodes.map((n) => [n.id, n.prereq_ids.filter((p) => ids.has(p))]));
  const layer = new Map();
  const visiting = new Set();
  function depth(id) {
    if (layer.has(id)) return layer.get(id);
    if (visiting.has(id)) return 0; // 循環はサーバー側で禁止しているが念のため
    visiting.add(id);
    const ps = prereqs.get(id) || [];
    const d = ps.length ? Math.max(...ps.map(depth)) + 1 : 0;
    visiting.delete(id);
    layer.set(id, d);
    return d;
  }
  nodes.forEach((n) => depth(n.id));
  const layers = [];
  for (const n of nodes) {
    const d = layer.get(n.id);
    (layers[d] = layers[d] || []).push(n);
  }
  layers.forEach((l) => l.sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name, 'ja')));
  const pos = new Map();
  const reindex = () => layers.forEach((l) => l.forEach((n, i) => pos.set(n.id, i)));
  reindex();
  const dependents = new Map(nodes.map((n) => [n.id, n.dependent_ids.filter((p) => ids.has(p))]));
  for (let iter = 0; iter < 6; iter++) {
    const down = iter % 2 === 0;
    const order = down ? layers.slice(1) : layers.slice(0, -1).reverse();
    for (const l of order) {
      const bary = (n) => {
        const nb = down ? prereqs.get(n.id) : dependents.get(n.id);
        if (!nb || !nb.length) return pos.get(n.id);
        return nb.reduce((s, x) => s + pos.get(x), 0) / nb.length;
      };
      const b = new Map(l.map((n) => [n.id, bary(n)]));
      l.sort((x, y) => b.get(x.id) - b.get(y.id));
      l.forEach((n, i) => pos.set(n.id, i));
    }
  }
  const coords = new Map();
  layers.forEach((l, li) => l.forEach((n, i) => coords.set(n.id, { x: 16 + li * (NODE_W + GAP_X), y: 16 + i * (NODE_H + GAP_Y) })));
  const width = 32 + layers.length * (NODE_W + GAP_X) - GAP_X;
  const height = 32 + Math.max(...layers.map((l) => l.length)) * (NODE_H + GAP_Y) - GAP_Y;
  return { coords, width, height, layers: layers.length };
}

function drawGraph(nodes, focus, unmet, onSelect, onOpen) {
  const { coords, width, height } = layout(nodes);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.dataset.w = width;
  svg.dataset.h = height;
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-label', `前提マップ(${nodes.length}概念)`);
  const mk = (tag, attrs, parent = svg) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    parent.appendChild(e);
    return e;
  };
  const defs = mk('defs', {});
  for (const [id, cls] of [['arr', 'g-arrow'], ['arr-hl', 'g-arrow-hl']]) {
    const m = mk('marker', { id, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, defs);
    mk('path', { d: 'M0,0 L10,5 L0,10 z', class: cls }, m);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges = [];
  for (const n of nodes) {
    for (const p of n.prereq_ids) {
      if (!ids.has(p)) continue;
      const a = coords.get(p);
      const b = coords.get(n.id);
      const x1 = a.x + NODE_W; const y1 = a.y + NODE_H / 2;
      const x2 = b.x; const y2 = b.y + NODE_H / 2;
      const mx = (x1 + x2) / 2;
      // 直角の折れ線で接続 (曲線は使わない)
      const path = mk('path', { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, class: 'g-edge', 'marker-end': 'url(#arr)' });
      edges.push({ from: p, to: n.id, el: path });
    }
  }
  const nodeEls = new Map();
  for (const n of nodes) {
    const { x, y } = coords.get(n.id);
    const cls = ['g-node', `lv-${n.understanding}`];
    if (n.id === focus) cls.push('focus');
    if (unmet.has(n.id)) cls.push('unmet');
    const g = mk('g', { class: cls.join(' '), transform: `translate(${x},${y})`, tabindex: 0, role: 'button',
      'aria-label': `${n.name} 理解度${n.understanding}` });
    mk('rect', { width: NODE_W, height: NODE_H }, g);
    const label = n.name.length > 12 ? n.name.slice(0, 11) + '…' : n.name;
    const t = mk('text', { x: 8, y: 14 }, g);
    t.textContent = label;
    const t2 = mk('text', { x: 8, y: 28, 'font-size': 10 }, g);
    t2.textContent = `理解度${n.understanding}${n.syllabus_id ? ' ・ ' + n.syllabus_id.replace('C', '') : ''}`;
    const title = mk('title', {}, g);
    title.textContent = `${n.name}(${n.syllabus_label})`;
    nodeEls.set(n.id, g);
    const choose = () => {
      highlight(n.id);
      onSelect(n);
    };
    g.addEventListener('click', choose);
    g.addEventListener('dblclick', () => onOpen(n));
    g.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); if (g.classList.contains('selected')) onOpen(n); else { choose(); g.classList.add('selected'); } }
    });
  }

  function highlight(id) {
    const related = new Set([id]);
    const up = (x) => nodes.find((n) => n.id === x)?.prereq_ids.forEach((p) => { if (ids.has(p) && !related.has(p)) { related.add(p); up(p); } });
    const down = (x) => nodes.find((n) => n.id === x)?.dependent_ids.forEach((p) => { if (ids.has(p) && !related.has(p)) { related.add(p); down(p); } });
    up(id); down(id);
    nodeEls.forEach((g, nid) => { g.classList.toggle('dim', !related.has(nid)); g.classList.remove('selected'); });
    edges.forEach((e) => {
      const on = related.has(e.from) && related.has(e.to);
      e.el.classList.toggle('hl', on);
      e.el.classList.toggle('dim', !on);
      e.el.setAttribute('marker-end', on ? 'url(#arr-hl)' : 'url(#arr)');
    });
  }
  if (focus && nodeEls.has(focus)) setTimeout(() => highlight(focus), 0);
  return svg;
}
