/* AI Research Workbench フロントエンド(依存ライブラリなし)
   - すべての動的文字列は esc() でエスケープしてから HTML に埋め込む。
   - 画面状態(検索語・絞り込み・並べ替え・表示テーマ)は localStorage に保存し、再起動後も復元する。 */
"use strict";

const esc = window.MiniMarkdown.escape;
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const KIND_DESC = {
  "事実": "観察・記録により真偽を確認できる記述",
  "引用": "原文をそのまま写した記述(所在を明記する)",
  "推測": "根拠から推し量った、未確認の記述",
  "仮説": "これから検証する命題",
  "解釈": "事実に対する筆者の意味付け",
  "提案": "推奨・提言・行動案",
};

const TABS = [
  { id: "overview", label: "概要", key: "1" },
  { id: "questions", label: "RQ", key: "2", count: "questions" },
  { id: "hypotheses", label: "仮説・検証計画", key: "3", count: "hypotheses" },
  { id: "sources", label: "情報源", key: "4", count: "sources" },
  { id: "evidence", label: "エビデンス", key: "5", count: "evidence" },
  { id: "claims", label: "主張と根拠", key: "6", count: "claims" },
  { id: "challenges", label: "反証・代替仮説", key: "7", count: "challenges" },
  { id: "conflicts", label: "矛盾・相違点", key: "8", count: "conflicts" },
  { id: "ai", label: "AI比較", key: "9", count: "ai_comparisons" },
  { id: "report", label: "レポート", key: "0", count: "report_sections" },
  { id: "checks", label: "検査", key: "c" },
  { id: "trash", label: "ゴミ箱" },
];

const ENTITY_TAB = {
  questions: "questions", hypotheses: "hypotheses", sources: "sources", evidence: "evidence", claims: "claims",
  links: "claims", challenges: "challenges", conflicts: "conflicts", ai_comparisons: "ai", ai_responses: "ai",
  report_sections: "report", projects: "overview",
};

const S = {
  schema: null, projects: [], bundle: null, pid: null, tab: "overview", view: "home",
  ui: loadUI(), aiStatus: null, cursor: -1, dialogOpen: false,
};

function loadUI() {
  try {
    return Object.assign({ lists: {}, theme: "auto", selected: {}, reportOpts: null }, JSON.parse(localStorage.getItem("arw-ui") || "{}"));
  } catch (e) {
    return { lists: {}, theme: "auto", selected: {}, reportOpts: null };
  }
}
function saveUI() {
  try { localStorage.setItem("arw-ui", JSON.stringify(S.ui)); } catch (e) { /* 保存できなくても動作は継続 */ }
}

/* ------------------------------------------------------------------ API */
async function api(method, path, body, opts) {
  opts = opts || {};
  const headers = { "X-Workbench": "1" };
  let payload;
  if (opts.raw) {
    payload = body;
    Object.assign(headers, opts.headers || {});
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch("/api" + path, { method: method, headers: headers, body: payload });
  } catch (e) {
    const err = new Error("サーバーに接続できません。アプリが起動しているか確認してください");
    err.network = true;
    throw err;
  }
  const ct = res.headers.get("Content-Type") || "";
  const data = ct.indexOf("json") >= 0 ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new Error((data && data.error) || "HTTP " + res.status);
    err.status = res.status;
    err.errors = data && data.errors;
    throw err;
  }
  return data;
}

/* ------------------------------------------------------------------ 共通 UI */
function toast(msg, type, action) {
  const el = document.createElement("div");
  el.className = "toast " + (type || "");
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.textContent = msg;
  if (action) {
    const b = document.createElement("button");
    b.className = "btn small";
    b.style.marginLeft = "10px";
    b.textContent = action.label;
    b.addEventListener("click", () => { action.run(); el.remove(); });
    el.appendChild(b);
  }
  $("#toast-root").appendChild(el);
  setTimeout(() => el.remove(), action ? 9000 : 4500);
}

function showError(e) {
  if (e && e.errors) {
    const msgs = Object.keys(e.errors).map((k) => e.errors[k]);
    toast((e.message || "エラー") + ": " + msgs.join(" / "), "error");
  } else {
    toast((e && e.message) || String(e), "error");
  }
}

function kindTag(kind) {
  if (!kind) return "";
  return '<span class="kind" data-kind="' + esc(kind) + '" title="' + esc(KIND_DESC[kind] || "") + '">' + esc(kind) + "</span>";
}
function sampleTag(p) {
  return p && p.is_sample ? '<span class="tag sample" title="操作説明用のサンプルデータです">サンプル</span>' : '<span class="tag real">実データ</span>';
}
function clip(text, n) {
  text = String(text == null ? "" : text);
  return text.length > n ? text.slice(0, n - 1) + "…" : text;
}
function fmtDate(iso) {
  return iso ? String(iso).replace("T", " ").slice(0, 16) : "";
}
function byId(entity) {
  const m = {};
  ((S.bundle && S.bundle[entity]) || []).forEach((r) => { m[r.id] = r; });
  return m;
}
function fieldsOf(entity) { return S.schema.entities[entity].fields; }
function fieldDef(entity, name) { return fieldsOf(entity).find((f) => f.name === name); }
function choices(entity, name) { return (fieldDef(entity, name) || {}).choices || []; }
function legendHtml() {
  return '<div class="legend" aria-label="記述区分の凡例"><span>記述区分:</span>' +
    S.schema.statement_kinds.map((k) => kindTag(k) + '<span class="small">' + esc(KIND_DESC[k]) + "</span>").join("") + "</div>";
}
function linkStatusHtml(s) {
  const st = s.link_status || "未確認";
  if (!s.url) return '<span class="muted">-</span>';
  const cls = { "正常": "st-ok", "リダイレクト": "st-ok", "リンク切れ": "st-bad", "エラー": "st-warn", "到達不能": "st-warn" }[st] || "muted";
  return '<span class="' + cls + '" title="' + esc(s.link_detail || "") + '">' + esc(st) + "</span>";
}

