// AI Skills & Agent Manager 画面処理(外部ライブラリ不使用)
// 文字列はすべて esc() でエスケープしてから HTML に埋め込む。

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LEVEL = { error: "エラー", warning: "警告", unverified: "未確認", info: "情報" };
const CAT = { required: "必須ファイル", frontmatter: "フロントマター", link: "リンク・参照", redundancy: "冗長", content: "記述", secret: "秘密情報", encoding: "文字コード", orphan: "未参照", platform: "プラットフォーム" };
const SOURCE = { import: "ZIP取込", edit: "編集", restore: "復元", template: "テンプレート", sample: "サンプル" };
const PRIORITY = { high: "高", medium: "中", low: "低" };

const state = {
  meta: null, platforms: [], packages: [], pkg: null, tab: "files",
  versions: [], tree: [], file: null, dirty: false, source: "latest", check: null, scenarios: [],
};

// ---------- 通信 ----------
async function api(path, opt = {}) {
  const headers = { "X-AISAM": "1", ...(opt.headers || {}) };
  let body = opt.body;
  if (body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && typeof body !== "string") {
    body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch("/api" + path, { method: opt.method || "GET", headers, body });
  const ct = res.headers.get("Content-Type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.blob();
  if (!res.ok && !opt.allowError) {
    const err = new Error((data && data.error) || data.message || `通信エラー(${res.status})`);
    err.data = data; err.status = res.status;
    throw err;
  }
  return opt.withStatus ? { status: res.status, data } : data;
}
async function downloadFrom(path, fallbackName) {
  const res = await fetch("/api" + path, { headers: { "X-AISAM": "1" } });
  if (!res.ok) {
    let msg = `出力できません(${res.status})`;
    try { const j = await res.json(); msg = j.error || j.message || msg; } catch { /* 応答がJSONでない */ }
    throw new Error(msg);
  }
  const cd = res.headers.get("Content-Disposition") || "";
  const m = cd.match(/filename\*=UTF-8''([^;]+)/);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (isErr ? " err" : ""); t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), isErr ? 7000 : 3500);
}
async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message || String(e), true); console.error(e); }
}
const fmtDate = (s) => { if (!s) return ""; const d = new Date(s); return isNaN(d) ? s : d.toLocaleString("ja-JP", { hour12: false }); };
const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

// ---------- ダイアログ ----------
function openDialog(html, onReady) {
  const dlg = $("#dlg");
  $("#dlg-body").innerHTML = html;
  if (!dlg.open) dlg.showModal();
  onReady && onReady($("#dlg-body"));
  const first = $("#dlg-body").querySelector("input:not([type=hidden]),select,textarea");
  first && first.focus();
  return dlg;
}
function closeDialog() { const d = $("#dlg"); if (d.open) d.close(); }
function confirmDialog(title, message, okLabel = "実行", danger = false) {
  return new Promise((resolve) => {
    openDialog(`<h1>${esc(title)}</h1><p>${message}</p>
      <div class="dlg-actions"><button type="button" id="c-cancel">キャンセル</button>
      <button type="button" id="c-ok" class="${danger ? "danger" : "primary"}">${esc(okLabel)}</button></div>`, (b) => {
      $("#c-cancel", b).onclick = () => { closeDialog(); resolve(false); };
      $("#c-ok", b).onclick = () => { closeDialog(); resolve(true); };
      $("#c-ok", b).focus();
    });
    $("#dlg").addEventListener("cancel", () => resolve(false), { once: true });
  });
}
function reasonDialog(title, hint, defaultText = "") {
  return new Promise((resolve) => {
    openDialog(`<h1>${esc(title)}</h1><p class="hint">${esc(hint)}</p>
      <textarea id="r-text" class="full tall" maxlength="2000">${esc(defaultText)}</textarea>
      <div class="hint">Ctrl+Enter で確定</div>
      <div class="dlg-actions"><button type="button" id="r-cancel">キャンセル</button><button type="button" id="r-ok" class="primary">確定</button></div>`, (b) => {
      const ok = () => {
        const v = $("#r-text", b).value.trim();
        if (!v) { toast("変更理由を入力してください。", true); return; }
        closeDialog(); resolve(v);
      };
      $("#r-cancel", b).onclick = () => { closeDialog(); resolve(null); };
      $("#r-ok", b).onclick = ok;
      $("#r-text", b).addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ok(); } });
    });
    $("#dlg").addEventListener("cancel", () => resolve(null), { once: true });
  });
}

// ---------- 初期化 ----------
async function init() {
  state.meta = await api("/meta");
  state.platforms = await api("/platforms");
  const kindSel = $("#f-kind");
  for (const [k, v] of Object.entries(state.meta.kinds)) kindSel.insertAdjacentHTML("beforeend", `<option value="${k}">${esc(v)}</option>`);
  for (const [k, v] of Object.entries(state.meta.categories)) $("#sc-cat").insertAdjacentHTML("beforeend", `<option value="${k}">${esc(v)}</option>`);
  for (const p of state.platforms) $("#reg-platform").insertAdjacentHTML("beforeend", `<option value="${esc(p.id)}">${esc(p.label)}</option>`);
  restoreUiState();
  bindEvents();
  applyThemeLabel();
  await loadPackages();
  const last = Number(localStorage.getItem("aisam.lastPkg"));
  if (last && state.packages.some((p) => p.id === last)) await selectPackage(last);
  else renderEmpty();
}

function saveUiState() {
  const s = { q: $("#search").value, kind: $("#f-kind").value, sample: $("#f-sample").value, sort: $("#f-sort").value, archived: $("#f-archived").checked, tag: $("#f-tag").value, tab: state.tab };
  localStorage.setItem("aisam.ui", JSON.stringify(s));
}
function restoreUiState() {
  try {
    const s = JSON.parse(localStorage.getItem("aisam.ui") || "{}");
    if (s.q) $("#search").value = s.q;
    if (s.kind) $("#f-kind").value = s.kind;
    if (s.sample) $("#f-sample").value = s.sample;
    if (s.sort) $("#f-sort").value = s.sort;
    if (s.archived) $("#f-archived").checked = true;
    if (s.tag) $("#f-tag").value = s.tag;
    if (s.tab) state.tab = s.tab;
  } catch { /* 保存値が壊れていれば既定値を使う */ }
}

function applyThemeLabel() {
  const m = document.documentElement.getAttribute("data-theme");
  $("#btn-theme").textContent = "表示: " + ({ auto: "自動", light: "ライト", dark: "ダーク" }[m] || "自動");
}

// ---------- 一覧 ----------
let searchTimer;
async function loadPackages() {
  const p = new URLSearchParams({ q: $("#search").value.trim(), kind: $("#f-kind").value, sample: $("#f-sample").value, sort: $("#f-sort").value, archived: $("#f-archived").checked ? "1" : "0", tag: $("#f-tag").value.trim() });
  state.packages = await api("/packages?" + p);
  renderList();
  saveUiState();
}
function renderList() {
  const ul = $("#pkg-list");
  ul.innerHTML = state.packages.map((p) => `
    <li role="option" data-id="${p.id}" aria-selected="${state.pkg && state.pkg.id === p.id}" tabindex="-1">
      <div class="t">${esc(p.display_name)} ${p.is_sample ? '<span class="label-sample">サンプル</span>' : ""}</div>
      <div class="s">${esc(state.meta.kinds[p.kind])} / ${esc(p.name)} / 版${p.latest_number}${p.has_draft ? " / 下書きあり" : ""}</div>
      <div class="s">${p.tags.map((t) => "#" + esc(t)).join(" ")} 更新 ${esc(fmtDate(p.updated_at))}</div>
    </li>`).join("") || `<li class="muted">該当するパッケージはありません。</li>`;
  $("#pkg-count").textContent = `${state.packages.length} 件`;
}
async function renderEmpty() {
  $("#empty").hidden = false; $("#detail").hidden = true;
  const st = await api("/stats");
  $("#stats").innerHTML = [["パッケージ", st.packages], ["うちサンプル", st.sample_packages], ["版", st.versions], ["シナリオ", st.scenarios], ["テスト実行", st.runs], ["下書き", st.drafts], ["アーカイブ", st.archived]]
    .map(([k, v]) => `<div>${esc(k)}<b>${v}</b></div>`).join("");
  $("#empty-samples").innerHTML = st.sample_packages ? "" : `動作を試すには <button type="button" class="link" id="load-samples">サンプルデータを投入</button> してください(サンプルは「サンプル」と表示され、実データと区別されます)。`;
  const b = $("#load-samples");
  if (b) b.onclick = () => guard(async () => { const r = await api("/samples/load", { method: "POST" }); toast(`サンプルを${r.created.length}件投入しました。`); await loadPackages(); renderEmpty(); });
}

