/* 研修要求トレーサビリティ管理 - 画面ロジック(依存ライブラリなし) */
"use strict";

// ------------------------------------------------------------------ 共通
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = (iso) => (iso ? String(iso).slice(0, 16).replace("T", " ") : "");
const fmtMin = (m) => (m === null || m === undefined || m === "" ? "" : `${m}`);
const S = {
  meta: null, projects: [], pid: null, items: [], links: [], view: "dashboard",
  itemFilter: { type: "", q: "", status: "", progress: "", priority: "", deleted: false, sort: "uid", dir: 1 },
  selIndex: 0, drawer: null, matrixKey: "req_mat", matrixOpts: { uncoveredOnly: false, rows: ["CR", "TR"], cols: ["MAT"], indirect: true },
  issueFilter: { rule: "", severity: "" }, impactId: null, historyFilter: { entity: "", action: "", q: "" },
};
const ACTION_LABELS = { create: "作成", update: "更新", delete: "削除", restore: "復元", import: "取込",
  submit: "レビュー依頼", approve: "承認", reject: "差戻し", obsolete: "廃止", reopen: "下書きに戻す" };
const ENTITY_LABELS = { item: "項目", link: "関連", project: "プロジェクト", baseline: "ベースライン" };

const typeLabel = (code) => S.meta?.types.find((t) => t.code === code)?.label ?? code;
const typeDef = (code) => S.meta.types.find((t) => t.code === code);
const actor = () => localStorage.getItem("ttm.actor") || "";

async function api(method, url, body) {
  const opt = { method, headers: { "X-TTM-Request": "1", "X-TTM-Actor": encodeURIComponent(actor()) } };
  if (body !== undefined) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, opt); } catch (e) { throw new Error("サーバに接続できません。アプリが起動しているか確認してください。"); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new Error((data && data.error) || `エラーが発生しました(HTTP ${res.status})`);
  return data;
}

function toast(msg, isErr = false) {
  const d = document.createElement("div");
  d.textContent = msg;
  if (isErr) d.className = "err";
  const box = $("#toast");
  box.appendChild(d);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => d.remove(), isErr ? 7000 : 3500);
}
async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message, true); return undefined; }
}

// ダイアログ(ブラウザ標準の alert/confirm は使わない)
function dialog({ title, message = "", input = null, okText = "OK", cancelText = "キャンセル", danger = false, requireText = null }) {
  return new Promise((resolve) => {
    const dlg = $("#dlg");
    const inputHtml = input === null ? "" : (input.multiline
      ? `<textarea id="dlgInput" rows="3" placeholder="${esc(input.placeholder || "")}">${esc(input.value || "")}</textarea>`
      : `<input id="dlgInput" type="text" placeholder="${esc(input.placeholder || "")}" value="${esc(input.value || "")}">`);
    dlg.innerHTML = `<form method="dialog"><div class="dlg-head">${esc(title)}</div>
      <div class="dlg-body">${esc(message)}${inputHtml}<div id="dlgErr" class="error-text"></div></div>
      <div class="dlg-foot"><button class="btn" value="cancel" type="button" id="dlgCancel">${esc(cancelText)}</button>
      <button class="btn ${danger ? "danger" : "primary"}" value="ok" id="dlgOk">${esc(okText)}</button></div></form>`;
    const close = (v) => { dlg.close(); resolve(v); };
    $("#dlgCancel", dlg).onclick = () => close(null);
    dlg.oncancel = (e) => { e.preventDefault(); close(null); };
    $("form", dlg).onsubmit = (e) => {
      e.preventDefault();
      const val = input === null ? true : $("#dlgInput", dlg).value;
      if (requireText !== null && val !== requireText) { $("#dlgErr", dlg).textContent = `「${requireText}」と入力してください。`; return; }
      if (input && input.required && !String(val).trim()) { $("#dlgErr", dlg).textContent = "入力してください。"; return; }
      close(val);
    };
    dlg.showModal();
    (input === null ? $("#dlgOk", dlg) : $("#dlgInput", dlg)).focus();
  });
}
const confirmDlg = (title, message, opts = {}) => dialog({ title, message, ...opts });

const statusBadge = (s) => `<span class="st st-${esc(s)}">${esc(s)}</span>`;
const sevBadge = (s) => `<span class="sev sev-${esc(s)}">${esc(s)}</span>`;
const chip = (it) => `<span class="chip" data-open="${it.id}" title="${esc(it.title)}" tabindex="0">${esc(it.uid)}</span>`;

function download(url) {
  const a = document.createElement("a");
  a.href = url; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}

// ------------------------------------------------------------------ 初期化
async function init() {
  $("#actorInput").value = actor();
  $("#actorInput").addEventListener("change", (e) => { localStorage.setItem("ttm.actor", e.target.value.trim()); toast("利用者名を保存しました。"); });
  $("#themeBtn").addEventListener("click", cycleTheme);
  $("#helpBtn").addEventListener("click", showHelp);
  $("#projectSelect").addEventListener("change", (e) => selectProject(Number(e.target.value)));
  document.addEventListener("keydown", onKey);
  document.addEventListener("click", onGlobalClick);
  window.addEventListener("hashchange", route);
  updateThemeLabel();
  const meta = await guard(() => api("GET", "/api/meta"));
  if (!meta) { $("#main").innerHTML = `<p class="error-text">初期化に失敗しました。サーバを確認してください。</p>`; return; }
  S.meta = meta;
  await loadProjects();
  const saved = Number(localStorage.getItem("ttm.project"));
  const pid = S.projects.find((p) => p.id === saved) ? saved : S.projects[0]?.id;
  if (pid) await selectProject(pid, false);
  route();
}

async function loadProjects() {
  S.projects = (await guard(() => api("GET", "/api/projects"))) || [];
  const sel = $("#projectSelect");
  sel.innerHTML = S.projects.map((p) => `<option value="${p.id}">${esc(p.code)}: ${esc(p.name)}${p.is_sample ? "(サンプル)" : ""}</option>`).join("")
    || `<option value="">(プロジェクトがありません)</option>`;
  if (S.pid) sel.value = S.pid;
}

const project = () => S.projects.find((p) => p.id === S.pid);

async function selectProject(pid, rerender = true) {
  S.pid = pid;
  localStorage.setItem("ttm.project", pid);
  $("#projectSelect").value = pid;
  $("#sampleBadge").hidden = !project()?.is_sample;
  closeDrawer();
  await reloadData();
  if (rerender) render();
}

async function reloadData() {
  if (!S.pid) { S.items = []; S.links = []; return; }
  const [items, links] = await Promise.all([
    api("GET", `/api/projects/${S.pid}/items?include_deleted=1`), api("GET", `/api/projects/${S.pid}/links`)]);
  S.items = items; S.links = links;
}