/* ------------------------------------------------------------------ ダイアログ */
function openDialog(opts) {
  // opts: {title, body(html), wide, buttons:[{label, cls, action, left}], onOpen(el), onClose, isDirty}
  const root = $("#dialog-root");
  const prevFocus = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML =
    '<div class="dialog ' + (opts.wide ? "wide" : "") + '" role="dialog" aria-modal="true" aria-labelledby="dlg-title">' +
    '<header><h2 id="dlg-title">' + esc(opts.title) + '</h2><button type="button" class="btn ghost close" data-dlg="close" aria-label="閉じる">閉じる (Esc)</button></header>' +
    '<div class="content">' + opts.body + "</div>" +
    (opts.buttons && opts.buttons.length ? "<footer><div class=\"left\"></div></footer>" : "") +
    "</div>";
  const footer = $("footer", overlay);
  (opts.buttons || []).forEach((b) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn " + (b.cls || "");
    btn.textContent = b.label;
    btn.addEventListener("click", () => b.action(close));
    if (b.left) $(".left", footer).appendChild(btn); else footer.appendChild(btn);
  });
  function close(force) {
    if (!force && opts.isDirty && opts.isDirty() && !window.confirm("変更が保存されていません。閉じてよろしいですか?")) return;
    overlay.remove();
    S.dialogOpen = $$(".overlay").length > 0;
    if (opts.onClose) opts.onClose();
    if (prevFocus && prevFocus.focus) prevFocus.focus();
  }
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  $('[data-dlg="close"]', overlay).addEventListener("click", () => close());
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && opts.onSubmit) { e.preventDefault(); opts.onSubmit(close); }
    if (e.key === "Tab") trapFocus(e, overlay);
  });
  root.appendChild(overlay);
  S.dialogOpen = true;
  if (opts.onOpen) opts.onOpen(overlay, close);
  const first = $("input:not([type=hidden]), select, textarea", $(".content", overlay)) || $("button", overlay);
  if (first) first.focus();
  return { el: overlay, close: close };
}
function trapFocus(e, root) {
  const items = $$("a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex='-1'])", root)
    .filter((x) => x.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
function confirmDialog(title, message, okLabel) {
  return new Promise((resolve) => {
    let done = false;
    openDialog({
      title: title, body: "<p>" + esc(message).replace(/\n/g, "<br>") + "</p>",
      buttons: [
        { label: "キャンセル", action: (close) => { done = true; resolve(false); close(true); } },
        { label: okLabel || "実行", cls: "primary", action: (close) => { done = true; resolve(true); close(true); } },
      ],
      onClose: () => { if (!done) resolve(false); },
    });
  });
}

/* ------------------------------------------------------------------ 汎用フォーム */
const HIDDEN_FIELDS = {
  sources: ["file_id", "file_name", "link_status", "link_checked_at", "link_detail"],
  links: ["target_type", "target_id"],
  challenges: ["target_type", "target_id"],
};

function refOptions(refEntity, current, selfId) {
  const rows = (S.bundle && S.bundle[refEntity]) || [];
  const tf = S.schema.entities[refEntity].title_field;
  let html = '<option value="">(未選択)</option>';
  rows.forEach((r) => {
    if (selfId && r.id === selfId) return;
    const label = (refEntity === "evidence" ? "[" + r.kind + "] " : "") + "#" + r.id + " " + clip(r[tf], 70);
    html += '<option value="' + r.id + '"' + (String(current) === String(r.id) ? " selected" : "") + ">" + esc(label) + "</option>";
  });
  return html;
}

function targetOptions(row, allowProject) {
  const cur = row.target_type && row.target_id ? row.target_type + ":" + row.target_id : (row.target_type === "project" ? "project:" : "");
  let html = '<option value="">(未選択)</option>';
  if (allowProject) html += '<option value="project:"' + (cur === "project:" ? " selected" : "") + ">テーマ全体</option>";
  html += '<optgroup label="主張">';
  (S.bundle.claims || []).forEach((c) => {
    const v = "claim:" + c.id;
    html += '<option value="' + v + '"' + (cur === v ? " selected" : "") + ">" + esc("主張#" + c.id + " [" + c.kind + "] " + clip(c.text, 60)) + "</option>";
  });
  html += '</optgroup><optgroup label="仮説">';
  (S.bundle.hypotheses || []).forEach((h) => {
    const v = "hypothesis:" + h.id;
    html += '<option value="' + v + '"' + (cur === v ? " selected" : "") + ">" + esc("仮説#" + h.id + " " + clip(h.statement, 60)) + "</option>";
  });
  return html + "</optgroup>";
}

function fieldHtml(entity, f, value, row) {
  const id = "f-" + f.name;
  const req = f.required ? '<span class="req">必須</span>' : "";
  const v = value == null ? "" : value;
  let input;
  if (f.type === "enum" && f.name === "kind" && (entity === "claims" || entity === "evidence")) {
    input = '<div class="kind-picker" role="radiogroup" aria-label="記述区分">' + f.choices.map((c) =>
      '<label title="' + esc(KIND_DESC[c]) + '"><input type="radio" name="kind" value="' + esc(c) + '"' + (v === c ? " checked" : "") + "> " + kindTag(c) + "</label>").join("") +
      '</div><span class="hint" id="kind-hint">' + esc(KIND_DESC[v] || "記述の性質を選んでください") + "</span>";
    return '<div class="field full" data-field="kind"><label>' + esc(f.label) + req + "</label>" + input + '<span class="err"></span></div>';
  }
  if (f.type === "enum") {
    input = '<select id="' + id + '" name="' + f.name + '">' + (f.required ? "" : '<option value="">(未選択)</option>') +
      f.choices.map((c) => '<option value="' + esc(c) + '"' + (v === c ? " selected" : "") + ">" +
        esc(f.name === "reliability" ? (S.schema.reliability_labels[c] || c) : c) + "</option>").join("") + "</select>";
  } else if (f.type === "ref") {
    input = '<select id="' + id + '" name="' + f.name + '">' + refOptions(f.ref, v, f.ref === entity ? row && row.id : null) + "</select>";
  } else if (f.type === "bool") {
    return '<div class="field check" data-field="' + f.name + '"><input type="checkbox" id="' + id + '" name="' + f.name + '"' + (v ? " checked" : "") + '><label for="' + id + '">' + esc(f.label) + '</label><span class="err"></span></div>';
  } else if (f.type === "longtext") {
    const rows = f.name === "response" || f.name === "body" ? 10 : 4;
    input = '<textarea id="' + id + '" name="' + f.name + '" rows="' + rows + '" maxlength="' + (f.max_len || "") + '">' + esc(v) + "</textarea>";
  } else if (f.type === "int") {
    input = '<input type="number" id="' + id + '" name="' + f.name + '" value="' + esc(v) + '"' +
      (f.min != null ? ' min="' + f.min + '"' : "") + (f.max != null ? ' max="' + f.max + '"' : "") + ">";
  } else {
    const ph = f.type === "date" ? "YYYY-MM-DD(年のみ・年月のみも可)" : f.type === "url" ? "https://" : "";
    input = '<input type="' + (f.type === "url" ? "url" : "text") + '" id="' + id + '" name="' + f.name + '" value="' + esc(v) + '" placeholder="' + esc(ph) + '"' +
      (f.max_len ? ' maxlength="' + f.max_len + '"' : "") + ">";
  }
  const full = f.type === "longtext" || ["title", "statement", "text", "topic", "url"].indexOf(f.name) >= 0;
  return '<div class="field ' + (full ? "full" : "") + '" data-field="' + f.name + '"><label for="' + id + '">' + esc(f.label) + req + "</label>" + input + '<span class="err"></span></div>';
}

function openForm(entity, row, opts) {
  opts = opts || {};
  const isNew = !row || !row.id;
  row = Object.assign({}, opts.defaults || {}, row || {});
  if (isNew) fieldsOf(entity).forEach((f) => { if (row[f.name] === undefined && f.default != null) row[f.name] = f.default; });
  const hidden = (HIDDEN_FIELDS[entity] || []).concat(opts.hide || []);
  let body = "";
  if (S.bundle && S.bundle.project && S.bundle.project.is_sample && entity !== "projects") {
    body += '<div class="banner sample">サンプルテーマのデータです。実データとは区別して扱われます。</div>';
  }
  body += '<form class="form-grid" novalidate>';
  if (entity === "links" || entity === "challenges") {
    body += '<div class="field full" data-field="target_id"><label for="f-target">対象(主張・仮説)<span class="req">' + (entity === "links" ? "必須" : "") + "</span></label>" +
      '<select id="f-target" name="__target">' + targetOptions(row, entity === "challenges") + '</select><span class="err"></span></div>';
  }
  fieldsOf(entity).forEach((f) => {
    if (hidden.indexOf(f.name) >= 0) return;
    if (entity === "report_sections" && f.name === "claim_ids") return;
    body += fieldHtml(entity, f, row[f.name], row);
  });
  if (entity === "report_sections") {
    const sel = parseIds(row.claim_ids);
    body += '<div class="field full" data-field="claim_ids"><label>この節で引用する主張</label><div class="claim-picks claim-box">' +
      ((S.bundle.claims || []).map((c) => '<label class="pick-row"><input type="checkbox" name="__claim" value="' + c.id + '"' +
        (sel.indexOf(c.id) >= 0 ? " checked" : "") + "> " + kindTag(c.kind) + " <span>#" + c.id + " " + esc(clip(c.text, 90)) +
        ' <span class="muted small">(' + esc(c.status) + ")</span></span></label>").join("") || '<span class="muted">主張がまだありません</span>') +
      '</div><span class="hint">未確認の主張を引用すると検査で警告されます</span><span class="err"></span></div>';
  }
  if (entity === "sources") {
    body += '<div class="field full"><label for="f-pdf">PDFの添付(50MBまで)</label><input type="file" id="f-pdf" accept="application/pdf,.pdf">' +
      '<span class="hint" id="pdf-state">' + (row.file_id ? '添付済み: <a href="/api/files/' + esc(row.file_id) + '" target="_blank" rel="noopener">' + esc(row.file_name || "PDF") + "</a>" : "未添付") + "</span></div>";
    if (row.id && row.url) {
      body += '<div class="field full"><label>リンク状態</label><div>' + linkStatusHtml(row) + ' <span class="muted small">' + esc(row.link_detail || "") + " " + esc(fmtDate(row.link_checked_at)) + "</span></div></div>";
    }
  }
  body += "</form>";
  if (!isNew) body += '<p class="muted small">ID ' + row.id + " / 作成 " + esc(fmtDate(row.created_at)) + " / 更新 " + esc(fmtDate(row.updated_at)) + "</p>";

  let initial = null;
  let pendingFile = null;
  const label = S.schema.entities[entity].label;
  const buttons = [];
  if (!isNew) buttons.push({ label: "削除(ゴミ箱へ)", cls: "danger", left: true, action: (close) => removeItem(entity, row, close) });
  buttons.push({ label: "キャンセル", action: (close) => close() });
  buttons.push({ label: isNew ? "登録 (Ctrl+Enter)" : "保存 (Ctrl+Enter)", cls: "primary", action: (close) => submit(close) });

  const dlg = openDialog({
    title: (opts.title || label) + (isNew ? " の新規登録" : " の編集"), body: body, wide: entity === "ai_responses" || entity === "report_sections",
    buttons: buttons, isDirty: () => initial !== null && serialize() !== initial, onSubmit: (close) => submit(close),
    onOpen: (el) => {
      $$('input[name="kind"]', el).forEach((r) => r.addEventListener("change", () => { $("#kind-hint", el).textContent = KIND_DESC[r.value]; }));
      const pdf = $("#f-pdf", el);
      if (pdf) pdf.addEventListener("change", () => {
        pendingFile = pdf.files[0] || null;
        if (pendingFile) {
          $("#pdf-state", el).textContent = "保存時にアップロード: " + pendingFile.name + " (" + Math.round(pendingFile.size / 1024) + "KB)";
          const t = $("#f-title", el);
          if (t && !t.value) t.value = pendingFile.name.replace(/\.pdf$/i, "");
          const st = $("#f-source_type", el);
          if (st && isNew) st.value = "PDF資料";
        }
      });
      setTimeout(() => { initial = serialize(); }, 0);
    },
  });
  const form = $("form", dlg.el);

  function serialize() { return JSON.stringify(collect()); }
  function collect() {
    const data = {};
    fieldsOf(entity).forEach((f) => {
      if (hidden.indexOf(f.name) >= 0) return;
      if (f.type === "bool") { const el = form.elements[f.name]; if (el) data[f.name] = el.checked ? 1 : 0; return; }
      if (f.name === "kind" && (entity === "claims" || entity === "evidence")) {
        const c = $('input[name="kind"]:checked', form); data.kind = c ? c.value : null; return;
      }
      const el = form.elements[f.name];
      if (el) data[f.name] = el.value === "" ? null : el.value;
    });
    if (entity === "links" || entity === "challenges") {
      const v = form.elements.__target.value;
      if (v) { const p = v.split(":"); data.target_type = p[0]; data.target_id = p[1] ? +p[1] : null; }
      else if (entity === "links") { data.target_type = null; data.target_id = null; }
      else { data.target_type = "project"; data.target_id = null; }
    }
    if (entity === "report_sections") {
      data.claim_ids = $$('input[name="__claim"]:checked', form).map((x) => x.value).join(", ") || null;
    }
    Object.keys(opts.fixed || {}).forEach((k) => { data[k] = opts.fixed[k]; });
    return data;
  }
  function showErrors(errors) {
    $$(".field", form).forEach((f) => { f.classList.remove("invalid"); const e = $(".err", f); if (e) e.textContent = ""; });
    let first = null;
    Object.keys(errors || {}).forEach((k) => {
      const f = $('.field[data-field="' + k + '"]', form);
      if (f) { f.classList.add("invalid"); $(".err", f).textContent = errors[k]; first = first || f; }
    });
    if (first) { const i = $("input,select,textarea", first); if (i) i.focus(); }
  }
  let busy = false;
  async function submit(close) {
    if (busy) return;
    busy = true;
    try {
      const data = collect();
      if (pendingFile) {
        if (pendingFile.size > 50 * 1024 * 1024) throw Object.assign(new Error("PDFが大きすぎます(50MBまで)"), {});
        const buf = await pendingFile.arrayBuffer();
        const up = await api("POST", "/projects/" + S.pid + "/files", buf, {
          raw: true, headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(pendingFile.name) },
        });
        data.file_id = up.file_id;
        data.file_name = up.file_name;
        if (up.duplicate_of && up.duplicate_of.length) toast("同じ内容のPDFが既に登録されています", "");
      }
      let saved;
      if (entity === "projects") {
        saved = isNew ? await api("POST", "/projects", data) : await api("PATCH", "/projects/" + row.id, data);
      } else if (isNew) {
        saved = await api("POST", "/projects/" + S.pid + "/" + entity, data);
      } else {
        saved = await api("PATCH", "/" + entity + "/" + row.id, data);
      }
      close(true);
      toast(label + "を" + (isNew ? "登録" : "保存") + "しました", "ok");
      if (opts.onSaved) await opts.onSaved(saved); else await refresh();
    } catch (e) {
      if (e.errors) showErrors(e.errors);
      showError(e);
    } finally {
      busy = false;
    }
  }
  return dlg;
}

async function removeItem(entity, row, closeDialog) {
  const label = S.schema.entities[entity].label;
  const ok = await confirmDialog(label + "の削除", "この" + label + "をゴミ箱へ移動します。ゴミ箱からいつでも復元できます。", "ゴミ箱へ移動");
  if (!ok) return;
  try {
    if (entity === "projects") await api("DELETE", "/projects/" + row.id);
    else await api("DELETE", "/" + entity + "/" + row.id);
    if (closeDialog) closeDialog(true);
    toast(label + "をゴミ箱へ移動しました", "ok", { label: "元に戻す", run: () => restoreItem(entity, row.id) });
    if (entity === "projects") { location.hash = "#/"; await loadProjects(); renderSidebar(); }
    else await refresh();
  } catch (e) { showError(e); }
}
async function restoreItem(entity, id) {
  try {
    await api("POST", "/" + entity + "/" + id + "/restore");
    toast("復元しました", "ok");
    await loadProjects();
    renderSidebar();
    await refresh();
  } catch (e) { showError(e); }
}

/* ------------------------------------------------------------------ 汎用一覧 */
function parseIds(text) {
  return String(text || "").split(/[,\s、]+/).filter((x) => /^\d+$/.test(x)).map(Number);
}

const NOWRAP = new Set(["id", "kind", "status", "level", "priority", "reliability", "link_status", "published_date", "verified", "sup", "used",
  "links", "severity", "role", "due_date", "updated_at", "is_sample", "hyp", "source_type", "entity"]);

function renderList(container, cfg) {
  // cfg: {key, rows, columns:[{key,label,render,sort,num}], filters:[{name,label,options:[[value,label]]|fn}], search(row)->text,
  //       onOpen(row), toolbar(html), empty, defaultSort}
  const st = S.ui.lists[cfg.key] = Object.assign({ q: "", f: {}, sort: cfg.defaultSort || null }, S.ui.lists[cfg.key] || {});
  let html = '<div class="toolbar"><input type="search" class="list-q" placeholder="絞り込み検索 ( / )" aria-label="一覧を絞り込み" value="' + esc(st.q) + '">';
  (cfg.filters || []).forEach((flt) => {
    html += '<select class="list-f" data-name="' + esc(flt.name) + '" aria-label="' + esc(flt.label) + '"><option value="">' + esc(flt.label) + ": すべて</option>" +
      flt.options.map((o) => '<option value="' + esc(o[0]) + '"' + (String(st.f[flt.name] || "") === String(o[0]) ? " selected" : "") + ">" + esc(o[1]) + "</option>").join("") + "</select>";
  });
  html += (cfg.toolbar || "") + '<span class="count"></span></div><div class="list-body"></div>';
  container.innerHTML = html;
  const body = $(".list-body", container);
  const update = () => {
    const q = st.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let rows = cfg.rows.filter((r) => {
      for (const flt of cfg.filters || []) {
        const v = st.f[flt.name];
        if (v !== undefined && v !== "" && String(flt.value ? flt.value(r) : r[flt.name]) !== String(v)) return false;
      }
      if (!q.length) return true;
      const hay = (cfg.search ? cfg.search(r) : JSON.stringify(r)).toLowerCase();
      return q.every((t) => hay.indexOf(t) >= 0);
    });
    if (st.sort) {
      const col = cfg.columns.find((c) => c.key === st.sort.key);
      if (col) {
        const sv = col.sort || ((r) => r[col.key]);
        rows = rows.slice().sort((a, b) => {
          let x = sv(a), y = sv(b);
          if (x == null) x = ""; if (y == null) y = "";
          const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ja");
          return st.sort.dir === "desc" ? -r : r;
        });
      }
    }
    $(".count", container).textContent = rows.length + " / " + cfg.rows.length + " 件";
    if (!cfg.rows.length) { body.innerHTML = '<div class="empty">' + (cfg.empty || "まだ登録がありません。「n」キーまたは新規ボタンで追加できます。") + "</div>"; return; }
    if (!rows.length) { body.innerHTML = '<div class="empty">条件に一致する項目がありません</div>'; return; }
    let t = '<div class="table-wrap"><table class="grid"><thead><tr>';
    cfg.columns.forEach((c) => {
      const s = st.sort && st.sort.key === c.key ? (st.sort.dir === "asc" ? " ▲" : " ▼") : "";
      t += '<th class="sortable ' + (c.num ? "num" : "") + '" data-sort="' + esc(c.key) + '" tabindex="0" aria-sort="' +
        (s ? (st.sort.dir === "asc" ? "ascending" : "descending") : "none") + '">' + esc(c.label) + '<span class="sort">' + s + "</span></th>";
    });
    t += "</tr></thead><tbody>";
    rows.forEach((r) => {
      t += '<tr data-id="' + r.id + '" tabindex="-1">' + cfg.columns.map((c) => '<td class="' + (c.num ? "num " : "") + (NOWRAP.has(c.key) ? "nw" : "") + '">' + (c.render ? c.render(r) : esc(r[c.key] == null ? "" : r[c.key])) + "</td>").join("") + "</tr>";
    });
    body.innerHTML = t + "</tbody></table></div>";
    S.cursor = -1;
  };
  $(".list-q", container).addEventListener("input", (e) => { st.q = e.target.value; saveUI(); update(); });
  $$(".list-f", container).forEach((s) => s.addEventListener("change", () => { st.f[s.dataset.name] = s.value; saveUI(); update(); }));
  body.addEventListener("click", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (th) { toggleSort(th.dataset.sort); return; }
    if (e.target.closest("a,button")) return;
    const tr = e.target.closest("tr[data-id]");
    if (tr) { const row = cfg.rows.find((r) => String(r.id) === tr.dataset.id); if (row) cfg.onOpen(row); }
  });
  body.addEventListener("keydown", (e) => {
    const th = e.target.closest("th[data-sort]");
    if (th && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleSort(th.dataset.sort); }
  });
  function toggleSort(key) {
    if (st.sort && st.sort.key === key) st.sort = st.sort.dir === "asc" ? { key: key, dir: "desc" } : null;
    else st.sort = { key: key, dir: "asc" };
    saveUI();
    update();
  }
  container._listOpen = (id) => { const row = cfg.rows.find((r) => String(r.id) === String(id)); if (row) cfg.onOpen(row); };
  update();
}

