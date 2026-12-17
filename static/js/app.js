// アプリケーションシェル: ルーティング、サイドバー、横断検索、クイック記録、キーボード操作、テーマ
import { api } from './api.js';
import { h, $, toast, openModal, closeTopModal, hasModal, isTyping, todayISO, debounce } from './util.js';
import { renderDashboard } from './views/dashboard.js';
import { ResourceView } from './views/resource.js';
import { renderData } from './views/data.js';
import { renderHelp, showShortcuts } from './views/help.js';

export const state = { meta: null, view: null };

// サイドバーの構成(画面ID, 表示名, リソース名, g キーの割り当て)
const NAV = [
  { group: null, items: [{ id: 'dashboard', label: 'ダッシュボード', key: 'd' }] },
  { group: 'プロジェクト管理', items: [
    { id: 'r/projects', label: 'プロジェクト', key: 'p' },
    { id: 'r/tasks', label: 'タスク', key: 't' },
  ] },
  { group: '学習管理', items: [
    { id: 'r/learning_plans', label: '学習テーマ', key: 'l' },
    { id: 'r/learning_logs', label: '学習記録', key: 'j' },
  ] },
  { group: 'ナレッジ管理', items: [{ id: 'r/notes', label: 'ノート・アイデア', key: 'k' }] },
  { group: '拡張機能', items: [
    { id: 'r/books', label: '読書', key: 'b' },
    { id: 'r/ai_requests', label: 'AI依頼・成果物', key: 'a' },
    { id: 'r/reviews', label: 'レビュー', key: 'r' },
    { id: 'r/interests', label: '趣味・研究テーマ', key: 'i' },
  ] },
  { group: 'システム', items: [
    { id: 'data', label: 'データ管理', key: 's' },
    { id: 'help', label: '使い方', key: 'h' },
  ] },
];

function renderNav() {
  const nav = $('#sidebar');
  nav.replaceChildren(...NAV.map((g) => h('div', { class: 'nav-group' },
    g.group ? h('div', { class: 'nav-group-title' }, g.group) : null,
    g.items.map((it) => h('a', { href: `#/${it.id}`, class: 'nav-item', dataset: { route: it.id } },
      h('span', { class: 'nav-label' }, it.label), h('kbd', { class: 'nav-key', title: `g → ${it.key}` }, it.key.toUpperCase())))),
  ));
}