function cycleTheme() {
  const order = ["auto", "light", "dark"];
  const cur = localStorage.getItem("ttm.theme") || "auto";
  const next = order[(order.indexOf(cur) + 1) % order.length];
  localStorage.setItem("ttm.theme", next);
  const dark = next === "dark" || (next === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  updateThemeLabel();
}
function updateThemeLabel() {
  const t = localStorage.getItem("ttm.theme") || "auto";
  $("#themeBtn").textContent = { auto: "テーマ: 自動", light: "テーマ: ライト", dark: "テーマ: ダーク" }[t];
}

// ------------------------------------------------------------------ ルーティング
function route() {
  const h = location.hash.replace(/^#\//, "");
  const [view, arg] = h.split("/");
  S.view = view || "dashboard";
  if (S.view === "matrix" && arg) S.matrixKey = arg;
  if (S.view === "impact" && arg) S.impactId = Number(arg);
  if (S.view === "issues" && arg) S.issueFilter.rule = arg;
  if (S.view === "items" && arg) S.itemFilter.type = arg === "all" ? "" : arg;
  render();
}
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

const VIEWS = {};
async function render() {
  $$(".sidenav a").forEach((a) => a.classList.toggle("active", a.dataset.view === S.view));
  const main = $("#main");
  if (!S.pid && !["settings", "data"].includes(S.view)) {
    main.innerHTML = `<h1>研修プロジェクトがありません</h1><p class="lead">「プロジェクト設定」で新規作成するか、「出力・バックアップ」からサンプルを投入してください。</p>
      <p><a href="#/settings">プロジェクト設定へ</a> / <a href="#/data">出力・バックアップへ</a></p>`;
    return;
  }
  const fn = VIEWS[S.view] || VIEWS.dashboard;
  try { await fn(main); } catch (e) { main.innerHTML = `<p class="error-text">${esc(e.message)}</p>`; }
}
async function refresh() { await reloadData(); await render(); if (S.drawer?.id) await openItem(S.drawer.id, S.drawer.tab, true); }

// ------------------------------------------------------------------ ダッシュボード
VIEWS.dashboard = async (main) => {
  const p = project();
  const d = await api("GET", `/api/projects/${S.pid}/dashboard`);
  const rules = S.meta.rules;
  const tc = d.time;
  const total = Object.values(d.by_type).reduce((a, b) => a + b, 0);
  main.innerHTML = `
    <h1>${esc(p.name)}</h1>
    <p class="lead">${esc(p.customer || "")}${p.customer ? " / " : ""}研修時間 ${esc(fmtMin(p.total_minutes) || "未設定")} 分${p.days ? ` / ${esc(p.days)} 日間` : ""}
      ${p.is_sample ? ` / <strong>サンプルデータ</strong>(架空のデータです)` : ""}</p>
    <h2>管理項目(${total}件 / 関連 ${d.links}件)</h2>
    <div class="kpis">${S.meta.display_order.map((t) => `<button class="kpi" data-go="#/items/${t}"><div class="v">${d.by_type[t]}</div><div class="k">${esc(typeLabel(t))}</div></button>`).join("")}</div>
    <div class="grid2">
      <section><h2>検出結果</h2>
        <table class="data compact"><thead><tr><th>重要度</th><th>検出ルール</th><th class="num">件数</th></tr></thead><tbody>
        ${rules.map((r) => `<tr class="clickable" data-go="#/issues/${r.code}"><td>${sevBadge(r.severity)}</td><td>${esc(r.title)}</td><td class="num">${d.issue_counts[r.code] ? `<strong>${d.issue_counts[r.code]}</strong>` : "0"}</td></tr>`).join("")}
        </tbody></table></section>
      <section><h2>対応表のカバレッジ</h2>
        <table class="data compact"><thead><tr><th>対応表</th><th class="num">対応あり/行数</th><th>充足率</th></tr></thead><tbody>
        ${Object.entries(d.coverage).map(([k, c]) => `<tr class="clickable" data-go="#/matrix/${k}"><td>${esc(c.title)}</td><td class="num">${c.covered} / ${c.rows}</td>
          <td><span class="bar"><i style="width:${Math.round((c.rate ?? 0) * 100)}%"></i></span> ${c.rate === null ? "-" : Math.round(c.rate * 100) + "%"}</td></tr>`).join("")}
        </tbody></table>
        <h2>承認状態</h2>
        <table class="data compact"><tbody>${S.meta.statuses.map((s) => `<tr class="clickable" data-go="#/approval"><td>${statusBadge(s)}</td><td class="num">${d.by_status[s]}</td></tr>`).join("")}</tbody></table>
        <h2>時間の整合</h2>
        <table class="data compact"><tbody>
          <tr><td>研修時間(設定値)</td><td class="num">${esc(fmtMin(tc.total_minutes) || "未設定")} 分</td></tr>
          <tr><td>カリキュラム項目の合計</td><td class="num">${tc.curriculum_minutes} 分 ${tc.total_minutes !== null && tc.curriculum_minutes !== tc.total_minutes ? `<span class="sev sev-高">不一致</span>` : ""}</td></tr>
          <tr><td>演習時間の合計</td><td class="num">${tc.exercise_minutes} 分${tc.exercise_ratio !== null ? `(研修時間の ${Math.round(tc.exercise_ratio * 100)}%)` : ""}</td></tr>
        </tbody></table>
      </section>
    </div>
    <h2>最近の変更</h2>${historyTable(d.recent_history, false)}`;
};

// ------------------------------------------------------------------ 項目管理
function filteredItems() {
  const f = S.itemFilter;
  const q = f.q.trim().toLowerCase();
  let list = S.items.filter((i) => (f.deleted ? true : !i.deleted)
    && (!f.type || i.type === f.type) && (!f.status || i.status === f.status)
    && (!f.progress || i.progress === f.progress) && (!f.priority || i.priority === f.priority)
    && (!q || [i.uid, i.title, i.description, i.tags, i.owner, JSON.stringify(i.attrs)].join(" ").toLowerCase().includes(q)));
  const order = Object.fromEntries(S.meta.display_order.map((t, n) => [t, n]));
  const key = {
    uid: (i) => [order[i.type], i.uid], type: (i) => [order[i.type], i.uid], title: (i) => [i.title],
    status: (i) => [S.meta.statuses.indexOf(i.status), i.uid], progress: (i) => [S.meta.progresses.indexOf(i.progress), i.uid],
    priority: (i) => [S.meta.priorities.indexOf(i.priority), i.uid], minutes: (i) => [i.minutes ?? -1, i.uid],
    link_count: (i) => [i.link_count, i.uid], owner: (i) => [i.owner, i.uid], updated_at: (i) => [i.updated_at, i.uid],
  }[f.sort];
  list.sort((a, b) => {
    const ka = key(a), kb = key(b);
    for (let n = 0; n < ka.length; n++) {
      if (ka[n] < kb[n]) return -f.dir;
      if (ka[n] > kb[n]) return f.dir;
    }
    return 0;
  });
  return list;
}

VIEWS.items = async (main) => {
  const f = S.itemFilter;
  const counts = {};
  S.items.filter((i) => !i.deleted).forEach((i) => { counts[i.type] = (counts[i.type] || 0) + 1; });
  const live = S.items.filter((i) => !i.deleted).length;
  const opt = (arr, v, all) => `<option value="">${all}</option>` + arr.map((x) => `<option ${x === v ? "selected" : ""}>${esc(x)}</option>`).join("");
  main.innerHTML = `
    <h1>項目管理</h1>
    <p class="lead">管理対象の登録・編集・関連付けを行います。行を選んで Enter で詳細、<kbd>n</kbd> で新規作成、<kbd>/</kbd> で検索。</p>
    <div class="tabs" role="tablist" aria-label="種別">
      <button role="tab" data-type="" aria-selected="${!f.type}">すべて<span class="cnt">${live}</span></button>
      ${S.meta.display_order.map((t) => `<button role="tab" data-type="${t}" aria-selected="${f.type === t}">${esc(typeLabel(t))}<span class="cnt">${counts[t] || 0}</span></button>`).join("")}
    </div>
    <div class="toolbar">
      <input id="itemSearch" type="search" placeholder="ID・タイトル・説明・タグで検索 ( / )" value="${esc(f.q)}" aria-label="検索">
      <select id="fStatus" aria-label="承認状態">${opt(S.meta.statuses, f.status, "承認状態: すべて")}</select>
      <select id="fProgress" aria-label="対応状況">${opt(S.meta.progresses, f.progress, "対応状況: すべて")}</select>
      <select id="fPriority" aria-label="優先度">${opt(S.meta.priorities, f.priority, "優先度: すべて")}</select>
      <label class="small"><input id="fDeleted" type="checkbox" ${f.deleted ? "checked" : ""}> 削除済みも表示</label>
      <span class="spacer"></span>
      <span id="itemCount" class="muted small"></span>
      <button class="btn primary" id="newItemBtn">新規作成 (n)</button>
    </div>
    <div class="table-wrap"><table class="data" id="itemTable"><thead><tr>
      ${[["uid", "ID"], ["type", "種別"], ["title", "タイトル"], ["status", "承認状態"], ["progress", "対応状況"], ["priority", "優先度"],
        ["minutes", "時間(分)"], ["link_count", "関連"], ["owner", "担当者"], ["updated_at", "更新日時"]]
        .map(([k, l]) => `<th class="sortable ${["minutes", "link_count"].includes(k) ? "num" : ""} ${["owner", "updated_at"].includes(k) ? "hide-narrow" : ""}" data-sort="${k}" aria-sort="${f.sort === k ? (f.dir > 0 ? "ascending" : "descending") : "none"}" tabindex="0">${l}</th>`).join("")}
    </tr></thead><tbody></tbody></table></div>`;
  renderItemRows();
  const upd = () => { S.selIndex = 0; renderItemRows(); };
  $("#itemSearch").addEventListener("input", (e) => { f.q = e.target.value; upd(); });
  $("#fStatus").addEventListener("change", (e) => { f.status = e.target.value; upd(); });
  $("#fProgress").addEventListener("change", (e) => { f.progress = e.target.value; upd(); });
  $("#fPriority").addEventListener("change", (e) => { f.priority = e.target.value; upd(); });
  $("#fDeleted").addEventListener("change", (e) => { f.deleted = e.target.checked; upd(); });
  $("#newItemBtn").addEventListener("click", () => newItem(f.type || "CR"));
  $$(".tabs [data-type]", main).forEach((b) => b.addEventListener("click", () => { f.type = b.dataset.type; S.selIndex = 0; VIEWS.items(main); }));
  $$("th.sortable", main).forEach((th) => {
    const act = () => { if (f.sort === th.dataset.sort) f.dir = -f.dir; else { f.sort = th.dataset.sort; f.dir = 1; } VIEWS.items(main); };
    th.addEventListener("click", act);
    th.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); act(); } });
  });
};

function renderItemRows() {
  const list = filteredItems();
  S.selIndex = Math.max(0, Math.min(S.selIndex, list.length - 1));
  $("#itemCount").textContent = `${list.length} 件`;
  $("#itemTable tbody").innerHTML = list.map((i, n) => `
    <tr class="clickable ${i.deleted ? "deleted" : ""} ${n === S.selIndex ? "sel" : ""}" data-open="${i.id}" data-index="${n}">
      <td class="mono nowrap">${esc(i.uid)}</td><td class="tlabel">${esc(typeLabel(i.type))}</td><td class="title-col">${esc(i.title)}</td>
      <td>${statusBadge(i.status)}</td><td class="nowrap">${esc(i.progress)}</td><td>${esc(i.priority)}</td>
      <td class="num">${esc(fmtMin(i.minutes))}</td><td class="num">${i.link_count ?? 0}</td><td class="hide-narrow">${esc(i.owner)}</td>
      <td class="small nowrap hide-narrow">${esc(fmtTime(i.updated_at))}</td></tr>`).join("")
    || `<tr><td colspan="10" class="empty">該当する項目はありません。</td></tr>`;
}

function moveSel(delta) {
  const rows = $$("#itemTable tbody tr[data-open]");
  if (!rows.length) return;
  S.selIndex = Math.max(0, Math.min(rows.length - 1, S.selIndex + delta));
  rows.forEach((r, n) => r.classList.toggle("sel", n === S.selIndex));
  rows[S.selIndex].scrollIntoView({ block: "nearest" });
}

