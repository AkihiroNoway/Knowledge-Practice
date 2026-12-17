// 概念・理解度: 概念単位の理解度管理、前提知識、詳細解説。
import { api, buildForm, confirmDialog, dataTable, debounce, h, handleError, kv, levelTag, multiline, openDialog, sampleTag, section, toast } from '../ui.js';
import { go, nodeOptions, refresh, sampleParam, state } from '../app.js';
import { pageHead } from './common.js';

export async function render(root, parts, query) {
  if (parts[0]) return renderDetail(root, Number(parts[0]));
  root.appendChild(pageHead('概念・理解度', '概念ごとに理解度を0〜4で記録します。3(自力説明)以上にするには、何も見ずに書いた自分の言葉での説明が必要です。',
    h('button', { class: 'btn btn-primary', 'data-new': '1', onclick: () => editConcept(null) }, '新規登録 (n)')));

  const q = h('input', { type: 'search', placeholder: '概念名・キーワードで検索 ( / )', 'data-search': '1', value: query.q || '', 'aria-label': '概念を検索' });
  const syl = h('select', { 'aria-label': 'シラバス分類' }, h('option', { value: '' }, 'すべての分類'),
    nodeOptions(['major', 'middle']).map((o) => h('option', { value: o.value }, o.label)));
  syl.value = query.syllabus_id || '';
  const lv = h('select', { 'aria-label': '理解度' }, h('option', { value: '' }, 'すべての理解度'),
    state.meta.understanding_levels.map((l) => h('option', { value: l.value }, `${l.value} ${l.label}`)));
  const onlyUnmet = h('input', { type: 'checkbox', id: 'cf-unmet' });
  const count = h('span', { class: 'small muted' });
  root.appendChild(h('div', { class: 'toolbar' }, q, syl, lv, h('label', { for: 'cf-unmet' }, onlyUnmet, ' 前提が未習得のもの'), h('span', { class: 'spacer' }), count));

  const levels = state.meta.understanding_levels;
  const table = dataTable([
    { key: 'name', label: '概念', render: (c) => [c.name, ' ', sampleTag(c)] },
    { key: 'syllabus_label', label: 'シラバス分類', sort: (c) => c.sort_order, render: (c) => h('span', { class: 'small' }, c.syllabus_label) },
    { key: 'understanding', label: '理解度', render: (c) => levelTag(c.understanding, levels, 'lv') },
    { key: 'prereq_ids', label: '前提', num: true, render: (c) => (c.unmet_prereqs ? `${c.prereq_ids.length} (未習得${c.unmet_prereqs})` : String(c.prereq_ids.length)), sort: (c) => c.unmet_prereqs * 100 + c.prereq_ids.length },
    { key: 'dependent_ids', label: '後続', num: true, render: (c) => String(c.dependent_ids.length), sort: (c) => c.dependent_ids.length },
    { key: 'due_on', label: '次回復習', render: (c) => (c.due_on ? (c.due_on <= state.meta.today ? h('span', { class: 'tag tag-due' }, `${c.due_on} 期限`) : c.due_on) : '—') },
    { key: 'summary', label: '要約', sort: false, render: (c) => h('span', { class: 'small detail-only' }, c.summary) },
  ], [], { onOpen: (c) => go(`concepts/${c.id}`), emptyText: '該当する概念がありません', initialSort: { key: 'syllabus_label', dir: 1 } });
  root.appendChild(table);

  async function load() {
    const params = new URLSearchParams({ sample: state.sample });
    if (q.value.trim()) params.set('q', q.value.trim());
    if (syl.value) params.set('syllabus_id', syl.value);
    if (lv.value !== '') params.set('level', lv.value);
    try {
      let rows = await api('GET', `/api/concepts?${params}`);
      if (onlyUnmet.checked) rows = rows.filter((r) => r.unmet_prereqs > 0);
      count.textContent = `${rows.length}件`;
      table.update(rows);
    } catch (e) { handleError(e); }
  }
  q.addEventListener('input', debounce(load));
  [syl, lv, onlyUnmet].forEach((x) => x.addEventListener('change', load));
  await load();
}