function markNav(route) {
  for (const a of document.querySelectorAll('.nav-item')) {
    const active = route === a.dataset.route || route.startsWith(a.dataset.route + '/');
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

// ---- ルーティング(#/dashboard, #/r/<resource>[/<id>], #/data, #/help)
async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [head, ...rest] = hash.split('/');
  const main = $('#main');
  if (state.view && state.view.isDirty && state.view.isDirty() && !(head === 'r' && rest[0] === state.view.resource)) {
    if (!window.__kcLeaveConfirmed) {
      const { confirmDialog } = await import('./util.js');
      const ok = await confirmDialog('保存していない変更があります。破棄して移動しますか?', { okLabel: '破棄して移動', danger: true });
      if (!ok) { history.replaceState(null, '', state.view.hash()); return; }
    }
  }
  window.__kcLeaveConfirmed = false;
  document.documentElement.classList.remove('nav-open');
  if (head === 'r' && rest[0] && state.meta.resources[rest[0]]) {
    const resource = rest[0];
    const id = rest[1] ? (rest[1] === 'new' ? 'new' : Number(rest[1])) : null;
    if (state.view instanceof ResourceView && state.view.resource === resource) {
      await state.view.openFromRoute(id);
    } else {
      state.view = new ResourceView(main, state.meta, resource);
      await state.view.mount(id);
    }
    markNav(`r/${resource}`);
    return;
  }
  state.view = null;
  main.replaceChildren();
  if (head === 'data') { await renderData(main, state); markNav('data'); }
  else if (head === 'help') { renderHelp(main, state); markNav('help'); }
  else { await renderDashboard(main, state); markNav('dashboard'); }
  main.scrollTop = 0;
}

export async function refreshSampleIndicator() {
  try {
    const res = await api.dashboard();
    const el = $('#sample-indicator');
    el.hidden = !res.sample_count;
    el.textContent = `サンプルデータ ${res.sample_count}件 表示中`;
    el.title = 'データ管理画面から一括削除できます。実データは削除されません。';
  } catch { /* 表示のみのため無視 */ }
}

// ---- 横断検索
function openSearch() {
  if (hasModal()) return;
  const input = h('input', { type: 'search', class: 'input search-input', placeholder: 'キーワード(スペース区切りでAND検索)', 'aria-label': '横断検索キーワード' });
  const list = h('ul', { class: 'search-results', role: 'listbox' });
  let items = [], sel = 0;
  const paint = () => {
    list.replaceChildren(...(items.length ? items.map((it, i) => h('li', {
      class: `search-item ${i === sel ? 'selected' : ''}`, role: 'option', 'aria-selected': i === sel ? 'true' : 'false',
      onclick: () => go(it),
    }, h('span', { class: 'search-kind' }, it.resource_label), h('span', { class: 'search-title' }, it.title),
      it.status ? h('span', { class: 'muted' }, it.status) : null,
      it.is_sample ? h('span', { class: 'tag tag-sample' }, 'サンプル') : null))
      : [h('li', { class: 'muted search-empty' }, input.value.trim() ? '該当するデータはありません。' : 'すべてのモジュールを対象にタイトル・本文・タグを検索します。')]));
  };
  const run = debounce(async () => {
    const q = input.value.trim();
    if (!q) { items = []; paint(); return; }
    try { items = (await api.search(q)).items; sel = 0; paint(); } catch (e) { toast(e.message, 'error'); }
  }, 200);
  const go = (it) => { modal.close(); location.hash = `#/r/${it.resource}/${it.id}`; };
  input.addEventListener('input', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, items.length - 1); paint(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); paint(); e.preventDefault(); }
    else if (e.key === 'Enter' && items[sel]) { go(items[sel]); e.preventDefault(); }
  });
  const modal = openModal({ title: '横断検索', body: h('div', {}, input, list), wide: true });
  paint();
  input.focus();
}

// ---- クイック記録(アイデア・タスク・メモ・学習記録)
async function openCapture(defaultKind = 'idea') {
  if (hasModal()) return;
  const kinds = [
    ['idea', 'アイデア'], ['task', 'タスク(今日やる)'], ['memo', 'メモ'], ['log', '学習記録'],
  ];
  const kindSel = h('select', { class: 'input', 'aria-label': '記録の種類' }, kinds.map(([v, l]) => h('option', { value: v }, l)));
  kindSel.value = defaultKind;
  const title = h('input', { class: 'input', maxlength: 200, placeholder: 'タイトル(必須)', 'aria-label': 'タイトル' });
  const body = h('textarea', { class: 'input', rows: 4, placeholder: '詳細(任意)', 'aria-label': '詳細' });
  const planSel = h('select', { class: 'input', 'aria-label': '学習テーマ' });
  const minutes = h('input', { class: 'input', type: 'number', min: 1, max: 1440, value: 30, 'aria-label': '学習時間(分)' });
  const logRow = h('div', { class: 'form-row-inline', hidden: true }, h('label', {}, '学習テーマ ', planSel), h('label', {}, '時間(分) ', minutes));
  const err = h('p', { class: 'form-error', role: 'alert' });
  const sync = async () => {
    logRow.hidden = kindSel.value !== 'log';
    if (kindSel.value === 'log' && !planSel.options.length) {
      const plans = await api.list('learning_plans', { status: '学習中|計画中', limit: 200, sort: 'updated_at' });
      planSel.replaceChildren(...plans.items.map((p) => h('option', { value: p.id }, p.title)));
      if (!plans.items.length) err.textContent = '学習テーマがありません。先に学習テーマを登録してください。';
    }
  };
  kindSel.addEventListener('change', sync);
  const save = async (close) => {
    err.textContent = '';
    const t = title.value.trim();
    if (!t) { err.textContent = 'タイトルを入力してください。'; title.focus(); return; }
    try {
      const k = kindSel.value;
      if (k === 'idea') await api.create('notes', { title: t, body: body.value, kind: 'アイデア', status: '未処理' });
      else if (k === 'memo') await api.create('notes', { title: t, body: body.value, kind: 'メモ', status: '未処理' });
      else if (k === 'task') await api.create('tasks', { title: t, notes: body.value, planned_date: todayISO() });
      else if (k === 'log') await api.create('learning_logs', { plan_id: Number(planSel.value) || null, content: t, reflection: body.value, minutes: Number(minutes.value), date: todayISO() });
      toast('記録しました。', 'success');
      close(true);
      if (state.view && state.view.reload) state.view.reload();
      else if (!location.hash || location.hash === '#/dashboard') route();
    } catch (e) {
      err.textContent = e.fields && Object.keys(e.fields).length ? Object.values(e.fields).join(' ') : e.message;
    }
  };
  const form = h('form', { class: 'capture-form', onsubmit: (e) => { e.preventDefault(); save(modal.close); } },
    h('label', {}, '種類 ', kindSel), title, body, logRow, err,
    h('p', { class: 'hint' }, 'Ctrl+Enter で保存。アイデア・メモは「未処理」として記録され、ダッシュボードに表示されます。'));
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(modal.close); } });
  const modal = openModal({
    title: 'クイック記録', body: form,
    actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: (close) => save(close) }],
  });
  await sync();
  title.focus();
}

