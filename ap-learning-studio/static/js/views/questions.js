// 問題演習: 科目A・科目Bの問題、5段階の演習状況、演習履歴、誤答原因の記録。
import { api, buildForm, confirmDialog, dataTable, debounce, h, handleError, kv, levelTag, multiline, openDialog, sampleTag, section, toast } from '../ui.js';
import { enumLabel, go, nodeOptions, refresh, state } from '../app.js';
import { pageHead } from './common.js';

export async function render(root, parts, query) {
  if (parts[0]) return renderDetail(root, Number(parts[0]));
  root.appendChild(pageHead('問題演習', '問題ごとに「未着手 → 理解不足 → 解説理解 → 自力正解 → 自力説明可能」の5段階で管理します。正解数ではなく、自力で再現・説明できる段階への到達を重視します。',
    h('button', { class: 'btn btn-primary', 'data-new': '1', onclick: () => editQuestion(null) }, '新規登録 (n)')));

  const stages = state.meta.question_stages;
  const q = h('input', { type: 'search', placeholder: '問題名・出典で検索 ( / )', 'data-search': '1', 'aria-label': '問題を検索', value: query.q || '' });
  const part = h('select', { 'aria-label': '科目' }, h('option', { value: '' }, '科目A・B'), h('option', { value: 'A' }, '科目A'), h('option', { value: 'B' }, '科目B'));
  const stage = h('select', { 'aria-label': '段階' }, h('option', { value: '' }, 'すべての段階'), stages.map((s) => h('option', { value: s.value }, `${s.value} ${s.label}`)));
  const syl = h('select', { 'aria-label': '分類' }, h('option', { value: '' }, 'すべての分類'), nodeOptions(['major', 'middle']).map((o) => h('option', { value: o.value }, o.label)));
  const bf = h('select', { 'aria-label': '科目Bの分野' }, h('option', { value: '' }, '科目Bの全分野'), state.meta.b_fields.map((b) => h('option', { value: b.id }, b.name)));
  const due = h('input', { type: 'checkbox', id: 'qf-due' });
  part.value = query.exam_part || '';
  stage.value = query.stage ?? '';
  const count = h('span', { class: 'small muted' });
  root.appendChild(h('div', { class: 'toolbar' }, q, part, stage, syl, bf, h('label', { for: 'qf-due' }, due, ' 復習期限のもの'), h('span', { class: 'spacer' }), count));

  const table = dataTable([
    { key: 'exam_part', label: '科目', render: (r) => h('span', { class: 'tag tag-part' }, r.exam_part) },
    { key: 'source', label: '出典' },
    { key: 'title', label: '問題', render: (r) => [r.title, ' ', sampleTag(r)] },
    { key: 'syllabus_label', label: '分類', sort: (r) => r.sort_order, render: (r) => h('span', { class: 'small' }, r.b_field ? enumLabel(state.meta.b_fields.map((b) => ({ value: b.id, label: b.name })), r.b_field) : r.syllabus_label || '—') },
    { key: 'stage', label: '段階', render: (r) => levelTag(r.stage, stages, 'st') },
    { key: 'attempts', label: '演習', num: true, render: (r) => `${r.corrects}/${r.attempts}` },
    { key: 'last_error_cause', label: '直近の誤答原因', render: (r) => (r.last_error_cause ? enumLabel(state.meta.error_causes, r.last_error_cause) : '—') },
    { key: 'due_on', label: '次回復習', render: (r) => (r.due_on ? (r.due_on <= state.meta.today ? h('span', { class: 'tag tag-due' }, `${r.due_on} 期限`) : r.due_on) : '—') },
    { key: 'rec', label: '', sort: false, render: (r) => h('button', { class: 'btn btn-small', onclick: () => recordAttempt(r, () => load()) }, '演習を記録') },
  ], [], { onOpen: (r) => go(`questions/${r.id}`), emptyText: '該当する問題がありません', initialSort: { key: 'syllabus_label', dir: 1 } });
  root.appendChild(table);
  root.appendChild(h('p', { class: 'small muted detail-only' },
    '過去問の本文はこのアプリに保存しません。出典(年度・期・問番号)とテーマ、自分の解説を記録し、問題本文はIPA公開の過去問題や参考書で参照してください。'));

  async function load() {
    const p = new URLSearchParams({ sample: state.sample, sort: 'syllabus' });
    if (q.value.trim()) p.set('q', q.value.trim());
    if (part.value) p.set('exam_part', part.value);
    if (stage.value !== '') p.set('stage', stage.value);
    if (syl.value) p.set('syllabus_id', syl.value);
    if (bf.value) p.set('b_field', bf.value);
    if (due.checked) p.set('due', '1');
    try {
      const rows = await api('GET', `/api/questions?${p}`);
      count.textContent = `${rows.length}件 / 自力正解以上 ${rows.filter((r) => r.stage >= 3).length}件`;
      table.update(rows);
    } catch (e) { handleError(e); }
  }
  q.addEventListener('input', debounce(load));
  [part, stage, syl, bf, due].forEach((x) => x.addEventListener('change', load));
  await load();
}

