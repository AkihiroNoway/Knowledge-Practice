// 知識体系: IPA シラバスの階層と、各ノードの理解・再現状況。
import { api, dataTable, h, levelTag, meter, pct, sampleTag, section } from '../ui.js';
import { go, nodeById, nodeLabel, sampleParam, state } from '../app.js';
import { pageHead } from './common.js';

const LEVEL_LABEL = { field: '分野', major: '大分類', middle: '中分類', minor: '小分類' };

export async function render(root, parts) {
  if (parts[0]) return renderNode(root, parts[0]);
  const tree = await api('GET', `/api/syllabus?${sampleParam()}`);
  root.appendChild(pageHead('知識体系', `${state.meta.syllabus_source} の分野・大分類・中分類・小分類に沿って、概念・問題・参考書の対応と理解状況を表示します。`,
    h('button', { class: 'btn', onclick: () => toggleAll(true) }, 'すべて展開'),
    h('button', { class: 'btn', onclick: () => toggleAll(false) }, 'すべて折りたたむ')));

  const filter = h('input', { type: 'search', placeholder: '分類名で絞り込み ( / )', 'data-search': '1', 'aria-label': '分類名で絞り込み' });
  root.appendChild(h('div', { class: 'toolbar' }, filter,
    h('span', { class: 'small muted' }, '平均理解度は0〜4、再現率は演習済み問題に対する自力正解以上の割合')));

  const head = h('div', { class: 'tree-row tree-head' },
    h('span', {}, '分類'), h('span', {}, '概念'), h('span', {}, '平均理解度'), h('span', { class: 'opt' }, '問題(再現率)'), h('span', { class: 'opt' }, '参考書の節'));
  const ul = h('ul', { class: 'tree', role: 'tree' });
  for (const n of tree) ul.appendChild(treeItem(n, 0));
  root.appendChild(h('div', { class: 'panel' }, head, ul));

  filter.addEventListener('input', () => {
    const q = filter.value.trim();
    ul.querySelectorAll('li').forEach((li) => {
      if (!q) { li.hidden = false; return; }
      const match = li.textContent.includes(q);
      li.hidden = !match;
      if (match) li.querySelectorAll(':scope > ul').forEach((x) => { x.hidden = false; });
    });
  });

  function toggleAll(open) {
    ul.querySelectorAll('ul').forEach((x) => { x.hidden = !open; });
    ul.querySelectorAll('.tree-toggle').forEach((b) => { b.textContent = open ? '−' : '+'; b.setAttribute('aria-expanded', open); });
  }

  root.appendChild(section('科目Bの出題分野と関連する中分類',
    h('p', { class: 'small muted' }, '試験要綱に基づく科目Bの分野です。関連中分類はアプリ独自の対応付け(学習計画での問題選択に使用)で、IPA公式の対応表ではありません。'),
    dataTable([
      { key: 'name', label: '分野', render: (b) => [b.name, b.required ? h('span', { class: 'tag tag-part', style: 'margin-left:6px' }, '必須') : null] },
      { key: 'related', label: '関連する中分類', render: (b) => b.related.map((id) => nodeLabel(id)).join(' / '), sort: false },
    ], state.meta.b_fields)));
}

function treeItem(n, depth) {
  const hasChildren = n.children && n.children.length;
  const open = n.level === 'field' || n.level === 'major';
  const toggle = hasChildren ? h('button', { class: 'tree-toggle', type: 'button', 'aria-expanded': open, 'aria-label': `${n.name}を展開/折りたたみ` }, open ? '−' : '+') : h('span', { style: 'width:1.6em;display:inline-block' });
  const row = h('div', { class: 'tree-row' },
    h('span', { class: 'name' }, toggle,
      h('button', { class: 'linklike', onclick: () => go(`syllabus/${n.id}`) },
        n.level === 'minor' ? `${n.code} ${n.name}` : n.level === 'field' ? n.name : `${n.code} ${n.name}`),
      h('span', { class: 'small muted' }, LEVEL_LABEL[n.level])),
    h('span', { class: 'num' }, String(n.concepts || 0)),
    h('span', {}, n.avg_understanding === null ? '—' : [meter(n.avg_understanding, 4, '平均理解度'), ` ${n.avg_understanding.toFixed(1)}`]),
    h('span', { class: 'opt' }, n.questions ? `${n.questions}問 (${pct(n.reproduction_rate)})` : '—'),
    h('span', { class: 'opt' }, n.sections ? `${n.sections_read}/${n.sections} 読了` : '—'));
  const li = h('li', { class: `lvl-${n.level}`, role: 'treeitem' }, row);
  if (hasChildren) {
    const ul = h('ul', { role: 'group', hidden: !open });
    for (const c of n.children) ul.appendChild(treeItem(c, depth + 1));
    li.appendChild(ul);
    toggle.addEventListener('click', () => {
      ul.hidden = !ul.hidden;
      toggle.textContent = ul.hidden ? '+' : '−';
      toggle.setAttribute('aria-expanded', !ul.hidden);
    });
  }
  return li;
}