// ------------------------------------------------------------------ 詳細ドロワー
function closeDrawer() {
  S.drawer = null;
  document.body.classList.remove("drawer-open");
  const d = $("#drawer");
  d.hidden = true; d.innerHTML = "";
}

function fieldInput(f, val, disabled) {
  const id = `attr_${f.key}`;
  const dis = disabled ? "disabled" : "";
  if (f.kind === "textarea") return `<textarea id="${id}" data-attr="${f.key}" rows="3" ${dis}>${esc(val ?? "")}</textarea>`;
  if (f.kind === "select") return `<select id="${id}" data-attr="${f.key}" ${dis}><option value="">(未設定)</option>${f.options.map((o) => `<option ${o === val ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  const type = f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text";
  return `<input id="${id}" type="${type}" data-attr="${f.key}" value="${esc(val ?? "")}" ${type === "number" ? 'step="any" min="0"' : ""} ${dis}>`;
}

function itemForm(it, isNew) {
  const t = typeDef(it.type);
  const dis = it.deleted;
  const sel = (id, arr, v) => `<select id="${id}" ${dis ? "disabled" : ""}>${arr.map((x) => `<option ${x === v ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
  return `<form id="itemForm" autocomplete="off">
    ${isNew ? `<div class="field"><label for="f_type" class="req">種別</label><select id="f_type">${S.meta.display_order.map((c) => `<option value="${c}" ${c === it.type ? "selected" : ""}>${esc(typeLabel(c))}</option>`).join("")}</select></div>` : ""}
    <div class="field"><label for="f_title" class="req">タイトル</label><input id="f_title" type="text" maxlength="${S.meta.limits.title_max}" value="${esc(it.title || "")}" required ${dis ? "disabled" : ""}></div>
    <div class="field"><label for="f_desc">説明</label><textarea id="f_desc" rows="4" maxlength="${S.meta.limits.text_max}" ${dis ? "disabled" : ""}>${esc(it.description || "")}</textarea></div>
    <div class="field"><label for="f_priority">優先度</label>${sel("f_priority", S.meta.priorities, it.priority || "中")}</div>
    <div class="field"><label for="f_progress">対応状況</label>${sel("f_progress", S.meta.progresses, it.progress || "未着手")}</div>
    <div class="field"><label for="f_owner">担当者</label><input id="f_owner" type="text" maxlength="100" value="${esc(it.owner || "")}" ${dis ? "disabled" : ""}></div>
    ${t.has_minutes ? `<div class="field"><label for="f_minutes">時間(分)</label><input id="f_minutes" type="number" min="0" max="${S.meta.limits.minutes_max}" step="1" value="${esc(it.minutes ?? "")}" ${dis ? "disabled" : ""}></div>` : ""}
    ${t.fields.map((f) => `<div class="field"><label for="attr_${f.key}">${esc(f.label)}</label>${fieldInput(f, (it.attrs || {})[f.key], dis)}</div>`).join("")}
    <div class="field"><label for="f_tags">タグ</label><input id="f_tags" type="text" placeholder="カンマ区切り" value="${esc(it.tags || "")}" ${dis ? "disabled" : ""}></div>
    <div id="formErr" class="error-text" role="alert"></div>
    <div class="form-actions">
      ${dis ? `<button type="button" class="btn primary" data-act="restore">復元する</button>`
        : `<button type="submit" class="btn primary">${isNew ? "登録" : "保存"} (Ctrl+S)</button>`}
      ${!isNew && !dis ? `<button type="button" class="btn danger" data-act="delete">削除</button>` : ""}
      <button type="button" class="btn" data-act="close">閉じる (Esc)</button>
    </div></form>`;
}

function readForm(type) {
  const t = typeDef(type);
  const data = {
    title: $("#f_title").value, description: $("#f_desc").value, priority: $("#f_priority").value,
    progress: $("#f_progress").value, owner: $("#f_owner").value, tags: $("#f_tags").value, attrs: {},
  };
  if (t.has_minutes) data.minutes = $("#f_minutes").value === "" ? null : $("#f_minutes").value;
  $$("[data-attr]", $("#itemForm")).forEach((el) => { if (el.value !== "") data.attrs[el.dataset.attr] = el.value; });
  return data;
}

function newItem(type) {
  S.drawer = { id: null, tab: "basic", type };
  const d = $("#drawer");
  d.hidden = false;
  document.body.classList.add("drawer-open");
  const it = { type, attrs: {} };
  d.innerHTML = `<div class="drawer-head"><div class="title"><h2>新規作成</h2><button class="btn small" data-act="close" aria-label="閉じる">×</button></div><p class="small muted">IDは登録時に自動で付与されます(研修コード-種別-連番)。</p></div>
    <div class="drawer-body">${itemForm(it, true)}</div>`;
  const bind = () => {
    $("#f_type").addEventListener("change", (e) => { newItem(e.target.value); });
    $("#itemForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = { ...readForm(S.drawer.type), type: S.drawer.type };
      try {
        const created = await api("POST", `/api/projects/${S.pid}/items`, data);
        toast(`${created.uid} を登録しました。`);
        await reloadData(); await render();
        await openItem(created.id, "links");
      } catch (err) { $("#formErr").textContent = err.message; }
    });
  };
  bind();
  $("#f_title").focus();
}

async function openItem(id, tab = "basic", keepScroll = false) {
  const d = $("#drawer");
  const scroll = d.scrollTop;
  let data;
  try { data = await api("GET", `/api/items/${id}`); } catch (e) { toast(e.message, true); return; }
  S.drawer = { id, tab, data };
  const it = data.item;
  const acts = Object.entries(S.meta.approval_actions).filter(([, a]) => a.from.includes(it.status));
  d.hidden = false;
  document.body.classList.add("drawer-open");
  const tabBtn = (k, l) => `<button role="tab" data-tab="${k}" aria-selected="${tab === k}">${l}</button>`;
  d.innerHTML = `<div class="drawer-head">
      <div class="title"><div><div class="mono">${esc(it.uid)} <span class="tlabel">${esc(typeLabel(it.type))}</span> ${statusBadge(it.status)} <span class="small muted">版 ${it.version}</span></div>
        <h2>${esc(it.title)}</h2></div><button class="btn small" data-act="close" aria-label="閉じる">×</button></div>
      ${it.deleted ? `<div class="notice">この項目は削除済みです(関連は保持されています)。復元すると元に戻ります。</div>` : ""}
      <div class="tabs" role="tablist">${tabBtn("basic", "基本情報")}${tabBtn("links", `関連 (${data.related.filter((r) => !r.item.deleted).length})`)}${tabBtn("history", `履歴 (${data.history.length + data.link_history.length})`)}${tabBtn("impact", "影響範囲")}</div>
    </div><div class="drawer-body" id="drawerBody"></div>`;
  const body = $("#drawerBody");
  if (tab === "basic") {
    body.innerHTML = `<div class="approval-box">
        <div class="row"><strong>承認状態:</strong> ${statusBadge(it.status)}
        ${it.approved_by && it.status === "承認済" ? `<span class="small muted">承認者 ${esc(it.approved_by)} / ${esc(fmtTime(it.approved_at))}</span>` : ""}</div>
        ${it.deleted ? "" : `<div class="row" style="margin-top:6px">${acts.map(([k, a]) => `<button class="btn small" data-approval="${k}">${esc(a.label)}</button>`).join("") || `<span class="muted small">可能な操作はありません</span>`}</div>`}
        ${it.status === "承認済" ? `<p class="small muted" style="margin:6px 0 0">承認済み項目のタイトル・説明・時間・属性を変更すると「下書き」に戻り、再承認が必要になります。</p>` : ""}
      </div>${itemForm(it, false)}`;
    $("#itemForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveItem();
    });
  } else if (tab === "links") {
    renderLinksTab(body, data);
  } else if (tab === "history") {
    const all = [...data.history, ...data.link_history].sort((a, b) => b.id - a.id);
    body.innerHTML = historyList(all, it);
  } else if (tab === "impact") {
    if (it.deleted) { body.innerHTML = `<p class="muted">削除済み項目は影響分析の対象外です。</p>`; }
    else {
      const im = await api("GET", `/api/projects/${S.pid}/impact?item_id=${id}`);
      body.innerHTML = `<p class="small">この項目を変更した場合に見直しが必要となる下流の項目です。</p>${impactSummary(im)}${impactTable(im, true)}
        <p><button class="btn" data-go="#/impact/${id}">変更影響分析画面で開く</button></p>`;
    }
  }
  if (keepScroll) d.scrollTop = scroll;
}

async function saveItem() {
  const it = S.drawer.data.item;
  const data = { ...readForm(it.type), expected_version: it.version };
  try {
    const after = await api("PUT", `/api/items/${it.id}`, data);
    if (after.version === it.version) toast("変更はありません。");
    else toast(after.status !== it.status ? `${after.uid} を保存しました(承認状態: ${after.status})。` : `${after.uid} を保存しました。`);
    await reloadData(); await render(); await openItem(it.id, "basic", true);
  } catch (err) { const e = $("#formErr"); if (e) e.textContent = err.message; else toast(err.message, true); }
}

function suggestedTypes(type) {
  const m = { CR: ["TR", "CON", "LP", "EV"], TR: ["CR", "OBJ", "CON", "LP"], CON: ["TR", "CUR", "MAT"], LP: ["TR", "OBJ"],
    OBJ: ["TR", "CUR", "MAT", "EX", "EV"], CUR: ["OBJ", "MAT", "EX"], MAT: ["CUR", "OBJ", "EX"], EX: ["CUR", "MAT", "OBJ", "EV"],
    EV: ["OBJ", "EX"], FB: ["CHG", "CR", "TR"], CHG: ["FB", "TR", "OBJ", "CUR", "MAT", "EX", "EV"] };
  return m[type] || [];
}

