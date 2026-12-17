// 学習計画: 通常版180分・短縮版60分・最小版15分の生成と実行管理。
import { api, buildForm, confirmDialog, dataTable, download, h, handleError, multiline, openDialog, section, toast } from '../ui.js';
import { go, nodeOptions, refresh, state } from '../app.js';
import { pageHead } from './common.js';

export async function render(root, parts) {
  if (parts[0]) return renderDetail(root, Number(parts[0]));
  const plans = await api('GET', '/api/plans');
  root.appendChild(pageHead('学習計画', '使える時間に合わせて学習プログラムを生成します。各日の計画には学習目標・使用教材・対象範囲・時間配分・確認問題・成果物が含まれます。'));

  const modeCards = h('div', { class: 'mode-cards', role: 'radiogroup', 'aria-label': '学習プログラムの種類' },
    state.meta.plan_modes.map((m) => h('div', { class: 'mode-card' },
      h('label', {}, h('input', { type: 'radio', name: 'mode', value: m.value, checked: m.value === state.settings.daily_mode }),
        `${m.label} ${m.minutes}分`),
      h('p', { class: 'small muted' }, {
        full: '導入・復習・インプット・概念整理・科目A演習・科目B演習・振り返り。休日向け。',
        short: '復習・インプット・概念整理・科目A演習・振り返り。平日向け。',
        min: '復習と1概念の説明だけ。忙しい日も学習を途切れさせない。',
      }[m.value]))));
  const form = h('form', { class: 'panel' },
    h('h2', { class: 'panel-title' }, '学習プログラムを生成'),
    modeCards,
    h('div', { class: 'form-grid', style: 'margin-top:10px' },
      h('div', { class: 'form-row' }, h('label', { for: 'pg-start' }, '開始日'),
        h('input', { id: 'pg-start', type: 'date', name: 'start_date', value: state.meta.today })),
      h('div', { class: 'form-row' }, h('label', { for: 'pg-days' }, '日数(1〜31)'),
        h('input', { id: 'pg-days', type: 'number', name: 'days', min: 1, max: 31, value: 7 })),
      h('div', { class: 'form-row' }, h('label', { for: 'pg-focus' }, '重点分野(任意)'),
        (() => {
          const sel = h('select', { id: 'pg-focus', name: 'focus_id' }, h('option', { value: '' }, '自動(苦手度順に日替わり)'));
          nodeOptions(['major', 'middle']).forEach((o) => sel.appendChild(h('option', { value: o.value }, o.label)));
          return sel;
        })()),
      h('div', { class: 'form-row' }, h('label', {}, '既存の計画'),
        h('label', { class: 'small' }, h('input', { type: 'checkbox', name: 'replace_existing' }), ' 同じ日・同じ種類の未実施計画を置き換える'))),
    h('p', { class: 'small muted detail-only' },
      '割当ての規則: (1) 復習期限の来た項目を最優先 (2) 苦手度の高い中分類を日替わりで選び、未着手分野で補完 (3) 理解度3未満の概念を前提概念から順に選ぶ (4) その概念・分野の未読の参考書の節と、段階4未満の問題を割り当てる。外部AIは使用しません。'),
    h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, '生成する')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(form);
    try {
      const created = await api('POST', '/api/plans/generate', {
        mode: fd.get('mode'), start_date: fd.get('start_date'), days: Number(fd.get('days')),
        focus_id: fd.get('focus_id') || null, replace_existing: fd.get('replace_existing') === 'on', sample: state.sample,
      });
      toast(`${created.length}日分の計画を生成しました`, 'ok');
      if (created.length === 1) go(`plans/${created[0].id}`); else refresh();
    } catch (e) { handleError(e); }
  });
  root.appendChild(form);

  const statusLabel = { planned: '予定', done: '実施済み', skipped: '見送り' };
  root.appendChild(section('計画一覧',
    h('div', { class: 'toolbar' },
      h('label', { for: 'pl-filter' }, '状態'),
      (() => {
        const sel = h('select', { id: 'pl-filter' }, h('option', { value: '' }, 'すべて'),
          Object.entries(statusLabel).map(([v, l]) => h('option', { value: v }, l)));
        sel.addEventListener('change', () => table.update(plans.filter((p) => !sel.value || p.status === sel.value)));
        return sel;
      })())));
  const table = dataTable([
    { key: 'plan_date', label: '日付' },
    { key: 'mode', label: '種類', render: (p) => p.content.mode_label + ` ${p.content.total_minutes}分` },
    { key: 'focus', label: '重点分野', render: (p) => (p.content.focus ? p.content.focus.label : '—'), sort: (p) => (p.content.focus ? p.content.focus.label : '') },
    { key: 'progress', label: '進捗', num: true, render: (p) => `${Math.round(p.progress * 100)}%` },
    { key: 'status', label: '状態', render: (p) => statusLabel[p.status] },
  ], plans, { onOpen: (p) => go(`plans/${p.id}`), emptyText: '計画はまだありません', initialSort: { key: 'plan_date', dir: -1 } });
  root.lastChild.appendChild(table);
}

