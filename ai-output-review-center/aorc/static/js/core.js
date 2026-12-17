/* 共通基盤: API通信、DOM生成、モーダル、トースト、ルーター、キーボード操作 */
"use strict";

const App = {
  meta: null,
  routes: [],
  current: null,
  dirty: false,
};

/* ---------------------------------------------------------------- DOM生成 */
// h("div", {class: "x", onclick: fn}, "text", child, [children])
// 文字列は必ずテキストノードとして挿入し、innerHTML は使わない(XSS対策)。
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k === "style") el.style.cssText = v; // CSSOM経由(CSPでインラインstyle属性を禁止しているため)
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else if (k === "selected") el.selected = !!v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  appendChildren(el, children);
  return el;
}
function appendChildren(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) appendChildren(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
function $(sel, root) { return (root || document).querySelector(sel); }
function $all(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

/* ---------------------------------------------------------------- 表示用ヘルパー */
function enumList(name) { return (App.meta && App.meta.enums[name]) || []; }
function lbl(name, key) {
  const e = enumList(name).find((x) => x.key === key);
  return e ? e.label : (key || "");
}
function fmtDate(s) {
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d)) return s;
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fno(n) { return "F-" + String(n).padStart(3, "0"); }
function sevEl(sev) { return h("span", { class: `sev sev-${sev}` }, lbl("severities", sev)); }
function statusEl(st) { return h("span", { class: `st st-${st}` }, lbl("finding_statuses", st)); }
function rtEl(t) { return h("span", { class: `rt rt-${t}`, title: t === "independent" ? "完成判定の根拠となるレビュー" : "参考情報(完成判定の根拠にならない)" }, lbl("review_types", t)); }
function sampleTag(isSample) { return isSample ? h("span", { class: "tag tag-sample", title: "サンプルデータ" }, "サンプル") : null; }
function truncate(s, n) { s = s || ""; return s.length > n ? s.slice(0, n) + "…" : s; }
function sampleMode() { return localStorage.getItem("aorc.sample") || "all"; }

/* ---------------------------------------------------------------- API */
async function api(method, path, body, opts) {
  const headers = { "X-AORC-Request": "1" };
  const reviewer = (App.meta && App.meta.settings && App.meta.settings.reviewer_name) || "";
  if (reviewer) headers["X-AORC-User"] = encodeURIComponent(reviewer);
  const init = { method, headers };
  if (opts && opts.raw) {
    init.body = body;
    headers["Content-Type"] = "application/octet-stream";
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    const err = new Error("サーバーに接続できません。アプリが起動しているか確認してください。");
    err.network = true;
    throw err;
  }
  const ct = res.headers.get("Content-Type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || `エラー(HTTP ${res.status})`);
    err.status = res.status;
    err.details = (data && data.details) || {};
    throw err;
  }
  return data;
}
function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") p.set(k, v);
  const s = p.toString();
  return s ? "?" + s : "";
}
function download(path) {
  // ダウンロードはGETのみ。ブラウザの通常遷移で保存させる。
  const a = h("a", { href: path, download: "" });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/* ---------------------------------------------------------------- トースト */
function toast(message, kind) {
  const root = $("#toast-root");
  const el = h("div", { class: "toast " + (kind || "") }, message);
  root.appendChild(el);
  setTimeout(() => el.remove(), kind === "error" ? 7000 : 3500);
}
function showError(e) {
  console.error(e);
  toast(e.message || String(e), "error");
}

/* ---------------------------------------------------------------- モーダル */
let modalStack = [];
function openModal({ title, body, footer, wide, onClose, initialFocus }) {
  const prevFocus = document.activeElement;
  const close = () => {
    backdrop.remove();
    modalStack = modalStack.filter((m) => m !== entry);
    if (onClose) onClose();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  };
  const titleId = "m-title-" + Math.random().toString(36).slice(2, 8);
  const modal = h("div", { class: "modal" + (wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-labelledby": titleId },
    h("div", { class: "m-head" }, h("h2", { id: titleId }, title),
      h("button", { type: "button", class: "btn btn-ghost", "aria-label": "閉じる", onclick: () => close() }, "閉じる Esc")),
    h("div", { class: "m-body" }, body),
    footer ? h("div", { class: "m-foot" }, footer) : null);
  const backdrop = h("div", { class: "modal-backdrop", onmousedown: (e) => { if (e.target === backdrop) close(); } }, modal);
  $("#modal-root").appendChild(backdrop);
  const entry = { close, el: modal };
  modalStack.push(entry);
  setTimeout(() => {
    const f = initialFocus ? $(initialFocus, modal) : $("input, select, textarea, button.btn-primary", modal.querySelector(".m-body")) || $("button", modal);
    if (f) f.focus();
  }, 0);
  return entry;
}
function topModal() { return modalStack[modalStack.length - 1]; }

function confirmDialog({ title, message, confirmLabel, danger, requireText }) {
  return new Promise((resolve) => {
    let done = false;
    const input = requireText ? h("input", { type: "text", "aria-label": "確認入力", autocomplete: "off" }) : null;
    const ok = h("button", { type: "button", class: "btn " + (danger ? "btn-danger" : "btn-primary") }, confirmLabel || "実行");
    const body = h("div", null,
      ...(Array.isArray(message) ? message : [message]).map((m) => (m instanceof Node ? m : h("p", { class: "pre" }, m))),
      input ? h("label", { class: "field" }, h("span", { class: "label" }, `確認のため「${requireText}」と入力してください`), input) : null);
    if (input) {
      ok.disabled = true;
      input.addEventListener("input", () => { ok.disabled = input.value !== requireText; });
    }
    const m = openModal({
      title, body,
      footer: [h("button", { type: "button", class: "btn", onclick: () => m.close() }, "キャンセル"), ok],
      onClose: () => { if (!done) resolve(false); },
      initialFocus: input ? "input" : "button.btn",
    });
    ok.addEventListener("click", () => { done = true; m.close(); resolve(input ? input.value : true); });
  });
}

/* ---------------------------------------------------------------- フォーム */
// フィールド定義からフォームを生成する。値の取得は readForm で行う。
function field(def, value) {
  const id = "f-" + def.name + "-" + Math.random().toString(36).slice(2, 7);
  let input;
  const common = { id, name: def.name, "aria-required": def.required ? "true" : null };
  if (def.type === "select") {
    input = h("select", common, (def.options || []).map((o) =>
      h("option", { value: o.key, selected: String(o.key) === String(value ?? def.default ?? "") }, o.label)));
  } else if (def.type === "textarea") {
    input = h("textarea", { ...common, class: def.className || "", rows: def.rows || 4, placeholder: def.placeholder || "", spellcheck: def.mono ? "false" : null }, value ?? "");
    input.value = value ?? "";
  } else if (def.type === "datalist") {
    const listId = id + "-list";
    input = h("input", { ...common, type: "text", list: listId, value: value ?? "", placeholder: def.placeholder || "", autocomplete: "off" });
    input._extra = h("datalist", { id: listId }, (def.options || []).map((o) => h("option", { value: o })));
  } else {
    input = h("input", { ...common, type: def.type || "text", value: value ?? "", placeholder: def.placeholder || "", autocomplete: "off" });
  }
  const wrap = h("label", { class: "field", for: id },
    h("span", { class: "label" }, def.label, def.required ? h("span", { class: "req" }, "必須") : null),
    input, input._extra || null, def.hint ? h("span", { class: "hint" }, def.hint) : null);
  wrap.dataset.field = def.name;
  return wrap;
}
function readForm(root) {
  const data = {};
  for (const el of $all("[name]", root)) {
    if (el.type === "checkbox") {
      if (!(el.name in data)) data[el.name] = [];
      if (el.checked) data[el.name].push(el.value);
    } else {
      data[el.name] = el.value;
    }
  }
  return data;
}
function markFieldError(root, e) {
  for (const el of $all(".is-invalid", root)) el.classList.remove("is-invalid");
  for (const el of $all(".field-error", root)) el.remove();
  const name = e && e.details && e.details.field;
  if (!name) return false;
  const input = $(`[name="${CSS.escape(name)}"]`, root);
  if (!input) return false;
  input.classList.add("is-invalid");
  input.parentElement.appendChild(h("div", { class: "field-error", role: "alert" }, e.message));
  input.focus();
  return true;
}

// モーダルフォーム: onSubmit(data) が例外を投げた場合は入力欄に表示して閉じない
function formModal({ title, fields, values, submitLabel, onSubmit, wide, extra, intro }) {
  const form = h("form", { novalidate: true },
    intro || null,
    fields.map((f) => Array.isArray(f) ? h("div", { class: "field-row" }, f.map((x) => field(x, values && values[x.name]))) : field(f, values && values[f.name])),
    extra || null);
  const submit = h("button", { type: "submit", class: "btn btn-primary" }, submitLabel || "保存");
  let m;
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    submit.disabled = true;
    try {
      await onSubmit(readForm(form), form);
      m.close();
    } catch (e) {
      if (!markFieldError(form, e)) showError(e);
    } finally {
      submit.disabled = false;
    }
  });
  m = openModal({
    title, wide, body: form,
    footer: [h("span", { class: "hint" }, "Ctrl+Enter で保存"),
      h("button", { type: "button", class: "btn", onclick: () => m.close() }, "キャンセル"),
      h("button", { type: "button", class: "btn btn-primary", onclick: () => form.requestSubmit() }, submitLabel || "保存")],
  });
  form.appendChild(h("button", { type: "submit", class: "hidden", tabindex: "-1", "aria-hidden": "true" }));
  return m;
}

/* ---------------------------------------------------------------- 並べ替え可能な表 */
// columns: [{key, label, sort?: key, num?: bool, render?: (row)=>node}]
function dataTable({ columns, rows, onRowClick, sortState, onSort, empty, rowClass }) {
  if (!rows.length) return h("div", { class: "table-wrap" }, h("div", { class: "empty" }, empty || "該当するデータはありません"));
  const thead = h("thead", null, h("tr", null, columns.map((c) => {
    const sortable = !!(c.sort && onSort);
    const active = sortable && sortState && sortState.sort === c.sort;
    const th = h("th", {
      class: (c.num ? "num " : "") + (sortable ? "sortable" : ""), scope: "col",
      tabindex: sortable ? "0" : null,
      "aria-sort": active ? (sortState.order === "asc" ? "ascending" : "descending") : null,
    }, c.label, active ? h("span", { class: "sort-ind", "aria-hidden": "true" }, sortState.order === "asc" ? "▲" : "▼") : null);
    if (sortable) {
      const go = () => onSort(c.sort);
      th.addEventListener("click", go);
      th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
    }
    return th;
  })));
  const tbody = h("tbody", null, rows.map((r) => {
    const tr = h("tr", { class: (onRowClick ? "clickable " : "") + (rowClass ? rowClass(r) : ""), tabindex: onRowClick ? "0" : null },
      columns.map((c) => h("td", { class: c.num ? "num" : "" }, c.render ? c.render(r) : (r[c.key] ?? ""))));
    if (onRowClick) {
      tr.addEventListener("click", (e) => { if (!e.target.closest("button, a, input, select")) onRowClick(r, e); });
      tr.addEventListener("keydown", (e) => {
        if (e.target !== tr) return;
        if (e.key === "Enter") { e.preventDefault(); onRowClick(r, e); }
        else if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); (tr.nextElementSibling || tr).focus(); }
        else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); (tr.previousElementSibling || tr).focus(); }
      });
    }
    return tr;
  }));
  return h("div", { class: "table-wrap" }, h("table", { class: "data" }, thead, tbody));
}
function toggleSort(state, key, defaultOrder) {
  if (state.sort === key) state.order = state.order === "asc" ? "desc" : "asc";
  else { state.sort = key; state.order = defaultOrder || "desc"; }
}

