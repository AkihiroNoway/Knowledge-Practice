// 階層ツリー表示:軸(上位・下位/構成要素/前提知識/分野)を切り替え、←→↑↓で操作
import { h, clear } from '../ui.js';
import { buildTree, TREE_AXES } from '../graph.js';

export function renderTree(app, root) {
  clear(root);
  const axis = app.ui.treeAxis || 'hypernym';
  const expanded = app.treeExpanded;
  const visibleIds = new Set(app.visibleConcepts().map((c) => c.id));
  const tree = buildTree(app.data, {
    axis,
    includeUnverified: app.ui.trust.includes('ai-unverified') || app.ui.trust.includes('human-unverified'),
    conceptFilter: (c) => visibleIds.has(c.id),
  });

  const axisSel = h('select', { 'aria-label': 'ツリーの軸', on: { change: (e) => { app.setUi({ treeAxis: e.target.value }); app.render(); } } },
    Object.entries(TREE_AXES).map(([k, d]) => h('option', { value: k, selected: k === axis, text: d.label })));
  const allIds = [];
  const collect = (nodes) => nodes.forEach((n) => { if (n.children.length) { allIds.push(n.id); collect(n.children); } });
  collect(tree.roots);
  const toolbar = h('div', { class: 'toolbar' },
    h('label', {}, '軸: ', axisSel),
    h('button', { type: 'button', class: 'btn small', text: 'すべて展開', on: { click: () => { allIds.forEach((id) => expanded.add(id)); app.render(); } } }),
    h('button', { type: 'button', class: 'btn small', text: 'すべて折りたたむ', on: { click: () => { expanded.clear(); app.render(); } } }),
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted small-text', text: '↑↓: 移動、→←: 展開/折りたたみ、Enter: 選択。「再掲」は複数の親を持つ概念' }),
  );

  const rows = [];
  const renderNodes = (nodes, depth, pathKey) => h('ul', { role: depth === 0 ? 'tree' : 'group', class: depth === 0 ? 'tree' : '', 'aria-label': depth === 0 ? `${TREE_AXES[axis].label}のツリー` : null },
    nodes.map((n) => {
      const key = `${pathKey}/${n.id}`;
      const hasChildren = n.children.length > 0;
      const isOpen = hasChildren && (expanded.has(n.id) || expanded.has(key));
      const c = n.group ? null : app.byId(n.id);
      const label = n.group ? n.label : c ? c.name : n.id;
      const row = h('div', {
        class: `tree-row${!n.group && n.id === app.ui.selectedId ? ' selected' : ''}`,
        role: 'treeitem',
        tabindex: '-1',
        'aria-expanded': hasChildren ? String(isOpen) : null,
        'aria-level': String(depth + 1),
        dataset: { id: n.id, group: n.group ? '1' : '' },
        on: {
          click: (e) => {
            if (e.target.classList.contains('tree-toggle') && hasChildren) toggle();
            else if (!n.group) app.select(n.id);
            else toggle();
          },
          keydown: (e) => onKey(e, row, hasChildren, isOpen, toggle, n),
        },
      },
      h('span', { class: 'tree-toggle', 'aria-hidden': 'true', text: hasChildren ? (isOpen ? '−' : '+') : '·' }),
      h('span', { text: label }),
      n.group ? h('span', { class: 'tree-note', text: `(${n.children.length})` }) : null,
      n.duplicate ? h('span', { class: 'tree-note', text: n.hasChildren ? '(再掲・子は上部に表示)' : '(再掲)' }) : null,
      n.cycle ? h('span', { class: 'tree-note', text: '(循環)' }) : null,
      c && c.origin === 'sample' ? null : c ? h('span', { class: 'badge user', text: '実データ' }) : null);
      rows.push(row);
      function toggle() {
        if (expanded.has(n.id)) expanded.delete(n.id); else expanded.add(n.id);
        app.treeFocusId = n.id;
        app.render();
      }
      return h('li', { class: n.group ? 'tree-group' : '' }, row, isOpen ? renderNodes(n.children, depth + 1, key) : null);
    }));

  const wrap = h('div', { class: 'tree-wrap' });
  if (!tree.roots.length && !tree.isolated.length) {
    wrap.append(h('p', { class: 'muted', text: '表示できる概念がありません。' }));
  } else {
    if (tree.roots.length) wrap.append(renderNodes(tree.roots, 0, ''));
    else wrap.append(h('p', { class: 'muted', text: `この軸(${TREE_AXES[axis].label})の関係はまだ登録されていません。` }));
    if (tree.isolated.length) {
      wrap.append(h('div', { class: 'tree-section' },
        h('h3', { text: `この軸の関係を持たない概念(${tree.isolated.length})` }),
        h('ul', { class: 'tree' }, tree.isolated.map((id) => {
          const row = h('div', { class: `tree-row${id === app.ui.selectedId ? ' selected' : ''}`, role: 'treeitem', tabindex: '-1', dataset: { id }, on: { click: () => app.select(id), keydown: (e) => onKey(e, row, false, false, null, { id }) } },
            h('span', { class: 'tree-toggle', 'aria-hidden': 'true', text: '·' }), h('span', { text: app.byId(id).name }));
          rows.push(row);
          return h('li', {}, row);
        }))));
    }
  }
  root.append(toolbar, wrap);

  // ロービングフォーカス:選択中または直前に操作した行に tabindex=0
  const focusTarget = rows.find((r) => r.dataset.id === app.treeFocusId) || rows.find((r) => r.dataset.id === app.ui.selectedId) || rows[0];
  if (focusTarget) {
    focusTarget.tabIndex = 0;
    if (app.treeFocusId && document.activeElement === document.body) focusTarget.focus();
    focusTarget.scrollIntoView({ block: 'nearest' });
  }

  function onKey(e, row, hasChildren, isOpen, toggle, n) {
    const i = rows.indexOf(row);
    const move = (j) => { const r = rows[Math.max(0, Math.min(rows.length - 1, j))]; if (r) { rows.forEach((x) => (x.tabIndex = -1)); r.tabIndex = 0; r.focus(); } };
    if (e.key === 'ArrowDown') { e.preventDefault(); move(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(i - 1); }
    else if (e.key === 'ArrowRight' && hasChildren && !isOpen) { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowLeft' && hasChildren && isOpen) { e.preventDefault(); toggle(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); app.treeFocusId = n.id; if (!n.group) app.select(n.id); else if (toggle) toggle(); }
  }
}
