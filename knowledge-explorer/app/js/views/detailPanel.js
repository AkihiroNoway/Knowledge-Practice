// 詳細パネル:概念の全項目、関係(出典・検証状態つき)、確認問題、関係の追加
import { h, add, clear, formatDate } from '../ui.js';
import { CONCEPT_TEXT_FIELDS, UNDERSTANDING_LEVELS, RELATION_TYPES, relationTrust, TRUST_LABELS } from '../model.js';
import { relationsOf } from '../graph.js';

export function renderDetail(app, root) {
  clear(root);
  const c = app.ui.selectedId ? app.byId(app.ui.selectedId) : null;
  root.classList.toggle('empty', !c);
  if (!c) {
    add(root, h('p', { text: '概念を選択すると詳細が表示されます。' }), h('p', { class: 'small-text', text: '「新規概念」(N キー)で概念を追加できます。' }));
    return;
  }
  const understandingSel = h('select', {
    class: 'understanding-select',
    'aria-label': '理解度',
    on: { change: (e) => app.mutate('理解度の変更', (d) => { const x = d.concepts.find((y) => y.id === c.id); x.understanding = Number(e.target.value); x.updatedAt = new Date().toISOString(); }) },
  }, UNDERSTANDING_LEVELS.map((l) => h('option', { value: String(l.value), selected: l.value === c.understanding, text: `${l.value}: ${l.label}` })));

  add(root, 
    h('button', { type: 'button', class: 'btn small detail-close', text: '詳細を閉じる', on: { click: () => document.body.classList.add('hide-detail') } }),
    h('h2', { class: 'title', text: c.name }),
    h('div', { class: 'meta' },
      h('span', { class: 'badge', text: app.domainLabel(c.domain) || '分野未設定' }),
      h('span', { class: `badge ${c.origin}`, text: c.origin === 'sample' ? 'サンプル' : '実データ' }),
      c.aliases.length ? h('span', { class: 'muted small-text', text: `別名: ${c.aliases.join('、')}` }) : null),
    h('div', { class: 'meta' }, h('label', { class: 'small-text' }, '理解度', understandingSel)),
    c.tags.length ? h('div', { class: 'tags' }, c.tags.map((t) => h('button', { type: 'button', class: 'badge', title: 'このタグで検索', text: `#${t}`, on: { click: () => app.setQuery(t) } }))) : null,
    h('div', { class: 'btnrow' },
      h('button', { type: 'button', class: 'btn primary small', text: '編集 (E)', on: { click: () => app.editConcept(c.id) } }),
      h('button', { type: 'button', class: 'btn small', text: '学習順序 (P)', on: { click: () => app.openPath(c.id) } }),
      h('button', { type: 'button', class: 'btn small', text: 'グラフで近傍', on: { click: () => { app.setUi({ focusDepth: Math.max(1, app.ui.focusDepth || 0), view: 'graph' }); app.render(); } } }),
      h('button', { type: 'button', class: 'btn small danger', text: '削除', on: { click: () => app.deleteConcept(c.id) } })),
  );

  for (const f of CONCEPT_TEXT_FIELDS) {
    add(root, h('section', {}, h('h3', { text: f.label }),
      c[f.key] ? h('div', { class: f.key === 'formulas' ? 'formula' : 'text', text: c[f.key] }) : h('div', { class: 'empty-field', text: '未登録' })));
  }

  // 関係
  const groups = relationsOf(app.data, c.id);
  const relSection = h('section', {}, h('h3', { text: `関係(${groups.reduce((n, g) => n + g.items.length, 0)})` }));
  if (!groups.length) relSection.append(h('div', { class: 'empty-field', text: '関係は未登録です。下のフォームまたは「関係推定」で追加できます。' }));
  for (const g of groups) {
    relSection.append(h('div', { class: 'rel-group' },
      h('h4', { text: g.label === RELATION_TYPES[g.type].label ? g.label : `${g.label}(${RELATION_TYPES[g.type].label})` }),
      g.items.map(({ r, other }) => relationItem(app, r, other))));
  }
  relSection.append(addRelationForm(app, c));
  add(root, relSection);

  // 参考文献
  add(root, h('section', {}, h('h3', { text: '参考文献' }),
    c.references.length ? c.references.map((r) => h('div', { class: 'ref-item' },
      safeLink(r.url, r.title),
      [r.author, r.year].filter(Boolean).length ? h('span', { class: 'muted', text: ` — ${[r.author, r.year].filter(Boolean).join(', ')}` }) : null,
      r.note ? h('div', { class: 'muted small-text', text: r.note }) : null)) : h('div', { class: 'empty-field', text: '未登録' })));

  // 確認問題
  add(root, h('section', {}, h('h3', { text: `確認問題(${c.quiz.length})` }),
    c.quiz.length ? c.quiz.map((q, i) => quizItem(q, i)) : h('div', { class: 'empty-field', text: '未登録' })));

  add(root, h('p', { class: 'muted small-text', text: `ID: ${c.id} / 作成 ${formatDate(c.createdAt)} / 更新 ${formatDate(c.updatedAt)}` }));
}