// ---------- 詳細 ----------
async function selectPackage(id, keepTab = true) {
  if (state.dirty && !(await confirmDialog("未保存の変更", "編集中の内容が保存されていません。破棄して移動しますか。", "破棄して移動", true))) return;
  state.dirty = false;
  state.pkg = await api(`/packages/${id}`);
  localStorage.setItem("aisam.lastPkg", String(id));
  state.source = "latest"; state.file = null; state.check = null;
  // 前のパッケージの表示が残らないよう、タブの内容を消去する
  for (const sel of ["#check-table tbody", "#check-summary", "#diff-view", "#reg-view", "#exp-table tbody", "#hist-table tbody", "#sc-table tbody", "#run-table tbody"]) $(sel).innerHTML = "";
  $("#exp-report").hidden = true;
  $("#empty").hidden = true; $("#detail").hidden = false;
  renderList();
  await refreshDetail();
  showTab(keepTab ? state.tab : "files");
}
async function refreshPkg() {
  state.pkg = await api(`/packages/${state.pkg.id}`);
  await refreshDetail();
}
async function refreshDetail() {
  const p = state.pkg;
  $("#d-title").textContent = p.display_name;
  $("#d-sample").hidden = !p.is_sample;
  $("#d-archived").hidden = !p.archived;
  $("#d-sub").textContent = `${state.meta.kinds[p.kind]} / ${p.name} / 本体 ${p.entry_file} / 最新 版${p.latest_version.number} / 版数 ${p.version_count} / シナリオ ${p.scenario_count}`;
  $("#d-desc").textContent = (p.description || "") + (p.tags.length ? "  " + p.tags.map((t) => "#" + t).join(" ") : "");
  $("#d-archive").textContent = p.archived ? "アーカイブ解除" : "アーカイブ";
  state.versions = await api(`/packages/${p.id}/versions`);
  $("#draft-bar").hidden = !p.has_draft;
  if (p.has_draft) {
    const d = await api(`/packages/${p.id}/draft`);
    const base = state.versions.find((v) => v.id === d.base_version_id);
    $("#draft-base").textContent = base ? `版${base.number}` : "不明";
  }
  fillVersionSelects();
  await loadTab();
}
function versionOptions(includeDraft, includeLatest) {
  let o = "";
  if (includeLatest) o += `<option value="latest">作業中(下書き、なければ最新版)</option>`;
  if (includeDraft && state.pkg.has_draft) o += `<option value="draft">下書き</option>`;
  for (const v of state.versions) o += `<option value="${v.id}">版${v.number}${v.is_original ? "(原本)" : ""} ${esc(fmtDate(v.created_at))}</option>`;
  return o;
}
function fillVersionSelects() {
  $("#tree-source").innerHTML = versionOptions(false, true);
  $("#tree-source").value = state.source;
  if (!$("#tree-source").value) { state.source = "latest"; $("#tree-source").value = "latest"; }
  $("#check-source").innerHTML = versionOptions(false, true);
  const vo = state.versions.map((v) => `<option value="${v.id}">版${v.number}${v.is_original ? "(原本)" : ""}</option>`).join("");
  $("#diff-old").innerHTML = vo;
  $("#diff-new").innerHTML = (state.pkg.has_draft ? `<option value="draft">下書き</option>` : "") + vo;
  if (state.versions.length > 1) $("#diff-old").value = state.versions[1].id;
  $("#reg-base").innerHTML = vo; $("#reg-target").innerHTML = vo;
  if (state.versions.length > 1) $("#reg-base").value = state.versions[1].id;
  $("#exp-version").innerHTML = vo;
}

