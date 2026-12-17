// 参考書: 所有参考書、章・節のページ範囲、学習範囲(対象/対象外)、読書状況の管理。
import { api, buildForm, confirmDialog, dataTable, h, handleError, kv, meter, openDialog, pct, sampleTag, section, toast } from '../ui.js';
import { go, nodeOptions, refresh, sampleParam, state } from '../app.js';
import { pageHead } from './common.js';

const BOOK_FIELDS = [
  { name: 'title', label: '書名', required: true, full: true },
  { name: 'author', label: '著者' },
  { name: 'publisher', label: '出版社' },
  { name: 'edition', label: '版・年度' },
  { name: 'total_pages', label: '総ページ数', type: 'number', min: 1, max: 5000 },
  { name: 'owned', label: '所有している', type: 'checkbox' },
  { name: 'note', label: 'メモ', type: 'textarea', rows: 2, full: true },
];

export async function render(root, parts) {
  if (parts[0]) return renderDetail(root, Number(parts[0]));
  const books = await api('GET', `/api/books?${sampleParam()}`);
  root.appendChild(pageHead('参考書', '所有する参考書と、章・節ごとのページ範囲・シラバス分類・読書状況を管理します。学習計画は未読の節を自動で割り当てます。',
    h('button', { class: 'btn btn-primary', 'data-new': '1', onclick: () => editBook(null) }, '新規登録 (n)')));
  root.appendChild(dataTable([
    { key: 'title', label: '書名', render: (b) => [b.title, ' ', sampleTag(b)] },
    { key: 'edition', label: '版・年度' },
    { key: 'total_pages', label: '総ページ', num: true },
    { key: 'section_count', label: '節', num: true },
    { key: 'scope_pages', label: '学習範囲(頁)', num: true },
    { key: 'progress', label: '読了', render: (b) => [meter(b.progress, 1, '読了率'), ` ${pct(b.progress)}`] },
    { key: 'owned', label: '所有', render: (b) => (b.owned ? '所有' : '未所有') },
  ], books, { onOpen: (b) => go(`books/${b.id}`), emptyText: '参考書が登録されていません。「新規登録」から追加してください' }));
}

function editBook(book) {
  const d = openDialog(book ? '参考書を編集' : '参考書を登録', buildForm(BOOK_FIELDS, book || { owned: true }, {
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      const saved = book ? await api('PUT', `/api/books/${book.id}`, data) : await api('POST', '/api/books', data);
      d.close();
      toast('保存しました', 'ok');
      if (book) refresh(); else go(`books/${saved.id}`);
    },
  }));
}

async function editSection(book, sec) {
  const concepts = await api('GET', '/api/concepts?sort=syllabus');
  const fields = [
    { name: 'title', label: '章・節の名前', required: true, full: true },
    { name: 'page_start', label: '開始ページ', type: 'number', required: true, min: 1 },
    { name: 'page_end', label: '終了ページ', type: 'number', required: true, min: 1 },
    { name: 'syllabus_id', label: 'シラバス分類', type: 'select', options: nodeOptions(['field', 'major', 'middle', 'minor']) },
    { name: 'status', label: '読書状況', type: 'select', required: true, options: state.meta.section_statuses },
    { name: 'in_scope', label: '学習範囲に含める', type: 'checkbox', help: '対象外にした節は進捗と学習計画から除外されます' },
    { name: 'sort_order', label: '並び順', type: 'number', min: 0 },
    { name: 'concept_ids', label: 'この節で学ぶ概念', type: 'multiselect', full: true,
      options: concepts.map((c) => ({ value: c.id, label: `${c.name}(${c.syllabus_label})` })) },
    { name: 'note', label: 'メモ', type: 'textarea', rows: 2, full: true },
  ];
  const values = sec ? { ...sec } : { status: 'unread', in_scope: true, sort_order: book.sections.length };
  const d = openDialog(sec ? '章・節を編集' : '章・節を追加', buildForm(fields, values, {
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      if (sec) await api('PUT', `/api/sections/${sec.id}`, data); else await api('POST', `/api/books/${book.id}/sections`, data);
      d.close();
      toast('保存しました', 'ok');
      refresh();
    },
  }), { wide: true });
}