/* ------------------------------------------------------------------ データ読込 */
async function loadProjects() {
  S.projects = await api("GET", "/projects");
}
async function loadBundle(pid) {
  S.bundle = await api("GET", "/projects/" + pid);
  S.pid = pid;
}
async function refresh() {
  if (S.view === "project" && S.pid) {
    try { await loadBundle(S.pid); } catch (e) { showError(e); location.hash = "#/"; return; }
    const keep = window.scrollY;
    await loadProjects();
    renderSidebar();
    await renderProject();
    window.scrollTo(0, keep);
  } else {
    await loadProjects();
    renderSidebar();
    await route();
  }
}

/* ------------------------------------------------------------------ サイドバー */
function renderSidebar() {
  const real = S.projects.filter((p) => !p.is_sample);
  const samples = S.projects.filter((p) => p.is_sample);
  const item = (p) => '<a class="proj ' + (S.view === "project" && S.pid === p.id ? "active" : "") + '" href="#/p/' + p.id + '/overview">' +
    esc(clip(p.title, 40)) + "<small>" + esc(p.status || "") + " / 更新 " + esc(fmtDate(p.updated_at).slice(0, 10)) + "</small></a>";
  $("#sidebar").innerHTML =
    '<div class="side-actions"><button type="button" class="btn primary" data-action="new-project" class="w100">新規テーマ</button></div>' +
    '<a class="proj ' + (S.view === "home" ? "active" : "") + '" href="#/">テーマ一覧</a>' +
    "<h2>実データ (" + real.length + ")</h2>" + (real.map(item).join("") || '<p class="muted small px16">まだありません</p>') +
    "<h2>サンプル (" + samples.length + ")</h2>" + (samples.map(item).join("") || '<p class="muted small px16">なし</p>') +
    '<a class="proj ' + (S.view === "settings" ? "active" : "") + '" href="#/settings" class="mt12">設定・バックアップ</a>';
}

/* ------------------------------------------------------------------ ルーティング */
function parseHash() {
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  if (parts[0] === "p" && /^\d+$/.test(parts[1] || "")) return { view: "project", pid: +parts[1], tab: parts[2] || "overview", open: parts[3] };
  if (parts[0] === "settings") return { view: "settings" };
  return { view: "home" };
}
async function route() {
  const r = parseHash();
  S.view = r.view;
  document.body.classList.remove("nav-open");
  closeSearch();
  try {
    if (r.view === "project") {
      if (S.pid !== r.pid || !S.bundle) await loadBundle(r.pid);
      S.tab = TABS.some((t) => t.id === r.tab) ? r.tab : "overview";
      renderSidebar();
      await renderProject();
      if (r.open) openByRef(r.open);
    } else if (r.view === "settings") {
      renderSidebar();
      await renderSettings();
    } else {
      renderSidebar();
      renderHome();
    }
  } catch (e) {
    if (e.status === 404) { toast("指定されたテーマが見つかりません", "error"); location.hash = "#/"; }
    else showError(e);
  }
}
function openByRef(ref) {
  // ref = entity-id
  const m = /^([a-z_]+)-(\d+)$/.exec(ref);
  if (!m) return;
  const entity = m[1], id = +m[2];
  if (entity === "projects") { openForm("projects", S.bundle.project); return; }
  const row = (S.bundle[entity] || []).find((r) => r.id === id);
  if (!row) return;
  if (entity === "claims") { S.ui.selected.claim = id; saveUI(); renderProject(); return; }
  if (entity === "ai_comparisons") { S.ui.selected.comparison = id; saveUI(); renderProject(); return; }
  openForm(entity, row);
}

/* ------------------------------------------------------------------ ホーム */
function renderHome() {
  const main = $("#main");
  const hasSample = S.projects.some((p) => p.is_sample);
  main.innerHTML =
    '<div class="page-head"><div><h1>調査テーマ一覧</h1><div class="sub">調査・分析・仮説検証・レポート制作を一貫して管理します</div></div>' +
    '<div class="actions"><button class="btn primary" data-action="new-project">新規テーマ (n)</button></div></div>' +
    (hasSample ? '<div class="banner sample">「サンプル」と表示されたテーマは操作説明用のデータです。主張・エビデンスは原典未確認の例示、AI回答は架空の例です。設定画面からまとめてゴミ箱へ移動できます。</div>' : "") +
    '<div id="home-list"></div>';
  const st = (p) => {
    const c = p.counts || {};
    return (c.sources || 0) + " / " + (c.evidence || 0) + " / " + (c.claims || 0);
  };
  renderList($("#home-list"), {
    key: "home", rows: S.projects, defaultSort: { key: "updated_at", dir: "desc" },
    columns: [
      { key: "title", label: "テーマ", render: (p) => '<div class="clip"><b>' + esc(p.title) + '</b></div><div class="muted small">' + esc(clip(p.purpose || "", 80)) + "</div>" },
      { key: "is_sample", label: "区分", render: sampleTag },
      { key: "status", label: "状態" },
      { key: "counts", label: "情報源 / 根拠 / 主張", render: st, sort: (p) => (p.counts || {}).claims || 0 },
      { key: "due_date", label: "期限" },
      { key: "updated_at", label: "最終更新", render: (p) => esc(fmtDate(p.updated_at)) },
    ],
    filters: [
      { name: "is_sample", label: "区分", options: [["0", "実データ"], ["1", "サンプル"]], value: (p) => (p.is_sample ? "1" : "0") },
      { name: "status", label: "状態", options: choices("projects", "status").map((c) => [c, c]) },
    ],
    search: (p) => [p.title, p.purpose, p.scope, p.tags].join(" "),
    onOpen: (p) => { location.hash = "#/p/" + p.id + "/overview"; },
    empty: "調査テーマがありません。「新規テーマ」から作成するか、設定画面でサンプルを読み込んでください。",
  });
}

/* ------------------------------------------------------------------ テーマ画面 */
async function renderProject() {
  const p = S.bundle.project;
  const main = $("#main");
  const counts = {};
  TABS.forEach((t) => { if (t.count) counts[t.id] = (S.bundle[t.count] || []).length; });
  main.innerHTML =
    '<div class="page-head"><div><h1>' + esc(p.title) + "</h1><div class=\"sub\">" + sampleTag(p) + " 状態: " + esc(p.status || "-") +
    (p.due_date ? " / 期限: " + esc(p.due_date) : "") + " / 最終更新: " + esc(fmtDate(p.updated_at)) + "</div></div>" +
    '<div class="actions"><button class="btn" data-action="edit-project">テーマを編集</button></div></div>' +
    (p.is_sample ? '<div class="banner sample">サンプルデータです。操作の練習に自由に編集できます。実際の調査には「新規テーマ」で実データを作成してください。</div>' : "") +
    '<nav class="tabs" aria-label="機能">' + TABS.map((t) =>
      '<a href="#/p/' + p.id + "/" + t.id + '" class="' + (S.tab === t.id ? "active" : "") + '"' + (t.key ? ' title="ショートカット: ' + t.key + '"' : "") + (S.tab === t.id ? ' aria-current="page"' : "") + ">" + esc(t.label) +
      (counts[t.id] != null ? '<span class="cnt">(' + counts[t.id] + ")</span>" : "") + "</a>").join("") + "</nav>" +
    '<section id="tab-body"></section>';
  const body = $("#tab-body");
  const fn = VIEWS[S.tab] || VIEWS.overview;
  await fn(body);
}

const VIEWS = {};

