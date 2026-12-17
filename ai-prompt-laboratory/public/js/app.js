// アプリ本体: ルーティング・ヘッダー・キーボード操作・横断検索
import { state, loadData, loadHealth, setWorkspace } from './state.js';
import { $, $$, esc, toast, openModal, closeModal, truncate, showError } from './ui.js';
import * as dashboard from './views/dashboard.js';
import * as prompts from './views/prompts.js';
import * as experiments from './views/experiments.js';
import * as runs from './views/runs.js';
import * as compare from './views/compare.js';
import * as evaluation from './views/evaluation.js';
import * as analysis from './views/analysis.js';
import * as dataView from './views/data.js';
import * as help from './views/help.js';
import { providerLabel } from './core/constants.js';

const routes = [
  [/^\/?$/, 'dashboard', dashboard.render],
  [/^\/prompts$/, 'prompts', prompts.renderList],
  [/^\/prompts\/([\w-]+)$/, 'prompts', prompts.renderDetail],
  [/^\/experiments$/, 'experiments', experiments.renderList],
  [/^\/experiments\/([\w-]+)$/, 'experiments', experiments.renderDetail],
  [/^\/runs$/, 'runs', runs.renderList],
  [/^\/runs\/new$/, 'runs', runs.renderNew],
  [/^\/runs\/([\w-]+)$/, 'runs', runs.renderDetail],
  [/^\/compare$/, 'compare', compare.render],
  [/^\/evaluation$/, 'evaluation', evaluation.renderIndex],
  [/^\/blind\/([\w-]+)$/, 'evaluation', evaluation.renderBlind],
  [/^\/analysis$/, 'analysis', analysis.render],
  [/^\/data$/, 'data', dataView.render],
  [/^\/help$/, 'help', help.render],
];

let rendering = 0;

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs || '')) };
}

export async function route() {
  const token = ++rendering;
  const { path, query } = parseHash();
  const main = $('#main');
  closeModal(); // 画面遷移時に開いたままのダイアログを閉じる
  updateBanner();
  for (const [re, nav, fn] of routes) {
    const m = path.match(re);
    if (!m) continue;
    $$('.sidebar a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
    if (!state.data && nav !== 'data' && nav !== 'help') {
      main.innerHTML = `<div class="notice danger"><p><strong>データを読み込めません。</strong></p><p class="pre">${esc(state.loadError?.message || '')}</p><p><a href="#/data">データ管理</a>からバックアップを復元してください。</p></div>`;
      return;
    }
    try {
      await fn(main, { params: m.slice(1), query, refresh });
      if (token === rendering) document.title = `${$('h1', main)?.textContent || ''} | AI Prompt Laboratory`;
    } catch (e) {
      console.error(e);
      main.innerHTML = `<div class="notice danger"><p><strong>画面の表示中にエラーが発生しました。</strong></p><p class="pre">${esc(e.message)}</p></div>`;
    }
    return;
  }
  main.innerHTML = '<h1>ページが見つかりません</h1><p><a href="#/">ホームへ戻る</a></p>';
}

/** データを再読込して現在の画面を描き直す */
export async function refresh() {
  await loadData();
  await route();
}

function updateBanner() {
  const b = $('#ws-banner');
  $('#ws-select').value = state.ws;
  document.body.dataset.ws = state.ws;
  if (state.loadError) {
    b.hidden = false; b.className = 'ws-banner error';
    b.textContent = `データ読込エラー: ${state.loadError.message}`;
  } else if (state.ws === 'sample') {
    b.hidden = false; b.className = 'ws-banner';
    b.textContent = 'サンプルワークスペースを表示中です。ここでの操作は実データに影響しません(実データへ切り替えるにはヘッダーのワークスペースを変更)。';
  } else b.hidden = true;
  const foot = $('#sidebar-foot');
  const p = state.health?.providers || {};
  const apiList = ['openai', 'anthropic', 'google'].filter((k) => p[k]).map(providerLabel);
  foot.innerHTML = `<div>ワークスペース: <strong>${state.ws === 'sample' ? 'サンプル' : '実データ'}</strong></div><div>API連携: ${apiList.length ? esc(apiList.join('・')) : '未設定(手動記録)'}</div><div>v${esc(state.health?.version || '')}</div>`;
}

// ---- テーマ ----
function applyTheme(pref) {
  localStorage.setItem('apl.theme', pref);
  const dark = pref === 'dark' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themePref = pref;
  $('#theme-toggle').textContent = { auto: 'テーマ: 自動', light: 'テーマ: ライト', dark: 'テーマ: ダーク' }[pref];
}

// ---- 横断検索 ----
function searchAll(q) {
  const d = state.data;
  if (!d || !q.trim()) return [];
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...f) => { const h = f.join(' ').toLowerCase(); return terms.every((t) => h.includes(t)); };
  const out = [];
  for (const p of d.prompts) if (hit(p.title, p.taskType, (p.tags || []).join(' '), p.purpose)) out.push({ kind: 'プロンプト', label: p.title, href: `#/prompts/${p.id}` });
  for (const v of d.versions) if (hit(v.body, v.systemText, v.changeNote)) { const p = d.prompts.find((x) => x.id === v.promptId); out.push({ kind: '版', label: `${p?.title ?? ''} v${v.versionNo}`, href: `#/prompts/${v.promptId}?v=${v.id}` }); }
  for (const x of d.experiments) if (hit(x.title, x.objective, x.taskType)) out.push({ kind: '実験', label: x.title, href: `#/experiments/${x.id}` });
  for (const r of d.runs) if (hit(r.model, providerLabel(r.provider), r.output, r.notes)) out.push({ kind: '実行', label: `${providerLabel(r.provider)} ${r.model}: ${truncate(r.output, 50)}`, href: `#/runs/${r.id}` });
  for (const r of d.rubrics) if (hit(r.name, r.description)) out.push({ kind: 'ルーブリック', label: r.name, href: '#/evaluation' });
  return out.slice(0, 30);
}

