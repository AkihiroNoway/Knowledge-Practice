// 画面共通ユーティリティ
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function fmtDate(iso, withTime = true) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  const s = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return withTime ? `${s} ${p(d.getHours())}:${p(d.getMinutes())}` : s;
}
/** <input type="datetime-local"> 用のローカル時刻文字列 */
export function toLocalInput(iso) {
  const d = iso ? new Date(iso) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fmtNum(x, digits = 1) {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return x.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function fmtMoney(x, currency = 'JPY') {
  if (x === null || x === undefined || !Number.isFinite(x)) return '—';
  return currency === 'USD' ? `$${x.toLocaleString('en-US', { maximumFractionDigits: 4 })}` : `${x.toLocaleString('ja-JP', { maximumFractionDigits: 2 })}円`;
}
export const truncate = (s, n = 80) => { const t = String(s ?? '').replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t; };

// ---- トースト ----
export function toast(message, type = 'info', ms = 3500) {
  const area = $('#toast-area');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = message;
  area.append(el);
  while (area.children.length > 3) area.firstElementChild.remove(); // 表示は最新3件まで
  setTimeout(() => el.remove(), type === 'error' ? ms * 2 : ms);
}

export function showError(e, prefix = '') {
  const details = e?.details?.length ? '\n' + e.details.slice(0, 8).join('\n') : '';
  toast((prefix ? prefix + ': ' : '') + (e?.message || String(e)) + details, 'error');
}

// ---- モーダル ----
let modalCleanup = null;
export function openModal({ title, body, wide = false, onOpen, footer }) {
  const dlg = $('#modal');
  dlg.className = wide ? 'modal modal-wide' : 'modal';
  dlg.innerHTML = `
    <div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="btn-icon" data-close aria-label="閉じる">×</button></div>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ''}`;
  dlg.setAttribute('aria-labelledby', 'modal-title');
  dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  if (!dlg.open) dlg.showModal();
  const first = dlg.querySelector('input:not([type=hidden]),select,textarea,button.btn-primary');
  if (first) first.focus();
  modalCleanup = onOpen ? onOpen(dlg) : null;
  return dlg;
}
export function closeModal() {
  const dlg = $('#modal');
  if (typeof modalCleanup === 'function') modalCleanup();
  modalCleanup = null;
  if (dlg.open) dlg.close();
  dlg.innerHTML = '';
}

export function confirmDialog({ title = '確認', message, okLabel = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; closeModal(); resolve(v); } };
    openModal({
      title,
      body: `<p class="pre">${esc(message)}</p>`,
      footer: `<button type="button" class="btn" data-cancel>キャンセル</button><button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(okLabel)}</button>`,
      onOpen: (dlg) => {
        dlg.querySelector('[data-ok]').addEventListener('click', () => finish(true));
        dlg.querySelector('[data-cancel]').addEventListener('click', () => finish(false));
        const onClose = () => finish(false);
        dlg.addEventListener('close', onClose, { once: true });
        dlg.querySelector('[data-ok]').focus();
      },
    });
  });
}

// ---- ダウンロード・コピー ----
export function download(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('クリップボードにコピーしました'); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('クリップボードにコピーしました'); } catch { toast('コピーできませんでした。手動で選択してください。', 'error'); }
    ta.remove();
  }
}

// ---- フォーム ----
export function formValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  }
  return out;
}
export const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

export function options(list, selected, { empty } = {}) {
  const items = list.map((x) => (typeof x === 'string' ? { id: x, label: x } : x));
  return (empty !== undefined ? `<option value="">${esc(empty)}</option>` : '') +
    items.map((x) => `<option value="${esc(x.id)}"${String(x.id) === String(selected ?? '') ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
}

// ---- 並べ替え可能な表 ----
/**
 * @param {object} cfg {id, columns:[{key,label,sort?:(row)=>any,render:(row)=>html,cls}], rows, state:{sortKey,sortDir}, onSort, rowAttr:(row)=>string, empty}
 */
export function table(cfg) {
  const { columns, state = {}, empty = 'データがありません' } = cfg;
  let rows = [...cfg.rows];
  const col = columns.find((c) => c.key === state.sortKey);
  if (col?.sort) {
    const dir = state.sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const x = col.sort(a), y = col.sort(b);
      if (x === y) return 0;
      if (x === null || x === undefined || x === '') return 1;
      if (y === null || y === undefined || y === '') return -1;
      return (typeof x === 'string' ? x.localeCompare(y, 'ja') : x - y) * dir;
    });
  }
  const head = columns.map((c) => {
    const active = c.key === state.sortKey;
    const aria = active ? ` aria-sort="${state.sortDir === 'asc' ? 'ascending' : 'descending'}"` : '';
    return c.sort
      ? `<th class="${c.cls || ''}"${aria}><button type="button" class="th-sort" data-sort="${esc(c.key)}">${esc(c.label)}<span class="sort-ind">${active ? (state.sortDir === 'asc' ? '▲' : '▼') : ''}</span></button></th>`
      : `<th class="${c.cls || ''}">${esc(c.label)}</th>`;
  }).join('');
  const body = rows.length
    ? rows.map((r) => `<tr ${cfg.rowAttr ? cfg.rowAttr(r) : ''}>${columns.map((c) => `<td class="${c.cls || ''}">${c.render(r)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${columns.length}" class="empty">${esc(empty)}</td></tr>`;
  return `<div class="table-wrap"><table class="data-table" ${cfg.id ? `id="${cfg.id}"` : ''}><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}
/** 並べ替えボタンのクリック処理を結びつける */
export function bindSort(root, state, rerender) {
  root.querySelectorAll('[data-sort]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.sort;
    if (state.sortKey === k) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
    else { state.sortKey = k; state.sortDir = 'desc'; }
    rerender();
  }));
}

/** 画面状態(検索条件・並べ替え)の保存。再起動後も復元する */
export function persistedState(key, defaults) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('apl.view.' + key) || '{}'); } catch { saved = {}; }
  const state = { ...defaults, ...saved };
  return new Proxy(state, {
    set(t, p, v) { t[p] = v; try { localStorage.setItem('apl.view.' + key, JSON.stringify(t)); } catch { /* 容量超過は無視 */ } return true; },
  });
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

/** 部分一致検索(空白区切りAND、大文字小文字無視) */
export function matches(query, ...fields) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = fields.map((f) => (Array.isArray(f) ? f.join(' ') : String(f ?? ''))).join(' ').toLowerCase();
  return q.split(/\s+/).every((t) => hay.includes(t));
}

export function badge(text, kind = '') { return `<span class="tag ${kind}">${esc(text)}</span>`; }

/** ページ見出し */
export function pageHead(title, actions = '', sub = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div><div class="actions">${actions}</div></div>`;
}