VIEWS.overview = async function (el) {
  const p = S.bundle.project;
  const b = S.bundle;
  let checks = null;
  try { checks = await api("GET", "/projects/" + p.id + "/checks"); } catch (e) { showError(e); }
  const stat = (label, n, tab) => '<div><a href="#/p/' + p.id + "/" + tab + '" class="nodeco"><b>' + n + "</b><span>" + esc(label) + "</span></a></div>";
  const verified = b.claims.filter((c) => c.status === "確認済").length;
  el.innerHTML =
    '<div class="stats">' + stat("リサーチクエスチョン", b.questions.length, "questions") + stat("仮説", b.hypotheses.length, "hypotheses") +
    stat("情報源", b.sources.length, "sources") + stat("エビデンス", b.evidence.length, "evidence") +
    stat("主張(確認済 " + verified + ")", b.claims.length, "claims") + stat("反証・限界", b.challenges.length, "challenges") +
    stat("矛盾・相違", b.conflicts.length, "conflicts") + stat("AI比較", b.ai_comparisons.length, "ai") + "</div>" +
    (checks ? '<h2 class="section">品質検査の概況</h2><p><span class="sev error">要対応 ' + checks.summary.error + '</span> <span class="sev warning">注意 ' + checks.summary.warning +
      '</span> <span class="sev info">情報 ' + checks.summary.info + '</span> <a href="#/p/' + p.id + '/checks">詳細を見る</a></p>' : "") +
    '<div class="cols"><div class="panel"><h3>テーマ情報</h3><dl class="kv">' +
    "<dt>目的・背景</dt><dd>" + esc(p.purpose || "-") + "</dd><dt>調査範囲</dt><dd>" + esc(p.scope || "-") + "</dd>" +
    "<dt>想定読者・用途</dt><dd>" + esc(p.audience || "-") + "</dd><dt>タグ</dt><dd>" + esc(p.tags || "-") + "</dd>" +
    "<dt>作成日時</dt><dd>" + esc(fmtDate(p.created_at)) + "</dd></dl></div>" +
    '<div class="panel"><h3>リサーチクエスチョン</h3>' + (b.questions.length ? "<ul>" + b.questions.map((q) => "<li><b>" + esc(q.level) + "</b> " + esc(q.text) +
      ' <span class="muted small">(' + esc(q.status) + ")</span></li>").join("") + "</ul>" : '<p class="muted">未設定です。<a href="#/p/' + p.id + '/questions">RQ</a> で追加してください。</p>') +
    "</div></div>" +
    '<div class="panel"><h3>出力とデータ管理</h3><div class="toolbar">' +
    '<a class="btn" href="#/p/' + p.id + '/report">レポート(Markdown)を出力</a>' +
    '<a class="btn" href="/api/export?project_id=' + p.id + '">このテーマをJSONでエクスポート</a>' +
    '<a class="btn" href="/api/export?project_id=' + p.id + '&include_files=1">PDFを含めてエクスポート</a>' +
    '<button class="btn danger" data-action="delete-project">テーマをゴミ箱へ移動</button></div></div>' +
    legendHtml();
};

VIEWS.questions = function (el) {
  const hyps = S.bundle.hypotheses;
  el.innerHTML = '<div id="lst"></div>';
  renderList($("#lst", el), {
    key: "questions", rows: S.bundle.questions,
    toolbar: '<button class="btn primary" data-action="new" data-entity="questions">新規RQ (n)</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "level", label: "区分" },
      { key: "text", label: "問い", render: (q) => '<div class="clip">' + esc(q.text) + "</div>" + (q.answer_summary ? '<div class="muted small">暫定回答: ' + esc(clip(q.answer_summary, 100)) + "</div>" : "") },
      { key: "priority", label: "優先度", sort: (q) => ({ "高": 0, "中": 1, "低": 2 })[q.priority] },
      { key: "status", label: "状態" },
      { key: "hyp", label: "仮説数", num: true, render: (q) => String(hyps.filter((h) => h.question_id === q.id).length), sort: (q) => hyps.filter((h) => h.question_id === q.id).length },
    ],
    filters: [{ name: "level", label: "区分", options: choices("questions", "level").map((c) => [c, c]) },
      { name: "status", label: "状態", options: choices("questions", "status").map((c) => [c, c]) }],
    search: (q) => [q.text, q.answer_summary, q.notes].join(" "),
    onOpen: (q) => openForm("questions", q),
  });
};

function linksFor(ttype, tid) {
  const ev = byId("evidence");
  return S.bundle.links.filter((l) => l.target_type === ttype && l.target_id === tid && ev[l.evidence_id]);
}
function linkListHtml(ttype, tid) {
  const ls = linksFor(ttype, tid);
  if (!ls.length) return '<p class="muted small">根拠が対応付けられていません</p>';
  const ev = byId("evidence"), src = byId("sources");
  const order = { "支持": 0, "反証": 1, "補足": 2 };
  return '<ul class="link-list">' + ls.sort((a, b) => order[a.relation] - order[b.relation]).map((l) => {
    const e = ev[l.evidence_id];
    const s = src[e.source_id];
    return '<li><span class="rel ' + esc(l.relation) + '">' + esc(l.relation) + "</span><div>" + kindTag(e.kind) + " " + esc(e.content) +
      '<div class="muted small">' + (s ? "出典: " + esc(clip(s.title, 60)) + " (信頼性 " + esc(s.reliability) + ")" : "出典なし") +
      (e.locator ? " / " + esc(e.locator) : "") + (e.verified ? ' / <span class="st-ok">原典確認済</span>' : ' / <span class="st-warn">原典未確認</span>') +
      (l.note ? " / 理由: " + esc(l.note) : "") + "</div></div>" +
      '<span><button class="btn small" data-action="edit" data-entity="links" data-id="' + l.id + '">編集</button></span></li>';
  }).join("") + "</ul>";
}

VIEWS.hypotheses = function (el) {
  const hyps = S.bundle.hypotheses;
  const qs = byId("questions");
  const st = S.ui.lists.hypTree = Object.assign({ q: "", status: "" }, S.ui.lists.hypTree || {});
  el.innerHTML = '<div class="toolbar"><input type="search" class="list-q" placeholder="絞り込み検索 ( / )" aria-label="仮説を絞り込み" value="' + esc(st.q) + '">' +
    '<select id="hs" aria-label="検証状態"><option value="">検証状態: すべて</option>' + choices("hypotheses", "status").map((c) => '<option' + (st.status === c ? " selected" : "") + ">" + esc(c) + "</option>").join("") + "</select>" +
    '<button class="btn primary" data-action="new" data-entity="hypotheses">新規仮説 (n)</button><span class="count"></span></div><div id="tree"></div>';
  const card = (h) => {
    const sup = linksFor("hypothesis", h.id).filter((l) => l.relation === "支持").length;
    const ref = linksFor("hypothesis", h.id).filter((l) => l.relation === "反証").length;
    const q = qs[h.question_id];
    return '<article class="hyp ' + (h.role !== "主仮説" ? "alt" : "") + '" data-id="' + h.id + '"><div class="hyp-head">' + kindTag("仮説") +
      '<span class="tag">' + esc(h.role) + '</span><span class="tag">' + esc(h.status) + '</span><span class="muted small">確信度 ' + esc(h.confidence == null ? "-" : h.confidence) +
      " / 支持 " + sup + " / 反証 " + ref + (q ? " / RQ" + q.id : "") + "</span>" +
      '<span class="push-right"><button class="btn small" data-action="edit" data-entity="hypotheses" data-id="' + h.id + '">編集</button>' +
      '<button class="btn small" data-action="add-link" data-target="hypothesis:' + h.id + '">根拠を対応付け</button>' +
      (h.role === "主仮説" ? '<button class="btn small" data-action="add-alt" data-id="' + h.id + '">対立・代替仮説を追加</button>' : "") +
      '<button class="btn small" data-action="add-challenge" data-target="hypothesis:' + h.id + '">反証を追加</button></span></div>' +
      '<div class="statement">#' + h.id + " " + esc(h.statement) + "</div>" +
      '<dl class="plan"><dt>検証方法</dt><dd>' + esc(h.plan_method || "(未記入)") + "</dd><dt>必要なデータ</dt><dd>" + esc(h.plan_data || "-") +
      "</dd><dt>支持の判定基準</dt><dd>" + esc(h.support_criteria || "-") + "</dd><dt>反証条件</dt><dd>" + esc(h.refute_criteria || "(未記入)") +
      "</dd><dt>期限</dt><dd>" + esc(h.due_date || "-") + "</dd>" + (h.result_note ? "<dt>検証結果</dt><dd>" + esc(h.result_note) + "</dd>" : "") + "</dl>" +
      '<details><summary class="small">対応付けた根拠 (' + linksFor("hypothesis", h.id).length + ")</summary>" + linkListHtml("hypothesis", h.id) + "</details></article>";
  };
  const update = () => {
    const terms = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    const match = (h) => (!st.status || h.status === st.status) && terms.every((t) => [h.statement, h.plan_method, h.result_note].join(" ").toLowerCase().indexOf(t) >= 0);
    const mains = hyps.filter((h) => h.role === "主仮説" || !h.parent_id || !hyps.some((x) => x.id === h.parent_id));
    let html = "", n = 0;
    mains.forEach((m) => {
      const kids = hyps.filter((h) => h.parent_id === m.id && h !== m && h.role !== "主仮説");
      const shownKids = kids.filter(match);
      if (match(m) || shownKids.length) {
        html += card(m); n++;
        shownKids.forEach((k) => { html += card(k); n++; });
      }
    });
    $("#tree", el).innerHTML = html || '<div class="empty">' + (hyps.length ? "条件に一致する仮説がありません" : "仮説がまだありません。検証可能な形で記述し、反証条件も決めておきましょう。") + "</div>";
    $(".count", el).textContent = n + " / " + hyps.length + " 件";
  };
  $(".list-q", el).addEventListener("input", (e) => { st.q = e.target.value; saveUI(); update(); });
  $("#hs", el).addEventListener("change", (e) => { st.status = e.target.value; saveUI(); update(); });
  update();
};

VIEWS.sources = function (el) {
  const used = {};
  S.bundle.evidence.forEach((e) => { if (e.source_id) used[e.source_id] = (used[e.source_id] || 0) + 1; });
  el.innerHTML = '<div id="lst"></div>';
  renderList($("#lst", el), {
    key: "sources", rows: S.bundle.sources,
    toolbar: '<button class="btn primary" data-action="new" data-entity="sources">情報源を登録 (n)</button>' +
      '<button class="btn" data-action="linkcheck">リンク検査を実行</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "title", label: "タイトル", render: (s) => '<div class="clip">' + esc(s.title) + "</div>" +
        (s.url ? '<div class="small"><a href="' + esc(s.url) + '" target="_blank" rel="noopener noreferrer">' + esc(clip(s.url, 60)) + "</a></div>" : "") +
        (s.file_id ? '<a class="tag" href="/api/files/' + esc(s.file_id) + '" target="_blank" rel="noopener">PDF</a> ' : "") + (s.is_primary ? '<span class="tag">一次情報</span>' : "") },
      { key: "source_type", label: "種別" },
      { key: "publisher", label: "発行主体", render: (s) => s.publisher ? esc(s.publisher) : '<span class="st-warn">未記録</span>' },
      { key: "published_date", label: "発行日", render: (s) => s.published_date ? esc(s.published_date) : '<span class="st-warn">未記録</span>' },
      { key: "reliability", label: "信頼性", render: (s) => '<span title="' + esc(s.reliability_note || "") + '">' + esc(s.reliability) + "</span>" },
      { key: "link_status", label: "リンク", render: linkStatusHtml },
      { key: "used", label: "使用", num: true, render: (s) => String(used[s.id] || 0), sort: (s) => used[s.id] || 0 },
    ],
    filters: [
      { name: "source_type", label: "種別", options: choices("sources", "source_type").map((c) => [c, c]) },
      { name: "reliability", label: "信頼性", options: choices("sources", "reliability").map((c) => [c, c]) },
      { name: "link_status", label: "リンク", options: choices("sources", "link_status").map((c) => [c, c]) },
    ],
    search: (s) => [s.title, s.authors, s.publisher, s.url, s.doi, s.notes, s.file_name].join(" "),
    onOpen: (s) => openForm("sources", s),
  });
};

