// DOM 生成・ダイアログ・通知の共通部品
// 利用者の入力は必ず textContent で挿入し、innerHTML は使わない(XSS 対策)

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

export function add(el, ...children) {
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// ---- 通知 ----
let toastTimer = null;
export function toast(message, { type = 'info', action = null, duration = 5000 } = {}) {
  const box = document.getElementById('toast');
  clear(box);
  box.className = `toast show ${type}`;
  box.append(h('span', { text: message }));
  if (action) box.append(h('button', { type: 'button', class: 'btn small', text: action.label, on: { click: () => { hide(); action.run(); } } }));
  box.append(h('button', { type: 'button', class: 'btn small ghost', 'aria-label': '通知を閉じる', text: '×', on: { click: hide } }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, type === 'error' ? duration * 2 : duration);
  function hide() { box.className = 'toast'; }
}

// ---- モーダルダイアログ ----
// buttons: [{label, value, primary, danger}]。戻り値は押されたボタンの value(Esc は null)
const dialogStack = [];
export function openDialog({ title, body, buttons = [{ label: '閉じる', value: null }], wide = false, onOpen = null, beforeClose = null, id = null }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: `modal${wide ? ' wide' : ''}`, 'aria-labelledby': 'dlg-title-' + dialogStack.length, id });
    const titleEl = h('h2', { id: 'dlg-title-' + dialogStack.length, text: title });
    const footer = h('div', { class: 'modal-footer' });
    let result = null;
    const close = async (value) => {
      if (beforeClose) {
        const ok = await beforeClose(value);
        if (!ok) return;
      }
      result = value;
      dlg.close();
    };
    for (const b of buttons) {
      footer.append(h('button', {
        type: 'button',
        class: `btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}`,
        text: b.label,
        dataset: { value: String(b.value) },
        on: { click: () => close(typeof b.value === 'function' ? b.value() : b.value) },
      }));
    }
    dlg.append(h('div', { class: 'modal-header' }, titleEl, h('button', { type: 'button', class: 'btn ghost icon', 'aria-label': '閉じる', text: '×', on: { click: () => close(null) } })));
    dlg.append(h('div', { class: 'modal-body' }, body));
    dlg.append(footer);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    dlg.addEventListener('close', () => {
      dlg.remove();
      dialogStack.pop();
      resolve(result);
    });
    document.body.append(dlg);
    dialogStack.push(dlg);
    dlg.showModal();
    if (onOpen) onOpen(dlg, close);
    else {
      const first = dlg.querySelector('.modal-body input, .modal-body select, .modal-body textarea, .modal-footer .primary');
      if (first) first.focus();
    }
  });
}

export function isDialogOpen() {
  return dialogStack.length > 0;
}

export async function confirmDialog(message, { title = '確認', okLabel = 'OK', danger = false, detail = null } = {}) {
  const body = h('div', {}, h('p', { class: 'confirm-message', text: message }), detail ? h('p', { class: 'muted', text: detail }) : null);
  const v = await openDialog({ title, body, buttons: [{ label: 'キャンセル', value: false }, { label: okLabel, value: true, primary: !danger, danger }] });
  return v === true;
}

export function download(filename, text, mime = 'application/json') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function timestampForFile(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