function renderLinksTab(body, data) {
  const it = data.item;
  const groups = {};
  data.related.forEach((r) => { (groups[r.item.type] = groups[r.item.type] || []).push(r); });
  const sugg = suggestedTypes(it.type);
  const pickType = S.drawer.pickType || sugg[0] || "CR";
  body.innerHTML = `
    ${S.meta.display_order.filter((t) => groups[t]).map((t) => `<div class="rel-group"><h3>${esc(typeLabel(t))}(${groups[t].length})</h3>
      ${groups[t].map((r) => `<div class="rel-row">${chip(r.item)}<span class="${r.item.deleted ? "muted" : ""}">${esc(r.item.title)}${r.item.deleted ? "(削除済み)" : ""} ${statusBadge(r.item.status)}</span>
        <select data-linkkind="${r.link_id}" aria-label="関連種別" ${it.deleted ? "disabled" : ""}>${S.meta.link_kinds.map((k) => `<option ${k === r.kind ? "selected" : ""}>${k}</option>`).join("")}</select>
        <button class="btn small" data-unlink="${r.link_id}" ${it.deleted ? "disabled" : ""} title="関連を解除">解除</button></div>`).join("")}</div>`).join("")
      || `<p class="empty">関連はまだありません。</p>`}
    ${it.deleted ? "" : `<div class="picker"><h3 style="margin-top:0">関連を追加</h3>
      <div class="row"><select id="pickType" aria-label="関連先の種別">${S.meta.display_order.filter((t) => t !== it.type || true).map((t) => `<option value="${t}" ${t === pickType ? "selected" : ""}>${esc(typeLabel(t))}${sugg.includes(t) ? " ★" : ""}</option>`).join("")}</select>
      <input id="pickFilter" type="search" placeholder="絞り込み" style="flex:1" aria-label="関連先の絞り込み"></div>
      <select id="pickList" size="8" multiple aria-label="関連先候補(複数選択可)"></select>
      <div class="row" style="margin-top:6px"><button class="btn primary small" id="pickAdd">選択した項目を関連付け</button><span class="small muted">★ 推奨される関連先の種別 / Ctrl・Shift で複数選択</span></div></div>`}`;
  if (it.deleted) return;
  const linkedIds = new Set(data.related.map((r) => r.item.id));
  const fill = () => {
    const t = $("#pickType").value;
    const q = $("#pickFilter").value.trim().toLowerCase();
    const cands = S.items.filter((x) => !x.deleted && x.type === t && x.id !== it.id && !linkedIds.has(x.id)
      && (!q || (x.uid + " " + x.title).toLowerCase().includes(q)));
    $("#pickList").innerHTML = cands.map((x) => `<option value="${x.id}">${esc(x.uid)}  ${esc(x.title)}</option>`).join("");
  };
  fill();
  $("#pickType").addEventListener("change", (e) => { S.drawer.pickType = e.target.value; fill(); });
  $("#pickFilter").addEventListener("input", fill);
  const add = async () => {
    const ids = Array.from($("#pickList").selectedOptions).map((o) => Number(o.value));
    if (!ids.length) { toast("関連付ける項目を選択してください。", true); return; }
    let ok = 0;
    for (const tid of ids) {
      try { await api("POST", `/api/projects/${S.pid}/links`, { source_id: it.id, target_id: tid }); ok++; } catch (e) { toast(e.message, true); }
    }
    if (ok) toast(`${ok} 件の関連を追加しました。`);
    await reloadData(); await render(); await openItem(it.id, "links", true);
  };
  $("#pickAdd").addEventListener("click", add);
  $("#pickList").addEventListener("dblclick", add);
  $("#pickList").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
}

// ------------------------------------------------------------------ 履歴表示
const fmtVal = (v) => {
  if (v === null || v === undefined || v === "") return "(なし)";
  if (typeof v === "boolean") return v ? "はい" : "いいえ";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};
function diffTable(diff) {
  if (!diff || !diff.length) return "";
  return `<table class="data compact diff"><thead><tr><th>項目</th><th>変更前</th><th>変更後</th></tr></thead><tbody>
    ${diff.map((x) => `<tr><td class="nowrap">${esc(x.label)}</td><td class="before diff-val">${esc(fmtVal(x.before))}</td><td class="after diff-val">${esc(fmtVal(x.after))}</td></tr>`).join("")}</tbody></table>`;
}
function historyLine(h) {
  return `<span class="small nowrap">${esc(fmtTime(h.at))}</span> <strong>${esc(ACTION_LABELS[h.action] || h.action)}</strong>
    <span class="tlabel">${esc(ENTITY_LABELS[h.entity] || h.entity)}</span> <span class="mono">${esc(h.uid)}</span>
    <span class="small muted">${esc(h.actor || "(利用者名未設定)")}</span>`;
}
function historyList(list, item) {
  if (!list.length) return `<p class="empty">履歴はありません。</p>`;
  return list.map((h, n) => {
    const canRevert = item && h.entity === "item" && h.after && n > 0 && !["delete"].includes(h.action);
    let extra = "";
    if (h.entity === "link") extra = `<p class="small">${esc(h.before ? `${h.before.source_uid} → ${h.before.target_uid}(${h.before.kind})` : "")}${h.before && h.after ? " ⇒ " : ""}${esc(h.after ? `${h.after.source_uid} → ${h.after.target_uid}(${h.after.kind})` : "")}</p>`;
    return `<details class="hist" ${n < 3 ? "open" : ""}><summary>#${h.id} ${historyLine(h)}</summary>
      ${h.comment ? `<p class="small">コメント: ${esc(h.comment)}</p>` : ""}${extra}${diffTable(h.diff)}
      ${canRevert && item.id === h.entity_id ? `<button class="btn small" data-revert="${h.id}">この時点の内容に戻す</button>` : ""}</details>`;
  }).join("");
}
function historyTable(rows, withDiff = true) {
  if (!rows.length) return `<p class="empty">履歴はありません。</p>`;
  return `<table class="data compact"><thead><tr><th>No</th><th>日時</th><th>対象</th><th>ID・名称</th><th>操作</th><th>実施者</th><th>変更内容</th></tr></thead><tbody>
    ${rows.map((h) => `<tr><td class="num">${h.id}</td><td class="nowrap small">${esc(fmtTime(h.at))}</td><td class="tlabel">${esc(ENTITY_LABELS[h.entity] || h.entity)}</td>
      <td class="mono">${h.entity === "item" && h.entity_id ? `<span class="chip" data-open="${h.entity_id}">${esc(h.uid)}</span>` : esc(h.uid)}</td>
      <td class="nowrap">${esc(ACTION_LABELS[h.action] || h.action)}</td><td>${esc(h.actor)}</td>
      <td class="small">${withDiff ? diffTable(h.diff) : esc((h.diff || []).map((d) => d.label).join("、"))}${h.comment ? `<div class="muted">${esc(h.comment)}</div>` : ""}</td></tr>`).join("")}
  </tbody></table>`;
}