VIEWS.evidence = function (el) {
  const src = byId("sources");
  const lc = {};
  S.bundle.links.forEach((l) => { lc[l.evidence_id] = (lc[l.evidence_id] || 0) + 1; });
  el.innerHTML = legendHtml() + '<div id="lst"></div>';
  renderList($("#lst", el), {
    key: "evidence", rows: S.bundle.evidence,
    toolbar: '<button class="btn primary" data-action="new" data-entity="evidence">エビデンスを登録 (n)</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "kind", label: "区分", render: (e) => kindTag(e.kind) },
      { key: "content", label: "内容", render: (e) => '<div class="clip">' + esc(e.content) + "</div>" },
      { key: "source_id", label: "情報源", render: (e) => src[e.source_id] ? esc(clip(src[e.source_id].title, 40)) + ' <span class="muted small">(' + esc(src[e.source_id].reliability) + ")</span>" : '<span class="st-warn">なし</span>',
        sort: (e) => src[e.source_id] ? src[e.source_id].title : "" },
      { key: "locator", label: "所在" },
      { key: "verified", label: "原典確認", render: (e) => e.verified ? '<span class="st-ok">確認済</span>' : '<span class="st-warn">未確認</span>' },
      { key: "links", label: "対応先", num: true, render: (e) => String(lc[e.id] || 0), sort: (e) => lc[e.id] || 0 },
    ],
    filters: [
      { name: "kind", label: "区分", options: S.schema.statement_kinds.map((c) => [c, c]) },
      { name: "verified", label: "原典確認", options: [["1", "確認済"], ["0", "未確認"]], value: (e) => (e.verified ? "1" : "0") },
      { name: "source_id", label: "情報源", options: S.bundle.sources.map((s) => [s.id, "#" + s.id + " " + clip(s.title, 30)]) },
    ],
    search: (e) => [e.content, e.locator, e.notes, (src[e.source_id] || {}).title].join(" "),
    onOpen: (e) => openForm("evidence", e),
  });
};

VIEWS.claims = function (el) {
  const claims = S.bundle.claims;
  let sel = S.ui.selected.claim;
  if (!claims.some((c) => c.id === sel)) sel = claims.length ? claims[0].id : null;
  el.innerHTML = legendHtml() + '<div class="split"><div id="lst"></div><div id="detail"></div></div>';
  const support = (c) => linksFor("claim", c.id).filter((l) => l.relation === "支持").length;
  renderList($("#lst", el), {
    key: "claims", rows: claims,
    toolbar: '<button class="btn primary" data-action="new" data-entity="claims">主張を登録 (n)</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "kind", label: "区分", render: (c) => kindTag(c.kind) },
      { key: "text", label: "主張", render: (c) => '<div class="clip">' + esc(c.text) + "</div>" },
      { key: "status", label: "確認", render: (c) => '<span class="' + (c.status === "確認済" ? "st-ok" : c.status === "撤回" ? "muted" : "st-warn") + '">' + esc(c.status) + "</span>" },
      { key: "sup", label: "根拠", num: true, render: (c) => { const n = support(c); return n ? String(n) : '<span class="st-bad">0</span>'; }, sort: support },
    ],
    filters: [
      { name: "kind", label: "区分", options: S.schema.statement_kinds.map((c) => [c, c]) },
      { name: "status", label: "確認", options: choices("claims", "status").map((c) => [c, c]) },
      { name: "origin", label: "出どころ", options: choices("claims", "origin").map((c) => [c, c]) },
    ],
    search: (c) => [c.text, c.notes].join(" "),
    onOpen: (c) => { S.ui.selected.claim = c.id; saveUI(); showDetail(c.id); },
  });
  function showDetail(id) {
    $$("#lst tr[data-id]", el).forEach((tr) => tr.classList.toggle("selected", tr.dataset.id === String(id)));
    const c = claims.find((x) => x.id === id);
    const d = $("#detail", el);
    if (!c) { d.innerHTML = '<div class="empty">左の一覧から主張を選ぶと、根拠・反証を確認できます。</div>'; return; }
    const q = byId("questions")[c.question_id], h = byId("hypotheses")[c.hypothesis_id];
    const chs = S.bundle.challenges.filter((x) => x.target_type === "claim" && x.target_id === c.id);
    d.innerHTML = '<div class="panel"><div class="hyp-head">' + kindTag(c.kind) + '<span class="tag">' + esc(c.status) + '</span><span class="tag">' + esc(c.origin || "") +
      '</span><span class="muted small">確信度 ' + esc(c.confidence == null ? "-" : c.confidence) + '</span><span class="ml-auto"><button class="btn small" data-action="edit" data-entity="claims" data-id="' + c.id + '">編集</button></span></div>' +
      '<div class="stmt" data-kind="' + esc(c.kind) + '"><span class="text">' + esc(c.text) + "</span></div>" +
      '<p class="small muted">' + (q ? "RQ" + q.id + ": " + esc(clip(q.text, 60)) : "RQ未設定") + (h ? " / 仮説#" + h.id + ": " + esc(clip(h.statement, 50)) : "") + "</p>" +
      (c.notes ? '<p class="small">' + esc(c.notes) + "</p>" : "") +
      '<h3>根拠(支持・反証・補足)</h3>' + linkListHtml("claim", c.id) +
      '<div class="toolbar"><button class="btn" data-action="add-link" data-target="claim:' + c.id + '">根拠を対応付け</button>' +
      '<button class="btn" data-action="new-evidence-link" data-target="claim:' + c.id + '">エビデンスを新規登録して対応付け</button></div>' +
      "<h3>反証・反例・限界 (" + chs.length + ")</h3>" + (chs.length ? "<ul>" + chs.map((x) => "<li><b>" + esc(x.kind) + "</b> " + esc(x.content) + ' <span class="muted small">(' + esc(x.status) + ')</span> <button class="btn small" data-action="edit" data-entity="challenges" data-id="' + x.id + '">編集</button></li>').join("") + "</ul>" : '<p class="muted small">登録なし</p>') +
      '<div class="toolbar"><button class="btn" data-action="add-challenge" data-target="claim:' + c.id + '">反証・限界を追加</button></div></div>';
  }
  showDetail(sel);
};

VIEWS.challenges = function (el) {
  const claims = byId("claims"), hyps = byId("hypotheses");
  const target = (x) => {
    if (x.target_type === "claim" && claims[x.target_id]) return "主張#" + x.target_id + " " + clip(claims[x.target_id].text, 40);
    if (x.target_type === "hypothesis" && hyps[x.target_id]) return "仮説#" + x.target_id + " " + clip(hyps[x.target_id].statement, 40);
    return "テーマ全体";
  };
  el.innerHTML = '<h2 class="section">反証・反例・方法上の限界</h2><div id="lst"></div><h2 class="section">対立仮説・代替仮説</h2><div id="alts"></div>';
  renderList($("#lst", el), {
    key: "challenges", rows: S.bundle.challenges,
    toolbar: '<button class="btn primary" data-action="new" data-entity="challenges">反証を登録 (n)</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "kind", label: "種別" },
      { key: "content", label: "内容", render: (x) => '<div class="clip">' + esc(x.content) + "</div>" },
      { key: "target", label: "対象", render: (x) => esc(target(x)), sort: target },
      { key: "status", label: "対応状況", render: (x) => '<span class="' + (["未対応", "検討中"].indexOf(x.status) >= 0 ? "st-warn" : "st-ok") + '">' + esc(x.status) + "</span>" },
      { key: "response", label: "対応・反論", render: (x) => '<div class="clip">' + esc(x.response || "") + "</div>" },
    ],
    filters: [{ name: "kind", label: "種別", options: choices("challenges", "kind").map((c) => [c, c]) },
      { name: "status", label: "対応状況", options: choices("challenges", "status").map((c) => [c, c]) }],
    search: (x) => [x.content, x.response, target(x)].join(" "),
    onOpen: (x) => openForm("challenges", x),
    empty: "反証・反例・限界はまだありません。自分の主張に不利な情報こそ記録しましょう。",
  });
  const alts = S.bundle.hypotheses.filter((h) => h.role !== "主仮説");
  renderList($("#alts", el), {
    key: "alts", rows: alts,
    columns: [
      { key: "id", label: "ID", num: true }, { key: "role", label: "種別" },
      { key: "statement", label: "仮説", render: (h) => '<div class="clip">' + esc(h.statement) + "</div>" },
      { key: "parent_id", label: "対抗する仮説", render: (h) => hyps[h.parent_id] ? "#" + h.parent_id + " " + esc(clip(hyps[h.parent_id].statement, 40)) : "-" },
      { key: "status", label: "検証状態" },
    ],
    search: (h) => h.statement,
    onOpen: (h) => openForm("hypotheses", h),
    empty: "対立仮説・代替仮説はまだありません。「仮説・検証計画」で主仮説から追加できます。",
  });
};

VIEWS.conflicts = async function (el) {
  const src = byId("sources");
  const sname = (id) => src[id] ? "#" + id + " " + clip(src[id].title, 30) : "-";
  el.innerHTML = '<div id="lst"></div><h2 class="section">自動検出された矛盾候補</h2><p class="muted small">同じ主張・仮説に「支持」と「反証」のエビデンスが両方ある組み合わせを抽出しています。</p><div id="cands">読み込み中…</div>';
  renderList($("#lst", el), {
    key: "conflicts", rows: S.bundle.conflicts,
    toolbar: '<button class="btn primary" data-action="new" data-entity="conflicts">矛盾・相違を登録 (n)</button>',
    columns: [
      { key: "id", label: "ID", num: true },
      { key: "topic", label: "論点", render: (x) => "<b>" + esc(x.topic) + "</b>" },
      { key: "kind", label: "種別" },
      { key: "a", label: "情報源A の記述", render: (x) => '<div class="clip">' + esc(x.statement_a || "") + '</div><div class="muted small">' + esc(sname(x.source_a_id)) + "</div>" },
      { key: "b", label: "情報源B の記述", render: (x) => '<div class="clip">' + esc(x.statement_b || "") + '</div><div class="muted small">' + esc(sname(x.source_b_id)) + "</div>" },
      { key: "analysis", label: "原因分析", render: (x) => '<div class="clip">' + esc(x.analysis || "") + "</div>" },
      { key: "status", label: "状態", render: (x) => '<span class="' + (["未解決", "調査中"].indexOf(x.status) >= 0 ? "st-warn" : "st-ok") + '">' + esc(x.status) + "</span>" },
    ],
    filters: [{ name: "kind", label: "種別", options: choices("conflicts", "kind").map((c) => [c, c]) },
      { name: "status", label: "状態", options: choices("conflicts", "status").map((c) => [c, c]) }],
    search: (x) => [x.topic, x.statement_a, x.statement_b, x.analysis, x.resolution].join(" "),
    onOpen: (x) => openForm("conflicts", x),
    empty: "資料間の矛盾・相違点はまだ登録されていません。",
  });
  try {
    const cands = await api("GET", "/projects/" + S.pid + "/conflict-candidates");
    $("#cands", el).innerHTML = cands.length ? '<div class="table-wrap"><table class="grid"><thead><tr><th>対象</th><th>支持するエビデンス</th><th>反証するエビデンス</th><th></th></tr></thead><tbody>' +
      cands.map((c, i) => "<tr><td>" + esc(c.target_type === "claim" ? "主張#" : "仮説#") + c.target_id + " " + esc(c.target_title) + "</td><td>" + esc(c.evidence_a.content) +
        '<div class="muted small">' + esc(c.evidence_a.source_title || "出典なし") + "</div></td><td>" + esc(c.evidence_b.content) + '<div class="muted small">' + esc(c.evidence_b.source_title || "出典なし") +
        "</div></td><td>" + (c.already_registered ? '<span class="muted small">登録済み</span>' : '<button class="btn small" data-action="register-conflict" data-idx="' + i + '">矛盾として登録</button>') + "</td></tr>").join("") +
      "</tbody></table></div>" : '<div class="empty">候補はありません</div>';
    el._cands = cands;
  } catch (e) { $("#cands", el).textContent = "取得できませんでした: " + e.message; }
};