export async function editQuestion(qn) {
  const concepts = await api('GET', '/api/concepts?sort=syllabus');
  const fields = [
    { name: 'exam_part', label: '科目', type: 'select', required: true, options: [{ value: 'A', label: '科目A(多肢選択)' }, { value: 'B', label: '科目B(記述)' }] },
    { name: 'source', label: '出典(年度・期・問番号)', placeholder: '例: R7秋 科目A 問12', maxlength: 100 },
    { name: 'title', label: '問題名・テーマ', required: true, full: true, placeholder: '例: サブネットマスクとホスト数' },
    { name: 'syllabus_id', label: 'シラバス分類', type: 'select', options: nodeOptions(['middle', 'minor']) },
    { name: 'b_field', label: '科目Bの分野(科目Bのみ)', type: 'select', options: state.meta.b_fields.map((b) => ({ value: b.id, label: b.name })) },
    { name: 'concept_ids', label: '関連する概念', type: 'multiselect', full: true, options: concepts.map((c) => ({ value: c.id, label: `${c.name}(${c.syllabus_label})` })),
      help: '関連付けると、誤答時に未習得の前提概念を提示し、学習計画で確認問題として割り当てます。' },
    { name: 'book_ref', label: '参考書の該当箇所', full: true, placeholder: '例: 合格教本 p.330' },
    { name: 'memo', label: 'メモ(問題の要点・ひっかけ)', type: 'textarea', rows: 3, full: true },
    { name: 'explanation', label: '自分の言葉での解説', type: 'textarea', rows: 4, full: true, help: '「自力説明可能」にするには必須(10文字以上)' },
  ];
  const d = openDialog(qn ? '問題を編集' : '問題を登録', buildForm(fields, qn ? { ...qn } : { exam_part: 'A' }, {
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      const saved = qn ? await api('PUT', `/api/questions/${qn.id}`, data) : await api('POST', '/api/questions', data);
      d.close();
      toast('保存しました', 'ok');
      if (qn) refresh(); else go(`questions/${saved.id}`);
    },
  }), { wide: true });
}

export function recordAttempt(qn, after) {
  const stages = state.meta.question_stages.filter((s) => s.value > 0);
  const fields = [
    { name: 'result', label: '結果', type: 'select', required: true, options: state.meta.results },
    { name: 'stage_after', label: '演習後の段階', type: 'select', required: true, options: stages.map((s) => ({ value: s.value, label: `${s.value} ${s.label} — ${s.desc}` })) },
    { name: 'error_cause', label: '誤答原因(不正解・部分正解は必須)', type: 'select', options: state.meta.error_causes.map((e) => ({ value: e.value, label: `${e.label}(${e.group})` })) },
    { name: 'attempted_on', label: '演習日', type: 'date', required: true },
    { name: 'minutes', label: '所要時間(分)', type: 'number', min: 0, max: 600 },
    { name: 'score', label: qn.exam_part === 'B' ? '得点(%・自己採点)' : '得点(%・任意)', type: 'number', min: 0, max: 100 },
    { name: 'explanation', label: '自分の言葉での解説(自力説明可能にする場合は必須)', type: 'textarea', rows: 4, full: true },
    { name: 'note', label: 'メモ(次に同じ誤りをしないための一文など)', type: 'textarea', rows: 2, full: true },
  ];
  const form = buildForm(fields, { result: 'correct', stage_after: Math.max(3, qn.stage), attempted_on: state.meta.today, explanation: qn.explanation || '' }, {
    submitLabel: '記録する',
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      data.stage_after = Number(data.stage_after);
      if (!data.error_cause) delete data.error_cause;
      const res = await api('POST', `/api/questions/${qn.id}/attempts`, data);
      d.close();
      toast(`記録しました。次回復習: ${res.review ? res.review.due_on : '—'}`, 'ok');
      if (res.unmet_concepts && res.unmet_concepts.length && data.result !== 'correct') {
        toast(`未習得の関連概念: ${res.unmet_concepts.map((c) => c.name).join('、')}`, 'info');
      }
      if (after) after(res); else refresh();
    },
  });
  // 結果に応じて段階の初期値と誤答原因の要否を連動させる
  const result = form.elements.result;
  const stageSel = form.elements.stage_after;
  const causeRow = form.querySelector('[data-field="error_cause"]');
  const remedy = h('div', { class: 'help' });
  causeRow.appendChild(remedy);
  const sync = () => {
    const r = result.value;
    const suggest = r === 'correct' ? Math.max(3, qn.stage) : r === 'partial' ? 2 : 1;
    stageSel.value = String(suggest);
    [...stageSel.options].forEach((o) => {
      const v = Number(o.value);
      o.disabled = (r === 'incorrect' && v >= 3) || (r === 'partial' && v >= 4);
    });
    causeRow.hidden = false;
    causeRow.querySelector('label').firstChild.textContent = r === 'correct' ? '気になった点(任意: ケアレス・時間不足・その他)' : '誤答原因(必須)';
  };
  form.elements.error_cause.addEventListener('change', () => {
    const e = state.meta.error_causes.find((x) => x.value === form.elements.error_cause.value);
    remedy.textContent = e ? `改善策: ${e.remedy}` : '';
  });
  result.addEventListener('change', sync);
  sync();
  const d = openDialog(`演習を記録: ${qn.source || ''} ${qn.title}`, form, { wide: true });
}