function showTab(tab) {
  state.tab = tab;
  for (const b of $$(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  for (const p of $$(".tab-panel")) p.hidden = p.id !== "tab-" + tab;
  saveUiState();
  loadTab();
}
async function loadTab() {
  if (!state.pkg) return;
  const t = state.tab;
  return guard(async () => {
    if (t === "files") await loadTree();
    else if (t === "check") renderCheckControls();
    else if (t === "versions") renderVersions();
    else if (t === "tests") await loadTests();
    else if (t === "export") await loadExport();
    else if (t === "history") await loadHistory();
  });
}

// ---------- ファイル ----------
function editable() { return state.source === "latest"; }
async function loadTree() {
  const r = await api(`/packages/${state.pkg.id}/tree?version=${encodeURIComponent(state.source)}`);
  state.tree = r.files;
  const ul = $("#tree");
  const seenDirs = new Set();
  let html = "";
  for (const f of r.files) {
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const d = parts.slice(0, i).join("/");
      if (!seenDirs.has(d)) { seenDirs.add(d); html += `<li class="dir d${Math.min(i - 1, 9)}">${esc(parts[i - 1])}/</li>`; }
    }
    html += `<li data-path="${esc(f.path)}" class="d${Math.min(parts.length - 1, 9)}" aria-selected="${state.file && state.file.path === f.path}" title="${esc(f.path)}">${esc(parts[parts.length - 1])}<span class="sz">${fmtSize(f.size)}</span></li>`;
  }
  ul.innerHTML = html;
  for (const b of ["#file-new", "#file-upload", "#file-rename", "#file-delete", "#ed-save"]) $(b).disabled = !editable();
  const want = state.file ? state.file.path : (state.tree.find((f) => f.path === state.pkg.entry_file) || state.tree[0] || {}).path;
  if (want && state.tree.some((f) => f.path === want)) await openFile(want, true);
  else { state.file = null; $("#editor").value = ""; $("#editor").disabled = true; $("#ed-path").textContent = ""; }
}
async function openFile(path, force = false, line = null) {
  if (!force && state.dirty && !(await confirmDialog("未保存の変更", "編集中の内容が保存されていません。破棄しますか。", "破棄", true))) return;
  const r = await api(`/packages/${state.pkg.id}/file?version=${encodeURIComponent(state.source)}&path=${encodeURIComponent(path)}`);
  state.file = r; state.dirty = false;
  for (const li of $$("#tree li[data-path]")) li.setAttribute("aria-selected", String(li.dataset.path === path));
  $("#ed-path").textContent = path;
  const ed = $("#editor");
  if (r.binary) {
    ed.value = `(バイナリファイル ${fmtSize(r.size)}。内容は表示・編集できません。)`;
    ed.disabled = true;
  } else {
    ed.value = r.text;
    ed.disabled = !editable();
  }
  $("#ed-state").textContent = `${r.source.label}${editable() ? "" : "(読み取り専用)"}`;
  renderFm();
  updatePos();
  if (line) gotoLine(line);
}
function gotoLine(n) {
  const ed = $("#editor");
  const lines = ed.value.split("\n");
  let pos = 0;
  for (let i = 0; i < Math.min(n - 1, lines.length); i++) pos += lines[i].length + 1;
  ed.focus();
  ed.setSelectionRange(pos, pos + (lines[n - 1] || "").length);
  const lh = parseFloat(getComputedStyle(ed).lineHeight) || 20;
  ed.scrollTop = Math.max(0, (n - 5) * lh);
  updatePos();
}
function updatePos() {
  const ed = $("#editor");
  const before = ed.value.slice(0, ed.selectionStart);
  const ln = before.split("\n").length;
  const col = before.length - before.lastIndexOf("\n");
  $("#ed-pos").textContent = `${ln}行 ${col}列 / ${ed.value.split("\n").length}行 ${ed.value.length}文字`;
}
function renderFm() {
  const box = $("#ed-fm");
  const f = state.file;
  if (!f || f.binary || !/\.md$/i.test(f.path)) { box.innerHTML = ""; return; }
  const m = $("#editor").value.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) { box.innerHTML = f.path === state.pkg.entry_file && state.pkg.kind === "skill" ? `<span class="lv lv-error">注意</span> フロントマターがありません。` : ""; return; }
  const nm = m[1].match(/^name:\s*(.*)$/m);
  const ds = m[1].match(/^description:\s*(.*)$/m);
  const dlen = ds ? ds[1].trim().replace(/^["']|["']$/g, "").length : 0;
  box.innerHTML = `フロントマター: name = <span class="mono">${esc(nm ? nm[1] : "(なし)")}</span> / description ${dlen} 文字`;
}
async function saveFile() {
  if (!state.file || !editable() || state.file.binary) return;
  const content = $("#editor").value;
  const r = await api(`/packages/${state.pkg.id}/draft/file`, { method: "PUT", body: { path: state.file.path, content, expected_sha: state.file.sha } });
  state.file.sha = r.sha; state.dirty = false;
  toast("下書きに保存しました。版として確定するまで原本・既存の版は変わりません。");
  const wasDraft = state.pkg.has_draft;
  await refreshPkg();
  if (!wasDraft) await loadTree();
}
async function newFile() {
  const path = await promptText("新しいファイル", "パッケージ内のパスを入力してください(例: references/guide.md)。", "references/");
  if (!path) return;
  if (state.tree.some((f) => f.path === path)) return toast("同じパスのファイルが既にあります。", true);
  await api(`/packages/${state.pkg.id}/draft/file`, { method: "PUT", body: { path, content: "", expected_sha: "" } });
  state.file = { path };
  await refreshPkg();
}
function promptText(title, hint, def = "") {
  return new Promise((resolve) => {
    openDialog(`<h1>${esc(title)}</h1><p class="hint">${esc(hint)}</p><input id="p-text" class="full" value="${esc(def)}">
      <div class="dlg-actions"><button type="button" id="p-cancel">キャンセル</button><button type="button" id="p-ok" class="primary">OK</button></div>`, (b) => {
      const ok = () => { const v = $("#p-text", b).value.trim(); closeDialog(); resolve(v || null); };
      $("#p-cancel", b).onclick = () => { closeDialog(); resolve(null); };
      $("#p-ok", b).onclick = ok;
      $("#p-text", b).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    });
    $("#dlg").addEventListener("cancel", () => resolve(null), { once: true });
  });
}

// ---------- 下書き・版 ----------
async function commitDraft() {
  if (state.dirty && !(await confirmDialog("未保存の変更", "エディタの未保存の内容は確定に含まれません。続けますか。", "続ける"))) return;
  const reason = await reasonDialog("版として確定", "変更理由を記録します(必須)。差分は自動で記録されます。");
  if (!reason) return;
  const v = await api(`/packages/${state.pkg.id}/draft/commit`, { method: "POST", body: { reason } });
  state.dirty = false;
  toast(`版${v.number}を作成しました: ${v.change_summary}`);
  await refreshPkg(); await loadPackages();
}
async function discardDraft() {
  if (!(await confirmDialog("下書きを破棄", "下書きの変更をすべて破棄します。確定済みの版には影響しません。", "破棄", true))) return;
  await api(`/packages/${state.pkg.id}/draft/discard`, { method: "POST" });
  state.dirty = false;
  toast("下書きを破棄しました。");
  await refreshPkg(); await loadPackages();
}
function renderVersions() {
  $("#ver-table tbody").innerHTML = state.versions.map((v) => `<tr>
    <td class="num">${v.number}${v.is_original ? '<br><span class="label-plain">原本</span>' : ""}</td>
    <td>${esc(fmtDate(v.created_at))}</td><td>${esc(SOURCE[v.source] || v.source)}</td>
    <td>${esc(v.reason)}</td><td>${esc(v.change_summary)}</td><td class="num">${v.file_count}</td>
    <td><button type="button" data-act="view" data-id="${v.id}">表示</button>
      <button type="button" data-act="dl" data-id="${v.id}" data-n="${v.number}">ZIP</button>
      ${v.number !== state.pkg.latest_version.number ? `<button type="button" data-act="restore" data-id="${v.id}" data-n="${v.number}">この版へ復元</button>` : ""}</td></tr>`).join("");
}
async function runDiff(oldId, newId) {
  const r = await api(`/packages/${state.pkg.id}/diff?old=${oldId}&new=${encodeURIComponent(newId || "")}`);
  const md = r.manifest_diff;
  let html = `<h2>差分: 版${r.old.number} → ${esc(r.new_label)}(${esc(r.summary)})</h2>
    <table class="grid summary-table"><tr><th>追加</th><th>削除</th><th>変更</th><th>名前変更</th><th>変更なし</th></tr>
    <tr><td>${md.added.map(esc).join("<br>") || "-"}</td><td>${md.removed.map(esc).join("<br>") || "-"}</td>
    <td>${md.modified.map(esc).join("<br>") || "-"}</td><td>${md.renamed.map((x) => esc(x.from + " → " + x.to)).join("<br>") || "-"}</td><td class="num">${md.unchanged.length}</td></tr></table>`;
  for (const f of r.files) {
    html += `<div class="diff-file">${esc(f.path)}${f.binary ? "(バイナリ)" : ` +${f.added_lines} / -${f.removed_lines}`}</div>`;
    if (!f.binary && f.unified) {
      html += `<div class="diff">` + f.unified.split("\n").map((ln) => {
        const c = ln.startsWith("+++") || ln.startsWith("---") ? "hdr" : ln.startsWith("@@") ? "hunk" : ln.startsWith("+") ? "add" : ln.startsWith("-") ? "del" : "";
        return `<div class="${c}">${esc(ln) || " "}</div>`;
      }).join("") + `</div>`;
    }
  }
  if (!r.files.length) html += `<p>内容の差分はありません。</p>`;
  $("#diff-view").innerHTML = html;
}

// ---------- 検査 ----------
function renderCheckControls() {
  const ps = state.platforms.filter((p) => p.kinds.includes(state.pkg.kind));
  const saved = JSON.parse(localStorage.getItem("aisam.checkPlatforms") || "null");
  $("#check-platforms").innerHTML = ps.map((p) => `<label class="check"><input type="checkbox" value="${esc(p.id)}" ${!saved || saved.includes(p.id) ? "checked" : ""}> ${esc(p.label)}</label>`).join(" ");
  const cats = Object.entries(CAT).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  $("#check-cat").innerHTML = `<option value="">すべての分類</option>` + cats;
  if (state.check) renderCheck(); else runCheck();
}
async function runCheck() {
  const ids = $$("#check-platforms input:checked").map((i) => i.value);
  localStorage.setItem("aisam.checkPlatforms", JSON.stringify(ids));
  const src = $("#check-source").value || "latest";
  state.check = await api(`/packages/${state.pkg.id}/check?version=${encodeURIComponent(src)}&platforms=${encodeURIComponent(ids.join(",") || "none")}`);
  renderCheck();
}
function renderCheck() {
  const r = state.check;
  const pmap = Object.fromEntries(state.platforms.map((p) => [p.id, p]));
  let html = `<table class="grid summary-table"><tr><th>対象</th><th>判定</th><th>エラー</th><th>警告</th><th>未確認</th><th>情報</th></tr>
    <tr><td>共通検査(${esc(r.source.label)})</td><td>${r.summary.error ? '<span class="lv lv-error">要修正</span>' : '<span class="lv lv-ok">エラーなし</span>'}</td>
    <td class="num">${r.summary.error || 0}</td><td class="num">${r.summary.warning || 0}</td><td class="num">-</td><td class="num">${r.summary.info || 0}</td></tr>`;
  for (const [pid, s] of Object.entries(r.platform_summary)) {
    html += `<tr><td>${esc(pmap[pid] ? pmap[pid].label : pid)}</td><td>${esc(s.verdict)}</td><td class="num">${s.error || 0}</td><td class="num">${s.warning || 0}</td><td class="num">${s.unverified || 0}</td><td class="num">${s.info || 0}</td></tr>`;
  }
  html += `</table><p class="hint">プラットフォームの判定は、共通検査のエラーと、設定ファイルで「確認済み」としたルールに基づきます。未確認ルールは参考情報です。</p>`;
  $("#check-summary").innerHTML = html;
  const lv = $("#check-level").value, cat = $("#check-cat").value, q = $("#check-q").value.trim().toLowerCase();
  const rows = [...r.common.map((f) => ({ ...f, scope: "共通" })), ...Object.entries(r.platforms).flatMap(([pid, fs]) => fs.map((f) => ({ ...f, scope: pmap[pid] ? pmap[pid].label : pid })))]
    .filter((f) => (!lv || f.level === lv) && (!cat || f.category === cat) && (!q || (f.message + f.path).toLowerCase().includes(q)));
  const order = { error: 0, warning: 1, unverified: 2, info: 3 };
  rows.sort((a, b) => order[a.level] - order[b.level] || a.path.localeCompare(b.path) || (a.line || 0) - (b.line || 0));
  $("#check-table tbody").innerHTML = rows.map((f) => `<tr class="clickable" data-path="${esc(f.path)}" data-line="${f.line || ""}">
    <td><span class="lv lv-${f.level}">${LEVEL[f.level]}</span></td><td>${esc(CAT[f.category] || f.category)}</td><td>${esc(f.scope)}</td>
    <td class="mono">${esc(f.path)}${f.line ? ":" + f.line : ""}</td><td>${esc(f.message)}</td>
    <td class="small">${f.source ? `${esc(f.source.title)}<br>確認日 ${esc(f.source.checked_on)}` : ""}</td></tr>`).join("") || `<tr><td colspan="6">該当する指摘はありません。</td></tr>`;
}

// ---------- テスト ----------
async function loadTests() {
  const pid = state.pkg.id;
  const [scen, cov, runs] = await Promise.all([
    api(`/packages/${pid}/scenarios?all=${$("#sc-show-inactive").checked ? 1 : 0}`), api(`/packages/${pid}/coverage`), api(`/packages/${pid}/runs`)]);
  state.scenarios = scen;
  const cats = state.meta.categories;
  $("#coverage").innerHTML = `<table class="grid"><tr>${Object.values(cats).map((c) => `<th>${esc(c)}</th>`).join("")}</tr>
    <tr>${Object.keys(cats).map((k) => `<td class="num ${cov.counts[k] ? "" : "missing"}">${cov.counts[k]}</td>`).join("")}</tr></table>
    ${cov.missing.length ? `<p class="small"><span class="lv lv-warning">不足</span> 次の分類のシナリオがありません: ${esc(cov.missing.join("、"))}</p>` : `<p class="small"><span class="lv lv-ok">充足</span> 6分類すべてにシナリオがあります。</p>`}`;
  const fc = $("#sc-cat").value;
  $("#sc-table tbody").innerHTML = scen.filter((s) => !fc || s.category === fc).map((s) => `<tr${s.active ? "" : ' class="muted"'}>
    <td class="num">${s.id}</td><td>${esc(s.category_label)}</td><td>${PRIORITY[s.priority]}</td>
    <td><b>${esc(s.title)}</b>${s.active ? "" : "(無効)"}<div class="small muted">${esc(s.input).slice(0, 160)}</div></td>
    <td class="small">${s.expected.map(esc).join("<br>")}</td><td class="small">${s.forbidden.map(esc).join("<br>")}</td>
    <td><button type="button" data-act="edit" data-id="${s.id}">編集</button>
      <button type="button" data-act="${s.active ? "off" : "on"}" data-id="${s.id}">${s.active ? "無効化" : "有効化"}</button></td></tr>`).join("") || `<tr><td colspan="7">シナリオがありません。</td></tr>`;
  $("#run-table tbody").innerHTML = runs.map((r) => `<tr><td class="num">${r.id}</td><td>${esc(fmtDate(r.created_at))}</td><td class="num">${r.version_number}</td>
    <td>${esc(platformLabel(r.platform))}</td><td>${esc(r.model)}</td>
    <td class="num">${r.counts.pass}</td><td class="num">${r.counts.partial}</td><td class="num">${r.counts.fail}</td><td class="num">${r.counts.blocked}</td><td class="num">${r.counts.not_run}</td>
    <td><button type="button" data-act="view" data-id="${r.id}">詳細</button></td></tr>`).join("") || `<tr><td colspan="11">記録がありません。</td></tr>`;
}
const platformLabel = (id) => (state.platforms.find((p) => p.id === id) || {}).label || id || "-";

function scenarioDialog(sc) {
  const cats = state.meta.categories;
  openDialog(`<h1>${sc ? "シナリオを編集" : "シナリオを追加"}</h1>
    <div class="form-grid">
      <label for="s-title">シナリオ名(必須)</label><input id="s-title" maxlength="300" value="${esc(sc?.title)}">
      <label for="s-cat">分類</label><select id="s-cat">${Object.entries(cats).map(([k, v]) => `<option value="${k}" ${sc?.category === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select>
      <label for="s-pri">優先度</label><select id="s-pri">${Object.entries(PRIORITY).map(([k, v]) => `<option value="${k}" ${(sc?.priority || "medium") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      <label for="s-input">入力(AIへの依頼)</label><textarea id="s-input">${esc(sc?.input)}</textarea>
      <label for="s-ctx">前提・文脈</label><textarea id="s-ctx">${esc(sc?.context)}</textarea>
      <label for="s-exp">期待する動作(1行1項目)</label><textarea id="s-exp">${esc((sc?.expected || []).join("\n"))}</textarea>
      <label for="s-forb">禁止する動作(1行1項目)</label><textarea id="s-forb">${esc((sc?.forbidden || []).join("\n"))}</textarea>
      <label for="s-notes">メモ</label><textarea id="s-notes">${esc(sc?.notes)}</textarea>
    </div>
    <p class="hint">自動判定案を使う場合は、判定語を「」で囲みます(例: 「確認日」を明記する)。正規表現は re:パターン と書きます。囲みのない行は人が判定します。</p>
    <div class="dlg-actions"><button type="button" id="s-cancel">キャンセル</button><button type="button" id="s-ok" class="primary">保存</button></div>`, (b) => {
    $("#s-cancel", b).onclick = closeDialog;
    $("#s-ok", b).onclick = () => guard(async () => {
      const lines = (id) => $(id, b).value.split("\n").map((x) => x.trim()).filter(Boolean);
      const body = { title: $("#s-title", b).value, category: $("#s-cat", b).value, priority: $("#s-pri", b).value, input: $("#s-input", b).value,
        context: $("#s-ctx", b).value, expected: lines("#s-exp"), forbidden: lines("#s-forb"), notes: $("#s-notes", b).value };
      if (sc) await api(`/packages/${state.pkg.id}/scenarios/${sc.id}`, { method: "PUT", body });
      else await api(`/packages/${state.pkg.id}/scenarios`, { method: "POST", body });
      closeDialog(); toast("シナリオを保存しました。"); await refreshPkg();
    });
  });
}

function runDialog() {
  const scen = state.scenarios.filter((s) => s.active);
  if (!scen.length) return toast("有効なシナリオがありません。先にシナリオを追加してください。", true);
  const ps = state.platforms.filter((p) => p.kinds.includes(state.pkg.kind));
  const V = state.meta.verdicts;
  openDialog(`<h1>テスト結果を記録</h1>
    <div class="form-grid">
      <label for="r-ver">対象の版</label><select id="r-ver">${state.versions.map((v) => `<option value="${v.id}">版${v.number}</option>`).join("")}</select>
      <label for="r-plat">プラットフォーム</label><select id="r-plat">${ps.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join("")}<option value="other">その他</option></select>
      <label for="r-model">モデル・環境</label><input id="r-model" maxlength="100" placeholder="例: 使用したモデル名と日付">
      <label for="r-exec">実施者</label><input id="r-exec" maxlength="100">
      <label for="r-note">メモ</label><textarea id="r-note"></textarea>
    </div>
    <p class="hint">外部AI APIは使用しません。各シナリオの入力をAIに与え、応答を貼り付けて「判定案」を押すと規則ベースの判定案が表示されます。最終判定は人が選択してください。</p>
    ${scen.map((s) => `<div class="run-item" data-sid="${s.id}">
      <div><b>[${s.id}] ${esc(s.title)}</b> <span class="small muted">${esc(s.category_label)}</span></div>
      <div class="small">入力: ${esc(s.input)}</div>
      <textarea class="r-resp" placeholder="AIの応答(任意)"></textarea>
      <div class="row wrap"><select class="r-verdict" aria-label="判定">${Object.entries(V).map(([k, v]) => `<option value="${k}" ${k === "not_run" ? "selected" : ""}>${v}</option>`).join("")}</select>
        <button type="button" class="r-auto">判定案</button><input class="r-note2 grow" placeholder="メモ"></div>
      <div class="r-auto-out small"></div></div>`).join("")}
    <div class="dlg-actions"><button type="button" id="r-cancel">キャンセル</button><button type="button" id="r-ok" class="primary">記録</button></div>`, (b) => {
    $("#r-cancel", b).onclick = closeDialog;
    for (const item of $$(".run-item", b)) {
      $(".r-auto", item).onclick = () => guard(async () => {
        const s = scen.find((x) => x.id === Number(item.dataset.sid));
        const r = await api("/autocheck", { method: "POST", body: { response: $(".r-resp", item).value, expected: s.expected, forbidden: s.forbidden } });
        item._auto = r;
        const lines = [...r.expected.map((e) => `期待: ${e.line} → ${{ ok: "満たす", missing: "不足", manual: "要人手確認", invalid_pattern: "パターン不正" }[e.result]}`),
          ...r.forbidden.map((e) => `禁止: ${e.line} → ${{ ok: "抵触なし", violated: "抵触", manual: "要人手確認", invalid_pattern: "パターン不正" }[e.result]}`)];
        $(".r-auto-out", item).innerHTML = lines.map(esc).join("<br>") + `<br>判定案: <b>${esc(r.suggestion ? V[r.suggestion] : "判定不能(人が判定)")}</b> ${esc(r.note)}`;
        if (r.suggestion) $(".r-verdict", item).value = r.suggestion;
      });
    }
    $("#r-ok", b).onclick = () => guard(async () => {
      const results = $$(".run-item", b).map((item) => ({ scenario_id: Number(item.dataset.sid), verdict: $(".r-verdict", item).value,
        response: $(".r-resp", item).value, note: $(".r-note2", item).value, auto_check: item._auto || {} }));
      const run = await api(`/packages/${state.pkg.id}/runs`, { method: "POST", body: { version_id: Number($("#r-ver", b).value), platform: $("#r-plat", b).value,
        model: $("#r-model", b).value, executor: $("#r-exec", b).value, note: $("#r-note", b).value, results } });
      closeDialog(); toast(`テスト結果を記録しました(実行ID ${run.id})。`); await loadTests();
    });
  });
}
async function runDetail(id) {
  const r = await api(`/packages/${state.pkg.id}/runs/${id}`);
  const V = state.meta.verdicts;
  openDialog(`<h1>テスト実行 ${r.id}(版${r.version_number})</h1>
    <p class="small">${esc(fmtDate(r.created_at))} / ${esc(platformLabel(r.platform))} / ${esc(r.model)} / 実施者 ${esc(r.executor)}<br>${esc(r.note)}</p>
    <table class="grid"><tr><th>シナリオ</th><th>分類</th><th>判定</th><th>応答・メモ</th></tr>
    ${r.results.map((x) => `<tr><td>[${x.scenario_id}] ${esc(x.title)}</td><td>${esc(x.category_label)}</td><td>${esc(V[x.verdict])}</td>
      <td class="small">${esc(x.response).slice(0, 600)}${x.note ? "<br>メモ: " + esc(x.note) : ""}</td></tr>`).join("")}</table>
    <div class="dlg-actions"><button type="button" id="x-close" class="primary">閉じる</button></div>`, (b) => { $("#x-close", b).onclick = closeDialog; });
}
async function runRegression() {
  const r = await api(`/packages/${state.pkg.id}/regression?base=${$("#reg-base").value}&target=${$("#reg-target").value}&platform=${encodeURIComponent($("#reg-platform").value)}`);
  const V = state.meta.verdicts;
  const ST = { regressed: "回帰(悪化)", improved: "改善", same: "変化なし", new: "新規に実施", untested: "対象版で未実施" };
  $("#reg-view").innerHTML = `<p><b>判定: ${esc(r.verdict)}</b>(版${r.base.number} → 版${r.target.number}${r.platform ? " / " + esc(platformLabel(r.platform)) : ""})
    回帰 ${r.counts.regressed} / 改善 ${r.counts.improved} / 変化なし ${r.counts.same} / 新規 ${r.counts.new} / 未実施 ${r.counts.untested}</p>
    <table class="grid"><tr><th>シナリオ</th><th>分類</th><th>優先度</th><th>基準版</th><th>対象版</th><th>状態</th></tr>
    ${r.rows.map((x) => `<tr><td>[${x.scenario_id}] ${esc(x.title)}</td><td>${esc(x.category_label)}</td><td>${PRIORITY[x.priority]}</td>
      <td>${esc(V[x.base])}</td><td>${esc(V[x.target])}</td><td class="st-${x.status}">${esc(ST[x.status])}</td></tr>`).join("")}</table>`;
}

// ---------- 出力 ----------
async function loadExport() {
  const ps = state.platforms.filter((p) => p.kinds.includes(state.pkg.kind));
  const vid = $("#exp-version").value;
  const rows = [];
  for (const p of ps) {
    const r = await api(`/packages/${state.pkg.id}/export?platform=${encodeURIComponent(p.id)}&version=${vid}&mode=preview&allow_errors=1`, { allowError: true });
    rows.push({ p, r });
  }
  $("#exp-table tbody").innerHTML = rows.map(({ p, r }) => {
    const verdict = r.result ? r.result.platform_summary[p.id]?.verdict : r.message;
    return `<tr><td><b>${esc(p.label)}</b><div class="small muted">${esc(p.description || "")}</div></td>
      <td>${esc(p.spec_checked_on)}${p.stale_days > 90 ? `<br><span class="lv lv-warning">${p.stale_days}日経過</span>` : ""}</td>
      <td>${esc(verdict)}${r.error_count ? `<br><span class="lv lv-error">エラー${r.error_count}</span>` : ""}</td>
      <td class="small mono">${(r.files || []).map(esc).join("<br>")}${r.skipped && r.skipped.length ? `<br><span class="muted">対象外: ${r.skipped.map(esc).join(", ")}</span>` : ""}</td>
      <td><button type="button" data-act="zip" data-id="${esc(p.id)}" class="primary">ZIP出力</button>
        <button type="button" data-act="report" data-id="${esc(p.id)}">レポート表示</button>
        <button type="button" data-act="reportdl" data-id="${esc(p.id)}">レポート保存</button></td></tr>`;
  }).join("") || `<tr><td colspan="5">この種別に対応する出力先がありません。</td></tr>`;
}

// ---------- 履歴 ----------
async function loadHistory() {
  const rows = await api(`/packages/${state.pkg.id}/audit`);
  $("#hist-table tbody").innerHTML = rows.map((r) => `<tr><td>${esc(fmtDate(r.at))}</td><td class="mono">${esc(r.action)}</td><td class="small mono">${esc(r.detail)}</td></tr>`).join("");
}

// ---------- 取込 ----------
function importDialog(targetPkg = null) {
  openDialog(`<h1>${targetPkg ? "ZIPから新しい版を取込" : "ZIPファイルから登録"}</h1>
    <p class="hint">ZIPはディスクに展開せずに検査します。危険なパス(../ や絶対パス)、シンボリックリンク、暗号化、極端な圧縮率、重複パスを含むZIPは拒否します。</p>
    <input type="file" id="i-file" accept=".zip,application/zip">
    <div id="i-result"></div>`, (b) => {
    $("#i-file", b).onchange = () => guard(async () => {
      const f = $("#i-file", b).files[0];
      if (!f) return;
      const buf = await f.arrayBuffer();
      const rep = await api("/import/analyze", { method: "POST", body: buf, headers: { "Content-Type": "application/zip" } });
      const issues = rep.issues.map((i) => `<li><span class="lv lv-${i.level === "error" ? "error" : i.level === "warning" ? "warning" : "info"}">${esc(LEVEL[i.level] || i.level)}</span> <span class="mono">${esc(i.path)}</span> ${esc(i.message)}</li>`).join("");
      let html = `<h3>解析結果: ${rep.ok ? '<span class="lv lv-ok">安全に読み込めます</span>' : '<span class="lv lv-error">拒否</span>'}</h3>
        <p class="small">ファイル ${rep.file_count} 件 / 展開後 ${fmtSize(rep.total_uncompressed)}${rep.stripped_root ? ` / 最上位フォルダ「${esc(rep.stripped_root)}」を取り除いて登録します` : ""}</p>
        ${issues ? `<ul class="issues">${issues}</ul>` : ""}`;
      if (rep.ok) {
        html += `<details><summary>ファイル一覧(${rep.paths.length})</summary><div class="small mono">${rep.paths.map(esc).join("<br>")}</div></details>`;
        const s = rep.check.summary;
        html += `<p class="small">事前検査: エラー ${s.error || 0} / 警告 ${s.warning || 0} / 情報 ${s.info || 0}(登録後に「検査」タブで詳細を確認できます)</p>`;
        if (targetPkg) {
          html += `<div class="form-grid"><label for="i-reason">変更理由(必須)</label><textarea id="i-reason"></textarea></div>
            <div class="dlg-actions"><button type="button" id="i-cancel">キャンセル</button><button type="button" id="i-ok" class="primary">新しい版として取込</button></div>`;
        } else {
          const d = rep.detected;
          html += `<div class="form-grid">
            <label for="i-kind">種別</label><select id="i-kind">${Object.entries(state.meta.kinds).map(([k, v]) => `<option value="${k}" ${d.kind === k ? "selected" : ""}>${esc(v)}(${esc(state.meta.entry_by_kind[k])})</option>`).join("")}</select>
            <label for="i-name">パッケージ名</label><div><input id="i-name" value="${esc(d.name_valid ? d.name : "")}" placeholder="小文字英数字とハイフン"><div class="hint">${d.name ? `定義ファイルから推定: ${esc(d.name)}${d.name_valid ? "" : "(形式が不正なため修正してください)"}${d.name_exists ? "(同名のパッケージが既にあります)" : ""}` : "推定できませんでした。入力してください。"}</div></div>
            <label for="i-disp">表示名</label><input id="i-disp" value="${esc(d.name)}">
            <label for="i-desc">説明</label><textarea id="i-desc">${esc(d.description)}</textarea>
            <label for="i-tags">タグ(カンマ区切り)</label><input id="i-tags">
            <label for="i-sample">データ区分</label><select id="i-sample"><option value="0">実データ</option><option value="1">サンプル</option></select>
          </div>
          <div class="dlg-actions"><button type="button" id="i-cancel">キャンセル</button><button type="button" id="i-ok" class="primary">登録(原本として保存)</button></div>`;
        }
      }
      $("#i-result", b).innerHTML = html;
      const cancel = $("#i-cancel", b); if (cancel) cancel.onclick = closeDialog;
      const ok = $("#i-ok", b);
      if (ok) ok.onclick = () => guard(async () => {
        if (targetPkg) {
          const reason = $("#i-reason", b).value.trim();
          if (!reason) return toast("変更理由を入力してください。", true);
          const v = await api(`/packages/${targetPkg.id}/import-version?reason=${encodeURIComponent(reason)}`, { method: "POST", body: buf, headers: { "Content-Type": "application/zip" } });
          closeDialog(); toast(`版${v.number}を作成しました: ${v.change_summary}`); await refreshPkg(); await loadPackages();
        } else {
          const qs = new URLSearchParams({ name: $("#i-name", b).value.trim(), kind: $("#i-kind", b).value, display_name: $("#i-disp", b).value.trim(),
            description: $("#i-desc", b).value, tags: $("#i-tags", b).value, is_sample: $("#i-sample", b).value });
          const p = await api(`/packages/import?${qs}`, { method: "POST", body: buf, headers: { "Content-Type": "application/zip" } });
          closeDialog(); toast(`「${p.display_name}」を登録しました。`); await loadPackages(); await selectPackage(p.id, false);
        }
      });
    });
  });
}

function newDialog() {
  openDialog(`<h1>新規作成(テンプレート)</h1>
    <div class="form-grid">
      <label for="n-kind">種別</label><select id="n-kind">${Object.entries(state.meta.kinds).map(([k, v]) => `<option value="${k}">${esc(v)}(${esc(state.meta.entry_by_kind[k])})</option>`).join("")}</select>
      <label for="n-name">パッケージ名(必須)</label><div><input id="n-name" placeholder="例: reviewing-python-code" maxlength="64"><div class="hint">小文字英数字とハイフン。スキルでは name 欄と出力フォルダ名に使われます。</div></div>
      <label for="n-disp">表示名</label><input id="n-disp">
      <label for="n-desc">説明</label><textarea id="n-desc" placeholder="何をするか、いつ使うか"></textarea>
      <label for="n-tags">タグ(カンマ区切り)</label><input id="n-tags">
    </div>
    <div class="dlg-actions"><button type="button" id="n-cancel">キャンセル</button><button type="button" id="n-ok" class="primary">作成</button></div>`, (b) => {
    $("#n-cancel", b).onclick = closeDialog;
    $("#n-ok", b).onclick = () => guard(async () => {
      const p = await api("/packages", { method: "POST", body: { kind: $("#n-kind", b).value, name: $("#n-name", b).value.trim(), display_name: $("#n-disp", b).value.trim(),
        description: $("#n-desc", b).value.trim(), tags: $("#n-tags", b).value.split(",").map((x) => x.trim()).filter(Boolean) } });
      closeDialog(); toast("作成しました。"); await loadPackages(); await selectPackage(p.id, false);
    });
  });
}

function metaDialog() {
  const p = state.pkg;
  openDialog(`<h1>パッケージ情報を編集</h1>
    <div class="form-grid">
      <label>パッケージ名</label><div class="mono">${esc(p.name)}<div class="hint">名前は出力先の識別子のため変更できません。変更する場合は新規登録してください。</div></div>
      <label for="m-disp">表示名</label><input id="m-disp" value="${esc(p.display_name)}">
      <label for="m-desc">説明</label><textarea id="m-desc">${esc(p.description)}</textarea>
      <label for="m-tags">タグ(カンマ区切り)</label><input id="m-tags" value="${esc(p.tags.join(", "))}">
    </div>
    <div class="dlg-actions"><button type="button" id="m-cancel">キャンセル</button><button type="button" id="m-ok" class="primary">保存</button></div>`, (b) => {
    $("#m-cancel", b).onclick = closeDialog;
    $("#m-ok", b).onclick = () => guard(async () => {
      await api(`/packages/${p.id}`, { method: "PATCH", body: { display_name: $("#m-disp", b).value, description: $("#m-desc", b).value, tags: $("#m-tags", b).value.split(",") } });
      closeDialog(); toast("保存しました。"); await refreshPkg(); await loadPackages();
    });
  });
}

async function deletePackage() {
  const p = state.pkg;
  openDialog(`<h1>パッケージの完全削除</h1>
    <p>「${esc(p.display_name)}」のすべての版・シナリオ・テスト結果を削除します。削除前に自動でバックアップを作成し、そこから復元できます。</p>
    <p>通常は「アーカイブ」(一覧から隠すだけ)を推奨します。削除する場合は、確認のためパッケージ名 <span class="mono">${esc(p.name)}</span> を入力してください。</p>
    <input id="del-name" class="full">
    <div class="dlg-actions"><button type="button" id="del-cancel">キャンセル</button><button type="button" id="del-ok" class="danger">バックアップして削除</button></div>`, (b) => {
    $("#del-cancel", b).onclick = closeDialog;
    $("#del-ok", b).onclick = () => guard(async () => {
      const r = await api(`/packages/${p.id}/delete`, { method: "POST", body: { confirm_name: $("#del-name", b).value.trim() } });
      closeDialog(); toast(`削除しました。バックアップ: ${r.backup}`);
      state.pkg = null; localStorage.removeItem("aisam.lastPkg"); await loadPackages(); renderEmpty();
    });
  });
}

async function backupDialog() {
  const list = await api("/backups");
  const st = await api("/stats");
  openDialog(`<h1>バックアップ・復元</h1>
    <p class="small">データ保存先: <span class="mono">${esc(state.meta.data_dir)}</span><br>
    バックアップはデータベース全体(全パッケージ・版・シナリオ・結果)を1つのZIPに保存します。復元の直前には現在の状態を自動でバックアップします。</p>
    <div class="row wrap"><button type="button" id="b-create" class="primary">今すぐバックアップ</button>
      <button type="button" id="b-upload">ファイルから復元</button><input type="file" id="b-file" accept=".zip" hidden></div>
    <table class="grid"><tr><th>ファイル</th><th>日時</th><th>サイズ</th><th>操作</th></tr>
    ${list.map((x) => `<tr><td class="mono small">${esc(x.filename)}</td><td>${esc(fmtDate(x.modified))}</td><td class="num">${fmtSize(x.size)}</td>
      <td><button type="button" data-dl="${esc(x.filename)}">保存</button> <button type="button" data-rs="${esc(x.filename)}">復元</button></td></tr>`).join("") || `<tr><td colspan="4">バックアップはありません。</td></tr>`}</table>
    <h2>サンプルデータ</h2>
    <p class="small">サンプルは「サンプル」と表示され、実データと区別されます。現在 ${st.sample_packages} 件。</p>
    <div class="row wrap"><button type="button" id="s-load">サンプルを投入</button><button type="button" id="s-remove" class="danger">サンプルを削除(自動バックアップ後)</button></div>
    <div class="dlg-actions"><button type="button" id="b-close" class="primary">閉じる</button></div>`, (b) => {
    $("#b-close", b).onclick = closeDialog;
    $("#b-create", b).onclick = () => guard(async () => { const r = await api("/backups", { method: "POST", body: { label: "manual" } }); toast(`作成しました: ${r.filename}`); backupDialog(); });
    $("#b-upload", b).onclick = () => $("#b-file", b).click();
    $("#b-file", b).onchange = () => guard(async () => {
      const f = $("#b-file", b).files[0]; if (!f) return;
      if (!(await confirmDialog("復元", `「${esc(f.name)}」の内容で現在のデータを置き換えます。直前の状態は自動でバックアップされます。`, "復元", true))) return;
      const r = await api("/backups/restore", { method: "POST", body: await f.arrayBuffer(), headers: { "Content-Type": "application/zip" } });
      toast(`復元しました。直前の状態: ${r.safety_backup}`); state.pkg = null; await loadPackages(); renderEmpty();
    });
    for (const btn of $$("[data-dl]", b)) btn.onclick = () => guard(() => downloadFrom(`/backups/${encodeURIComponent(btn.dataset.dl)}`, btn.dataset.dl));
    for (const btn of $$("[data-rs]", b)) btn.onclick = () => guard(async () => {
      if (!(await confirmDialog("復元", `${esc(btn.dataset.rs)} の内容で現在のデータを置き換えます。直前の状態は自動でバックアップされます。`, "復元", true))) return;
      const r = await api(`/backups/${encodeURIComponent(btn.dataset.rs)}/restore`, { method: "POST" });
      toast(`復元しました。直前の状態: ${r.safety_backup}`); state.pkg = null; await loadPackages(); renderEmpty();
    });
    $("#s-load", b).onclick = () => guard(async () => { const r = await api("/samples/load", { method: "POST" }); toast(`投入 ${r.created.length} 件 / 既存のため省略 ${r.skipped.length} 件`); await loadPackages(); closeDialog(); });
    $("#s-remove", b).onclick = () => guard(async () => {
      if (!(await confirmDialog("サンプルを削除", "サンプル区分のパッケージをすべて削除します。実データは削除しません。削除前に自動でバックアップします。", "削除", true))) return;
      const r = await api("/samples/remove", { method: "POST" });
      toast(`サンプル ${r.removed.length} 件を削除しました。バックアップ: ${r.backup}`); state.pkg = null; await loadPackages(); renderEmpty();
    });
  });
}

async function platformsDialog() {
  state.platforms = await api("/platforms");
  openDialog(`<h1>プラットフォーム仕様(設定)</h1>
    <p class="small">仕様は <span class="mono">config/platforms/*.json</span> に分離して管理します。各ルールに根拠(公式文書)と確認状態を記録し、「未確認」のルールは参考情報として扱います。設定ファイルを編集すると、この画面を開き直した時点で反映されます。</p>
    ${state.platforms.map((p) => `<h2>${esc(p.label)} <span class="small muted mono">${esc(p.file)}</span></h2>
      <p class="small">対象: ${p.kinds.map((k) => esc(state.meta.kinds[k])).join("、")} / 仕様確認日 ${esc(p.spec_checked_on)}(${p.stale_days}日経過)${p.config_errors.length ? ` / <span class="lv lv-error">設定不備</span> ${p.config_errors.map(esc).join("; ")}` : ""}</p>
      <p class="small">${esc(p.description || "")}</p>
      <ul class="small">${p.sources.map((s) => `<li>${esc(s.title)}: <span class="mono">${esc(s.url)}</span>(確認日 ${esc(s.checked_on)})${s.note ? " " + esc(s.note) : ""}</li>`).join("")}</ul>
      <table class="grid"><tr><th>ルール</th><th>状態</th><th>重要度</th><th>内容</th></tr>
      ${p.rules.map((r) => `<tr><td class="mono small">${esc(r.id)}</td><td>${r.status === "verified" ? "確認済み" : '<span class="lv lv-unverified">未確認</span>'}</td><td>${esc(LEVEL[r.severity])}</td><td class="small">${esc(r.message)}</td></tr>`).join("")}</table>
      ${(p.unverified_notes || []).length ? `<ul class="small">${p.unverified_notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}`).join("")}
    <div class="dlg-actions"><button type="button" id="pl-close" class="primary">閉じる</button></div>`, (b) => { $("#pl-close", b).onclick = closeDialog; });
}

function helpDialog() {
  const k = [["/", "検索欄へ移動"], ["J / K", "次 / 前のパッケージ"], ["1〜6", "タブ切替"], ["N", "新規作成"], ["I", "ZIP取込"], ["Ctrl+S", "下書きに保存"], ["Ctrl+Enter", "変更理由の確定"], ["Esc", "ダイアログを閉じる"], ["?", "このヘルプ"]];
  openDialog(`<h1>キーボード操作</h1><table class="grid">${k.map(([a, b]) => `<tr><td><span class="kbd">${esc(a)}</span></td><td>${esc(b)}</td></tr>`).join("")}</table>
    <h2>基本の流れ</h2><ol class="small"><li>登録: ZIP取込または新規作成。取り込んだ内容は版1(原本)として保持されます。</li>
    <li>編集: 「ファイル」タブで編集し「下書きに保存」。原本や既存の版は変わりません。</li>
    <li>確定: 「版として確定」で変更理由を入力すると、差分とともに新しい版が記録されます。</li>
    <li>検査・テスト: 「検査」で静的検査、「テスト」でシナリオと結果、回帰検査を管理します。</li>
    <li>出力: 「出力」でプラットフォーム別のZIPと出力レポートを作成します。</li></ol>
    <p class="small">詳しくは USER_GUIDE.md を参照してください。</p>
    <div class="dlg-actions"><button type="button" id="h-close" class="primary">閉じる</button></div>`, (b) => { $("#h-close", b).onclick = closeDialog; });
}

// ---------- イベント ----------
function bindEvents() {
  $("#search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => guard(loadPackages), 200); });
  $("#f-tag").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => guard(loadPackages), 200); });
  for (const id of ["#f-kind", "#f-sample", "#f-sort", "#f-archived"]) $(id).addEventListener("change", () => guard(loadPackages));
  $("#pkg-list").addEventListener("click", (e) => { const li = e.target.closest("li[data-id]"); if (li) guard(() => selectPackage(Number(li.dataset.id))); });
  $("#btn-new").onclick = newDialog;
  $("#btn-import").onclick = () => importDialog();
  $("#btn-backup").onclick = () => guard(backupDialog);
  $("#btn-platforms").onclick = () => guard(platformsDialog);
  $("#btn-help").onclick = helpDialog;
  $("#btn-theme").onclick = () => {
    const cur = document.documentElement.getAttribute("data-theme");
    const next = { auto: "light", light: "dark", dark: "auto" }[cur] || "auto";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("aisam.theme", next); applyThemeLabel();
  };
  for (const b of $$(".tabs button")) b.onclick = () => showTab(b.dataset.tab);

  $("#d-edit-meta").onclick = metaDialog;
  $("#d-download").onclick = () => guard(() => downloadFrom(`/packages/${state.pkg.id}/download?version=latest`, `${state.pkg.name}.zip`));
  $("#d-archive").onclick = () => guard(async () => {
    await api(`/packages/${state.pkg.id}/archive`, { method: "POST", body: { archived: !state.pkg.archived } });
    toast(state.pkg.archived ? "アーカイブを解除しました。" : "アーカイブしました(「アーカイブ」にチェックすると一覧に表示されます)。");
    await refreshPkg(); await loadPackages();
  });
  $("#d-delete").onclick = deletePackage;
  $("#draft-commit").onclick = () => guard(commitDraft);
  $("#draft-discard").onclick = () => guard(discardDraft);
  $("#draft-diff").onclick = () => guard(async () => {
    const d = await api(`/packages/${state.pkg.id}/draft`);
    showTab("versions"); await runDiff(d.base_version_id, "draft");
  });

  $("#tree").addEventListener("click", (e) => { const li = e.target.closest("li[data-path]"); if (li) guard(() => openFile(li.dataset.path)); });
  $("#tree-source").onchange = () => guard(async () => {
    if (state.dirty && !(await confirmDialog("未保存の変更", "編集中の内容を破棄して表示を切り替えますか。", "破棄", true))) { $("#tree-source").value = state.source; return; }
    state.dirty = false; state.source = $("#tree-source").value; await loadTree();
  });
  const ed = $("#editor");
  ed.addEventListener("input", () => { state.dirty = true; $("#ed-state").textContent = "未保存の変更あり"; renderFm(); updatePos(); });
  ed.addEventListener("click", updatePos); ed.addEventListener("keyup", updatePos);
  ed.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey) {
      e.preventDefault();
      const s = ed.selectionStart; ed.setRangeText("  ", s, ed.selectionEnd, "end"); ed.dispatchEvent(new Event("input"));
    }
  });
  $("#ed-save").onclick = () => guard(saveFile);
  $("#file-new").onclick = () => guard(newFile);
  $("#file-upload").onclick = () => $("#file-upload-input").click();
  $("#file-upload-input").onchange = () => guard(async () => {
    const f = $("#file-upload-input").files[0]; if (!f) return;
    const path = await promptText("ファイルを追加", "追加先のパスを確認してください。", f.name);
    if (!path) return;
    await api(`/packages/${state.pkg.id}/draft/upload?path=${encodeURIComponent(path)}`, { method: "POST", body: await f.arrayBuffer(), headers: { "Content-Type": "application/octet-stream" } });
    $("#file-upload-input").value = ""; state.file = { path }; toast("下書きに追加しました。"); await refreshPkg();
  });
  $("#file-rename").onclick = () => guard(async () => {
    if (!state.file) return;
    const to = await promptText("名前変更", "新しいパスを入力してください。", state.file.path);
    if (!to || to === state.file.path) return;
    await api(`/packages/${state.pkg.id}/draft/rename`, { method: "POST", body: { from: state.file.path, to } });
    state.file = { path: to }; toast("下書き上で名前を変更しました。"); await refreshPkg();
  });
  $("#file-delete").onclick = () => guard(async () => {
    if (!state.file) return;
    if (!(await confirmDialog("ファイルを削除", `下書きから ${esc(state.file.path)} を削除します。確定済みの版には残ります。`, "削除", true))) return;
    await api(`/packages/${state.pkg.id}/draft/delete`, { method: "POST", body: { path: state.file.path } });
    state.file = null; state.dirty = false; toast("下書きから削除しました。"); await refreshPkg();
  });

  $("#check-run").onclick = () => guard(runCheck);
  for (const id of ["#check-level", "#check-cat"]) $(id).onchange = () => state.check && renderCheck();
  $("#check-q").oninput = () => state.check && renderCheck();
  $("#check-table").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-path]"); if (!tr || !tr.dataset.path) return;
    guard(async () => { state.source = $("#check-source").value || "latest"; showTab("files"); await openFile(tr.dataset.path, false, Number(tr.dataset.line) || null); });
  });

  $("#diff-run").onclick = () => guard(() => runDiff($("#diff-old").value, $("#diff-new").value));
  $("#ver-table").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    guard(async () => {
      if (b.dataset.act === "view") { state.source = b.dataset.id; showTab("files"); }
      else if (b.dataset.act === "dl") await downloadFrom(`/packages/${state.pkg.id}/download?version=${b.dataset.id}`, `${state.pkg.name}_v${b.dataset.n}.zip`);
      else if (b.dataset.act === "restore") {
        const reason = await reasonDialog(`版${b.dataset.n}へ復元`, "復元は新しい版として記録されます。既存の版は削除されません。", `版${b.dataset.n}の内容へ復元`);
        if (!reason) return;
        const v = await api(`/packages/${state.pkg.id}/versions/${b.dataset.id}/restore`, { method: "POST", body: { reason } });
        toast(`版${v.number}として復元しました。`); await refreshPkg();
      }
    });
  });
  $("#ver-import").onclick = () => importDialog(state.pkg);

  $("#sc-new").onclick = () => scenarioDialog(null);
  $("#sc-show-inactive").onchange = () => guard(loadTests);
  $("#sc-cat").onchange = () => guard(loadTests);
  $("#sc-sheet").onclick = () => guard(() => downloadFrom(`/packages/${state.pkg.id}/scenarios/sheet`, "test-sheet.md"));
  $("#sc-table").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const sc = state.scenarios.find((s) => s.id === Number(b.dataset.id));
    if (b.dataset.act === "edit") return scenarioDialog(sc);
    guard(async () => { await api(`/packages/${state.pkg.id}/scenarios/${sc.id}/active`, { method: "POST", body: { active: b.dataset.act === "on" } }); await refreshPkg(); });
  });
  $("#run-new").onclick = runDialog;
  $("#run-csv").onclick = () => guard(() => downloadFrom(`/packages/${state.pkg.id}/runs/csv`, "results.csv"));
  $("#run-table").addEventListener("click", (e) => { const b = e.target.closest("button[data-act]"); if (b) guard(() => runDetail(b.dataset.id)); });
  $("#reg-run").onclick = () => guard(runRegression);

  $("#exp-version").onchange = () => guard(loadExport);
  $("#exp-table").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const pid = encodeURIComponent(b.dataset.id), vid = $("#exp-version").value, allow = $("#exp-allow").checked ? 1 : 0;
    guard(async () => {
      if (b.dataset.act === "zip") { await downloadFrom(`/packages/${state.pkg.id}/export?platform=${pid}&version=${vid}&allow_errors=${allow}`, "export.zip"); toast("出力しました。"); }
      else if (b.dataset.act === "reportdl") await downloadFrom(`/packages/${state.pkg.id}/export?platform=${pid}&version=${vid}&allow_errors=1&mode=report`, "report.md");
      else {
        const r = await api(`/packages/${state.pkg.id}/export?platform=${pid}&version=${vid}&allow_errors=1&mode=preview`, { allowError: true });
        const pre = $("#exp-report"); pre.hidden = false; pre.textContent = r.report || r.message; pre.scrollIntoView({ block: "nearest" });
      }
    });
  });

  window.addEventListener("beforeunload", (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ""; } });
  document.addEventListener("keydown", onKey);
}

function onKey(e) {
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    if (state.pkg && state.tab === "files") guard(saveFile);
    return;
  }
  if ($("#dlg").open || inField || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "/") { e.preventDefault(); $("#search").focus(); }
  else if (e.key === "?") helpDialog();
  else if (e.key === "n" || e.key === "N") newDialog();
  else if (e.key === "i" || e.key === "I") importDialog();
  else if ((e.key === "j" || e.key === "k") && state.packages.length) {
    const idx = state.pkg ? state.packages.findIndex((p) => p.id === state.pkg.id) : -1;
    const next = Math.max(0, Math.min(state.packages.length - 1, idx + (e.key === "j" ? 1 : -1)));
    guard(() => selectPackage(state.packages[next].id));
  } else if (/^[1-6]$/.test(e.key) && state.pkg) showTab(["files", "check", "versions", "tests", "export", "history"][Number(e.key) - 1]);
}

init().catch((e) => toast("初期化に失敗しました: " + e.message, true));