VIEWS.ai = async function (el) {
  const comps = S.bundle.ai_comparisons;
  let sel = S.ui.selected.comparison;
  if (!comps.some((c) => c.id === sel)) sel = comps.length ? comps[comps.length - 1].id : null;
  try { S.aiStatus = await api("GET", "/ai/status"); } catch (e) { S.aiStatus = null; }
  el.innerHTML = '<div class="banner info">AIの回答は「未確認の二次情報」として扱います。比較指標は表層的なものであり、正確性は原典との照合でのみ判断できます。' +
    (S.aiStatus && S.aiStatus.enabled ? "" : " 外部AI APIは無効です(回答を手動で貼り付けて比較できます)。") + "</div>" +
    '<div class="toolbar"><label for="cmp-sel" class="small">比較:</label><select id="cmp-sel">' +
    (comps.map((c) => '<option value="' + c.id + '"' + (c.id === sel ? " selected" : "") + ">#" + c.id + " " + esc(clip(c.title, 60)) + "</option>").join("") || "<option>(なし)</option>") +
    '</select><button class="btn primary" data-action="new" data-entity="ai_comparisons">新しい比較を作成 (n)</button></div><div id="cmp"></div>';
  $("#cmp-sel", el).addEventListener("change", (e) => { S.ui.selected.comparison = +e.target.value; saveUI(); renderProject(); });
  const box = $("#cmp", el);
  if (!sel) { box.innerHTML = '<div class="empty">比較がまだありません。共通のプロンプトを決め、ChatGPT・Claude・Gemini の回答を並べて比較します。</div>'; return; }
  const comp = comps.find((c) => c.id === sel);
  const responses = S.bundle.ai_responses.filter((r) => r.comparison_id === sel);
  let analysis = null;
  try { analysis = await api("GET", "/ai/analysis/" + sel); } catch (e) { showError(e); }
  const am = {};
  if (analysis) analysis.responses.forEach((a) => { am[a.id] = a; });
  const ready = (p) => S.aiStatus && S.aiStatus.providers[p] && S.aiStatus.providers[p].ready;
  box.innerHTML = '<div class="panel"><div class="hyp-head"><h3 class="m0">' + esc(comp.title) + '</h3><span class="push-right">' +
    '<button class="btn small" data-action="edit" data-entity="ai_comparisons" data-id="' + comp.id + '">編集</button>' +
    '<button class="btn small" data-action="copy-prompt" data-id="' + comp.id + '">プロンプトをコピー</button></span></div>' +
    '<pre class="mono prompt-box">' + esc(comp.prompt) + "</pre>" +
    (comp.summary ? '<p class="small"><b>比較所見:</b> ' + esc(comp.summary) + "</p>" : "") +
    '<div class="toolbar"><button class="btn" data-action="add-response" data-id="' + comp.id + '">回答を手動で貼り付け</button>' +
    ["ChatGPT", "Claude", "Gemini"].map((p) => '<button class="btn" data-action="ai-run" data-provider="' + p + '" data-id="' + comp.id + '"' + (ready(p) ? "" : " disabled") +
      ' title="' + (ready(p) ? "APIで取得(課金が発生します)" : "API未設定。手動貼付を使ってください") + '">' + p + " をAPIで取得</button>").join("") + "</div></div>" +
    (analysis && analysis.notes.length ? '<div class="banner warn"><b>比較から見える注意点</b><ul class="my4">' + analysis.notes.map((n) => "<li>" + esc(n) + "</li>").join("") + "</ul>" +
      (analysis.common_terms.length ? '<div class="small">共通する語: ' + esc(analysis.common_terms.join("、")) + "</div>" : "") + "</div>" : "") +
    (responses.length ? '<div class="ai-cols">' + responses.map((r) => {
      const a = am[r.id] || {};
      const rating = ["rating_accuracy", "rating_evidence", "rating_usefulness"].map((k) => fieldDef("ai_responses", k).label.replace(/\(1-5\)/, "") + " " + (r[k] || "-")).join(" / ");
      return '<section class="ai-col" data-id="' + r.id + '"><header><b>' + esc(r.provider) + '</b><span class="muted small">' + esc(r.model || "") + " / " + esc(r.method) + " / " + esc(r.obtained_at || "") + "</span></header>" +
        '<div class="body" data-response="' + r.id + '">' + esc(r.response) + "</div>" +
        '<div class="metrics">文字数 ' + (a.chars || 0) + " / 段落 " + (a.paragraphs || 0) + " / 出典URL " + ((a.urls || []).length) + " / ヘッジ表現 " + (a.hedges || 0) + " / 断定表現 " + (a.assertive || 0) +
        ((a.urls || []).length ? "<ul>" + a.urls.map((u) => "<li>" + esc(clip(u.url, 60)) + " " + (u.registered ? '<span class="st-ok">登録済</span>' : '<span class="st-warn">未登録</span>') + "</li>").join("") + "</ul>" : "") +
        ((a.numeric_statements || []).length ? "<div>数値を含む記述:<ul>" + a.numeric_statements.slice(0, 5).map((s) => "<li>" + esc(clip(s, 80)) + "</li>").join("") + "</ul></div>" : "") +
        ((a.unique_terms || []).length ? '<div class="small">この回答だけの語: ' + esc(a.unique_terms.slice(0, 12).join("、")) + "</div>" : "") +
        '<div class="small">評価: ' + esc(rating) + "</div>" + (r.notes ? '<div class="small">メモ: ' + esc(r.notes) + "</div>" : "") + "</div>" +
        '<footer><button class="btn small" data-action="edit" data-entity="ai_responses" data-id="' + r.id + '">編集・評価</button>' +
        '<button class="btn small" data-action="extract-claim" data-id="' + r.id + '" title="本文の一部を選択してから押すと、その部分を主張として登録します">選択部分を主張として登録</button></footer></section>';
    }).join("") + "</div>" : '<div class="empty">回答がまだありません。各サービスに同じプロンプトを入力し、回答を貼り付けてください。</div>');
};

VIEWS.report = async function (el) {
  const secs = S.bundle.report_sections.slice().sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id);
  const opts = S.ui.reportOpts = Object.assign({ show_kind_labels: true, include_questions: true, include_hypotheses: true, include_challenges: true,
    include_conflicts: true, include_open_issues: true, include_all_sources: false }, S.ui.reportOpts || {});
  const labels = { show_kind_labels: "記述区分ラベルを付ける", include_questions: "RQ", include_hypotheses: "仮説と検証結果", include_challenges: "反証と対応",
    include_conflicts: "矛盾・相違点", include_open_issues: "未確認事項(検査結果)", include_all_sources: "未引用の情報源も参考文献に含める" };
  const claims = byId("claims");
  const sel = S.ui.selected.section;
  el.innerHTML = '<div class="report-layout"><div><h2 class="section mt0">レポート構成</h2>' +
    '<div class="toolbar"><button class="btn primary" data-action="new" data-entity="report_sections">節を追加 (n)</button><span class="muted small">Alt+↑↓ で選択中の節を移動</span></div>' +
    (secs.length ? '<ol class="outline">' + secs.map((s) => {
      const ids = parseIds(s.claim_ids);
      const unv = ids.filter((i) => claims[i] && claims[i].status !== "確認済").length;
      return '<li class="l' + (s.level || 1) + (sel === s.id ? " selected" : "") + '" data-id="' + s.id + '"><span class="t" data-action="edit" data-entity="report_sections" data-id="' + s.id + '" tabindex="0">' + esc(s.title) +
        ' <span class="muted small">' + esc(s.status) + " / 主張 " + ids.length + (unv ? ' <span class="st-warn">(未確認 ' + unv + ")</span>" : "") + "</span></span>" +
        '<button class="btn small" data-action="move-section" data-id="' + s.id + '" data-dir="-1" aria-label="上へ">↑</button>' +
        '<button class="btn small" data-action="move-section" data-id="' + s.id + '" data-dir="1" aria-label="下へ">↓</button></li>';
    }).join("") + "</ol>" : '<div class="empty">節がまだありません。序論・本論・結論などの見出しを追加し、主張を割り当ててください。</div>') +
    '<h2 class="section">出力オプション</h2><div class="check-opts">' + Object.keys(labels).map((k) =>
      '<label><input type="checkbox" data-opt="' + k + '"' + (opts[k] ? " checked" : "") + "> " + esc(labels[k]) + "</label>").join("") + "</div>" +
    '<div class="toolbar mt12"><a class="btn primary" id="dl-md" href="#">Markdownをダウンロード</a><button class="btn" data-action="save-report">data/exports に保存</button><button class="btn" data-action="copy-report">クリップボードにコピー</button></div></div>' +
    '<div><div class="toolbar"><h2 class="section m0 b0">プレビュー</h2><label class="small ml-auto"><input type="checkbox" id="show-src"> Markdownソースを表示</label></div>' +
    '<div id="pv" class="md-preview">生成中…</div><textarea id="src" class="md-source" readonly hidden aria-label="Markdownソース"></textarea></div></div>';
  const qs = () => Object.keys(opts).map((k) => k + "=" + (opts[k] ? "1" : "0")).join("&");
  const regen = async () => {
    $("#dl-md", el).href = "/api/projects/" + S.pid + "/report?download=1&" + qs();
    try {
      const r = await api("POST", "/projects/" + S.pid + "/report", opts);
      el._md = r.markdown;
      $("#pv", el).innerHTML = window.MiniMarkdown.render(r.markdown);
      $("#src", el).value = r.markdown;
    } catch (e) { $("#pv", el).textContent = "生成できませんでした: " + e.message; }
  };
  $$("input[data-opt]", el).forEach((c) => c.addEventListener("change", () => { opts[c.dataset.opt] = c.checked; saveUI(); regen(); }));
  $("#show-src", el).addEventListener("change", (e) => { $("#src", el).hidden = !e.target.checked; $("#pv", el).hidden = e.target.checked; });
  await regen();
};

VIEWS.checks = async function (el) {
  el.innerHTML = '<div class="toolbar"><button class="btn primary" data-action="rerun-checks">再検査 (r)</button><button class="btn" data-action="linkcheck">リンク検査を実行</button>' +
    '<span class="muted small">検査はデータを変更しません。リンク検査のみ情報源のリンク状態を更新します。</span></div><div id="res">検査中…</div>';
  let res;
  try { res = await api("GET", "/projects/" + S.pid + "/checks"); } catch (e) { showError(e); return; }
  const sev = { error: "要対応", warning: "注意", info: "情報" };
  $("#res", el).innerHTML = '<p><span class="sev error">要対応 ' + res.summary.error + '</span> <span class="sev warning">注意 ' + res.summary.warning + '</span> <span class="sev info">情報 ' + res.summary.info +
    '</span> <span class="muted small">検査日時 ' + esc(fmtDate(res.checked_at)) + "</span></p>" + '<div id="lst"></div>';
  // renderList の行 id は連番とし、実際の対象 id は target_id に保持する
  const rows = res.findings.map((f, i) => Object.assign({}, f, { id: i + 1, target_id: f.id, sevLabel: sev[f.severity] }));
  renderList($("#lst", el), {
    key: "checks", rows: rows,
    columns: [
      { key: "severity", label: "重大度", render: (f) => '<span class="sev ' + f.severity + '">' + esc(f.sevLabel) + "</span>", sort: (f) => ({ error: 0, warning: 1, info: 2 })[f.severity] },
      { key: "code", label: "規則", render: (f) => '<span class="mono">' + esc(f.code) + "</span> " + esc(f.rule) },
      { key: "entity", label: "対象", render: (f) => esc(S.schema.entities[f.entity].label) + (f.entity !== "projects" ? " #" + esc(f.target_id) : "") },
      { key: "title", label: "内容", render: (f) => '<div class="clip">' + esc(f.title) + "</div>" + (f.detail ? '<div class="muted small">' + esc(f.detail) + "</div>" : "") },
      { key: "fix", label: "対処", render: (f) => '<span class="small">' + esc(f.fix) + "</span>" },
    ],
    filters: [
      { name: "severity", label: "重大度", options: [["error", "要対応"], ["warning", "注意"], ["info", "情報"]] },
      { name: "entity", label: "対象", options: Object.keys(S.schema.entities).map((k) => [k, S.schema.entities[k].label]) },
      { name: "code", label: "規則", options: Object.keys(rows.reduce((m, f) => { m[f.code] = f.rule; return m; }, {})).sort().map((c) => [c, c + " " + rows.find((f) => f.code === c).rule]) },
    ],
    search: (f) => [f.code, f.rule, f.title, f.detail].join(" "),
    onOpen: (f) => openByRef(f.entity + "-" + f.target_id),
    empty: "検出事項はありません。",
  });
};