async function renderNode(root, id) {
  const node = nodeById(id);
  if (!node) throw new Error('分類が見つかりません');
  const sp = sampleParam();
  const [concepts, questions, books] = await Promise.all([
    api('GET', `/api/concepts?syllabus_id=${encodeURIComponent(id)}&${sp}`),
    api('GET', `/api/questions?syllabus_id=${encodeURIComponent(id)}&${sp}&sort=syllabus`),
    api('GET', `/api/books?${sp}`),
  ]);
  const path = [];
  let cur = node;
  while (cur) { path.unshift(cur); cur = nodeById(cur.parent_id); }
  root.appendChild(h('div', { class: 'breadcrumb' }, h('a', { href: '#/syllabus' }, '知識体系'),
    path.map((p) => [' / ', p.id === id ? p.name : h('a', { href: `#/syllabus/${p.id}` }, p.name)])));
  root.appendChild(pageHead(`${LEVEL_LABEL[node.level]} ${nodeLabel(id)}`, null,
    h('button', { class: 'btn', onclick: () => go(`map?syllabus=${id}`) }, '前提マップで見る'),
    h('button', { class: 'btn', onclick: () => go(`concepts?syllabus_id=${id}`) }, '概念一覧で開く')));

  const children = state.meta.nodes.filter((n) => n.parent_id === id);
  if (children.length) {
    root.appendChild(section('下位の分類', h('ul', { class: 'plain' }, children.map((c) => h('li', {},
      h('a', { href: `#/syllabus/${c.id}` }, nodeLabel(c.id)))))));
  }
  root.appendChild(section(`概念 (${concepts.length})`, dataTable([
    { key: 'name', label: '概念', render: (c) => [c.name, ' ', sampleTag(c)] },
    { key: 'understanding', label: '理解度', render: (c) => levelTag(c.understanding, state.meta.understanding_levels, 'lv') },
    { key: 'unmet_prereqs', label: '未習得の前提', num: true },
    { key: 'summary', label: '要約', render: (c) => h('span', { class: 'small' }, c.summary), sort: false },
  ], concepts, { onOpen: (c) => go(`concepts/${c.id}`), emptyText: 'この分類の概念はまだ登録されていません' })));

  root.appendChild(section(`問題 (${questions.length})`, dataTable([
    { key: 'exam_part', label: '科目' },
    { key: 'source', label: '出典' },
    { key: 'title', label: '問題', render: (q) => [q.title, ' ', sampleTag(q)] },
    { key: 'stage', label: '段階', render: (q) => levelTag(q.stage, state.meta.question_stages, 'st') },
  ], questions, { onOpen: (q) => go(`questions/${q.id}`), emptyText: 'この分類の問題はまだ登録されていません' })));

  // 参考書の節 (この分類以下に対応付けたもの)
  const ids = new Set(state.meta.nodes.filter((n) => isDescendant(n.id, id)).map((n) => n.id));
  const secRows = [];
  for (const b of books) {
    const full = await api('GET', `/api/books/${b.id}`);
    for (const s of full.sections) if (s.syllabus_id && ids.has(s.syllabus_id)) secRows.push({ ...s, book_title: b.title });
  }
  const st = Object.fromEntries(state.meta.section_statuses.map((x) => [x.value, x.label]));
  root.appendChild(section(`参考書の該当箇所 (${secRows.length})`, dataTable([
    { key: 'book_title', label: '参考書' },
    { key: 'title', label: '章・節' },
    { key: 'page_start', label: 'ページ', num: true, render: (s) => `p.${s.page_start}-${s.page_end}` },
    { key: 'status', label: '状況', render: (s) => st[s.status] },
  ], secRows, { onOpen: (s) => go(`books/${s.book_id}`), emptyText: '対応付けた参考書の節はありません' })));
}

function isDescendant(nid, ancestor) {
  let cur = nodeById(nid);
  while (cur) {
    if (cur.id === ancestor) return true;
    cur = nodeById(cur.parent_id);
  }
  return false;
}