function safeLink(url, text) {
  if (url && /^https?:\/\//i.test(url)) return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', text });
  return h('span', { text });
}

function quizItem(q, i) {
  const ans = h('div', { class: 'answer', hidden: true },
    h('strong', { text: '解答: ' }), q.answer || '(未登録)',
    q.explanation ? h('div', { class: 'muted', text: `解説: ${q.explanation}` }) : null);
  const btn = h('button', {
    type: 'button', class: 'btn small', text: '解答を表示', 'aria-expanded': 'false',
    on: { click: () => { ans.hidden = !ans.hidden; btn.textContent = ans.hidden ? '解答を表示' : '解答を隠す'; btn.setAttribute('aria-expanded', String(!ans.hidden)); } },
  });
  return h('div', { class: 'quiz-item' }, h('div', { class: 'text', text: `Q${i + 1}. ${q.question}` }), btn, ans);
}

function relationItem(app, r, otherId) {
  const other = app.byId(otherId);
  const trust = relationTrust(r);
  const actions = h('span', { class: 'rel-actions' });
  if (r.status !== 'verified') actions.append(h('button', { type: 'button', class: 'btn small', text: '検証済みにする', title: '内容を確認し正しいと判断した', on: { click: () => app.setRelationStatus(r.id, 'verified') } }));
  if (r.status !== 'rejected') actions.append(h('button', { type: 'button', class: 'btn small', text: '却下', title: '誤りと判断した(推定で再提案されなくなる)', on: { click: () => app.setRelationStatus(r.id, 'rejected') } }));
  if (r.status === 'rejected') actions.append(h('button', { type: 'button', class: 'btn small', text: '未検証に戻す', on: { click: () => app.setRelationStatus(r.id, 'unverified') } }));
  actions.append(h('button', { type: 'button', class: 'btn small danger', text: '削除', 'aria-label': `${other ? other.name : otherId} との関係を削除`, on: { click: () => app.deleteRelation(r.id) } }));
  return h('div', { class: 'rel-item', dataset: { rel: r.id } },
    h('button', { type: 'button', class: 'name', text: other ? other.name : otherId, on: { click: () => app.select(otherId) } }),
    h('span', { class: `badge t-${trust}`, text: TRUST_LABELS[trust] + (r.confidence !== null && r.provenance === 'ai' ? ` ${Math.round(r.confidence * 100)}%` : '') }),
    actions,
    r.note ? h('div', { class: 'note', text: r.note }) : null);
}

function addRelationForm(app, c) {
  const typeSel = h('select', { 'aria-label': '関係の種別' });
  for (const [k, d] of Object.entries(RELATION_TYPES)) {
    if (d.symmetric) typeSel.append(h('option', { value: `${k}|out`, text: d.outLabel }));
    else {
      typeSel.append(h('option', { value: `${k}|in`, text: `相手は この概念の${d.inLabel}` }));
      typeSel.append(h('option', { value: `${k}|out`, text: `相手は この概念の${d.outLabel}` }));
    }
  }
  const listId = 'concept-options';
  const target = h('input', { type: 'text', list: listId, placeholder: '相手の概念名を入力', 'aria-label': '相手の概念' });
  const datalist = h('datalist', { id: listId }, app.data.concepts.filter((x) => x.id !== c.id).map((x) => h('option', { value: x.name })));
  const note = h('input', { type: 'text', placeholder: 'メモ(任意)', 'aria-label': '関係のメモ' });
  const msg = h('div', { class: 'small-text', role: 'alert' });
  const submit = () => {
    const name = target.value.trim();
    const other = app.data.concepts.find((x) => x.name === name || x.id === name);
    if (!other) { msg.textContent = '相手の概念が見つかりません。候補から選択してください。'; return; }
    const [type, dir] = typeSel.value.split('|');
    const res = app.addRelation({ type, from: dir === 'out' ? c.id : other.id, to: dir === 'out' ? other.id : c.id, note: note.value.trim() });
    if (!res.ok) msg.textContent = res.error;
  };
  target.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  return h('div', { class: 'addrel', 'aria-label': '関係を追加' },
    h('strong', { class: 'full small-text', text: '関係を追加(人間による登録は「検証済み」になります)' }),
    h('div', { class: 'full' }, typeSel), h('div', { class: 'full' }, target, datalist), h('div', { class: 'full' }, note),
    h('div', { class: 'full' }, h('button', { type: 'button', class: 'btn small primary', text: '追加', on: { click: submit } })), msg);
}