VIEWS.trash = async function (el) {
  let items = [];
  try { items = await api("GET", "/projects/" + S.pid + "/trash"); } catch (e) { showError(e); }
  el.innerHTML = '<p class="muted small">削除した項目はゴミ箱に残り、いつでも復元できます(完全削除の機能はありません)。</p>' + (items.length ? '<div class="table-wrap"><table class="grid"><thead><tr><th>種類</th><th>内容</th><th>削除日時</th><th></th></tr></thead><tbody>' +
    items.map((x) => "<tr><td>" + esc(x.entity_label) + " #" + x.id + "</td><td>" + esc(x.title) + "</td><td>" + esc(fmtDate(x.deleted_at)) +
      '</td><td><button class="btn small" data-action="restore" data-entity="' + esc(x.entity) + '" data-id="' + x.id + '">復元</button></td></tr>').join("") + "</tbody></table></div>" : '<div class="empty">ゴミ箱は空です</div>');
};

/* ------------------------------------------------------------------ 設定 */
async function renderSettings() {
  const main = $("#main");
  let status = null, backups = [], trash = [];
  try { [status, backups, trash] = await Promise.all([api("GET", "/status"), api("GET", "/backups"), api("GET", "/trash")]); } catch (e) { showError(e); }
  const deletedProjects = trash.filter((x) => x.entity === "projects");
  const ai = status ? status.ai : { enabled: false, providers: {} };
  main.innerHTML = '<div class="page-head"><div><h1>設定・バックアップ</h1><div class="sub">データ保存先: <span class="mono">' + esc(status ? status.data_dir : "-") + "</span> / 版 " + esc(status ? status.version : "-") + "</div></div></div>" +
    '<div class="cols"><div class="panel"><h3>表示</h3><div class="toolbar"><label for="theme-sel">表示テーマ</label><select id="theme-sel">' +
    [["auto", "OSの設定に合わせる"], ["light", "ライト"], ["dark", "ダーク"]].map((o) => '<option value="' + o[0] + '"' + (S.ui.theme === o[0] ? " selected" : "") + ">" + o[1] + "</option>").join("") +
    '</select></div><label class="small"><input type="checkbox" id="large-font"' + (S.ui.largeFont ? " checked" : "") + "> 文字を大きくする</label></div>" +
    '<div class="panel"><h3>サンプルデータ</h3><p class="small">サンプル ' + (status ? status.sample_projects : "-") + " 件 / 実データ " + (status ? status.projects - status.sample_projects : "-") + ' 件</p><div class="toolbar">' +
    '<button class="btn" data-action="load-samples">サンプルを読み込む</button><button class="btn danger" data-action="remove-samples">サンプルをゴミ箱へ移動</button></div>' +
    '<p class="muted small">サンプルの削除前には自動でバックアップを作成します。実データには影響しません。</p></div></div>' +
    '<div class="panel"><h3>エクスポート</h3><div class="toolbar"><a class="btn" href="/api/export">すべてをJSONで保存</a><a class="btn" href="/api/export?include_samples=0">実データのみ</a>' +
    '<a class="btn" href="/api/export?include_samples=0&include_files=1">実データ+PDF</a></div>' +
    '<h3>インポート</h3><p class="small">エクスポートしたJSONを「新しいテーマ」として追加します。既存データは上書きされません(取込前に自動バックアップ)。</p>' +
    '<div class="toolbar"><input type="file" id="imp-file" accept="application/json,.json"><button class="btn" data-action="import">取り込む</button></div></div>' +
    '<div class="panel"><h3>バックアップと復元</h3><p class="small">データベース全体のスナップショットです。起動時に1日1回自動作成され、自動では削除されません。復元の直前には現在の状態も自動でバックアップされるため、復元は取り消せます。</p>' +
    '<div class="toolbar"><button class="btn primary" data-action="backup">今すぐバックアップ</button></div>' +
    (backups.length ? '<div class="table-wrap"><table class="grid"><thead><tr><th>ファイル名</th><th>作成日時</th><th class="num">サイズ</th><th></th></tr></thead><tbody>' + backups.map((b) =>
      '<tr><td class="mono">' + esc(b.name) + "</td><td>" + esc(fmtDate(b.created_at)) + '</td><td class="num">' + Math.ceil(b.size / 1024) + ' KB</td><td><button class="btn small" data-action="restore-backup" data-name="' + esc(b.name) + '">この時点に復元</button></td></tr>').join("") +
      "</tbody></table></div>" : '<p class="muted">バックアップはまだありません</p>') + "</div>" +
    '<div class="panel"><h3>ゴミ箱のテーマ</h3>' + (deletedProjects.length ? "<ul>" + deletedProjects.map((x) => "<li>" + esc(x.title) + ' <span class="muted small">' + esc(fmtDate(x.deleted_at)) +
      '</span> <button class="btn small" data-action="restore" data-entity="projects" data-id="' + x.id + '">復元</button></li>').join("") + "</ul>" : '<p class="muted">なし</p>') + "</div>" +
    '<div class="panel"><h3>外部AI API(任意)</h3><p class="small">状態: ' + (ai.enabled ? '<span class="st-ok">有効</span>' : '<span class="muted">無効(既定)</span>') +
    "。APIキーは画面からは入力・表示しません。アプリのフォルダの <span class=\"mono\">.env</span> に設定してください(README参照)。APIを使わなくても、回答の手動貼付で比較機能をすべて利用できます。</p>" +
    '<table class="grid"><thead><tr><th>サービス</th><th>APIキー</th><th>モデル</th><th>利用可否</th></tr></thead><tbody>' + Object.keys(ai.providers).map((k) => {
      const p = ai.providers[k];
      return "<tr><td>" + esc(k) + "</td><td>" + (p.key_configured ? "設定済み" : "未設定") + "</td><td>" + esc(p.model || "未設定") + "</td><td>" + (p.ready ? '<span class="st-ok">可</span>' : '<span class="muted">不可</span>') + "</td></tr>";
    }).join("") + "</tbody></table></div>";
  $("#theme-sel").addEventListener("change", (e) => { S.ui.theme = e.target.value; saveUI(); applyTheme(); });
  $("#large-font").addEventListener("change", (e) => { S.ui.largeFont = e.target.checked; saveUI(); applyTheme(); });
}

/* ------------------------------------------------------------------ アクション */
const ACTIONS = {
  "toggle-nav": () => document.body.classList.toggle("nav-open"),
  "toggle-theme": () => { S.ui.theme = { auto: "light", light: "dark", dark: "auto" }[S.ui.theme] || "auto"; saveUI(); applyTheme(); },
  help: showHelp,
  "new-project": () => openForm("projects", null, { hide: ["is_sample"], onSaved: async (p) => { await loadProjects(); location.hash = "#/p/" + p.id + "/overview"; } }),
  "edit-project": () => openForm("projects", S.bundle.project, { onSaved: async () => { await refresh(); } }),
  "delete-project": () => removeItem("projects", S.bundle.project),
  new: (el) => newItem(el.dataset.entity),
  edit: (el) => {
    const row = (S.bundle[el.dataset.entity] || []).find((r) => String(r.id) === el.dataset.id);
    if (el.dataset.entity === "report_sections") { S.ui.selected.section = +el.dataset.id; saveUI(); }
    if (row) openForm(el.dataset.entity, row);
  },
  restore: (el) => restoreItem(el.dataset.entity, el.dataset.id),
  "add-link": (el) => {
    const t = el.dataset.target.split(":");
    openForm("links", { target_type: t[0], target_id: +t[1] });
  },
  "new-evidence-link": (el) => {
    const t = el.dataset.target.split(":");
    openForm("evidence", null, { onSaved: async (ev) => {
      try { await api("POST", "/projects/" + S.pid + "/links", { evidence_id: ev.id, target_type: t[0], target_id: +t[1], relation: "支持" }); toast("主張に対応付けました", "ok"); } catch (e) { showError(e); }
      await refresh();
    } });
  },
  "add-challenge": (el) => {
    const t = el.dataset.target.split(":");
    openForm("challenges", { target_type: t[0], target_id: +t[1] });
  },
  "add-alt": (el) => openForm("hypotheses", { role: "対立仮説", parent_id: +el.dataset.id, question_id: (S.bundle.hypotheses.find((h) => h.id === +el.dataset.id) || {}).question_id }),
  linkcheck: async (el) => {
    const n = S.bundle.sources.filter((s) => s.url).length;
    if (!n) { toast("URLのある情報源がありません"); return; }
    el.disabled = true;
    const prev = el.textContent;
    el.textContent = "検査中… (" + n + "件)";
    try {
      const r = await api("POST", "/projects/" + S.pid + "/linkcheck", {});
      toast("リンク検査完了: " + Object.keys(r.summary).map((k) => k + " " + r.summary[k]).join(" / "), "ok");
      await refresh();
    } catch (e) { showError(e); el.disabled = false; el.textContent = prev; }
  },
  "rerun-checks": () => renderProject(),
  "register-conflict": (el) => {
    const c = $("#tab-body")._cands[+el.dataset.idx];
    openForm("conflicts", { topic: c.target_title, kind: "矛盾", source_a_id: c.evidence_a.source_id, statement_a: c.evidence_a.content,
      source_b_id: c.evidence_b.source_id, statement_b: c.evidence_b.content });
  },
  "copy-prompt": (el) => copyText((S.bundle.ai_comparisons.find((c) => c.id === +el.dataset.id) || {}).prompt || ""),
  "add-response": (el) => openForm("ai_responses", { comparison_id: +el.dataset.id, obtained_at: new Date().toISOString().slice(0, 10) }, { hide: ["comparison_id"], fixed: { comparison_id: +el.dataset.id } }),
  "ai-run": async (el) => {
    const ok = await confirmDialog("外部AI APIの利用", el.dataset.provider + " のAPIにプロンプトを送信します。利用料金が発生する場合があります。送信してよろしいですか?", "送信する");
    if (!ok) return;
    el.disabled = true;
    el.textContent = "取得中…";
    try { await api("POST", "/ai/run", { comparison_id: +el.dataset.id, provider: el.dataset.provider }); toast("回答を取得しました", "ok"); await refresh(); }
    catch (e) { showError(e); await refresh(); }
  },
  "extract-claim": (el) => {
    const r = S.bundle.ai_responses.find((x) => x.id === +el.dataset.id);
    const box = $('[data-response="' + el.dataset.id + '"]');
    const selText = String(window.getSelection() || "").trim();
    const inBox = selText && box && box.textContent.indexOf(selText) >= 0;
    const comp = S.bundle.ai_comparisons.find((c) => c.id === r.comparison_id) || {};
    openForm("claims", { text: inBox ? selText : "", kind: "推測", status: "未確認", origin: "AI出力", confidence: 30, question_id: comp.question_id,
      notes: r.provider + " の回答(比較#" + r.comparison_id + ")から抽出。原典で確認すること。" });
  },
  "move-section": async (el) => {
    const secs = S.bundle.report_sections.slice().sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id);
    const i = secs.findIndex((s) => s.id === +el.dataset.id);
    const j = i + (+el.dataset.dir);
    if (i < 0 || j < 0 || j >= secs.length) return;
    S.ui.selected.section = secs[i].id; saveUI();
    // 並び順を 10 刻みで振り直して入れ替える
    const order = secs.map((s) => s.id);
    [order[i], order[j]] = [order[j], order[i]];
    try {
      for (let k = 0; k < order.length; k++) {
        const s = secs.find((x) => x.id === order[k]);
        if (s.position !== (k + 1) * 10) await api("PATCH", "/report_sections/" + s.id, { position: (k + 1) * 10 });
      }
      await refresh();
      const li = $('.outline li[data-id="' + el.dataset.id + '"] .t');
      if (li) li.focus();
    } catch (e) { showError(e); }
  },
  "save-report": async () => {
    try { const r = await api("POST", "/projects/" + S.pid + "/report", Object.assign({ save: true }, S.ui.reportOpts)); toast("保存しました: " + r.saved_as, "ok"); } catch (e) { showError(e); }
  },
  "copy-report": () => copyText($("#tab-body")._md || ""),
  backup: async () => { try { const b = await api("POST", "/backups"); toast("バックアップを作成しました: " + b.name, "ok"); renderSettings(); } catch (e) { showError(e); } },
  "restore-backup": async (el) => {
    const ok = await confirmDialog("バックアップから復元", el.dataset.name + " の時点にデータ全体を戻します。\n現在の状態は復元前に自動でバックアップされるため、後から元に戻せます。", "復元する");
    if (!ok) return;
    try {
      const r = await api("POST", "/backups/restore", { name: el.dataset.name });
      toast("復元しました。復元前の状態は " + r.safety_backup + " に保存されています", "ok");
      S.bundle = null; S.pid = null;
      await loadProjects(); renderSidebar(); renderSettings();
    } catch (e) { showError(e); }
  },
  import: async () => {
    const f = $("#imp-file").files[0];
    if (!f) { toast("JSONファイルを選んでください", "error"); return; }
    try {
      const text = await f.text();
      let data;
      try { data = JSON.parse(text); } catch (e) { throw new Error("JSONとして読み込めません"); }
      const r = await api("POST", "/import", data);
      toast(r.created_project_ids.length + " 件のテーマを取り込みました(取込前バックアップ: " + r.safety_backup + ")", "ok");
      await loadProjects(); renderSidebar(); renderSettings();
    } catch (e) { showError(e); }
  },
  "load-samples": async () => {
    try { const r = await api("POST", "/samples/load"); toast("サンプル " + r.created_project_ids.length + " 件を読み込みました", "ok"); await loadProjects(); renderSidebar(); renderSettings(); } catch (e) { showError(e); }
  },
  "remove-samples": async () => {
    const ok = await confirmDialog("サンプルの削除", "サンプルのテーマをすべてゴミ箱へ移動します(実データには影響しません)。実行前に自動でバックアップを作成します。", "ゴミ箱へ移動");
    if (!ok) return;
    try { const r = await api("POST", "/samples/remove"); toast("サンプル " + r.removed_project_ids.length + " 件をゴミ箱へ移動しました", "ok"); await loadProjects(); renderSidebar(); renderSettings(); } catch (e) { showError(e); }
  },
};