async function renderDetail(root, id) {
  const qn = await api('GET', `/api/questions/${id}`);
  const stages = state.meta.question_stages;
  root.appendChild(h('div', { class: 'breadcrumb' }, h('a', { href: '#/questions' }, '問題演習'), ' / ', qn.source || `#${qn.id}`));
  root.appendChild(pageHead(`${qn.source ? qn.source + ' ' : ''}${qn.title}`, null, sampleTag(qn), h('span', { class: 'tag tag-part' }, `科目${qn.exam_part}`), levelTag(qn.stage, stages, 'st'),
    h('button', { class: 'btn btn-primary', onclick: () => recordAttempt(qn) }, '演習を記録'),
    h('button', { class: 'btn', onclick: () => editQuestion(qn) }, '編集'),
    h('button', { class: 'btn btn-danger', onclick: async () => {
      if (await confirmDialog('問題の削除', `「${qn.title}」と演習履歴(${qn.attempt_list.length}件)を削除します。`, '削除', true)) {
        try { await api('DELETE', `/api/questions/${id}`); toast('削除しました'); go('questions'); } catch (e) { handleError(e); }
      }
    } }, '削除')));

  // 段階の進み具合
  root.appendChild(h('div', { class: 'metrics' }, stages.map((s) => h('div', { class: 'metric' + (s.value === qn.stage ? ' primary' : '') },
    h('div', { class: 'metric-label' }, `段階${s.value}`), h('div', { class: 'metric-value', style: 'font-size:1.05rem' }, s.label),
    h('div', { class: 'metric-note detail-only' }, s.desc), s.value === qn.stage ? h('div', { class: 'metric-note' }, '← 現在') : null))));

  if (qn.unmet_concepts.length) {
    root.appendChild(h('div', { class: 'notice warn' }, '関連する未習得の概念(前提を含む・学ぶ順): ',
      qn.unmet_concepts.map((c, i) => [i ? ' → ' : '', h('button', { class: 'linklike', onclick: () => go(`concepts/${c.id}`) }, c.name)])));
  }

  const causes = state.meta.error_causes;
  root.appendChild(h('div', { class: 'grid-2' },
    h('div', { class: 'stack' },
      section('問題情報', kv([
        ['シラバス分類', qn.syllabus_label || '—'],
        ['科目Bの分野', qn.b_field ? state.meta.b_fields.find((b) => b.id === qn.b_field)?.name : '—'],
        ['参考書の該当箇所', qn.book_ref || '—'],
        ['関連概念', qn.concepts.length ? h('span', {}, qn.concepts.map((c, i) => [i ? '、' : '', h('button', { class: 'linklike', onclick: () => go(`concepts/${c.id}`) }, c.name)])) : '—'],
        ['次回復習', qn.review ? `${qn.review.due_on}(間隔${qn.review.interval_days}日)` : '未登録'],
      ])),
      section('メモ', qn.memo ? multiline(qn.memo) : h('p', { class: 'muted' }, 'なし'))),
    section('自分の言葉での解説', qn.explanation ? h('div', { class: 'explain-box' }, qn.explanation) : h('p', { class: 'muted' }, 'まだありません。正解の根拠と、誤答選択肢がなぜ誤りかを書くと「自力説明可能」に進めます。'))));

  root.appendChild(section(`演習履歴 (${qn.attempt_list.length})`, dataTable([
    { key: 'attempted_on', label: '演習日' },
    { key: 'result', label: '結果', render: (a) => enumLabel(state.meta.results, a.result) },
    { key: 'stage_after', label: '段階', render: (a) => `${a.stage_before} → ${a.stage_after} ${enumLabel(stages, a.stage_after)}` },
    { key: 'error_cause', label: '誤答原因', render: (a) => (a.error_cause ? enumLabel(causes, a.error_cause) : '—') },
    { key: 'minutes', label: '分', num: true },
    { key: 'score', label: '得点%', num: true },
    { key: 'note', label: 'メモ', sort: false, render: (a) => h('span', { class: 'small' }, a.note) },
    { key: 'ops', label: '', sort: false, render: (a, i) => (a.id === qn.attempt_list[0].id ? h('button', { class: 'btn btn-small btn-danger', title: '最新の記録のみ取り消せます', onclick: async () => {
      if (await confirmDialog('演習記録の取消', 'この演習記録を取り消し、段階を演習前に戻します。', '取り消す', true)) {
        try { await api('DELETE', `/api/attempts/${a.id}`); refresh(); } catch (e) { handleError(e); }
      }
    } }, '取消') : '') },
  ], qn.attempt_list, { emptyText: 'まだ演習していません', initialSort: { key: 'attempted_on', dir: -1 } })));
}
