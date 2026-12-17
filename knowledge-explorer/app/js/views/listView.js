// 一覧表示:検索・絞り込み結果の表、列見出しで並べ替え、j/k で移動
import { h, clear, formatDate } from '../ui.js';
import { UNDERSTANDING_LEVELS } from '../model.js';
import { degreeMap } from '../graph.js';

const COLUMNS = [
  { key: 'name', label: '名称' },
  { key: 'domain', label: '分野' },
  { key: 'tags', label: 'タグ', sortable: false },
  { key: 'understanding', label: '理解度', num: true },
  { key: 'degree', label: '関係数', num: true },
  { key: 'quiz', label: '問題数', num: true },
  { key: 'origin', label: '区分' },
  { key: 'updatedAt', label: '更新日' },
];

const collator = new Intl.Collator('ja');

export function sortConcepts(concepts, { key = 'name', dir = 'asc' } = {}, ctx = {}) {
  const deg = ctx.degree || new Map();
  const domainLabel = ctx.domainLabel || ((d) => d);
  const val = (c) => {
    switch (key) {
      case 'degree': return deg.get(c.id) || 0;
      case 'quiz': return c.quiz.length;
      case 'understanding': return c.understanding;
      case 'domain': return domainLabel(c.domain);
      default: return c[key] ?? '';
    }
  };
  const sign = dir === 'desc' ? -1 : 1;
  return concepts.slice().sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    const r = typeof va === 'number' && typeof vb === 'number' ? va - vb : collator.compare(String(va), String(vb));
    return sign * r || collator.compare(a.name, b.name);
  });
}

export function renderList(app, root) {
  clear(root);
  const sort = app.ui.listSort || { key: 'name', dir: 'asc' };
  const degree = degreeMap(app.data);
  const rows = sortConcepts(app.visibleConcepts(), sort, { degree, domainLabel: (d) => app.domainLabel(d) });
  app.listOrder = rows.map((c) => c.id);

  const toolbar = h('div', { class: 'toolbar' },
    h('span', { text: `${rows.length} 件 / 全 ${app.data.concepts.length} 件` }),
    h('span', { class: 'spacer' }),
    h('span', { class: 'muted small-text', text: 'j/k または ↑/↓: 移動、Enter: 詳細、E: 編集' }),
  );
  const thead = h('thead', {}, h('tr', {}, COLUMNS.map((col) => {
    const active = sort.key === col.key;
    const ariaSort = active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
    const label = `${col.label}${active ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}`;
    return h('th', { class: col.num ? 'num' : '', 'aria-sort': col.sortable === false ? null : ariaSort, scope: 'col' },
      col.sortable === false ? col.label : h('button', {
        type: 'button', text: label,
        on: { click: () => {
          const dir = active && sort.dir === 'asc' ? 'desc' : 'asc';
          app.setUi({ listSort: { key: col.key, dir } });
          app.render();
        } },
      }));
  })));
  const tbody = h('tbody');
  for (const c of rows) {
    const tr = h('tr', {
      class: c.id === app.ui.selectedId ? 'selected' : '',
      dataset: { id: c.id },
      tabindex: '-1',
      'aria-selected': String(c.id === app.ui.selectedId),
      on: { click: () => app.select(c.id), dblclick: () => app.editConcept(c.id) },
    },
    h('td', {}, h('strong', { text: c.name }), c.aliases.length ? h('div', { class: 'muted small-text', text: c.aliases.join('、') }) : null),
    h('td', { class: 'nowrap' }, app.domainLabel(c.domain)),
    h('td', {}, h('div', { class: 'tags' }, c.tags.map((t) => h('span', { class: 'badge', text: t })))),
    h('td', { class: 'num', title: UNDERSTANDING_LEVELS[c.understanding]?.label }, `${c.understanding}`),
    h('td', { class: 'num' }, String(degree.get(c.id) || 0)),
    h('td', { class: 'num' }, String(c.quiz.length)),
    h('td', { class: 'nowrap' }, h('span', { class: `badge ${c.origin}`, text: c.origin === 'sample' ? 'サンプル' : '実データ' })),
    h('td', { class: 'small-text nowrap', title: formatDate(c.updatedAt) }, formatDate(c.updatedAt).slice(0, 10)));
    tbody.append(tr);
  }
  const table = h('table', { class: 'grid', 'aria-label': '概念一覧' }, thead, tbody);
  const wrap = h('div', { class: 'list-wrap' }, rows.length ? table : h('p', { class: 'muted pad', text: '条件に一致する概念はありません。検索語や絞り込みを見直してください。' }));
  root.append(toolbar, wrap);
  const sel = tbody.querySelector('tr.selected');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}