function newItem(entity) {
  if (!entity) {
    const tab = S.tab;
    entity = { questions: "questions", hypotheses: "hypotheses", sources: "sources", evidence: "evidence", claims: "claims",
      challenges: "challenges", conflicts: "conflicts", ai: "ai_comparisons", report: "report_sections" }[tab];
    if (!entity) return;
  }
  const defaults = {};
  if (entity === "report_sections") {
    const max = S.bundle.report_sections.reduce((m, s) => Math.max(m, s.position || 0), 0);
    defaults.position = max + 10;
  }
  if (entity === "sources") defaults.accessed_date = new Date().toISOString().slice(0, 10);
  if (entity === "ai_comparisons") {
    openForm(entity, defaults, { onSaved: async (c) => { S.ui.selected.comparison = c.id; saveUI(); await refresh(); } });
    return;
  }
  if (entity === "claims") {
    openForm(entity, defaults, { onSaved: async (c) => { S.ui.selected.claim = c.id; saveUI(); await refresh(); } });
    return;
  }
  openForm(entity, defaults);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("コピーしました", "ok"); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); toast("コピーしました", "ok"); } catch (e2) { toast("コピーできませんでした", "error"); }
    ta.remove();
  }
}

function showHelp() {
  const rows = [
    ["?", "この一覧を表示"], ["Ctrl + K", "テーマ内を横断検索"], ["/", "一覧の絞り込み検索へ移動"], ["n", "現在の画面で新規作成"],
    ["1〜9, 0", "テーマ内のタブを切替(概要〜レポート)"], ["c", "検査タブへ移動"], ["r", "検査タブで再検査"], ["j / k", "一覧の行を上下に移動"],
    ["Enter", "選択中の行を開く"], ["h", "テーマ一覧へ戻る"], ["Ctrl + Enter", "フォームを保存"], ["Esc", "ダイアログ・検索を閉じる"], ["Alt + ↑ / ↓", "レポートの節を移動(節を選択中)"],
  ];
  openDialog({ title: "キーボード操作", body: '<table class="keys">' + rows.map((r) => "<tr><td><kbd>" + esc(r[0]) + "</kbd></td><td>" + esc(r[1]) + "</td></tr>").join("") + "</table>" + legendHtml(),
    buttons: [{ label: "閉じる", action: (c) => c() }] });
}

/* ------------------------------------------------------------------ 横断検索 */
let searchTimer = null, searchItems = [], searchIdx = -1;
function closeSearch() { const r = $("#search-results"); if (r) r.hidden = true; searchIdx = -1; }
async function doSearch(q) {
  const box = $("#search-results");
  q = q.trim();
  if (!q) { closeSearch(); return; }
  let items = [];
  const projHits = S.projects.filter((p) => (p.title + " " + (p.purpose || "")).toLowerCase().indexOf(q.toLowerCase()) >= 0)
    .map((p) => ({ entity: "projects", entity_label: "テーマ", id: p.id, title: p.title, pid: p.id }));
  items = items.concat(projHits);
  if (S.view === "project" && S.pid) {
    try { items = items.concat((await api("GET", "/projects/" + S.pid + "/search?q=" + encodeURIComponent(q))).map((x) => Object.assign({ pid: S.pid }, x))); } catch (e) { /* 検索失敗は無視 */ }
  }
  searchItems = items.slice(0, 50);
  searchIdx = -1;
  box.innerHTML = searchItems.length ? searchItems.map((x, i) => '<button type="button" role="option" data-i="' + i + '"><span class="tag">' + esc(x.entity_label) + "</span> " + esc(clip(x.title, 90)) + "</button>").join("")
    : '<div class="muted small p8">該当なし' + (S.view === "project" ? "" : "(テーマを開くと、テーマ内の全項目を検索できます)") + "</div>";
  box.hidden = false;
}
function openSearchItem(x) {
  closeSearch();
  $("#global-search").value = "";
  $("#global-search").blur();
  if (x.entity === "projects") { location.hash = "#/p/" + x.id + "/overview"; return; }
  const tab = ENTITY_TAB[x.entity] || "overview";
  if (x.entity === "links") { const l = S.bundle.links.find((y) => y.id === x.id); if (l && l.target_type === "claim") { S.ui.selected.claim = l.target_id; saveUI(); } }
  const target = "#/p/" + x.pid + "/" + tab + "/" + x.entity + "-" + x.id;
  if (location.hash === target) route(); else location.hash = target;
}

/* ------------------------------------------------------------------ テーマ・キーボード */
function applyTheme() {
  const dark = S.ui.theme === "dark" || (S.ui.theme === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.documentElement.style.setProperty("--fs", S.ui.largeFont ? "17px" : "15px");
  const b = $("#theme-btn");
  if (b) b.textContent = "表示: " + ({ auto: "自動", light: "ライト", dark: "ダーク" }[S.ui.theme] || "自動");
}

function isTyping(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

function onKey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#global-search").focus(); $("#global-search").select(); return; }
  if (S.dialogOpen) return;
  if (e.target && e.target.id === "global-search") return;
  if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && S.tab === "report" && S.ui.selected.section) {
    const btn = $('.outline li[data-id="' + S.ui.selected.section + '"] [data-dir="' + (e.key === "ArrowUp" ? "-1" : "1") + '"]');
    if (btn) { e.preventDefault(); ACTIONS["move-section"](btn); }
    return;
  }
  if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) {
    if (e.key === "Escape" && isTyping(e)) e.target.blur();
    return;
  }
  const k = e.key;
  if (k === "?") { e.preventDefault(); showHelp(); return; }
  if (k === "/") { const q = $(".list-q"); if (q) { e.preventDefault(); q.focus(); } return; }
  if (k === "h") { location.hash = "#/"; return; }
  if (k === "n") {
    e.preventDefault();
    if (S.view === "project") newItem(); else ACTIONS["new-project"]();
    return;
  }
  if (S.view === "project") {
    const tab = TABS.find((t) => t.key === k);
    if (tab) { location.hash = "#/p/" + S.pid + "/" + tab.id; return; }
    if (k === "r" && S.tab === "checks") { renderProject(); return; }
  }
  if (k === "j" || k === "k" || k === "ArrowDown" && e.target === document.body || k === "Enter") {
    const rows = $$(".list-body tr[data-id]");
    if (!rows.length) return;
    if (k === "Enter") {
      if (S.cursor >= 0 && rows[S.cursor] && document.activeElement === rows[S.cursor]) { e.preventDefault(); rows[S.cursor].click(); }
      return;
    }
    e.preventDefault();
    S.cursor = Math.max(0, Math.min(rows.length - 1, S.cursor + (k === "k" ? -1 : 1)));
    rows.forEach((r, i) => r.classList.toggle("selected", i === S.cursor));
    rows[S.cursor].focus();
    rows[S.cursor].scrollIntoView({ block: "nearest" });
  }
}

/* ------------------------------------------------------------------ 起動 */
async function init() {
  applyTheme();
  if (window.matchMedia) window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-action]");
    if (a && ACTIONS[a.dataset.action] && !a.disabled) {
      if (a.tagName === "A" && a.getAttribute("href") === "#") e.preventDefault();
      ACTIONS[a.dataset.action](a, e);
    }
    if (!e.target.closest(".top-search")) closeSearch();
    if (document.body.classList.contains("nav-open") && !e.target.closest(".sidebar, .nav-toggle")) document.body.classList.remove("nav-open");
  });
  document.addEventListener("keydown", (e) => {
    const a = e.target.closest && e.target.closest('[data-action][tabindex="0"]');
    if (a && (e.key === "Enter" || e.key === " ") && a.tagName !== "BUTTON") { e.preventDefault(); ACTIONS[a.dataset.action](a, e); }
  });
  document.addEventListener("keydown", onKey);
  const gs = $("#global-search");
  gs.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => doSearch(gs.value), 200); });
  gs.addEventListener("keydown", (e) => {
    const btns = $$("#search-results button");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!btns.length) return;
      searchIdx = (searchIdx + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length;
      btns.forEach((b, i) => b.setAttribute("aria-selected", i === searchIdx ? "true" : "false"));
      btns[searchIdx].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const x = searchItems[searchIdx >= 0 ? searchIdx : 0];
      if (x) openSearchItem(x);
    } else if (e.key === "Escape") { closeSearch(); gs.blur(); }
  });
  $("#search-results").addEventListener("click", (e) => { const b = e.target.closest("button[data-i]"); if (b) openSearchItem(searchItems[+b.dataset.i]); });
  window.addEventListener("hashchange", route);
  try {
    S.schema = await api("GET", "/schema");
    await loadProjects();
  } catch (e) {
    $("#main").innerHTML = '<div class="banner warn">' + esc(e.message) + "</div>";
    return;
  }
  await route();
}

init();