// ---- テーマ
const THEMES = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: '表示: 自動', light: '表示: ライト', dark: '表示: ダーク' };
function applyTheme(t) {
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  $('#theme-btn').textContent = THEME_LABEL[t];
}
function cycleTheme() {
  const cur = localStorage.getItem('kc.theme') || 'auto';
  const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
  localStorage.setItem('kc.theme', next);
  applyTheme(next);
}

// ---- キーボード操作
let gPending = 0;
function onKey(e) {
  if (e.key === 'Escape') {
    if (closeTopModal()) { e.preventDefault(); return; }
    if (state.view && state.view.onEscape && state.view.onEscape(e)) { e.preventDefault(); return; }
    if (isTyping(e)) { e.target.blur(); return; }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    if (state.view && state.view.save) { e.preventDefault(); state.view.save(); }
    return;
  }
  if (isTyping(e) || hasModal() || e.ctrlKey || e.metaKey || e.altKey) return;
  if (gPending && Date.now() - gPending < 1200) {
    gPending = 0;
    for (const g of NAV) for (const it of g.items) {
      if (it.key === e.key.toLowerCase()) { location.hash = `#/${it.id}`; e.preventDefault(); return; }
    }
    return;
  }
  if (e.key === 'g') { gPending = Date.now(); return; }
  if (e.key === '/') { e.preventDefault(); openSearch(); return; }
  if (e.key === 'c') { e.preventDefault(); openCapture(); return; }
  if (e.key === '?') { e.preventDefault(); showShortcuts(); return; }
  if (state.view && state.view.onKey) state.view.onKey(e);
}

async function init() {
  renderNav();
  applyTheme(localStorage.getItem('kc.theme') || 'auto');
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(localStorage.getItem('kc.theme') || 'auto'));
  $('#theme-btn').addEventListener('click', cycleTheme);
  $('#search-trigger').addEventListener('click', openSearch);
  $('#capture-btn').addEventListener('click', () => openCapture());
  $('#help-btn').addEventListener('click', showShortcuts);
  $('#nav-toggle').addEventListener('click', () => {
    if (window.innerWidth <= 900) { document.documentElement.classList.toggle('nav-open'); return; }
    const collapsed = document.documentElement.classList.toggle('nav-collapsed');
    localStorage.setItem('kc.nav', collapsed ? 'collapsed' : 'open');
    $('#nav-toggle').setAttribute('aria-expanded', String(!collapsed));
  });
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', (e) => {
    if (state.view && state.view.isDirty && state.view.isDirty()) { e.preventDefault(); e.returnValue = ''; }
  });
  try {
    state.meta = await api.meta();
  } catch (e) {
    $('#main').replaceChildren(h('div', { class: 'panel error-panel' }, h('h2', {}, '起動に失敗しました'), h('p', {}, e.message)));
    return;
  }
  await route();
  refreshSampleIndicator();
}

export { openCapture, route };
init();