async function renderDetail(root, id) {
  const book = await api('GET', `/api/books/${id}`);
  const list = (await api('GET', `/api/books?${sampleParam()}`)).find((b) => b.id === id) || {};
  root.appendChild(h('div', { class: 'breadcrumb' }, h('a', { href: '#/books' }, '参考書'), ' / ', book.title));
  root.appendChild(pageHead(book.title, null, sampleTag(book),
    h('button', { class: 'btn btn-primary', 'data-new': '1', onclick: () => editSection(book, null) }, '章・節を追加 (n)'),
    h('button', { class: 'btn', onclick: () => editBook(book) }, '編集'),
    h('button', { class: 'btn btn-danger', onclick: async () => {
      if (await confirmDialog('参考書の削除', `「${book.title}」と、登録した章・節(${book.sections.length}件)を削除します。概念・問題は残ります。`, '削除', true)) {
        try { await api('DELETE', `/api/books/${id}`); toast('削除しました'); go('books'); } catch (e) { handleError(e); }
      }
    } }, '削除')));
  root.appendChild(section('基本情報', kv([
    ['著者 / 出版社', `${book.author || '—'} / ${book.publisher || '—'}`],
    ['版・年度', book.edition || '—'],
    ['総ページ数', book.total_pages ?? '—'],
    ['学習範囲', `${list.scope_pages ?? 0}ページ(うち読了 ${list.read_pages ?? 0}ページ、${pct(list.progress)})`],
    ['メモ', book.note || '—'],
  ])));

  const st = state.meta.section_statuses;
  const table = dataTable([
    { key: 'sort_order', label: '順', num: true },
    { key: 'title', label: '章・節' },
    { key: 'page_start', label: 'ページ', num: true, render: (s) => `p.${s.page_start}-${s.page_end}` },
    { key: 'syllabus_label', label: 'シラバス分類', render: (s) => h('span', { class: 'small' }, s.syllabus_label || '—') },
    { key: 'concepts', label: '概念', sort: (s) => s.concepts.length, render: (s) => h('span', { class: 'small' }, s.concepts.map((c) => c.name).join('、') || '—') },
    { key: 'in_scope', label: '範囲', render: (s) => (s.in_scope ? '対象' : '対象外') },
    { key: 'status', label: '読書状況', render: (s) => {
      const sel = h('select', { 'aria-label': `${s.title}の読書状況` }, st.map((x) => h('option', { value: x.value, selected: x.value === s.status }, x.label)));
      sel.value = s.status;
      sel.addEventListener('change', async () => {
        try { await api('PUT', `/api/sections/${s.id}`, { status: sel.value }); toast(`「${s.title}」を${st.find((x) => x.value === sel.value).label}にしました`, 'ok'); } catch (e) { handleError(e); sel.value = s.status; }
      });
      return sel;
    } },
    { key: 'read_on', label: '読了日' },
    { key: 'ops', label: '', sort: false, render: (s) => h('span', {},
      h('button', { class: 'btn btn-small', onclick: () => editSection(book, s) }, '編集'), ' ',
      h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (await confirmDialog('章・節の削除', `「${s.title}」を削除します。`, '削除', true)) {
          try { await api('DELETE', `/api/sections/${s.id}`); refresh(); } catch (e) { handleError(e); }
        }
      } }, '削除')) },
  ], book.sections, { emptyText: '章・節が登録されていません。「章・節を追加」から目次を登録してください', initialSort: { key: 'sort_order', dir: 1 } });
  root.appendChild(section('章・節(目次)', table,
    h('p', { class: 'small muted detail-only' }, '節にシラバス分類と概念を対応付けると、概念画面・知識体系画面から該当ページを参照でき、学習計画の「使用教材」にページ範囲が入ります。')));
}