function setupSearch() {
  const input = $('#global-search'), box = $('#search-results');
  let active = -1;
  const render = () => {
    const res = searchAll(input.value);
    active = -1;
    if (!input.value.trim()) { box.hidden = true; return; }
    box.innerHTML = res.length ? res.map((r, i) => `<a href="${esc(r.href)}" data-i="${i}" role="option"><span class="kind">${esc(r.kind)}</span>${esc(r.label)}</a>`).join('') : '<div class="muted" style="padding:8px">該当なし</div>';
    box.hidden = false;
  };
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    const items = $$('a', box);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((a, i) => a.classList.toggle('active', i === active));
      items[active].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const target = items[active >= 0 ? active : 0];
      if (target) { location.hash = target.getAttribute('href'); box.hidden = true; input.blur(); }
    } else if (e.key === 'Escape') { input.value = ''; box.hidden = true; input.blur(); }
  });
  box.addEventListener('click', () => { box.hidden = true; input.value = ''; });
  document.addEventListener('click', (e) => { if (!e.target.closest('.global-search')) box.hidden = true; });
}

// ---- キーボード操作 ----
const NAV_KEYS = { h: '#/', p: '#/prompts', e: '#/experiments', r: '#/runs', c: '#/compare', v: '#/evaluation', a: '#/analysis', d: '#/data', '?': '#/help' };
export function showShortcuts() {
  openModal({
    title: 'キーボード操作',
    body: `<table class="data-table"><tbody>
      <tr><td><kbd>/</kbd></td><td>横断検索にフォーカス</td></tr>
      <tr><td><kbd>g</kbd> → <kbd>h</kbd> <kbd>p</kbd> <kbd>e</kbd> <kbd>r</kbd> <kbd>c</kbd> <kbd>v</kbd> <kbd>a</kbd> <kbd>d</kbd></td><td>ホーム/プロンプト/実験/実行記録/比較/評価/分析/データ管理へ移動</td></tr>
      <tr><td><kbd>n</kbd></td><td>一覧画面で新規作成</td></tr>
      <tr><td><kbd>f</kbd></td><td>一覧画面の絞り込み欄にフォーカス</td></tr>
      <tr><td><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd></td><td>フォームを保存</td></tr>
      <tr><td><kbd>1</kbd>〜<kbd>9</kbd></td><td>評価画面: フォーカス中の観点に点数を付ける</td></tr>
      <tr><td><kbd>j</kbd> / <kbd>k</kbd></td><td>ブラインド評価: 次/前の回答</td></tr>
      <tr><td><kbd>Esc</kbd></td><td>ダイアログ・検索を閉じる</td></tr>
      <tr><td><kbd>?</kbd></td><td>この一覧を表示</td></tr></tbody></table>`,
  });
}

function setupKeys() {
  let gPressed = 0;
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t.closest('input:not([type=radio]):not([type=checkbox]), textarea, select, [contenteditable]');
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      const form = t.closest('form') || $('#modal form') || $('main form[data-primary]');
      if (form) { e.preventDefault(); form.requestSubmit(); }
      return;
    }
    if (typing || e.altKey || e.ctrlKey || e.metaKey || $('#modal').open) return;
    if (gPressed && Date.now() - gPressed < 1200 && NAV_KEYS[e.key]) { e.preventDefault(); location.hash = NAV_KEYS[e.key]; gPressed = 0; return; }
    gPressed = 0;
    if (e.key === 'g') { gPressed = Date.now(); return; }
    if (e.key === '/') { e.preventDefault(); $('#global-search').focus(); return; }
    if (e.key === '?') { e.preventDefault(); showShortcuts(); return; }
    if (e.key === 'n') { const b = $('main [data-shortcut="new"]'); if (b) { e.preventDefault(); b.click(); } return; }
    if (e.key === 'f') { const f = $('main [data-shortcut="filter"]'); if (f) { e.preventDefault(); f.focus(); } return; }
    if (e.key === 'j' || e.key === 'k') { const b = $(`main [data-shortcut="${e.key === 'j' ? 'next' : 'prev'}"]`); if (b) { e.preventDefault(); b.click(); } }
  });
}

async function init() {
  applyTheme(localStorage.getItem('apl.theme') || 'auto');
  $('#theme-toggle').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    const cur = localStorage.getItem('apl.theme') || 'auto';
    applyTheme(order[(order.indexOf(cur) + 1) % 3]);
  });
  $('#help-btn').addEventListener('click', showShortcuts);
  $('#ws-select').addEventListener('change', async (e) => {
    setWorkspace(e.target.value);
    closeModal();
    await loadData();
    toast(`ワークスペースを「${state.ws === 'sample' ? 'サンプル' : '実データ'}」に切り替えました`);
    if (location.hash.match(/^#\/(prompts|experiments|runs|blind)\/[\w-]+/)) location.hash = '#/';
    else route();
  });
  setupSearch();
  setupKeys();
  try { await loadHealth(); } catch (e) { showError(e); }
  await loadData();
  window.addEventListener('hashchange', route);
  await route();
}

init();