/* ---------------------------------------------------------------- ルーター */
function addRoute(pattern, handler, nav) {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "/?$");
  App.routes.push({ re, keys, handler, nav });
}
async function render() {
  const hash = location.hash.replace(/^#/, "") || "/";
  const [path, query] = hash.split("?");
  for (const r of App.routes) {
    const m = path.match(r.re);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    params.query = new URLSearchParams(query || "");
    for (const a of $all(".side-nav a")) a.classList.toggle("active", a.dataset.nav === r.nav);
    for (const mm of [...modalStack]) mm.close();
    const view = $("#view");
    App.current = { path, params };
    try {
      const node = await r.handler(params);
      if (App.current.path !== path) return; // 読み込み中に別画面へ遷移した
      clear(view);
      if (node) view.appendChild(node);
      const firstH = $("h1", view);
      document.title = (firstH ? firstH.textContent + " | " : "") + "AI Output Review Center";
    } catch (e) {
      clear(view);
      view.appendChild(h("div", { class: "panel" }, h("h1", null, "表示できません"), h("p", null, e.message),
        h("p", null, h("a", { href: "#/" }, "ダッシュボードへ戻る"))));
      if (!e.status || e.status >= 500) console.error(e);
    }
    return;
  }
  clear($("#view")).appendChild(h("div", { class: "panel" }, h("h1", null, "ページが見つかりません"), h("a", { href: "#/" }, "ダッシュボードへ")));
}
function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}
function rerender() { render(); }