// ------------------------------------------------------------------ 対応表
VIEWS.matrix = async (main) => {
  const presets = S.meta.matrix_presets;
  const key = S.matrixKey in presets || S.matrixKey === "custom" ? S.matrixKey : "req_mat";
  const o = S.matrixOpts;
  let url;
  if (key === "custom") url = `/api/projects/${S.pid}/matrix?rows=${o.rows.join(",")}&cols=${o.cols.join(",")}&indirect=${o.indirect ? 1 : 0}`;
  else url = `/api/projects/${S.pid}/matrix?preset=${key}`;
  const m = await api("GET", url);
  const tabs = [...Object.entries(presets).map(([k, p]) => [k, p.title]), ["custom", "カスタム"]];
  const typeChecks = (name, sel) => S.meta.display_order.map((t) => `<label class="small nowrap"><input type="checkbox" data-${name}="${t}" ${sel.includes(t) ? "checked" : ""}> ${esc(typeLabel(t))}</label>`).join(" ");
  const rows = o.uncoveredOnly ? m.rows.filter((r) => !m.row_coverage[r.id]) : m.rows;
  main.innerHTML = `<h1>対応表(トレーサビリティマトリクス)</h1>
    <p class="lead">関連から自動生成します。セルをクリックすると直接関連の追加・解除ができます。行・列の見出しで項目詳細を開きます。</p>
    <div class="tabs" role="tablist">${tabs.map(([k, l]) => `<button role="tab" data-mkey="${k}" aria-selected="${k === key}">${esc(l)}</button>`).join("")}</div>
    ${key === "custom" ? `<div class="picker" style="margin-bottom:8px"><div><strong class="small">行:</strong> ${typeChecks("row", o.rows)}</div>
      <div><strong class="small">列:</strong> ${typeChecks("col", o.cols)}</div>
      <label class="small"><input type="checkbox" id="mIndirect" ${o.indirect ? "checked" : ""}> 間接関連(上流→下流の経路)も表示</label></div>` : ""}
    <div class="toolbar"><span class="small">${esc(m.legend)}</span><span class="spacer"></span>
      <span class="small">対応なしの行: <strong>${m.uncovered_rows}</strong> / ${m.rows.length}  対応なしの列: <strong>${m.uncovered_cols}</strong> / ${m.cols.length}</span>
      <label class="small"><input type="checkbox" id="mUncov" ${o.uncoveredOnly ? "checked" : ""}> 対応なしの行のみ</label></div>
    ${!m.rows.length || !m.cols.length ? `<p class="empty">表示する項目がありません。</p>` : `
    <div class="matrix-wrap"><table class="matrix"><thead><tr><th class="rh">行 \\ 列</th><th class="small">対応数</th>
      ${m.cols.map((c) => `<th class="colh" data-open="${c.id}" title="${esc(c.uid + " " + c.title)}">${esc(c.uid)} <span class="t">${esc(c.title.length > 14 ? c.title.slice(0, 14) + "…" : c.title)}</span></th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => {
      const cells = m.cells[r.id] || {};
      return `<tr class="${m.row_coverage[r.id] ? "" : "uncovered"}"><th class="rh" scope="row"><span class="chip" data-open="${r.id}">${esc(r.uid)}</span> ${esc(r.title)}${m.row_coverage[r.id] ? "" : ` <span class="sev sev-高">対応なし</span>`}</th>
        <td class="cov">${m.row_coverage[r.id]}</td>
        ${m.cols.map((c) => { const v = cells[c.id]; const cls = v ? v.mark : "";
          const tip = v ? (v.mark === "direct" ? "直接関連(クリックで解除)" : "間接: " + v.path.join(" → ") + "(クリックで直接関連を追加)") : `${r.uid} と ${c.uid} を関連付け`;
          return `<td class="cell ${cls}" data-r="${r.id}" data-c="${c.id}" title="${esc(tip)}" tabindex="0">${v ? (v.mark === "direct" ? "●" : "○") : ""}</td>`; }).join("")}</tr>`;
    }).join("")}
    <tr class="foot"><th class="rh">列ごとの対応数</th><td></td>${m.cols.map((c) => `<td>${m.col_coverage[c.id] || `<span class="sev sev-高">0</span>`}</td>`).join("")}</tr>
    </tbody></table></div>`}`;
  $$("[data-mkey]", main).forEach((b) => b.addEventListener("click", () => go(`#/matrix/${b.dataset.mkey}`)));
  $("#mUncov").addEventListener("change", (e) => { o.uncoveredOnly = e.target.checked; VIEWS.matrix(main); });
  if (key === "custom") {
    $$("[data-row]", main).forEach((c) => c.addEventListener("change", () => { o.rows = $$("[data-row]:checked", main).map((x) => x.dataset.row); if (o.rows.length) VIEWS.matrix(main); }));
    $$("[data-col]", main).forEach((c) => c.addEventListener("change", () => { o.cols = $$("[data-col]:checked", main).map((x) => x.dataset.col); if (o.cols.length) VIEWS.matrix(main); }));
    $("#mIndirect").addEventListener("change", (e) => { o.indirect = e.target.checked; VIEWS.matrix(main); });
  }
  const toggle = async (td) => {
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    const link = S.links.find((l) => (l.source_id === r && l.target_id === c) || (l.source_id === c && l.target_id === r));
    if (link) {
      const ok = await confirmDlg("関連の解除", `${link.source_uid} → ${link.target_uid}(${link.kind})の直接関連を解除します。よろしいですか。\n(履歴に記録されます)`, { okText: "解除", danger: true });
      if (!ok) return;
      await guard(async () => { await api("DELETE", `/api/links/${link.id}`); toast("関連を解除しました。"); });
    } else {
      await guard(async () => { const l = await api("POST", `/api/projects/${S.pid}/links`, { source_id: r, target_id: c }); toast(`${l.source_uid} → ${l.target_uid} を関連付けました。`); });
    }
    await reloadData(); await VIEWS.matrix(main);
    const again = $(`td.cell[data-r="${r}"][data-c="${c}"]`); if (again) again.focus();
  };
  $$("td.cell", main).forEach((td) => {
    td.addEventListener("click", () => toggle(td));
    td.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(td); return; }
      const mv = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
      if (!mv) return;
      e.preventDefault();
      const tr = td.parentElement;
      const ci = Array.from(tr.children).indexOf(td);
      const trs = Array.from(tr.parentElement.children);
      const nt = trs[trs.indexOf(tr) + mv[0]];
      const target = nt?.children[ci + mv[1]];
      if (target && target.classList.contains("cell")) target.focus();
    });
  });
};

// ------------------------------------------------------------------ 検出結果
VIEWS.issues = async (main) => {
  const a = await api("GET", `/api/projects/${S.pid}/analysis`);
  const f = S.issueFilter;
  const issues = a.issues.filter((i) => (!f.rule || i.rule === f.rule) && (!f.severity || i.severity === f.severity));
  const tc = a.time;
  main.innerHTML = `<h1>検出結果(整合性チェック)</h1>
    <p class="lead">関連と時間設定から、トレーサビリティの欠落・不整合・未承認事項を自動検出します。</p>
    <div class="toolbar"><select id="iRule" aria-label="検出ルール"><option value="">すべてのルール</option>${a.rules.map((r) => `<option value="${r.code}" ${f.rule === r.code ? "selected" : ""}>${esc(r.title)}(${a.counts[r.code]})</option>`).join("")}</select>
      <select id="iSev" aria-label="重要度"><option value="">重要度: すべて</option>${["高", "中", "低"].map((s) => `<option ${f.severity === s ? "selected" : ""}>${s}</option>`).join("")}</select>
      <span class="muted small">${issues.length} 件</span></div>
    ${a.rules.filter((r) => (!f.rule || r.code === f.rule)).map((r) => {
      const list = issues.filter((i) => i.rule === r.code);
      if (!list.length && (f.severity && r.severity !== f.severity)) return "";
      return `<h2>${sevBadge(r.severity)} ${esc(r.title)}(${list.length}件)</h2>
        <p class="small muted">${esc(r.hint)}</p>
        ${r.code === "TIME" ? timeTable(tc) : ""}
        ${list.length ? `<table class="data compact"><thead><tr><th style="width:44%">内容</th><th>対象項目</th></tr></thead><tbody>
          ${list.map((i) => `<tr><td>${esc(i.message)}</td><td>${i.items.slice(0, 30).map(chip).join("")}${i.items.length > 30 ? ` <span class="muted small">ほか${i.items.length - 30}件</span>` : ""}
          ${i.rule === "CHG_IMPACT" && i.items[0] ? ` <button class="btn small" data-go="#/impact/${i.items[0].id}">影響分析</button>` : ""}</td></tr>`).join("")}
        </tbody></table>` : `<p class="empty">検出されませんでした。</p>`}`;
    }).join("")}`;
  $("#iRule").addEventListener("change", (e) => { f.rule = e.target.value; VIEWS.issues(main); });
  $("#iSev").addEventListener("change", (e) => { f.severity = e.target.value; VIEWS.issues(main); });
};

function timeTable(tc) {
  return `<table class="data compact" style="margin-bottom:8px"><thead><tr><th>カリキュラム項目</th><th class="num">項目の時間(分)</th><th class="num">紐づく演習の合計(分)</th><th>演習</th><th>判定</th></tr></thead><tbody>
    ${tc.per_curriculum.map((c) => `<tr><td>${chip(c)} ${esc(c.title)}</td><td class="num">${esc(fmtMin(c.minutes) || "未設定")}</td><td class="num">${c.exercise_minutes}</td>
      <td class="mono small">${esc(c.exercises.join(", "))}</td><td>${c.minutes === null ? `<span class="sev sev-高">時間未設定</span>` : c.over ? `<span class="sev sev-高">演習超過</span>` : "OK"}</td></tr>`).join("")}
    <tr><th>合計</th><th class="num">${tc.curriculum_minutes}</th><th class="num">${tc.exercise_minutes}</th><th colspan="2">研修時間(設定値): ${esc(fmtMin(tc.total_minutes) || "未設定")} 分
      ${tc.total_minutes !== null && tc.total_minutes !== tc.curriculum_minutes ? ` <span class="sev sev-高">差 ${tc.curriculum_minutes - tc.total_minutes > 0 ? "+" : ""}${tc.curriculum_minutes - tc.total_minutes} 分</span>` : ""}</th></tr>
  </tbody></table>`;
}

// ------------------------------------------------------------------ 変更影響
function impactSummary(im) {
  const s = im.summary;
  return `<p>影響項目 <strong>${s.total}</strong> 件(再承認が必要な承認済み項目 <strong>${s.approved_affected}</strong> 件、影響するカリキュラム時間 ${s.minutes_affected} 分)<br>
    <span class="small">${Object.entries(s.by_type || {}).map(([t, n]) => `${esc(typeLabel(t))} ${n}`).join(" / ")}</span></p>`;
}
function impactTable(im, compact = false) {
  if (!im.affected.length) return `<p class="empty">影響先がありません${im.origin && im.origin.type === "CHG" ? "(変更要求に影響先の項目を関連付けてください)" : ""}。</p>`;
  return `<table class="data compact"><thead><tr><th class="num">深さ</th><th>項目</th>${compact ? "" : "<th>種別</th>"}<th>タイトル</th><th>承認状態</th><th>再承認</th>${compact ? "" : "<th>追跡経路</th>"}</tr></thead><tbody>
    ${im.affected.map((a) => `<tr><td class="num">${a.depth}</td><td>${chip(a)}</td>${compact ? "" : `<td class="tlabel">${esc(typeLabel(a.type))}</td>`}<td>${esc(a.title)}</td><td>${statusBadge(a.status)}</td>
      <td>${a.needs_reapproval ? "要" : ""}</td>${compact ? "" : `<td class="mono small">${esc(a.path.join(" → "))}</td>`}</tr>`).join("")}</tbody></table>`;
}

