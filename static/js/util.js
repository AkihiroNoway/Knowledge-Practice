// 共通ユーティリティ: DOM 生成(常に textContent を使い XSS を防ぐ)、書式、ダイアログ、通知
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'style') el.style.cssText = v; // CSP 準拠のため CSSOM で設定
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function todayISO() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

export function fmtDate(v) {
  if (!v) return '';
  return String(v).slice(0, 10);
}

export function fmtDateTime(v) {
  if (!v) return '';
  return String(v).slice(0, 16).replace('T', ' ');
}

export function relDays(dateStr) {
  if (!dateStr) return null;
  const a = new Date(todayISO() + 'T00:00:00');
  const b = new Date(String(dateStr).slice(0, 10) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

export function dueLabel(dateStr) {
  const n = relDays(dateStr);
  if (n === null) return '';
  if (n < 0) return `${-n}日超過`;
  if (n === 0) return '今日';
  if (n === 1) return '明日';
  return `${n}日後`;
}

export function minutesLabel(m) {
  m = Number(m || 0);
  if (m < 60) return `${m}分`;
  const hh = Math.floor(m / 60), mm = m % 60;
  return mm ? `${hh}時間${mm}分` : `${hh}時間`;
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function parseTags(v) {
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v || '[]'); } catch { return []; }
}

// ---- 通知(トースト)
export function toast(message, kind = 'info', ms = 3500) {
  let box = $('#toasts');
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

// ---- モーダル
let modalStack = [];
export function openModal({ title, body, actions = [], wide = false, onClose }) {
  const root = $('#modal-root');
  const prevFocus = document.activeElement;
  const close = (result) => {
    overlay.remove();
    modalStack = modalStack.filter((m) => m !== entry);
    if (prevFocus && prevFocus.focus) prevFocus.focus();
    onClose && onClose(result);
  };
  const footer = h('div', { class: 'modal-actions' },
    actions.map((a) => h('button', {
      type: 'button', class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}`,
      onclick: () => (a.onClick ? a.onClick(close) : close(a.value)),
    }, a.label)));
  const dialog = h('div', { class: `modal ${wide ? 'modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', {}, title),
      h('button', { type: 'button', class: 'btn-icon', 'aria-label': '閉じる', onclick: () => close(undefined) }, '×')),
    h('div', { class: 'modal-body' }, body),
    actions.length ? footer : null);
  const overlay = h('div', { class: 'modal-overlay', onmousedown: (e) => { if (e.target === overlay) close(undefined); } }, dialog);
  const entry = { close, overlay };
  modalStack.push(entry);
  root.append(overlay);
  const focusable = dialog.querySelector('input, textarea, select, .btn-primary, button');
  if (focusable) focusable.focus();
  return entry;
}

export function closeTopModal() {
  const top = modalStack[modalStack.length - 1];
  if (top) { top.close(undefined); return true; }
  return false;
}

export function hasModal() { return modalStack.length > 0; }

export function confirmDialog(message, { title = '確認', okLabel = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    openModal({
      title,
      body: h('p', { class: 'confirm-message' }, message),
      actions: [
        { label: 'キャンセル', value: false },
        { label: okLabel, value: true, primary: !danger, danger },
      ],
      onClose: (v) => resolve(v === true),
    });
  });
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
