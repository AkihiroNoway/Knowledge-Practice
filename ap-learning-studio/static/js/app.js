// アプリ本体: 状態管理、ルーティング、キーボード操作。
import { api, clear, h, handleError, openDialog, toast } from './ui.js';
import * as dashboard from './views/dashboard.js';
import * as plans from './views/plans.js';
import * as syllabus from './views/syllabus.js';
import * as concepts from './views/concepts.js';
import * as graph from './views/graph.js';
import * as books from './views/books.js';
import * as questions from './views/questions.js';
import * as reviews from './views/reviews.js';
import * as analytics from './views/analytics.js';
import * as sessions from './views/sessions.js';
import * as settings from './views/settings.js';
import * as search from './views/search.js';

export const state = {
  meta: null,
  settings: null,
  sample: localStorage.getItem('apls.sample') || 'include',
};

export const NAV = [
  { key: 'd', path: 'dashboard', label: 'ホーム', view: dashboard },
  { key: 'p', path: 'plans', label: '学習計画', view: plans },
  { key: 'r', path: 'reviews', label: '復習', view: reviews },
  { key: 's', path: 'syllabus', label: '知識体系', view: syllabus },
  { key: 'c', path: 'concepts', label: '概念・理解度', view: concepts },
  { key: 'm', path: 'map', label: '前提マップ', view: graph },
  { key: 'b', path: 'books', label: '参考書', view: books },
  { key: 'q', path: 'questions', label: '問題演習', view: questions },
  { key: 'a', path: 'analytics', label: '分析', view: analytics },
  { key: 'l', path: 'sessions', label: '学習記録', view: sessions },
  { key: 'o', path: 'settings', label: '設定・データ', view: settings },
];
const EXTRA = { search };

export function sampleParam() {
  return `sample=${state.sample}`;
}

export function go(path) {
  location.hash = `#/${path}`;
}

// ---- シラバス補助 -------------------------------------------------------------
export function nodeById(id) {
  return state.meta.nodes.find((n) => n.id === id);
}

export function nodeLabel(id) {
  if (!id) return '';
  const n = nodeById(id);
  if (!n) return id;
  if (n.level === 'minor') {
    const p = nodeById(n.parent_id);
    return `${n.code} ${p ? p.name + ' > ' : ''}${n.name}`;
  }
  if (n.level === 'middle') return `中${n.code} ${n.name}`;
  if (n.level === 'major') return `大${n.code} ${n.name}`;
  return n.name;
}

// levels: 選択肢に含める階層。小分類は全角スペースで字下げして階層を示す。
export function nodeOptions(levels = ['middle', 'minor']) {
  return state.meta.nodes.filter((n) => levels.includes(n.level)).map((n) => ({
    value: n.id,
    label: n.level === 'minor' && levels.length > 1 ? `\u3000${n.code} ${n.name}` : nodeLabel(n.id),
  }));
}

export function enumLabel(list, value) {
  const e = list.find((x) => x.value === value);
  return e ? e.label : String(value ?? '');
}

// ---- 設定の反映 ------------------------------------------------------------------
export function applySettings() {
  const s = state.settings;
  document.documentElement.dataset.theme = s.theme === 'dark' ? 'dark' : 'light';
  document.body.classList.toggle('density-compact', s.density !== 'detail');
  document.body.classList.toggle('density-detail', s.density === 'detail');
  const dbtn = document.getElementById('density-toggle');
  dbtn.textContent = s.density === 'detail' ? '表示: 詳細' : '表示: 簡潔';
  dbtn.setAttribute('aria-pressed', s.density === 'detail' ? 'true' : 'false');
  const sbtn = document.getElementById('sample-toggle');
  sbtn.textContent = { include: 'サンプル: 含む', exclude: 'サンプル: 除外', only: 'サンプル: のみ' }[state.sample];
}

export async function saveSettings(patch) {
  state.settings = await api('PUT', '/api/settings', patch);
  applySettings();
}

// ---- ルーティング ---------------------------------------------------------------
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [pathPart, queryPart] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query = Object.fromEntries(new URLSearchParams(queryPart || ''));
  return { parts, query };
}