export async function editConcept(concept, onSaved) {
  const all = await api('GET', '/api/concepts?sort=name');
  const fields = [
    { name: 'name', label: '概念名', required: true, maxlength: 100 },
    { name: 'syllabus_id', label: 'シラバス分類(中分類または小分類)', type: 'select', required: true, options: nodeOptions(['middle', 'minor']), placeholder: '選択してください' },
    { name: 'summary', label: '要約(1〜2文)', type: 'textarea', rows: 2, full: true, max: 500 },
    { name: 'detail', label: '詳細解説(定義・仕組み・具体例・つまずき)', type: 'textarea', rows: 7, full: true, max: 10000,
      help: '参考書の文章を写すのではなく、自分で整理した内容を書くことを推奨します。' },
    { name: 'keywords', label: 'キーワード(カンマ区切り)', full: true },
    { name: 'prereq_ids', label: '前提概念(この概念を理解するために先に必要な概念)', type: 'multiselect', full: true,
      options: all.filter((c) => !concept || c.id !== concept.id).map((c) => ({ value: c.id, label: `${c.name}(${c.syllabus_label})` })) },
  ];
  const values = concept ? { ...concept, prereq_ids: concept.prereqs.map((p) => p.id) } : {};
  const d = openDialog(concept ? '概念を編集' : '概念を登録', buildForm(fields, values, {
    onCancel: () => d.close(),
    onSubmit: async (data) => {
      const saved = concept ? await api('PUT', `/api/concepts/${concept.id}`, data) : await api('POST', '/api/concepts', data);
      d.close();
      toast('保存しました', 'ok');
      if (onSaved) onSaved(saved); else go(`concepts/${saved.id}`);
    },
  }), { wide: true });
}

function aiPrompt(c) {
  return [
    'あなたは応用情報技術者試験の講師です。次の概念について、私の理解を確認してください。',
    `概念: ${c.name}`,
    `シラバス分類: ${c.syllabus_label}`,
    `前提概念: ${c.prereqs.map((p) => p.name).join('、') || 'なし'}`,
    `私の説明: ${c.my_explanation || '(まだ書いていません)'}`,
    '',
    '依頼:',
    '1. 私の説明の誤り・不足を指摘してください。',
    '2. 前提概念との関係を一文で説明してください。',
    '3. 理解を確認する問題を3問(うち1問は計算または具体例)出題し、解答は最後にまとめてください。',
  ].join('\n');
}

