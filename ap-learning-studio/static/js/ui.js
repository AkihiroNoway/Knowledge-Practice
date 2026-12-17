// 共通UI部品: DOM生成、API呼出し、通知、ダイアログ、表、フォーム。
// すべての文字列は textContent で挿入し、HTML として解釈しない (XSS 対策)。

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v; // CSP 下でも有効な CSSOM 経由で設定
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export class ApiError extends Error {
  constructor(message, status, field) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

export async function api(method, path, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, opt);
  } catch (e) {
    throw new ApiError('サーバーに接続できません。アプリが起動しているか確認してください', 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok) {
    throw new ApiError((data && data.error) || `エラー (${res.status})`, res.status, data && data.field);
  }
  return data;
}

// ---- 通知 -------------------------------------------------------------
export function toast(message, kind = 'info') {
  const box = document.getElementById('toasts');
  const el = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, message);
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 8000 : 3500);
}

export function handleError(e) {
  console.error(e);
  toast(e.message || String(e), 'error');
}

// ---- ダイアログ ---------------------------------------------------------
export function openDialog(title, content, { wide = false, onClose } = {}) {
  const dlg = h('dialog', { class: wide ? 'dialog wide' : 'dialog', 'aria-label': title });
  const close = () => dlg.close();
  dlg.appendChild(h('div', { class: 'dialog-head' },
    h('h2', {}, title),
    h('button', { class: 'btn-icon', type: 'button', 'aria-label': '閉じる', title: '閉じる (Esc)', onclick: close }, '×')));
  const body = h('div', { class: 'dialog-body' });
  append(body, [content]);
  dlg.appendChild(body);
  dlg.addEventListener('close', () => {
    dlg.remove();
    if (onClose) onClose();
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  const first = dlg.querySelector('input, select, textarea, button:not(.btn-icon)');
  if (first) first.focus();
  return { dlg, close, body };
}

export function confirmDialog(title, message, okLabel = '実行', danger = false) {
  return new Promise((resolve) => {
    let result = false;
    const content = h('div', {},
      h('p', { class: 'confirm-msg' }, message),
      h('div', { class: 'form-actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => d.close() }, 'キャンセル'),
        h('button', { class: danger ? 'btn btn-danger' : 'btn btn-primary', type: 'button',
          onclick: () => { result = true; d.close(); } }, okLabel)));
    const d = openDialog(title, content, { onClose: () => resolve(result) });
  });
}

// ---- フォーム -------------------------------------------------------------
// fields: [{name, label, type, options, required, help, rows, min, max, value, full, detail}]
export function buildForm(fields, values = {}, { submitLabel = '保存', onSubmit, onCancel, extraActions = [] } = {}) {
  const form = h('form', { class: 'form', novalidate: true });
  const errorBox = h('div', { class: 'form-error', role: 'alert', hidden: true });
  form.appendChild(errorBox);
  const grid = h('div', { class: 'form-grid' });
  form.appendChild(grid);
  for (const f of fields) {
    const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`;
    const v = values[f.name] ?? f.value ?? '';
    let input;
    if (f.type === 'select') {
      input = h('select', { id, name: f.name, required: f.required });
      if (!f.required || f.placeholder) input.appendChild(h('option', { value: '' }, f.placeholder || '(未選択)'));
      for (const o of f.options) {
        const opt = h('option', { value: o.value }, o.label);
        if (o.group) opt.dataset.group = o.group;
        if (String(o.value) === String(v)) opt.selected = true;
        input.appendChild(opt);
      }
    } else if (f.type === 'textarea') {
      input = h('textarea', { id, name: f.name, rows: f.rows || 4, required: f.required, maxlength: f.max });
      input.value = v;
    } else if (f.type === 'multiselect') {
      input = multiSelect(id, f.name, f.options, Array.isArray(v) ? v : []);
    } else if (f.type === 'checkbox') {
      input = h('input', { id, name: f.name, type: 'checkbox', checked: v === true || v === 1 || v === '1' });
    } else {
      input = h('input', { id, name: f.name, type: f.type || 'text', required: f.required, min: f.min, max: f.max,
        maxlength: f.type === 'text' || !f.type ? f.maxlength : undefined, value: v, placeholder: f.placeholder || '' });
    }
    const row = h('div', { class: `form-row${f.full ? ' full' : ''}${f.detail ? ' detail-only' : ''}`, dataset: { field: f.name } },
      h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', title: '必須' }, ' *') : null),
      input,
      f.help ? h('div', { class: 'help' }, f.help) : null);
    grid.appendChild(row);
  }
  const actions = h('div', { class: 'form-actions' });
  if (onCancel) actions.appendChild(h('button', { type: 'button', class: 'btn', onclick: onCancel }, 'キャンセル'));
  for (const a of extraActions) actions.appendChild(a);
  actions.appendChild(h('button', { type: 'submit', class: 'btn btn-primary' }, submitLabel));
  form.appendChild(actions);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errorBox.hidden = true;
    form.querySelectorAll('.invalid').forEach((x) => x.classList.remove('invalid'));
    const data = readForm(form, fields);
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await onSubmit(data);
    } catch (e) {
      errorBox.textContent = e.message;
      errorBox.hidden = false;
      if (e.field) {
        const row = form.querySelector(`[data-field="${CSS.escape(e.field)}"]`);
        if (row) {
          row.classList.add('invalid');
          const ctl = row.querySelector('input, select, textarea');
          if (ctl) ctl.focus();
        }
      }
    } finally {
      btn.disabled = false;
    }
  });
  return form;
}

function multiSelect(id, name, options, selected) {
  const wrap = h('div', { class: 'multiselect', id, dataset: { name } });
  const filter = h('input', { type: 'search', placeholder: '絞り込み', class: 'ms-filter', 'aria-label': '候補を絞り込み' });
  const list = h('div', { class: 'ms-list', role: 'group' });
  for (const o of options) {
    const cb = h('input', { type: 'checkbox', value: o.value, checked: selected.includes(o.value) });
    list.appendChild(h('label', { class: 'ms-item', dataset: { text: o.label } }, cb, ' ', o.label));
  }
  filter.addEventListener('input', () => {
    const q = filter.value.trim();
    list.querySelectorAll('.ms-item').forEach((it) => { it.hidden = q && !it.dataset.text.includes(q); });
  });
  wrap.append(filter, list);
  return wrap;
}

export function readForm(form, fields) {
  const out = {};
  for (const f of fields) {
    if (f.type === 'multiselect') {
      const wrap = form.querySelector(`.multiselect[data-name="${f.name}"]`);
      out[f.name] = [...wrap.querySelectorAll('input[type=checkbox]:checked')].map((x) => Number(x.value));
      continue;
    }
    const el = form.elements[f.name];
    if (!el) continue;
    if (f.type === 'checkbox') out[f.name] = el.checked;
    else if (f.type === 'number') out[f.name] = el.value === '' ? null : Number(el.value);
    else out[f.name] = el.value;
  }
  return out;
}

// ---- 表 (並べ替え・キーボード操作) -----------------------------------------
// columns: [{key, label, render(row), sort(row) -> value, num}]
export function dataTable(columns, rows, { onOpen, emptyText = 'データがありません', initialSort, caption } = {}) {
  let sortKey = initialSort ? initialSort.key : null;
  let sortDir = initialSort ? initialSort.dir : 1;
  const table = h('table', { class: 'table' });
  if (caption) table.appendChild(h('caption', { class: 'sr-only' }, caption));
  const thead = h('thead');
  const tbody = h('tbody');
  table.append(thead, tbody);

  function renderHead() {
    clear(thead);
    const tr = h('tr');
    for (const c of columns) {
      const sortable = c.sort !== false;
      const th = h('th', { class: c.num ? 'num' : '', scope: 'col',
        'aria-sort': sortKey === c.key ? (sortDir > 0 ? 'ascending' : 'descending') : null });
      if (sortable) {
        th.appendChild(h('button', { type: 'button', class: 'th-sort', onclick: () => {
          if (sortKey === c.key) sortDir = -sortDir; else { sortKey = c.key; sortDir = 1; }
          renderHead(); renderBody();
        } }, c.label, sortKey === c.key ? (sortDir > 0 ? ' ▲' : ' ▼') : ''));
      } else th.textContent = c.label;
      tr.appendChild(th);
    }
    thead.appendChild(tr);
  }

  function value(c, r) {
    if (typeof c.sort === 'function') return c.sort(r);
    return r[c.key];
  }

  function renderBody() {
    clear(tbody);
    let data = rows.slice();
    if (sortKey) {
      const c = columns.find((x) => x.key === sortKey);
      data.sort((a, b) => {
        const va = value(c, a); const vb = value(c, b);
        if (va === vb) return 0;
        if (va === null || va === undefined || va === '') return 1;
        if (vb === null || vb === undefined || vb === '') return -1;
        return (va > vb ? 1 : -1) * sortDir;
      });
    }
    if (!data.length) {
      tbody.appendChild(h('tr', {}, h('td', { colspan: columns.length, class: 'empty' }, emptyText)));
      return;
    }
    for (const r of data) {
      const tr = h('tr', { tabindex: onOpen ? 0 : null, class: onOpen ? 'clickable' : '' });
      if (onOpen) {
        tr.addEventListener('click', (ev) => {
          if (ev.target.closest('button, a, input, select')) return;
          onOpen(r);
        });
        tr.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); onOpen(r); }
          else if (ev.key === 'ArrowDown' || ev.key === 'j') { ev.preventDefault(); tr.nextElementSibling?.focus(); }
          else if (ev.key === 'ArrowUp' || ev.key === 'k') { ev.preventDefault(); tr.previousElementSibling?.focus(); }
        });
      }
      for (const c of columns) {
        const v = c.render ? c.render(r) : r[c.key];
        const td = h('td', { class: c.num ? 'num' : '' });
        append(td, [v ?? '']);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }
  renderHead();
  renderBody();
  const wrap = h('div', { class: 'table-wrap' }, table);
  wrap.update = (newRows) => { rows = newRows; renderBody(); };
  return wrap;
}

// ---- 表示部品 ---------------------------------------------------------------
export function levelTag(value, enumList, prefix = 'lv') {
  const e = enumList.find((x) => x.value === value);
  return h('span', { class: `tag ${prefix}-${value}`, title: e ? e.desc : '' }, `${value} ${e ? e.label : ''}`);
}

export function sampleTag(row) {
  return row && row.is_sample ? h('span', { class: 'tag tag-sample', title: 'サンプルデータ(架空)' }, 'サンプル') : null;
}

export function pct(v, digits = 0) {
  if (v === null || v === undefined) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

export function meter(value, max = 1, label = '') {
  const ratio = value === null || value === undefined ? 0 : Math.max(0, Math.min(1, value / max));
  return h('span', { class: 'meter', role: 'img', 'aria-label': `${label} ${Math.round(ratio * 100)}%` },
    h('span', { class: 'meter-fill', style: `width:${(ratio * 100).toFixed(1)}%` }));
}

export function section(title, ...children) {
  return h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, title), ...children);
}

export function detail(...children) {
  return h('div', { class: 'detail-only' }, ...children);
}

export function kv(pairs) {
  const dl = h('dl', { class: 'kv' });
  for (const [k, v] of pairs) {
    dl.appendChild(h('dt', {}, k));
    const dd = h('dd');
    append(dd, [v ?? '—']);
    dl.appendChild(dd);
  }
  return dl;
}

export function multiline(text) {
  const wrap = h('div', { class: 'prose' });
  for (const para of String(text || '').split(/\n{2,}/)) {
    const p = h('p');
    const lines = para.split('\n');
    lines.forEach((ln, i) => { p.appendChild(document.createTextNode(ln)); if (i < lines.length - 1) p.appendChild(h('br')); });
    wrap.appendChild(p);
  }
  return wrap;
}

export function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function debounce(fn, ms = 250) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