VIEWS.impact = async (main) => {
  const chgs = S.items.filter((i) => !i.deleted && i.type === "CHG");
  const live = S.items.filter((i) => !i.deleted);
  if (!S.impactId || !live.find((i) => i.id === S.impactId)) S.impactId = chgs[0]?.id || null;
  const im = S.impactId ? await api("GET", `/api/projects/${S.pid}/impact?item_id=${S.impactId}`) : null;
  main.innerHTML = `<h1>変更影響分析</h1>
    <p class="lead">変更要求(または任意の項目)を起点に、関連を下流へたどって見直し対象を洗い出します。変更要求の場合は、関連付けた項目を直接影響として扱います。</p>
    <h2>変更要求一覧</h2>
    <table class="data compact"><thead><tr><th>ID</th><th>タイトル</th><th>承認状態</th><th>対応状況</th><th>直接影響</th><th></th></tr></thead><tbody>
      ${chgs.map((c) => { const n = S.links.filter((l) => l.source_id === c.id || l.target_id === c.id).length;
        return `<tr class="${c.id === S.impactId ? "sel" : ""}"><td>${chip(c)}</td><td>${esc(c.title)}</td><td>${statusBadge(c.status)}</td><td>${esc(c.progress)}</td><td class="num">${n}</td>
        <td><button class="btn small" data-go="#/impact/${c.id}">分析</button></td></tr>`; }).join("") || `<tr><td colspan="6" class="empty">変更要求はありません。</td></tr>`}
    </tbody></table>
    <div class="toolbar"><label for="impactPick">任意の項目を起点に分析:</label>
      <select id="impactPick" style="max-width:520px"><option value="">(選択)</option>${S.meta.display_order.map((t) => `<optgroup label="${esc(typeLabel(t))}">${live.filter((i) => i.type === t).map((i) => `<option value="${i.id}" ${i.id === S.impactId ? "selected" : ""}>${esc(i.uid)} ${esc(i.title)}</option>`).join("")}</optgroup>`).join("")}</select></div>
    ${im ? `<h2>分析結果: ${chip(im.origin)} ${esc(im.origin.title)}</h2>${impactSummary(im)}${impactTable(im)}
      <h3>関係する上流の要求(参考)</h3>
      ${im.upstream.length ? `<p>${im.upstream.map((u) => `${chip(u)} ${esc(u.title)}`).join("<br>")}</p>` : `<p class="empty">なし</p>`}` : ""}`;
  $("#impactPick").addEventListener("change", (e) => { if (e.target.value) go(`#/impact/${e.target.value}`); });
};