async function renderDetail(root, id) {
  const plan = await api('GET', `/api/plans/${id}`);
  const c = plan.content;
  const statusLabel = { planned: '予定', done: '実施済み', skipped: '見送り' };
  root.appendChild(h('div', { class: 'breadcrumb' }, h('a', { href: '#/plans' }, '学習計画'), ' / ', plan.plan_date));
  root.appendChild(pageHead(plan.title, null,
    h('span', { class: 'tag' }, statusLabel[plan.status]),
    h('button', { class: 'btn', onclick: async () => {
      const md = await api('GET', `/api/plans/${id}/markdown`);
      download(`plan-${plan.plan_date}-${plan.mode}.md`, md.markdown, 'text/markdown');
    } }, 'Markdownで保存'),
    h('button', { class: 'btn', onclick: () => window.print() }, '印刷'),
    h('button', { class: 'btn btn-danger', onclick: async () => {
      if (await confirmDialog('計画の削除', 'この計画を削除します。学習記録・演習記録は削除されません。', '削除', true)) {
        try { await api('DELETE', `/api/plans/${id}`); toast('削除しました'); go('plans'); } catch (e) { handleError(e); }
      }
    } }, '削除')));
  if (c.near_exam) root.appendChild(h('div', { class: 'notice warn' }, '試験30日前以内のため、演習の時間を増やした配分になっています。'));

  root.appendChild(h('div', { class: 'grid-2' },
    section('学習目標', h('ol', { class: 'plain' }, c.goals.map((g) => h('li', {}, g))),
      h('p', { class: 'small muted' }, c.evaluation)),
    section('対象範囲・使用教材',
      h('h3', {}, '対象範囲'),
      c.scope.length ? h('ul', { class: 'plain' }, c.scope.map((s) => h('li', {},
        s.concept_id ? h('button', { class: 'linklike', onclick: () => go(`concepts/${s.concept_id}`) }, s.label) :
          h('button', { class: 'linklike', onclick: () => go(`syllabus/${s.syllabus_id}`) }, s.label),
        s.understanding_label ? h('span', { class: 'muted small' }, ` (現在: ${s.understanding_label})`) : null))) : h('p', { class: 'muted' }, '—'),
      h('h3', { style: 'margin-top:10px' }, '使用教材'),
      c.materials.length ? h('ul', { class: 'plain' }, c.materials.map((m) => h('li', {},
        `${m.book} ${m.title} `, h('strong', {}, m.pages)))) : h('p', { class: 'muted' }, '—'))));

  // 時間配分
  const total = c.total_minutes;
  const timebar = h('div', { class: 'timebar', role: 'img', 'aria-label': c.blocks.map((b) => `${b.label}${b.minutes}分`).join('、') },
    c.blocks.map((b) => h('span', { style: `width:${(b.minutes / total * 100).toFixed(2)}%`, title: `${b.label} ${b.minutes}分` }, b.label)));
  const tbody = h('tbody');
  const doneSet = new Set(c.blocks.map((b, i) => (b.done ? i : -1)).filter((i) => i >= 0));
  c.blocks.forEach((b, i) => {
    const cb = h('input', { type: 'checkbox', checked: b.done, 'aria-label': `${b.label}を完了` });
    const tr = h('tr', { class: b.done ? 'done' : '' },
      h('td', {}, cb), h('td', {}, h('strong', {}, b.label)), h('td', { class: 'min' }, `${b.minutes}分`),
      h('td', {}, h('div', { class: 'detail-only small muted' }, b.how),
        b.items.length ? h('ul', { class: 'plain small' }, b.items.map((x) => h('li', {}, x))) : null));
    cb.addEventListener('change', async () => {
      if (cb.checked) doneSet.add(i); else doneSet.delete(i);
      try {
        await api('PUT', `/api/plans/${id}`, { done_blocks: [...doneSet] });
        tr.classList.toggle('done', cb.checked);
      } catch (e) { handleError(e); cb.checked = !cb.checked; }
    });
    tbody.appendChild(tr);
  });
  root.appendChild(section(`時間配分(合計 ${total}分)`, timebar,
    h('table', { class: 'plan-blocks' }, h('thead', {}, h('tr', {}, h('th', {}, '完了'), h('th', {}, '区分'), h('th', { class: 'min' }, '時間'), h('th', {}, '内容・対象'))), tbody)));

  root.appendChild(h('div', { class: 'grid-2' },
    section('確認問題', c.questions.length ? h('table', { class: 'table compact' },
      h('thead', {}, h('tr', {}, h('th', {}, '科目'), h('th', {}, '問題'), h('th', {}, '現在の段階'))),
      h('tbody', {}, c.questions.map((q) => h('tr', {},
        h('td', {}, q.exam_part), h('td', {}, h('button', { class: 'linklike', onclick: () => go(`questions/${q.question_id}`) }, `${q.source} ${q.title}`)),
        h('td', {}, q.stage_label))))) : h('p', { class: 'muted' }, '登録済みの問題から割り当てられる問題がありません。問題演習画面で問題を登録すると自動で割り当てられます。'),
    c.reviews.length ? h('p', { class: 'small muted' }, `復習 ${c.reviews.length}件(期限到来 ${c.review_total}件中)は復習画面で実施します。`) : null),
    section('成果物', h('ol', { class: 'plain' }, c.deliverables.map((d) => h('li', {}, d))))));

  const reflectForm = buildForm([
    { name: 'status', label: '状態', type: 'select', required: true, options: Object.entries(statusLabel).map(([v, l]) => ({ value: v, label: l })) },
    { name: 'reflection', label: '振り返り(説明できたこと・できなかったこと・次にやること)', type: 'textarea', rows: 4, full: true },
  ], { status: plan.status, reflection: plan.reflection }, {
    submitLabel: '振り返りを保存',
    onSubmit: async (d) => { await api('PUT', `/api/plans/${id}`, d); toast('保存しました', 'ok'); },
  });
  root.appendChild(section('振り返り', reflectForm));
}