let renderSeq = 0;
export async function render() {
  const seq = ++renderSeq;
  const { parts, query } = parseHash();
  const nav = NAV.find((n) => n.path === parts[0]);
  const view = nav ? nav.view : EXTRA[parts[0]];
  document.querySelectorAll('#nav a').forEach((a) => {
    const active = a.dataset.path === parts[0];
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const main = document.getElementById('main');
  if (!view) {
    clear(main).appendChild(h('p', {}, 'ページが見つかりません。'));
    return;
  }
  const container = h('div', { class: 'view' });
  try {
    await view.render(container, parts.slice(1), query);
    if (seq !== renderSeq) return; // 後から開始した描画を優先
    clear(main).appendChild(container);
    document.title = `${(nav && nav.label) || '検索'} - AP Learning Studio`;
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } catch (e) {
    if (seq !== renderSeq) return;
    clear(main).appendChild(h('div', { class: 'panel error-panel' }, h('h2', {}, '表示できませんでした'), h('p', {}, e.message)));
    handleError(e);
  }
}

export function refresh() {
  return render();
}

// ---- キーボード操作 ---------------------------------------------------------------
function isTyping(ev) {
  const t = ev.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

let gPending = false;
function onKey(ev) {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (isTyping(ev)) {
    if (ev.key === 'Escape') ev.target.blur();
    return;
  }
  if (gPending) {
    gPending = false;
    const n = NAV.find((x) => x.key === ev.key);
    if (n) { ev.preventDefault(); go(n.path); }
    return;
  }
  if (ev.key === 'g') { gPending = true; setTimeout(() => { gPending = false; }, 1200); return; }
  if (ev.key === '/') {
    ev.preventDefault();
    const local = document.querySelector('#main [data-search]');
    (local || document.getElementById('global-search')).focus();
    return;
  }
  if (ev.key === '?') { ev.preventDefault(); showHelp(); return; }
  if (ev.key === 'n') {
    const btn = document.querySelector('#main [data-new]');
    if (btn) { ev.preventDefault(); btn.click(); }
    return;
  }
  if (ev.key === 't') { ev.preventDefault(); toggleDensity(); }
}

export function showHelp() {
  const rows = [
    ['g → 文字', 'ページ移動 (' + NAV.map((n) => `${n.key}:${n.label}`).join(' / ') + ')'],
    ['/', '検索欄へ移動'],
    ['n', '新規登録 (一覧画面)'],
    ['t', '簡潔表示と詳細表示の切替'],
    ['↑ ↓ / j k', '表の行を移動'],
    ['Enter', '選択した行を開く'],
    ['0〜3', '復習画面で評価 (0 忘れた / 1 あいまい / 2 できた / 3 余裕)'],
    ['Esc', 'ダイアログを閉じる・入力欄から抜ける'],
    ['?', 'このヘルプ'],
  ];
  const tbl = h('table', { class: 'table' }, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('th', { scope: 'row' }, h('kbd', {}, k)), h('td', {}, v)))));
  openDialog('キーボード操作', tbl, { wide: true });
}

async function toggleDensity() {
  try {
    await saveSettings({ density: state.settings.density === 'detail' ? 'compact' : 'detail' });
  } catch (e) { handleError(e); }
}

// ---- 起動 ------------------------------------------------------------------------
function buildNav() {
  const nav = document.getElementById('nav');
  for (const n of NAV) {
    nav.appendChild(h('a', { href: `#/${n.path}`, dataset: { path: n.path }, title: `g → ${n.key}` },
      h('span', { class: 'nav-label' }, n.label), h('span', { class: 'nav-key', 'aria-hidden': 'true' }, n.key)));
  }
}

async function init() {
  buildNav();
  try {
    [state.meta, state.settings] = await Promise.all([api('GET', '/api/meta'), api('GET', '/api/settings')]);
  } catch (e) {
    clear(document.getElementById('main')).appendChild(h('div', { class: 'panel error-panel' },
      h('h2', {}, '起動できませんでした'), h('p', {}, e.message)));
    return;
  }
  document.getElementById('app-version').textContent = `v${state.meta.app_version} / シラバス ${state.meta.syllabus_version}`;
  applySettings();
  document.getElementById('density-toggle').addEventListener('click', toggleDensity);
  document.getElementById('theme-toggle').addEventListener('click', async () => {
    try { await saveSettings({ theme: state.settings.theme === 'dark' ? 'light' : 'dark' }); } catch (e) { handleError(e); }
  });
  document.getElementById('sample-toggle').addEventListener('click', () => {
    state.sample = { include: 'exclude', exclude: 'only', only: 'include' }[state.sample];
    localStorage.setItem('apls.sample', state.sample);
    applySettings();
    toast({ include: 'サンプルデータを含めて表示します', exclude: '実データのみ表示します', only: 'サンプルデータのみ表示します' }[state.sample]);
    render();
  });
  document.getElementById('help-button').addEventListener('click', showHelp);
  document.getElementById('global-search-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = document.getElementById('global-search').value.trim();
    if (q) go(`search?q=${encodeURIComponent(q)}`);
  });
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', render);
  render();
}

init();