// ------------------------------------------------------------------ 承認・未対応
VIEWS.approval = async (main) => {
  const live = S.items.filter((i) => !i.deleted);
  const un = live.filter((i) => S.meta.statuses.indexOf(i.status) >= 0 && ["下書き", "レビュー待ち", "差戻し"].includes(i.status))
    .sort((a, b) => S.meta.statuses.indexOf(b.status) - S.meta.statuses.indexOf(a.status) || a.uid.localeCompare(b.uid));
  const open = live.filter((i) => ["FB", "CHG"].includes(i.type) && ["未着手", "対応中"].includes(i.progress) && i.status !== "廃止");
  main.innerHTML = `<h1>承認・未対応事項</h1>
    <p class="lead">未承認の項目と、未対応のフィードバック・変更要求を一覧します。承認操作は利用者名が記録されます${actor() ? `(現在: ${esc(actor())})` : "(右上で利用者名を設定してください)"}。</p>
    <h2>未承認事項(${un.length}件)</h2>
    <div class="toolbar"><label class="small"><input type="checkbox" id="apAll"> すべて選択</label>
      <button class="btn small" data-bulk="submit">レビュー依頼</button><button class="btn small primary" data-bulk="approve">承認</button>
      <button class="btn small" data-bulk="reject">差戻し</button><span class="muted small" id="apSel">0 件選択</span></div>
    <table class="data compact"><thead><tr><th></th><th>ID</th><th>種別</th><th>タイトル</th><th>承認状態</th><th>担当者</th><th>更新日時</th></tr></thead><tbody>
      ${un.map((i) => `<tr><td><input type="checkbox" data-ap="${i.id}" aria-label="${esc(i.uid)}を選択"></td><td>${chip(i)}</td><td class="tlabel">${esc(typeLabel(i.type))}</td><td>${esc(i.title)}</td>
        <td>${statusBadge(i.status)}</td><td>${esc(i.owner)}</td><td class="small nowrap">${esc(fmtTime(i.updated_at))}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">未承認の項目はありません。</td></tr>`}
    </tbody></table>
    <h2>未対応のフィードバック・変更要求(${open.length}件)</h2>
    <table class="data compact"><thead><tr><th>ID</th><th>種別</th><th>タイトル</th><th>承認状態</th><th>対応状況</th><th>期限・受領日</th></tr></thead><tbody>
      ${open.map((i) => `<tr><td>${chip(i)}</td><td class="tlabel">${esc(typeLabel(i.type))}</td><td>${esc(i.title)}</td><td>${statusBadge(i.status)}</td>
        <td><select data-progress="${i.id}" data-version="${i.version}" aria-label="対応状況">${S.meta.progresses.map((p) => `<option ${p === i.progress ? "selected" : ""}>${p}</option>`).join("")}</select></td>
        <td class="small">${esc(i.attrs.due || i.attrs.received_on || "")}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">未対応事項はありません。</td></tr>`}
    </tbody></table>`;
  const upd = () => { $("#apSel").textContent = `${$$("[data-ap]:checked", main).length} 件選択`; };
  $$("[data-ap]", main).forEach((c) => c.addEventListener("change", upd));
  $("#apAll").addEventListener("change", (e) => { $$("[data-ap]", main).forEach((c) => { c.checked = e.target.checked; }); upd(); });
  $$("[data-bulk]", main).forEach((b) => b.addEventListener("click", async () => {
    const ids = $$("[data-ap]:checked", main).map((c) => Number(c.dataset.ap));
    if (!ids.length) { toast("対象を選択してください。", true); return; }
    const action = b.dataset.bulk;
    const a = S.meta.approval_actions[action];
    const comment = await dialog({ title: `一括${a.label}(${ids.length}件)`, message: a.comment_required ? "理由を入力してください。" : "コメント(任意)",
      input: { multiline: true, required: a.comment_required }, okText: a.label });
    if (comment === null) return;
    const r = await guard(() => api("POST", "/api/items/bulk-approval", { ids, action, comment }));
    if (r) {
      toast(`${r.done.length} 件を${a.label}しました。` + (r.failed.length ? ` ${r.failed.length} 件は状態が対象外のため処理しませんでした。` : ""), r.failed.length > 0);
      await refresh();
    }
  }));
  $$("[data-progress]", main).forEach((s) => s.addEventListener("change", async () => {
    await guard(async () => { const it = await api("PUT", `/api/items/${s.dataset.progress}`, { progress: s.value, expected_version: Number(s.dataset.version) }); toast(`${it.uid} の対応状況を「${it.progress}」にしました。`); });
    await refresh();
  }));
};

// ------------------------------------------------------------------ 履歴・差分
VIEWS.history = async (main) => {
  const [h, bls] = await Promise.all([api("GET", `/api/projects/${S.pid}/history?limit=1000`), api("GET", `/api/projects/${S.pid}/baselines`)]);
  const f = S.historyFilter;
  const q = f.q.trim().toLowerCase();
  const rows = h.rows.filter((r) => (!f.entity || r.entity === f.entity) && (!f.action || r.action === f.action)
    && (!q || [r.uid, r.actor, r.comment, JSON.stringify(r.diff || "")].join(" ").toLowerCase().includes(q)));
  main.innerHTML = `<h1>履歴・差分</h1>
    <p class="lead">すべての登録・変更・承認・関連操作を記録しています。ベースライン(ある時点の確定版)を作成すると、任意の時点間の差分を比較できます。</p>
    <h2>ベースライン</h2>
    <div class="toolbar"><input id="blName" type="text" placeholder="ベースライン名(例: 提案時確定版)" maxlength="100" style="width:280px">
      <input id="blNote" type="text" placeholder="備考" style="width:240px"><button class="btn primary" id="blCreate">現在の状態をベースラインとして保存</button></div>
    ${bls.length ? `<table class="data compact"><thead><tr><th>名称</th><th>作成日時</th><th>作成者</th><th>備考</th><th>比較</th></tr></thead><tbody>
      ${bls.map((b) => `<tr><td>${esc(b.name)}</td><td class="small">${esc(fmtTime(b.created_at))}</td><td>${esc(b.created_by)}</td><td>${esc(b.note)}</td>
        <td><button class="btn small" data-bldiff="${b.id}">現在と比較</button> <select data-blother="${b.id}" aria-label="比較先ベースライン"><option value="">他のベースラインと比較…</option>${bls.filter((x) => x.id !== b.id).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select></td></tr>`).join("")}
    </tbody></table>` : `<p class="empty">ベースラインはまだありません。</p>`}
    <div id="blResult"></div>
    <h2>変更履歴(全 ${h.total} 件${h.total > h.rows.length ? `、新しい ${h.rows.length} 件を表示` : ""})</h2>
    <div class="toolbar"><select id="hEntity" aria-label="対象"><option value="">対象: すべて</option>${Object.entries(ENTITY_LABELS).map(([k, l]) => `<option value="${k}" ${f.entity === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select id="hAction" aria-label="操作"><option value="">操作: すべて</option>${Object.entries(ACTION_LABELS).map(([k, l]) => `<option value="${k}" ${f.action === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input id="hSearch" type="search" placeholder="ID・実施者・内容で検索" value="${esc(f.q)}"><span class="muted small">${rows.length} 件</span></div>
    ${historyTable(rows.slice(0, 300))}${rows.length > 300 ? `<p class="muted small">先頭300件を表示しています。条件で絞り込んでください。</p>` : ""}`;
  $("#hEntity").addEventListener("change", (e) => { f.entity = e.target.value; VIEWS.history(main); });
  $("#hAction").addEventListener("change", (e) => { f.action = e.target.value; VIEWS.history(main); });
  $("#hSearch").addEventListener("change", (e) => { f.q = e.target.value; VIEWS.history(main); });
  $("#blCreate").addEventListener("click", async () => {
    const name = $("#blName").value.trim();
    if (!name) { toast("ベースライン名を入力してください。", true); $("#blName").focus(); return; }
    const b = await guard(() => api("POST", `/api/projects/${S.pid}/baselines`, { name, note: $("#blNote").value }));
    if (b) { toast(`ベースライン「${b.name}」を保存しました。`); VIEWS.history(main); }
  });
  const showDiff = async (id, other) => {
    const d = await guard(() => api("GET", `/api/baselines/${id}/diff${other ? `?other=${other}` : ""}`));
    if (d) { $("#blResult").innerHTML = baselineDiffHtml(d); $("#blResult").scrollIntoView({ block: "start" }); }
  };
  $$("[data-bldiff]", main).forEach((b) => b.addEventListener("click", () => showDiff(b.dataset.bldiff)));
  $$("[data-blother]", main).forEach((s) => s.addEventListener("change", () => { if (s.value) showDiff(s.dataset.blother, s.value); }));
};

function baselineDiffHtml(d) {
  const s = d.summary;
  const itemRow = (i) => `<tr><td class="mono">${esc(i.uid)}</td><td class="tlabel">${esc(typeLabel(i.type))}</td><td>${esc(i.title)}</td><td>${statusBadge(i.status)}</td></tr>`;
  const linkRow = (l) => `<tr><td class="mono">${esc(l.source_uid)} → ${esc(l.target_uid)}</td><td>${esc(l.kind)}</td></tr>`;
  return `<h3>差分: ${esc(d.from)} → ${esc(d.to)}</h3>
    <p>項目 追加 ${s.items_added} / 削除 ${s.items_removed} / 変更 ${s.items_changed}  関連 追加 ${s.links_added} / 削除 ${s.links_removed} / 変更 ${s.links_changed}</p>
    ${d.project_changed.length ? `<h3>プロジェクト情報の変更</h3>${diffTable(d.project_changed)}` : ""}
    ${s.items_added ? `<h3>追加された項目</h3><table class="data compact"><tbody>${d.items_added.map(itemRow).join("")}</tbody></table>` : ""}
    ${s.items_removed ? `<h3>削除された項目</h3><table class="data compact"><tbody>${d.items_removed.map(itemRow).join("")}</tbody></table>` : ""}
    ${s.items_changed ? `<h3>変更された項目</h3>${d.items_changed.map((c) => `<details class="hist" open><summary><span class="mono">${esc(c.uid)}</span> ${esc(c.title)}</summary>${diffTable(c.diff)}</details>`).join("")}` : ""}
    ${s.links_added ? `<h3>追加された関連</h3><table class="data compact"><tbody>${d.links_added.map(linkRow).join("")}</tbody></table>` : ""}
    ${s.links_removed ? `<h3>削除された関連</h3><table class="data compact"><tbody>${d.links_removed.map(linkRow).join("")}</tbody></table>` : ""}
    ${s.links_changed ? `<h3>種別が変更された関連</h3><table class="data compact"><tbody>${d.links_changed.map((c) => `<tr><td class="mono">${esc(c.new.source_uid)} → ${esc(c.new.target_uid)}</td><td>${esc(c.old.kind)} → ${esc(c.new.kind)}</td></tr>`).join("")}</tbody></table>` : ""}
    ${Object.values(s).every((v) => v === 0) && !d.project_changed.length ? `<p class="empty">差分はありません。</p>` : ""}`;
}

// ------------------------------------------------------------------ 出力・バックアップ
VIEWS.data = async (main) => {
  const backups = (await guard(() => api("GET", "/api/backups"))) || [];
  const p = project();
  main.innerHTML = `<h1>出力・バックアップ</h1>
    <h2>Excel 出力</h2>
    ${p ? `<p>「${esc(p.name)}」の項目一覧、関連一覧、3種の対応表、検出結果、変更影響、未承認・未対応、変更履歴を 1 つのブックに出力します。${p.is_sample ? "(ファイル名に SAMPLE_ が付きます)" : ""}</p>
    <p><button class="btn primary" id="xlsxBtn">Excel ファイルをダウンロード</button></p>` : `<p class="empty">プロジェクトを選択してください。</p>`}
    <h2>JSON エクスポート(移行・保管用)</h2>
    <p class="row">${p ? `<button class="btn" id="jsonProj">このプロジェクトを出力</button>` : ""}<button class="btn" id="jsonAll">全プロジェクトを出力</button></p>
    <h2>JSON インポート</h2>
    <p class="small">エクスポートした JSON を取り込みます。「追加」は既存データを変更しません。「全体を置換」は実行前に自動バックアップを作成します。</p>
    <div class="toolbar"><input type="file" id="impFile" accept=".json,application/json" aria-label="取り込むファイル">
      <select id="impMode" aria-label="取込方法"><option value="add">追加(既存データは変更しない)</option><option value="replace">全体を置換(全プロジェクト形式のみ)</option></select>
      <input type="text" id="impCode" placeholder="新しいコード(重複時のみ)" maxlength="8" style="width:180px" aria-label="新しいコード">
      <button class="btn primary" id="impBtn">取り込む</button></div>
    <h2>バックアップと復元(データベース全体)</h2>
    <p class="small">プロジェクト削除・全体置換・サンプル再投入・復元の前には自動でバックアップを作成します。保存先: アプリの data/backups フォルダ。</p>
    <p><button class="btn" id="bkBtn">今すぐバックアップ</button></p>
    ${backups.length ? `<table class="data compact"><thead><tr><th>ファイル名</th><th>作成日時</th><th class="num">サイズ</th><th></th></tr></thead><tbody>
      ${backups.map((b) => `<tr><td class="mono">${esc(b.name)}</td><td class="small">${esc(fmtTime(b.created_at))}</td><td class="num">${Math.round(b.size / 1024)} KB</td>
        <td><button class="btn small" data-restore="${esc(b.name)}">この時点に復元</button></td></tr>`).join("")}</tbody></table>` : `<p class="empty">バックアップはまだありません。</p>`}
    <h2>サンプルデータ</h2>
    <p class="small">サンプル(Python研修・PMO基礎研修)のみを初期状態に作り直します。実データには影響しません。</p>
    <p><button class="btn" id="sampleBtn">サンプルを再投入</button></p>`;
  if (p) {
    $("#xlsxBtn").addEventListener("click", () => { download(`/api/projects/${S.pid}/export.xlsx`); toast("Excel ファイルを作成しています…"); });
    $("#jsonProj").addEventListener("click", () => download(`/api/projects/${S.pid}/export.json`));
  }
  $("#jsonAll").addEventListener("click", () => download("/api/export.json"));
  $("#bkBtn").addEventListener("click", async () => { const b = await guard(() => api("POST", "/api/backups")); if (b) { toast(`バックアップを作成しました: ${b.name}`); VIEWS.data(main); } });
  $$("[data-restore]", main).forEach((b) => b.addEventListener("click", async () => {
    const ok = await confirmDlg("バックアップから復元", `「${b.dataset.restore}」の時点にデータベース全体を戻します。\n現在の状態は復元前に自動でバックアップされます。続行するには「復元」と入力してください。`, { input: { placeholder: "復元" }, requireText: "復元", okText: "復元する", danger: true });
    if (!ok) return;
    const r = await guard(() => api("POST", "/api/backups/restore", { name: b.dataset.restore }));
    if (r) { toast(`復元しました(復元前の状態: ${r.safety_backup})。`); await afterBulkChange(); }
  }));
  $("#sampleBtn").addEventListener("click", async () => {
    const ok = await confirmDlg("サンプルの再投入", "サンプルプロジェクト(PY・PMO)を削除して作り直します。実データには影響しません。実行前に自動バックアップを作成します。", { okText: "再投入", danger: true });
    if (!ok) return;
    const r = await guard(() => api("POST", "/api/samples/reset"));
    if (r) { toast(`サンプルを再投入しました(${r.projects.join(", ")})。`); await afterBulkChange(); }
  });
  $("#impBtn").addEventListener("click", async () => {
    const file = $("#impFile").files[0];
    if (!file) { toast("ファイルを選択してください。", true); return; }
    let data;
    try { data = JSON.parse(await file.text()); } catch { toast("JSON として読み込めませんでした。", true); return; }
    const mode = $("#impMode").value;
    if (mode === "replace") {
      const ok = await confirmDlg("全体を置換", "現在の全プロジェクトを、ファイルの内容で置き換えます。実行前に自動バックアップを作成します。続行するには「置換」と入力してください。", { input: { placeholder: "置換" }, requireText: "置換", okText: "置換する", danger: true });
      if (!ok) return;
    }
    const code = $("#impCode").value.trim();
    const r = await guard(() => api("POST", `/api/import?mode=${mode}${code ? `&code=${encodeURIComponent(code)}` : ""}`, data));
    if (r) { toast(mode === "replace" ? `全体を置換しました(${r.projects} 件)。` : `取り込みました: ${r.projects.map((x) => x.code).join(", ")}`); await afterBulkChange(); }
  });
};

async function afterBulkChange() {
  await loadProjects();
  const pid = S.projects.find((p) => p.id === S.pid) ? S.pid : S.projects[0]?.id;
  if (pid) await selectProject(pid); else { S.pid = null; await render(); }
}

// ------------------------------------------------------------------ プロジェクト設定
VIEWS.settings = async (main) => {
  const p = project();
  const form = (id, v, isNew) => `<form id="${id}" autocomplete="off">
    <div class="field"><label class="req" for="${id}_code">コード</label><input id="${id}_code" type="text" maxlength="8" value="${esc(v.code || "")}" ${isNew ? "" : "disabled"} placeholder="英大文字始まり2〜8文字(例: PY)"></div>
    <div class="field"><label class="req" for="${id}_name">研修名</label><input id="${id}_name" type="text" maxlength="200" value="${esc(v.name || "")}"></div>
    <div class="field"><label for="${id}_customer">顧客</label><input id="${id}_customer" type="text" maxlength="200" value="${esc(v.customer || "")}"></div>
    <div class="field"><label for="${id}_desc">概要</label><textarea id="${id}_desc" rows="3">${esc(v.description || "")}</textarea></div>
    <div class="field"><label for="${id}_total">研修時間(分)</label><input id="${id}_total" type="number" min="0" step="1" value="${esc(v.total_minutes ?? "")}"></div>
    <div class="field"><label for="${id}_days">日数</label><input id="${id}_days" type="number" min="0" step="0.5" value="${esc(v.days ?? "")}"></div>
    <div class="error-text" id="${id}_err" role="alert"></div>
    <div class="form-actions"><button class="btn primary" type="submit">${isNew ? "作成" : "保存"}</button></div></form>`;
  const read = (id) => ({ code: $(`#${id}_code`).value, name: $(`#${id}_name`).value, customer: $(`#${id}_customer`).value,
    description: $(`#${id}_desc`).value, total_minutes: $(`#${id}_total`).value === "" ? null : $(`#${id}_total`).value,
    days: $(`#${id}_days`).value === "" ? null : $(`#${id}_days`).value });
  main.innerHTML = `<h1>プロジェクト設定</h1>
    <div class="grid2">
      <section>${p ? `<h2>現在のプロジェクト${p.is_sample ? "(サンプル)" : ""}</h2>${form("pe", p, false)}` : ""}</section>
      <section><h2>新しい研修プロジェクト</h2><p class="small muted">コードは項目IDの先頭に使われます(例: PY-CR-001)。作成後は変更できません。</p>${form("pn", {}, true)}</section>
    </div>
    ${p ? `<h2>プロジェクトの削除</h2><p class="small">「${esc(p.name)}」と、その項目・関連・履歴・ベースラインをすべて削除します。実行前に自動バックアップを作成するため、「出力・バックアップ」から復元できます。</p>
      <p><button class="btn danger" id="pDel">このプロジェクトを削除…</button></p>` : ""}`;
  if (p) {
    $("#pe").addEventListener("submit", async (e) => {
      e.preventDefault();
      const d = read("pe"); delete d.code;
      try { await api("PUT", `/api/projects/${p.id}`, d); toast("保存しました。"); await loadProjects(); render(); } catch (err) { $("#pe_err").textContent = err.message; }
    });
    $("#pDel").addEventListener("click", async () => {
      const code = await confirmDlg("プロジェクトの削除", `「${p.name}」を削除します。確認のためコード「${p.code}」を入力してください。`, { input: { placeholder: p.code }, requireText: p.code, okText: "削除する", danger: true });
      if (!code) return;
      const r = await guard(() => api("DELETE", `/api/projects/${p.id}?confirm=${encodeURIComponent(code)}`));
      if (r) { toast(`削除しました(削除前のバックアップ: ${r.safety_backup})。`); S.pid = null; await afterBulkChange(); }
    });
  }
  $("#pn").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const np = await api("POST", "/api/projects", read("pn"));
      toast(`プロジェクト「${np.name}」を作成しました。`);
      await loadProjects(); await selectProject(np.id, false); go("#/items");
    } catch (err) { $("#pn_err").textContent = err.message; }
  });
};