async function renderDetail(root, id) {
  const c = await api('GET', `/api/concepts/${id}`);
  const levels = state.meta.understanding_levels;
  const stages = state.meta.question_stages;
  root.appendChild(h('div', { class: 'breadcrumb' }, h('a', { href: '#/concepts' }, '概念'),
    c.syllabus_path.map((p) => [' / ', h('a', { href: `#/syllabus/${p.id}` }, p.name)])));
  root.appendChild(pageHead(c.name, null, sampleTag(c), levelTag(c.understanding, levels, 'lv'),
    h('button', { class: 'btn', onclick: () => go(`map?focus=${c.id}`) }, '前提マップ'),
    h('button', { class: 'btn', onclick: () => editConcept(c) }, '編集'),
    h('button', { class: 'btn btn-danger', onclick: async () => {
      if (await confirmDialog('概念の削除', `「${c.name}」を削除します。理解度の履歴、前提関係、問題・参考書との対応付けも削除されます(問題・参考書自体は残ります)。`, '削除', true)) {
        try { await api('DELETE', `/api/concepts/${id}`); toast('削除しました'); go('concepts'); } catch (e) { handleError(e); }
      }
    } }, '削除')));

  if (c.unmet_prereqs.length) {
    root.appendChild(h('div', { class: 'notice warn' }, '未習得(理解度2未満)の前提概念があります: ',
      c.unmet_prereqs.map((p, i) => [i ? '、' : '', h('button', { class: 'linklike', onclick: () => go(`concepts/${p.id}`) }, p.name)]),
      '。先にこれらを学ぶと理解しやすくなります。'));
  }

  // 理解度更新
  const upd = buildForm([
    { name: 'level', label: '理解度', type: 'select', required: true, options: levels.map((l) => ({ value: l.value, label: `${l.value} ${l.label} — ${l.desc}` })) },
    { name: 'note', label: 'メモ(詰まった点など)', maxlength: 1000 },
    { name: 'my_explanation', label: '自分の言葉での説明(何も見ずに書く)', type: 'textarea', rows: 4, full: true,
      help: '理解度3以上に必須(10文字以上)。定義・なぜ必要か・具体例の3点を意識すると再現性が高まります。' },
  ], { level: c.understanding, my_explanation: c.my_explanation }, {
    submitLabel: '理解度を記録',
    onSubmit: async (data) => {
      data.level = Number(data.level);
      await api('POST', `/api/concepts/${id}/understanding`, data);
      toast('理解度を記録しました。復習予定も更新されました', 'ok');
      refresh();
    },
  });

  const left = h('div', { class: 'stack' },
    section('要約', c.summary ? multiline(c.summary) : h('p', { class: 'muted' }, '未記入'),
      h('div', { class: 'detail-only' }, h('h3', {}, '詳細解説'), c.detail ? multiline(c.detail) : h('p', { class: 'muted' }, '未記入(編集から追加できます)')),
      h('p', { class: 'compact-only small muted' }, '詳細解説は上部の「表示: 詳細」(キー t)で表示します。')),
    section('自分の言葉での説明', c.my_explanation ? h('div', { class: 'explain-box' }, c.my_explanation) : h('p', { class: 'muted' }, 'まだありません。'), upd));

  const chain = c.prereq_chain.length ? h('ul', { class: 'chain' }, c.prereq_chain.map((p) => h('li', {},
    h('span', { class: 'depth' }, `${p.depth}段前`), levelTag(p.understanding, levels, 'lv'),
    h('button', { class: 'linklike', onclick: () => go(`concepts/${p.id}`) }, p.name)))) : h('p', { class: 'muted' }, '前提概念は登録されていません。');
  const deps = c.dependents.length ? h('ul', { class: 'chain' }, c.dependents.map((p) => h('li', {}, levelTag(p.understanding, levels, 'lv'),
    h('button', { class: 'linklike', onclick: () => go(`concepts/${p.id}`) }, p.name)))) : h('p', { class: 'muted' }, 'この概念を前提とする概念はありません。');

  const right = h('div', { class: 'stack' },
    section('基本情報', kv([
      ['シラバス分類', c.syllabus_label],
      ['キーワード', c.keywords || '—'],
      ['次回復習', c.review ? `${c.review.due_on}(間隔${c.review.interval_days}日)` : '未登録(理解度を記録すると登録)'],
      ['更新日時', c.updated_at.replace('T', ' ')],
    ])),
    section('前提知識(学ぶ順に表示)', chain),
    section('この概念を前提とする概念', deps),
    section('関連する問題', c.questions.length ? h('ul', { class: 'chain' }, c.questions.map((q) => h('li', {},
      levelTag(q.stage, stages, 'st'), h('button', { class: 'linklike', onclick: () => go(`questions/${q.id}`) }, `[${q.exam_part}] ${q.source} ${q.title}`)))) : h('p', { class: 'muted' }, 'なし')),
    section('参考書の該当箇所', c.sections.length ? h('ul', { class: 'chain' }, c.sections.map((s) => h('li', {},
      h('button', { class: 'linklike', onclick: () => go(`books/${s.book_id}`) }, `${s.book_title} ${s.title} p.${s.page_start}-${s.page_end}`)))) : h('p', { class: 'muted' }, 'なし')),
    section('理解度の履歴', c.logs.length ? h('table', { class: 'table compact' }, h('tbody', {}, c.logs.map((l) => h('tr', {},
      h('td', {}, l.logged_on), h('td', {}, `${l.prev_level} → ${l.level}`), h('td', { class: 'small' }, l.note))))) : h('p', { class: 'muted' }, 'なし')),
    h('div', { class: 'panel detail-only' }, h('h2', { class: 'panel-title' }, '生成AIで理解を確認する(任意)'),
      h('p', { class: 'small muted' }, 'このアプリは外部AIに接続しません。下の依頼文をコピーし、お使いの生成AIに貼り付けて利用できます。AIを使わない場合は、説明欄を書いた後に参考書と突き合わせてください。'),
      h('button', { class: 'btn', onclick: async () => {
        try { await navigator.clipboard.writeText(aiPrompt(c)); toast('依頼文をコピーしました', 'ok'); } catch (e) {
          openDialog('依頼文', h('textarea', { rows: 12, readonly: true }, aiPrompt(c)));
        }
      } }, '依頼文をコピー')));

  root.appendChild(h('div', { class: 'grid-2' }, left, right));
}