/* ---------------------------------------------------------------- テーマ */
function applyTheme() {
  const t = localStorage.getItem("aorc.theme") || "auto";
  const dark = t === "dark" || (t === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.fs = localStorage.getItem("aorc.fs") || "medium";
  const btn = $("#theme-toggle");
  if (btn) btn.textContent = "テーマ: " + ({ auto: "自動", light: "ライト", dark: "ダーク" })[t];
}

/* ---------------------------------------------------------------- キーボード */
const SHORTCUTS = [
  ["/", "検索欄へ移動"],
  ["n", "新しい成果物を登録"],
  ["g → d / a / f / y / c / b / s", "ダッシュボード / 成果物 / 指摘一覧 / 分析 / 評価基準 / データ管理 / 設定"],
  ["[ / ]", "成果物詳細のタブを前後に切替"],
  ["1〜9", "成果物詳細のタブを番号で切替"],
  ["↑ ↓ (j / k)", "一覧の行を移動"],
  ["Enter", "選択中の行を開く"],
  ["Ctrl+Enter", "フォームを保存"],
  ["Ctrl+S", "レビュー作業画面で評価を保存"],
  ["Esc", "ダイアログを閉じる"],
  ["?", "このヘルプを表示"],
];
function showShortcuts() {
  openModal({
    title: "キーボードショートカット",
    body: h("table", { class: "kv shortcut-table" }, h("tbody", null, SHORTCUTS.map(([k, d]) => h("tr", null, h("td", null, h("kbd", null, k)), h("td", null, d))))),
  });
}
let gPending = 0;
function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}
function onKeydown(e) {
  const m = topModal();
  if (e.key === "Escape" && m) { e.preventDefault(); m.close(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    const form = m ? $("form", m.el) : (e.target.closest && e.target.closest("form"));
    if (form) { e.preventDefault(); form.requestSubmit(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
    const save = $("[data-save-shortcut]");
    if (save && !m) { e.preventDefault(); save.click(); }
    return;
  }
  if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || m) return;
  if (gPending && Date.now() - gPending < 1200) {
    gPending = 0;
    const map = { d: "#/", a: "#/artifacts", f: "#/findings", y: "#/analytics", c: "#/criteria", b: "#/data", s: "#/settings" };
    if (map[e.key]) { e.preventDefault(); go(map[e.key]); }
    return;
  }
  if (e.key === "g") { gPending = Date.now(); return; }
  if (e.key === "/") {
    const s = $("[data-search]");
    if (s) { e.preventDefault(); s.focus(); s.select(); }
  } else if (e.key === "?") {
    e.preventDefault(); showShortcuts();
  } else if (e.key === "n") {
    e.preventDefault(); go("#/artifacts/new");
  } else if (e.key === "[" || e.key === "]" || /^[1-9]$/.test(e.key)) {
    const tabs = $all(".tabs a");
    if (!tabs.length) return;
    const idx = tabs.findIndex((t) => t.classList.contains("active"));
    let next = idx;
    if (e.key === "[") next = Math.max(0, idx - 1);
    else if (e.key === "]") next = Math.min(tabs.length - 1, idx + 1);
    else next = Math.min(tabs.length - 1, Number(e.key) - 1);
    if (next !== idx) { e.preventDefault(); tabs[next].click(); }
  }
}