// ------------------------------------------------------------------ 共通イベント
async function onGlobalClick(e) {
  const t = e.target.closest("[data-open],[data-go],[data-act],[data-tab],[data-approval],[data-unlink],[data-revert]");
  if (!t) return;
  if (t.dataset.go) { e.preventDefault(); go(t.dataset.go); return; }
  if (t.dataset.open) {
    if (t.closest("tr[data-index]")) S.selIndex = Number(t.closest("tr[data-index]").dataset.index);
    await openItem(Number(t.dataset.open)); return;
  }
  if (t.dataset.tab && S.drawer?.id) { await openItem(S.drawer.id, t.dataset.tab); return; }
  const act = t.dataset.act;
  if (act === "close") { closeDrawer(); return; }
  if (act === "delete") {
    const it = S.drawer.data.item;
    const ok = await confirmDlg("項目の削除", `${it.uid}「${it.title}」を削除します。\n削除は論理削除で、関連と履歴は保持され、いつでも復元できます。`, { okText: "削除", danger: true });
    if (!ok) return;
    await guard(async () => { await api("DELETE", `/api/items/${it.id}`); toast(`${it.uid} を削除しました。`); await refresh(); });
    return;
  }
  if (act === "restore") {
    const it = S.drawer.data.item;
    await guard(async () => { await api("POST", `/api/items/${it.id}/restore`); toast(`${it.uid} を復元しました。`); await refresh(); });
    return;
  }
  if (t.dataset.approval) {
    const it = S.drawer.data.item;
    const a = S.meta.approval_actions[t.dataset.approval];
    const comment = await dialog({ title: `${it.uid}: ${a.label}`, message: a.comment_required ? "理由を入力してください。" : "コメント(任意)", input: { multiline: true, required: a.comment_required }, okText: a.label });
    if (comment === null) return;
    await guard(async () => { const r = await api("POST", `/api/items/${it.id}/approval`, { action: t.dataset.approval, comment }); toast(`${r.uid} を「${r.status}」にしました。`); await refresh(); });
    return;
  }
  if (t.dataset.unlink) {
    const ok = await confirmDlg("関連の解除", "この関連を解除します。よろしいですか。(履歴に記録されます)", { okText: "解除", danger: true });
    if (!ok) return;
    await guard(async () => { await api("DELETE", `/api/links/${t.dataset.unlink}`); toast("関連を解除しました。"); await refresh(); });
    return;
  }
  if (t.dataset.revert) {
    const it = S.drawer.data.item;
    const ok = await confirmDlg("履歴から復元", `${it.uid} の内容を履歴 #${t.dataset.revert} の時点に戻します。戻す操作も履歴に記録されます。`, { okText: "戻す" });
    if (!ok) return;
    await guard(async () => { await api("POST", `/api/items/${it.id}/revert`, { history_id: Number(t.dataset.revert) }); toast("内容を戻しました。"); await refresh(); });
  }
}

document.addEventListener("change", async (e) => {
  const s = e.target.closest("[data-linkkind]");
  if (!s) return;
  await guard(async () => { await api("PUT", `/api/links/${s.dataset.linkkind}`, { kind: s.value }); toast(`関連種別を「${s.value}」にしました。`); await refresh(); });
});

let gPending = false;
function onKey(e) {
  const tag = (e.target.tagName || "").toLowerCase();
  const typing = ["input", "textarea", "select"].includes(tag) || e.target.isContentEditable;
  if ($("#dlg").open) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (S.drawer && $("#itemForm") && !$("#itemForm [type=submit]")?.disabled) { e.preventDefault(); $("#itemForm").requestSubmit(); }
    return;
  }
  if (e.key === "Escape") {
    if (S.drawer) { e.preventDefault(); closeDrawer(); }
    else if (typing) e.target.blur();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Enter" && e.target.classList?.contains("chip")) { e.target.click(); return; }
  if (gPending) {
    gPending = false;
    const v = { d: "dashboard", i: "items", m: "matrix", c: "issues", e: "impact", a: "approval", h: "history", x: "data", s: "settings" }[e.key];
    if (v) { e.preventDefault(); go(`#/${v}`); }
    return;
  }
  if (e.key === "g") { gPending = true; setTimeout(() => { gPending = false; }, 1200); return; }
  if (e.key === "?") { showHelp(); return; }
  if (e.key === "n" && S.pid) { e.preventDefault(); if (S.view !== "items") go("#/items"); newItem(S.itemFilter.type || "CR"); return; }
  if (S.view === "items") {
    if (e.key === "/") { e.preventDefault(); $("#itemSearch")?.focus(); return; }
    if (e.key === "j" || e.key === "ArrowDown") { e.preventDefault(); moveSel(1); return; }
    if (e.key === "k" || e.key === "ArrowUp") { e.preventDefault(); moveSel(-1); return; }
    if (e.key === "Enter") {
      const row = $$("#itemTable tbody tr[data-open]")[S.selIndex];
      if (row) { e.preventDefault(); openItem(Number(row.dataset.open)); }
    }
  }
}

function showHelp() {
  dialog({ title: "キーボード操作", cancelText: "閉じる", okText: "OK",
    message: [
      "g → d / i / m / c / e / a / h / x / s : 各画面へ移動",
      "  (ダッシュボード / 項目管理 / 対応表 / 検出結果 / 変更影響 / 承認 / 履歴 / 出力 / 設定)",
      "n : 項目の新規作成",
      "/ : 項目の検索欄へ移動(項目管理)",
      "j・k または ↑・↓ : 行の選択、Enter : 詳細を開く",
      "Ctrl+S (⌘+S) : 詳細画面で保存",
      "Esc : 詳細・ダイアログを閉じる",
      "対応表: 矢印キーでセル移動、Enter / Space で関連の追加・解除",
      "? : このヘルプ",
    ].join("\n") });
}

init();
