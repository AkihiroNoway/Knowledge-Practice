// 学習記録: 日々の学習時間と活動の記録 (補助指標)。
import { api, buildForm, confirmDialog, dataTable, h, handleError, openDialog, section, toast } from '../ui.js';
import { enumLabel, nodeOptions, refresh, sampleParam, state } from '../app.js';
import { metric, pageHead } from './common.js';

export async function render(root) {
  const rows = await api('GET', `/api/sessions?${sampleParam()}`);
  const books = await api('GET', `/api/books?${sampleParam()}`);
  root.appendChild(pageHead('学習記録', '学習した日・時間・活動を記録します。学習時間は補助指標です。理解の評価は概念の理解度と問題の段階で行います。',
    h('button', { class: 'btn btn-primary', 'data-new': '1', onclick: () => edit(null, books) }, '記録を追加 (n)')));
  const total = rows.reduce((a, r) => a + r.minutes, 0);
  const byAct = state.meta.activities.map((a) => ({ a, m: rows.filter((r) => r.activity === a.value).reduce((s, r) => s + r.minutes, 0) }));
  root.appendChild(h('div', { class: 'metrics' }, metric('記録件数', String(rows.length)), metric('合計時間', `${Math.floor(total / 60)}時間${total % 60}分`),
    byAct.map(({ a, m }) => metric(a.label, `${m}分`, total ? `${Math.round(m / total * 100)}%` : ''))));
  root.appendChild(section('記録一覧', dataTable([
    { key: 'studied_on', label: '日付' },
    { key: 'minutes', label: '分', num: true },
    { key: 'exam_part', label: '科目', render: (r) => enumLabel(state.meta.exam_parts, r.exam_part) },
    { key: 'activity', label: '活動', render: (r) => enumLabel(state.meta.activities, r.activity) },
    { key: 'syllabus_label', label: '分類', render: (r) => h('span', { class: 'small' }, r.syllabus_label || '—') },
    { key: 'book_title', label: '参考書', render: (r) => h('span', { class: 'small' }, r.book_title || '—') },
    { key: 'note', label: 'メモ', sort: false, render: (r) => h('span', { class: 'small' }, r.note) },
    { key: 'ops', label: '', sort: false, render: (r) => h('span', {},
      h('button', { class: 'btn btn-small', onclick: () => edit(r, books) }, '編集'), ' ',
      h('button', { class: 'btn btn-small btn-danger', onclick: async () => {
        if (await confirmDialog('記録の削除', `${r.studied_on} ${r.minutes}分の記録を削除します。`, '削除', true)) {
          try { await api('DELETE', `/api/sessions/${r.id}`); refresh(); } catch (e) { handleError(e); }
        }
      } }, '削除')) },
  ], rows, { initialSort: { key: 'studied_on', dir: -1 }, emptyText: '学習記録はまだありません' })));
}

function edit(row, books) {
  const fields = [
    { name: 'studied_on', label: '学習日', type: 'date', required: true },
    { name: 'minutes', label: '学習時間(分)', type: 'number', required: true, min: 1, max: 1440 },
    { name: 'exam_part', label: '科目', type: 'select', required: true, options: state.meta.exam_parts },
    { name: 'activity', label: '活動', type: 'select', required: true, options: state.meta.activities },
    { name: 'syllabus_id', label: 'シラバス分類', type: 'select', options: nodeOptions(['major', 'middle', 'minor']) },
    { name: 'book_id', label: '参考書', type: 'select', options: books.map((b) => ({ value: b.id, label: b.title })) },
    { name: 'note', label: 'メモ', type: 'textarea', rows: 2, full: true },
  ];
  const d = openDialog(row ? '学習記録を編集' : '学習記録を追加', buildForm(fields, row || { studied_on: state.meta.today, exam_part: 'A', activity: 'input' }, {
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      if (data.book_id === '') data.book_id = null; else data.book_id = Number(data.book_id);
      if (row) await api('PUT', `/api/sessions/${row.id}`, data); else await api('POST', '/api/sessions', data);
      d.close();
      toast('保存しました', 'ok');
      refresh();
    },
  }));
}
