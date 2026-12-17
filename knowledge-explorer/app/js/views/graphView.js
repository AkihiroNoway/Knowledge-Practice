// グラフ表示:SVG による知識グラフ。パン(ドラッグ)・ズーム(ホイール/ボタン)・ノード移動・近傍フォーカス
import { s, h, clear } from '../ui.js';
import { RELATION_TYPES, relationTrust, TRUST_LABELS } from '../model.js';
import { neighborhood } from '../graph.js';
import { forceLayout } from '../layout.js';

// 表示領域(viewBox)は描画先の実寸に合わせ、文字が縮小されないようにする。
// 配置計算は概念数に応じた広さの座標系で行い、パン・ズームで閲覧する。
let W = 1200;
let H = 760;
function layoutSize(n) {
  const lw = Math.max(900, Math.round(Math.sqrt(Math.max(1, n)) * 140));
  return { lw, lh: Math.round(lw * 0.66) };
}

export function createGraphView(app, root) {
  const state = {
    positions: new Map(),
    layoutKey: '',
    view: { x: 0, y: 0, k: 1 },
    needsFit: true,
  };

  function visibleGraph() {
    const relOk = app.relationFilter();
    let concepts = app.visibleConcepts({ ignoreQuery: true });
    const focus = app.ui.focusDepth || 0;
    if (focus > 0 && app.ui.selectedId && app.byId(app.ui.selectedId)) {
      const near = neighborhood(app.data, app.ui.selectedId, focus, relOk);
      concepts = concepts.filter((c) => near.has(c.id));
    }
    const ids = new Set(concepts.map((c) => c.id));
    const edges = app.data.relations.filter((r) => relOk(r) && ids.has(r.from) && ids.has(r.to));
    return { concepts, edges };
  }

  function ensureLayout(concepts, edges, force = false) {
    const key = concepts.map((c) => c.id).sort().join(',') + '|' + edges.map((e) => e.id).sort().join(',');
    if (!force && key === state.layoutKey) return;
    const prev = force ? null : state.positions;
    const allKnown = !force && concepts.every((c) => prev && prev.has(c.id));
    if (!allKnown) {
      const { lw, lh } = layoutSize(concepts.length);
      state.positions = new Map([...forceLayout(
        concepts.map((c) => ({ id: c.id, group: c.domain, ...nodeSize(c) })),
        edges.map((e) => ({ from: e.from, to: e.to })),
        { width: lw, height: lh, iterations: concepts.length > 150 ? 150 : 300, previous: prev },
      )]);
      state.needsFit = true;
    }
    state.layoutKey = key;
  }

  function nodeSize(c) {
    const len = [...c.name].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 13 : 7.5), 0);
    return { w: Math.max(56, Math.min(220, len + 20)), h: 28 };
  }

  function render() {
    const rect = root.getBoundingClientRect();
    clear(root);
    if (rect.width > 100) { W = Math.round(rect.width); H = Math.max(300, Math.round(rect.height - 40)); }
    const { concepts, edges } = visibleGraph();
    ensureLayout(concepts, edges);
    const q = app.ui.query.trim();
    const matches = q ? new Set(app.visibleConcepts().map((c) => c.id)) : null;
    const sel = app.ui.selectedId;
    const pathSet = app.highlightPath ? new Set(app.highlightPath) : null;
    const selNbr = new Set();
    for (const e of edges) { if (e.from === sel) selNbr.add(e.to); if (e.to === sel) selNbr.add(e.from); }

    // ツールバー
    const depthSel = h('select', { 'aria-label': '近傍表示の深さ', on: { change: (e) => { app.setUi({ focusDepth: Number(e.target.value) }); app.render(); } } },
      [[0, '全体'], [1, '選択の1段近傍'], [2, '選択の2段近傍'], [3, '選択の3段近傍']].map(([v, t]) => h('option', { value: String(v), selected: (app.ui.focusDepth || 0) === v, text: t })));
    const toolbar = h('div', { class: 'toolbar' },
      h('label', {}, '表示範囲: ', depthSel),
      h('button', { type: 'button', class: 'btn small', text: '全体表示', title: '全体表示(F)', on: { click: () => fit() } }),
      h('button', { type: 'button', class: 'btn small', text: '拡大', 'aria-label': '拡大', on: { click: () => zoom(1.25) } }),
      h('button', { type: 'button', class: 'btn small', text: '縮小', 'aria-label': '縮小', on: { click: () => zoom(0.8) } }),
      h('button', { type: 'button', class: 'btn small', text: '再配置', title: '配置を計算し直す', on: { click: () => { ensureLayout(concepts, edges, true); state.needsFit = true; render(); } } }),
      app.highlightPath ? h('button', { type: 'button', class: 'btn small', text: '学習順序の強調を解除', on: { click: () => { app.highlightPath = null; render(); } } }) : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted small-text', text: `${concepts.length} 概念 / ${edges.length} 関係` }),
    );

    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `知識グラフ。${concepts.length} 個の概念と ${edges.length} 本の関係。キーボードでは一覧表示の利用を推奨します。` });
    const defs = s('defs');
    for (const key of Object.keys(RELATION_TYPES)) {
      defs.append(s('marker', { id: `arrow-${key}`, viewBox: '0 0 10 10', refX: '10', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' },
        s('path', { d: 'M0,0 L10,5 L0,10 z', fill: `var(--r-${key})` })));
    }
    svg.append(defs);
    const vp = s('g', { class: 'viewport' });
    svg.append(vp);
    const gEdges = s('g');
    const gLabels = s('g');
    const gNodes = s('g');
    vp.append(gEdges, gLabels, gNodes);

    const sizes = new Map(concepts.map((c) => [c.id, nodeSize(c)]));
    const showAllLabels = concepts.length <= 25;
    for (const e of edges) {
      const a = state.positions.get(e.from);
      const b = state.positions.get(e.to);
      if (!a || !b) continue;
      const def = RELATION_TYPES[e.type];
      const [x1, y1] = clip(a, b, sizes.get(e.from));
      const [x2, y2] = clip(b, a, sizes.get(e.to));
      const trust = relationTrust(e);
      const isHl = sel && (e.from === sel || e.to === sel);
      const inPath = pathSet && pathSet.has(e.from) && pathSet.has(e.to) && (e.type === 'prerequisite' || e.type === 'component' || e.type === 'hypernym');
      const dim = (pathSet && !inPath) || (matches && !(matches.has(e.from) && matches.has(e.to)));
      const line = s('line', {
        x1, y1, x2, y2,
        class: `g-edge ${trust}${isHl || inPath ? ' hl' : ''}${dim ? ' dim' : ''}`,
        stroke: `var(--r-${e.type})`,
        'marker-end': def.symmetric ? null : `url(#arrow-${e.type})`,
      }, s('title', { text: `${def.sentence.replace('{from}', app.byId(e.from).name).replace('{to}', app.byId(e.to).name)}(${TRUST_LABELS[trust]}${e.confidence !== null ? `・確信度 ${e.confidence}` : ''})` }));
      gEdges.append(line);
      if (showAllLabels || isHl) {
        gLabels.append(s('text', { class: 'g-edge-label', x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 3, text: def.label + (trust === 'ai-unverified' ? '(AI未検証)' : '') }));
      }
    }
    for (const c of concepts) {
      const p = state.positions.get(c.id);
      if (!p) continue;
      const { w, h: hh } = sizes.get(c.id);
      const dim = (matches && !matches.has(c.id)) || (pathSet && !pathSet.has(c.id)) || (sel && app.ui.dimOthers && c.id !== sel && !selNbr.has(c.id));
      const g = s('g', {
        class: `g-node${c.id === sel ? ' selected' : ''}${dim ? ' dim' : ''}${matches && matches.has(c.id) ? ' match' : ''}${pathSet && pathSet.has(c.id) ? ' path' : ''}`,
        transform: `translate(${p.x},${p.y})`,
        tabindex: '0',
        role: 'button',
        'aria-label': `${c.name}(${app.domainLabel(c.domain)}、理解度 ${c.understanding})`,
        dataset: { id: c.id },
      },
      s('rect', { x: -w / 2, y: -hh / 2, width: w, height: hh, stroke: `var(--d-${['cs', 'network', 'database', 'math'].includes(c.domain) ? c.domain : 'other'})` }),
      s('text', { x: 0, y: 0, text: c.name }),
      c.understanding >= 3 ? s('text', { class: 'understood', x: w / 2 - 6, y: -hh / 2 + 7, text: '✓' }) : null,
      s('title', { text: `${c.name}\n${c.definition.slice(0, 120)}` }));
      g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); app.select(c.id); } });
      attachNodeDrag(g, c.id);
      gNodes.append(g);
    }

    const wrap = h('div', { class: 'graph-wrap' }, svg,
      h('div', { class: 'graph-hint', text: 'ドラッグ: 移動 / ホイール: 拡大縮小 / ノードをクリック: 選択 / ダブルクリック: 近傍表示' }));
    if (!concepts.length) wrap.append(h('div', { class: 'graph-empty', text: '表示できる概念がありません。絞り込み条件を確認してください。' }));
    root.append(toolbar, wrap);
    state.svg = svg;
    state.vp = vp;
    if (state.needsFit) { fit({ minK: 0.7 }); state.needsFit = false; }
    applyView(vp);
    attachPanZoom(svg, vp);
  }

  function clip(a, b, size) {
    // ノード矩形の境界で線を止め、矢印が見えるようにする
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (!dx && !dy) return [a.x, a.y];
    const hw = size.w / 2 + 2;
    const hh = size.h / 2 + 2;
    const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    return [a.x + dx * Math.min(t, 1), a.y + dy * Math.min(t, 1)];
  }

  function applyView(vp = state.vp) {
    if (vp) vp.setAttribute('transform', `translate(${state.view.x},${state.view.y}) scale(${state.view.k})`);
  }

  function zoom(f, cx = W / 2, cy = H / 2) {
    const k = Math.max(0.2, Math.min(5, state.view.k * f));
    const r = k / state.view.k;
    state.view.x = cx - (cx - state.view.x) * r;
    state.view.y = cy - (cy - state.view.y) * r;
    state.view.k = k;
    applyView();
  }

  // 全体が収まる倍率に合わせる。minK 指定時は文字が読める倍率を下限とし、選択中の概念(なければ中心)を中央に置く
  function fit({ minK = 0 } = {}) {
    const pts = [...state.positions.values()];
    if (!pts.length) { state.view = { x: 0, y: 0, k: 1 }; applyView(); return; }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs) - 120;
    const maxX = Math.max(...xs) + 120;
    const minY = Math.min(...ys) - 40;
    const maxY = Math.max(...ys) + 40;
    let k = Math.min(W / (maxX - minX), H / (maxY - minY), 1.4);
    let cx = (minX + maxX) / 2;
    let cy = (minY + maxY) / 2;
    if (k < minK) {
      k = minK;
      const sel = app.ui.selectedId && state.positions.get(app.ui.selectedId);
      if (sel) { cx = sel.x; cy = sel.y; }
    }
    state.view = { k, x: W / 2 - cx * k, y: H / 2 - cy * k };
    applyView();
  }

  function svgPoint(svg, ev) {
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const m = svg.getScreenCTM();
    return m ? pt.matrixTransform(m.inverse()) : { x: 0, y: 0 };
  }

  function attachPanZoom(svg) {
    let pan = null;
    svg.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.g-node')) return;
      const p = svgPoint(svg, ev);
      pan = { x: p.x, y: p.y, vx: state.view.x, vy: state.view.y, moved: false };
      svg.setPointerCapture(ev.pointerId);
      svg.classList.add('panning');
    });
    svg.addEventListener('pointermove', (ev) => {
      if (!pan) return;
      const p = svgPoint(svg, ev);
      state.view.x = pan.vx + (p.x - pan.x);
      state.view.y = pan.vy + (p.y - pan.y);
      pan.moved = true;
      applyView();
    });
    const end = () => { pan = null; svg.classList.remove('panning'); };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      const p = svgPoint(svg, ev);
      zoom(ev.deltaY < 0 ? 1.15 : 1 / 1.15, p.x, p.y);
    }, { passive: false });
  }

  function attachNodeDrag(g, id) {
    let drag = null;
    g.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      const svg = state.svg;
      const p = svgPoint(svg, ev);
      const pos = state.positions.get(id);
      drag = { sx: p.x, sy: p.y, ox: pos.x, oy: pos.y, moved: false };
      g.setPointerCapture(ev.pointerId);
    });
    g.addEventListener('pointermove', (ev) => {
      if (!drag) return;
      const p = svgPoint(state.svg, ev);
      const dx = (p.x - drag.sx) / state.view.k;
      const dy = (p.y - drag.sy) / state.view.k;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        state.positions.set(id, { x: drag.ox + dx, y: drag.oy + dy });
        g.setAttribute('transform', `translate(${drag.ox + dx},${drag.oy + dy})`);
      }
    });
    g.addEventListener('pointerup', () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (moved) render();
      else app.select(id);
    });
    g.addEventListener('dblclick', () => {
      app.setUi({ focusDepth: app.ui.focusDepth || 1 });
      app.select(id);
    });
  }

  return { render, fit: () => fit(), zoom };
}
