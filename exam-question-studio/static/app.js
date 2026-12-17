/* Original Exam Question Studio - フロントエンド (依存ライブラリなし) */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const main = () => $("#main");

const S = {
  meta: null,
  listCache: [],
  listCursor: -1,
  selected: new Set(),
  dirty: false,
  editor: null,      // 編集中の問題
  keyChord: null,
  takeState: null,
  builderResult: null,
};

/* ---------------------------------------------------------------- utilities */
function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtDate(s) {
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d)) return esc(s);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function pct(p) { return p == null ? "―" : (p * 100).toFixed(1) + "%"; }
function rich(text) {
  // ``` で囲んだ部分をコードブロックとして表示。それ以外はエスケープして改行を保持。
  const parts = String(text || "").split(/```[^\n]*\n([\s\S]*?)```/);
  return parts.map((p, i) => i % 2 === 1
    ? `<pre class="code">${esc(p.replace(/\n$/, ""))}</pre>`
    : p.trim() ? p.trim().split(/\n{2,}/).map(x => `<p>${esc(x).replace(/\n/g, "<br>")}</p>`).join("") : "").join("");
}
function statusTag(s) { return `<span class="tag st-${esc(s)}">${esc(S.meta.statuses[s] || s)}</span>`; }
function sampleTag(b) { return b ? `<span class="tag sample" title="サンプルデータ">サンプル</span>` : ""; }
function levelText(v) { return v ? `${v} ${S.meta.levels[v] || ""}` : "―"; }
function examName(code) { const e = S.meta.exams.find(x => x.code === code); return e ? e.name : code; }
function sylOf(id) { return S.meta.syllabus.find(s => s.id === id); }
function sevTag(sev) { return `<span class="sev ${sev}">${{ error: "エラー", warning: "警告", info: "参考" }[sev]}</span>`; }

function toast(msg, kind = "") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), kind === "error" ? 8000 : 3500);
}

async function api(method, path, body, opts = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer) { init.body = body; init.headers["Content-Type"] = "application/octet-stream"; }
    else { init.body = JSON.stringify(body); init.headers["Content-Type"] = "application/json"; }
  }
  let res;
  try { res = await fetch(path, init); }
  catch (e) { toast("サーバに接続できません。アプリが起動しているか確認してください。", "error"); throw e; }
  if (opts.download) {
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw apiError(j); }
    const cd = res.headers.get("Content-Disposition") || "";
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    const name = m ? decodeURIComponent(m[1]) : "download";
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    return name;
  }
  const j = await res.json().catch(() => ({ ok: false, errors: ["応答を解釈できません。"] }));
  if (!res.ok || j.ok === false) throw apiError(j);
  return j;
}
function apiError(j) { const e = new Error((j.errors || ["エラー"]).join("\n")); e.errors = j.errors || []; return e; }
function showErr(e) { (e.errors && e.errors.length ? e.errors : [e.message]).slice(0, 6).forEach(m => toast(m, "error")); }

function modal(title, html, buttons) {
  return new Promise(resolve => {
    const d = $("#modal");
    $("#modalTitle").textContent = title;
    $("#modalContent").innerHTML = html;
    const acts = $("#modalActions");
    acts.innerHTML = "";
    buttons.forEach(b => {
      const btn = document.createElement("button");
      btn.className = "btn " + (b.cls || "");
      btn.textContent = b.label;
      btn.value = b.value;
      acts.appendChild(btn);
    });
    d.onclose = () => resolve(d.returnValue || "cancel");
    d.returnValue = "cancel";
    d.showModal();
    const first = $("input,textarea,select", d) || $(".btn.primary,.btn.danger", acts);
    if (first) first.focus();
  });
}
async function confirmBox(title, msg, okLabel = "実行", danger = false) {
  const r = await modal(title, `<p>${msg}</p>`, [{ label: "キャンセル", value: "cancel" },
    { label: okLabel, value: "ok", cls: danger ? "danger" : "primary" }]);
  return r === "ok";
}
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

/* ---------------------------------------------------------------- theme */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("eqs.theme", t);
}
function cycleTheme() {
  const cur = document.documentElement.dataset.theme;
  const next = { auto: "light", light: "dark", dark: "auto" }[cur] || "auto";
  applyTheme(next);
  toast(`表示テーマ: ${{ auto: "OS設定に従う", light: "ライト", dark: "ダーク" }[next]}`);
}

/* ---------------------------------------------------------------- router */
const routes = [
  [/^#?\/?$/, viewDashboard, "dashboard"],
  [/^#\/questions$/, viewQuestions, "questions"],
  [/^#\/q\/new$/, () => viewEditor(null), "new"],
  [/^#\/q\/(\d+)$/, m => viewEditor(+m[1]), "questions"],
  [/^#\/quality$/, viewQuality, "quality"],
  [/^#\/builder$/, viewBuilder, "builder"],
  [/^#\/mocks$/, viewMocks, "mocks"],
  [/^#\/mocks\/(\d+)$/, m => viewMock(+m[1]), "mocks"],
  [/^#\/take\/(\d+)$/, m => viewTake(+m[1]), "mocks"],
  [/^#\/analytics$/, viewAnalytics, "analytics"],
  [/^#\/io$/, viewIO, "io"],
  [/^#\/backup$/, viewBackup, "backup"],
  [/^#\/trash$/, viewTrash, "trash"],
  [/^#\/settings$/, viewSettings, "settings"],
];
let lastHash = location.hash;
async function router() {
  if (S.dirty && location.hash !== lastHash) {
    const ok = await confirmBox("未保存の変更", "編集中の内容が保存されていません。破棄して移動しますか。", "破棄して移動", true);
    if (!ok) { history.replaceState(null, "", lastHash || "#/"); return; }
    S.dirty = false;
  }
  if (S.takeState && S.takeState.timer && !location.hash.startsWith("#/take/")) {
    clearInterval(S.takeState.timer);
  }
  lastHash = location.hash;
  const h = location.hash || "#/";
  for (const [re, fn, nav] of routes) {
    const m = h.match(re);
    if (m) {
      $$(".sidenav a").forEach(a => a.classList.toggle("active", a.dataset.nav === nav));
      $("#sidenav").classList.remove("open");
      try { await fn(m); } catch (e) { showErr(e); main().innerHTML = `<div class="err-box">${esc(e.message)}</div>`; }
      main().focus({ preventScroll: true });
      return;
    }
  }
  main().innerHTML = `<div class="empty">ページが見つかりません。</div>`;
}

async function loadMeta() {
  S.meta = await api("GET", "/api/meta");
}

/* ---------------------------------------------------------------- dashboard */
async function viewDashboard() {
  const d = await api("GET", "/api/dashboard");
  $("#sampleBadge").hidden = !d.sample;
  const exams = S.meta.exams.map(e => {
    const x = d.by_exam[e.code] || { total: 0, approved: 0, sample: 0 };
    return `<tr><td>${esc(e.name)}</td><td class="num">${x.total}</td><td class="num">${x.approved}</td>
      <td class="num">${x.total - x.sample}</td><td class="num">${x.sample}</td>
      <td><a href="#/questions" data-filter-exam="${e.code}">一覧</a></td></tr>`;
  }).join("");
  const st = Object.entries(S.meta.statuses).map(([k, v]) =>
    `<tr><td>${statusTag(k)}</td><td class="num">${d.by_status[k] || 0}</td></tr>`).join("");
  main().innerHTML = `
    <h1>ダッシュボード</h1>
    <div class="grid cols-4">
      <div class="stat"><div class="v">${d.total}</div><div class="k">登録問題数(ゴミ箱除く)</div></div>
      <div class="stat"><div class="v">${d.real}</div><div class="k">実データ</div></div>
      <div class="stat"><div class="v">${d.sample}</div><div class="k">サンプルデータ</div></div>
      <div class="stat"><div class="v">${d.mock_exams}</div><div class="k">模擬試験</div></div>
    </div>
    ${d.total === 0 ? `<div class="info-box">問題がまだ登録されていません。「新規作成」から作問するか、
      <a href="#/backup">バックアップ・復元</a>でサンプルデータを読み込んで操作を確認できます。</div>` : ""}
    <div class="grid cols-2" style="margin-top:12px">
      <div><h2>試験別</h2><div class="table-wrap"><table class="data"><thead><tr><th>試験</th><th class="num">問題数</th>
        <th class="num">承認済</th><th class="num">実データ</th><th class="num">サンプル</th><th></th></tr></thead><tbody>${exams}</tbody></table></div></div>
      <div><h2>レビュー状態</h2><div class="table-wrap"><table class="data"><tbody>${st}</tbody></table></div>
        <h2>品質チェック(エラー・警告)</h2>
        <p>${d.quality.error ? sevTag("error") + ` ${d.quality.error} 件 ` : ""}${d.quality.warning ? sevTag("warning") + ` ${d.quality.warning} 件` : ""}
        ${!d.quality.error && !d.quality.warning ? `<span class="ok-box">エラー・警告はありません</span>` : ` <a href="#/quality">詳細を見る</a>`}</p>
      </div>
    </div>
    <h2>最近の操作</h2>
    <div class="table-wrap"><table class="data"><thead><tr><th>日時</th><th>操作</th><th>内容</th></tr></thead><tbody>
      ${d.recent.map(r => `<tr><td class="small">${fmtDate(r.created_at)}</td><td>${esc(r.action)}</td><td class="small">${esc(r.detail)}</td></tr>`).join("") ||
        `<tr><td colspan="3" class="muted">記録はありません</td></tr>`}
    </tbody></table></div>`;
  $$("[data-filter-exam]").forEach(a => a.addEventListener("click", () => {
    saveFilters({ ...loadFilters(), exam: a.dataset.filterExam });
  }));
}

/* ---------------------------------------------------------------- questions list */
function loadFilters() {
  try { return JSON.parse(localStorage.getItem("eqs.filters") || "{}"); } catch { return {}; }
}
function saveFilters(f) { localStorage.setItem("eqs.filters", JSON.stringify(f)); }

function examOptions(sel, withAll = true) {
  return (withAll ? `<option value="">すべての試験</option>` : "") +
    S.meta.exams.map(e => `<option value="${e.code}" ${e.code === sel ? "selected" : ""}>${esc(e.name)}</option>`).join("");
}
function sylOptions(exam, sel, withAll = true) {
  const items = S.meta.syllabus.filter(s => !exam || s.exam_code === exam);
  let html = withAll ? `<option value="">すべての項目</option>` : `<option value="">(選択してください)</option>`;
  let grp = null;
  for (const s of items) {
    const g = exam ? `${s.field} / ${s.major}` : `${s.exam_code} ${s.field}`;
    if (g !== grp) { if (grp !== null) html += "</optgroup>"; html += `<optgroup label="${esc(g)}">`; grp = g; }
    html += `<option value="${s.id}" ${String(s.id) === String(sel) ? "selected" : ""}>${esc(s.code)} ${esc(s.title)}</option>`;
  }
  return html + (grp !== null ? "</optgroup>" : "");
}
function fieldOptions(exam, sel) {
  const fields = [...new Set(S.meta.syllabus.filter(s => !exam || s.exam_code === exam).map(s => s.field))];
  return `<option value="">すべての分野</option>` + fields.map(f => `<option ${f === sel ? "selected" : ""}>${esc(f)}</option>`).join("");
}

async function viewQuestions() {
  const f = { sample: "all", sort: "updated_at", order: "desc", ...loadFilters() };
  main().innerHTML = `
    <h1>問題一覧</h1>
    <div class="panel">
      <div class="field-row">
        <div style="flex:2"><label for="fq">キーワード(空白区切りで AND)</label><input type="search" id="fq" value="${esc(f.q || "")}" placeholder="問題文・選択肢・解説・ID・タグ"></div>
        <div><label for="fexam">試験</label><select id="fexam">${examOptions(f.exam)}</select></div>
        <div><label for="ffield">分野</label><select id="ffield">${fieldOptions(f.exam, f.field)}</select></div>
        <div><label for="fsyl">シラバス項目</label><select id="fsyl">${sylOptions(f.exam, f.syllabus)}</select></div>
      </div>
      <div class="field-row">
        <div><label for="fstatus">レビュー状態</label><select id="fstatus"><option value="">すべて</option>
          ${Object.entries(S.meta.statuses).map(([k, v]) => `<option value="${k}" ${f.status === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
        <div><label for="fdiff">推定難易度</label><select id="fdiff"><option value="">すべて</option>
          ${[1, 2, 3, 4, 5].map(n => `<option ${String(f.difficulty) === String(n) ? "selected" : ""}>${n}</option>`).join("")}</select></div>
        <div><label for="fsample">データ区分</label><select id="fsample">
          <option value="all" ${f.sample === "all" ? "selected" : ""}>実データ+サンプル</option>
          <option value="exclude" ${f.sample === "exclude" ? "selected" : ""}>実データのみ</option>
          <option value="only" ${f.sample === "only" ? "selected" : ""}>サンプルのみ</option></select></div>
        <div><label for="fauthor">作問者</label><input type="text" id="fauthor" value="${esc(f.author || "")}"></div>
        <div class="narrow"><button class="btn" id="fclear">条件クリア</button></div>
      </div>
    </div>
    <div class="btn-row">
      <a class="btn primary" href="#/q/new">新規作成 (N)</a>
      <span class="muted" id="countLabel"></span>
      <span style="flex:1"></span>
      <span class="muted small" id="selLabel"></span>
      <select id="bulkStatus" style="width:auto" aria-label="一括で変更する状態"><option value="">選択した問題の状態を変更…</option>
        ${Object.entries(S.meta.statuses).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
      <button class="btn" id="bulkExport">選択を出力</button>
      <button class="btn danger" id="bulkTrash">選択をゴミ箱へ</button>
    </div>
    <div class="table-wrap"><table class="data" id="qtable"><thead><tr>
      <th><input type="checkbox" id="selAll" aria-label="すべて選択"></th>
      ${[["public_id", "問題ID"], ["exam", "試験"], ["syllabus", "シラバス項目"], ["", "問題文"], ["difficulty", "推定"],
        ["measured", "実測"], ["p", "正答率"], ["n", "回答数"], ["use_count", "出題"], ["status", "状態"], ["author", "作問者"], ["updated_at", "更新"]]
        .map(([k, l]) => k ? `<th class="sortable ${["difficulty", "measured", "p", "n", "use_count"].includes(k) ? "num" : ""}" data-sort="${k}">${l}<span class="arrow">${f.sort === k ? (f.order === "desc" ? " ▼" : " ▲") : ""}</span></th>` : `<th>${l}</th>`).join("")}
    </tr></thead><tbody id="qbody"><tr><td colspan="13" class="empty">読み込み中…</td></tr></tbody></table></div>
    <p class="hint">操作: <kbd>J</kbd>/<kbd>K</kbd> 行移動、<kbd>Enter</kbd> 開く、<kbd>X</kbd> 選択、<kbd>/</kbd> 検索。見出しをクリックで並べ替え。</p>`;

  const readF = () => ({
    q: $("#fq").value, exam: $("#fexam").value, field: $("#ffield").value, syllabus: $("#fsyl").value,
    status: $("#fstatus").value, difficulty: $("#fdiff").value, sample: $("#fsample").value, author: $("#fauthor").value,
    sort: f.sort, order: f.order,
  });
  const reload = async () => {
    const nf = readF();
    Object.assign(f, nf);
    saveFilters(f);
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "" && v != null));
    const r = await api("GET", "/api/questions?" + qs);
    S.listCache = r.items;
    S.selected = new Set([...S.selected].filter(id => r.items.some(x => x.id === id)));
    S.listCursor = Math.min(S.listCursor, r.items.length - 1);
    renderRows();
  };
  const renderRows = () => {
    const items = S.listCache;
    $("#countLabel").textContent = `${items.length} 件`;
    $("#selLabel").textContent = S.selected.size ? `${S.selected.size} 件選択中` : "";
    $("#qbody").innerHTML = items.length ? items.map((x, i) => `
      <tr class="row-link ${i === S.listCursor ? "cursor" : ""}" data-id="${x.id}" data-i="${i}">
        <td><input type="checkbox" class="rowsel" data-id="${x.id}" ${S.selected.has(x.id) ? "checked" : ""} aria-label="${esc(x.public_id)} を選択"></td>
        <td class="mono small">${esc(x.public_id)} ${sampleTag(x.is_sample)}</td>
        <td>${esc(x.exam_code)}</td>
        <td class="small">${esc(x.syllabus) || `<span class="muted">未設定</span>`}</td>
        <td><div class="stem-cell">${esc(x.stem_preview)}</div></td>
        <td class="num">${x.estimated_difficulty ?? "―"}</td>
        <td class="num">${x.measured_level ?? "―"}</td>
        <td class="num">${pct(x.p)}</td>
        <td class="num">${x.n}</td>
        <td class="num">${x.use_count}</td>
        <td>${statusTag(x.review_status)}</td>
        <td class="small">${esc(x.author)}</td>
        <td class="small">${fmtDate(x.updated_at)}</td>
      </tr>`).join("") : `<tr><td colspan="13" class="empty">該当する問題はありません。</td></tr>`;
  };
  S.renderRows = renderRows;
  const dq = debounce(reload, 250);
  $("#fq").addEventListener("input", dq);
  $("#fauthor").addEventListener("input", dq);
  $("#fexam").addEventListener("change", () => {
    $("#fsyl").innerHTML = sylOptions($("#fexam").value, "");
    $("#ffield").innerHTML = fieldOptions($("#fexam").value, "");
    reload();
  });
  ["#ffield", "#fsyl", "#fstatus", "#fdiff", "#fsample"].forEach(s => $(s).addEventListener("change", reload));
  $("#fclear").addEventListener("click", () => { saveFilters({ sort: f.sort, order: f.order }); viewQuestions(); });
  $$("th.sortable").forEach(th => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    f.order = f.sort === k && f.order === "asc" ? "desc" : "asc";
    f.sort = k;
    saveFilters(f);
    viewQuestions();
  }));
  $("#qbody").addEventListener("click", e => {
    const cb = e.target.closest(".rowsel");
    if (cb) { cb.checked ? S.selected.add(+cb.dataset.id) : S.selected.delete(+cb.dataset.id); renderRows(); return; }
    const tr = e.target.closest("tr[data-id]");
    if (tr) location.hash = `#/q/${tr.dataset.id}`;
  });
  $("#selAll").addEventListener("change", e => {
    S.listCache.forEach(x => e.target.checked ? S.selected.add(x.id) : S.selected.delete(x.id));
    renderRows();
  });
  $("#bulkStatus").addEventListener("change", async e => {
    const st = e.target.value;
    e.target.value = "";
    if (!st || !S.selected.size) { if (st) toast("問題を選択してください。"); return; }
    if (!await confirmBox("状態の一括変更", `${S.selected.size} 件を「${esc(S.meta.statuses[st])}」に変更します。承認はエラーのない問題のみ反映されます。`)) return;
    try {
      const r = await api("POST", "/api/questions/bulk-status", { ids: [...S.selected], status: st });
      toast(`${r.done.length} 件を変更しました。`, "ok");
      r.failed.forEach(x => toast(`ID ${x.id}: ${x.errors.join(" ")}`, "error"));
      reload();
    } catch (err) { showErr(err); }
  });
  $("#bulkExport").addEventListener("click", () => {
    if (!S.selected.size) return toast("問題を選択してください。");
    exportDialog({ scope: "ids", ids: [...S.selected], title: "選択した問題" });
  });
  $("#bulkTrash").addEventListener("click", async () => {
    if (!S.selected.size) return toast("問題を選択してください。");
    if (!await confirmBox("ゴミ箱へ移動", `${S.selected.size} 件をゴミ箱へ移動します。ゴミ箱から復元できます。`, "移動", true)) return;
    for (const id of S.selected) await api("POST", `/api/questions/${id}/delete`).catch(showErr);
    S.selected.clear();
    toast("ゴミ箱へ移動しました。", "ok");
    reload();
  });
  await reload();
}

function listKey(e) {
  if (!S.listCache.length || !$("#qbody")) return false;
  const k = e.key.toLowerCase();
  if (k === "j" || k === "arrowdown" && e.altKey) { S.listCursor = Math.min(S.listCache.length - 1, S.listCursor + 1); }
  else if (k === "k" || k === "arrowup" && e.altKey) { S.listCursor = Math.max(0, S.listCursor - 1); }
  else if (k === "enter" && S.listCursor >= 0) { location.hash = `#/q/${S.listCache[S.listCursor].id}`; return true; }
  else if (k === "x" && S.listCursor >= 0) {
    const id = S.listCache[S.listCursor].id;
    S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id);
  } else return false;
  S.renderRows();
  const row = $(`#qbody tr[data-i="${S.listCursor}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
  return true;
}

/* ---------------------------------------------------------------- editor */
function blankQuestion() {
  const f = loadFilters();
  const exam = f.exam || "IP";
  const labels = S.meta.exams.find(e => e.code === exam).labels;
  return {
    id: null, public_id: "", exam_code: exam, syllabus_item_id: null, syllabus_detail: "", learning_objective: "",
    stem: "", explanation: "", estimated_difficulty: null, prerequisites: "", author: localStorage.getItem("eqs.author") || "",
    review_status: "draft", review_comment: "", reviewer: "", originality_basis: "", originality_declared: false, tags: "",
    is_sample: false, revision: 0,
    choices: labels.slice(0, 4).map(l => ({ label: l, text: "", is_correct: false, rationale: "" })),
  };
}

async function viewEditor(id) {
  let detail = null;
  let q;
  if (id) {
    detail = await api("GET", `/api/questions/${id}`);
    q = detail.question;
  } else {
    q = blankQuestion();
  }
  S.editor = JSON.parse(JSON.stringify(q));
  S.dirty = false;
  const del = q.deleted_at;
  main().innerHTML = `<div id="editorRoot">
    <h1>${id ? `問題の編集 <span class="mono">${esc(q.public_id)}</span> ${sampleTag(q.is_sample)} ${statusTag(q.review_status)}` : "問題の新規作成"}
      <span class="dirty-mark" id="dirtyMark" hidden>未保存</span></h1>
    ${del ? `<div class="warn-box">この問題はゴミ箱にあります。編集するには復元してください。 <button class="btn" id="restoreBtn">復元</button></div>` : ""}
    <div class="split">
      <div>
        <div class="panel">
          <h2 style="margin-top:0">出題範囲・目標</h2>
          <div class="field-row">
            <div><label class="req" for="e_exam">試験</label><select id="e_exam" ${id ? "disabled" : ""}>${examOptions(q.exam_code, false)}</select></div>
            <div style="flex:2"><label class="req" for="e_syl">出題分野・シラバス項目</label><select id="e_syl">${sylOptions(q.exam_code, q.syllabus_item_id, false)}</select></div>
          </div>
          <label for="e_detail">小分類・扱う用語など</label><input type="text" id="e_detail" value="${esc(q.syllabus_detail)}" maxlength="500">
          <label class="req" for="e_obj">学習目標(この問題で確認できること)</label><input type="text" id="e_obj" value="${esc(q.learning_objective)}" maxlength="2000" placeholder="例: 〇〇の仕組みを説明できる。">
          <label for="e_pre">確認すべき前提知識</label><input type="text" id="e_pre" value="${esc(q.prerequisites)}" maxlength="4000">
        </div>
        <div class="panel">
          <h2 style="margin-top:0">問題文・選択肢</h2>
          <label class="req" for="e_stem">問題文 <span class="muted">(コードは \`\`\` で囲む)</span></label>
          <textarea id="e_stem" rows="6" maxlength="20000">${esc(q.stem)}</textarea>
          <label>選択肢(正答に印。単一正答形式)</label>
          <table class="choice-table"><tbody id="choiceBody"></tbody></table>
          <div class="btn-row"><button class="btn" id="addChoice">選択肢を追加</button><button class="btn" id="relabel">ラベルを振り直す</button></div>
          <label class="req" for="e_expl">解説(正答の根拠)</label>
          <textarea id="e_expl" rows="5" maxlength="20000">${esc(q.explanation)}</textarea>
        </div>
        <div class="panel">
          <h2 style="margin-top:0">評価・管理</h2>
          <div class="field-row">
            <div class="narrow"><label for="e_diff">推定難易度(作問時)</label><select id="e_diff"><option value="">未設定</option>
              ${[1, 2, 3, 4, 5].map(n => `<option value="${n}" ${q.estimated_difficulty === n ? "selected" : ""}>${n} ${S.meta.levels[n]}</option>`).join("")}</select></div>
            <div><label for="e_author">作問者</label><input type="text" id="e_author" value="${esc(q.author)}" maxlength="100"></div>
            <div><label for="e_tags">タグ(カンマ区切り)</label><input type="text" id="e_tags" value="${esc(q.tags)}" maxlength="500"></div>
          </div>
          <label class="req" for="e_basis">作問根拠(参照した公開出題範囲・公式資料など)</label>
          <textarea id="e_basis" rows="2" maxlength="4000">${esc(q.originality_basis)}</textarea>
          <label class="inline" style="margin-top:8px"><input type="checkbox" id="e_decl" ${q.originality_declared ? "checked" : ""}>
            既存問題集・過去問の文章を複製せず、公開された出題範囲に基づいて作成したオリジナル問題です。</label>
          ${!id ? `<div style="margin-top:8px"><label class="inline"><input type="checkbox" id="e_sample"> サンプルデータとして作成する(ID が SMP- で始まり、実データと区別されます)</label></div>` : ""}
        </div>
        <div class="btn-row">
          <button class="btn primary" id="saveBtn" ${del ? "disabled" : ""}>保存 (Ctrl+S)</button>
          ${id ? `<button class="btn" id="dupBtn">複製して新規作成</button>
                  <button class="btn" id="expBtn">この問題を出力</button>
                  <button class="btn danger" id="trashBtn" ${del ? "disabled" : ""}>ゴミ箱へ</button>` : ""}
          <a class="btn ghost" href="#/questions">一覧へ戻る</a>
        </div>
      </div>
      <div class="sticky-side">
        ${id ? `<div class="panel"><h2 style="margin-top:0">レビュー</h2>
          <div class="field-row"><div><label for="r_reviewer">レビュアー</label><input type="text" id="r_reviewer" value="${esc(q.reviewer || localStorage.getItem("eqs.reviewer") || "")}"></div></div>
          <label for="r_comment">コメント</label><textarea id="r_comment" rows="2">${esc(q.review_comment || "")}</textarea>
          <div class="btn-row">
            ${[["in_review", "レビュー依頼"], ["needs_revision", "要修正"], ["approved", "承認"], ["draft", "作成中に戻す"], ["retired", "廃止"]]
              .map(([s, l]) => `<button class="btn ${s === "approved" ? "primary" : ""}" data-status="${s}" ${q.review_status === s || del ? "disabled" : ""}>${l}</button>`).join("")}
          </div><p class="hint">承認にはエラー判定の品質チェックが0件である必要があります。承認済の問題の内容を変更すると自動で「レビュー中」に戻ります。</p></div>` : ""}
        <div class="panel">
          <div class="tabs" role="tablist">
            <button role="tab" data-tab="check" aria-selected="true">品質チェック</button>
            <button role="tab" data-tab="preview" aria-selected="false">プレビュー</button>
            ${id ? `<button role="tab" data-tab="stats" aria-selected="false">正答率・出題履歴</button>
                    <button role="tab" data-tab="history" aria-selected="false">改訂・レビュー履歴</button>` : ""}
          </div>
          <div id="tabBody"></div>
        </div>
      </div>
    </div></div>`;

  const labelsFor = exam => S.meta.exams.find(e => e.code === exam).labels;
  const renderChoices = () => {
    const ch = S.editor.choices;
    $("#choiceBody").innerHTML = ch.map((c, i) => `
      <tr class="${c.is_correct ? "correct" : ""}" data-i="${i}">
        <td class="lbl"><input type="text" class="c-label" value="${esc(c.label)}" maxlength="4" aria-label="選択肢${i + 1}のラベル"></td>
        <td><textarea class="c-text" rows="1" placeholder="選択肢の本文" aria-label="選択肢${i + 1}の本文">${esc(c.text)}</textarea>
            <textarea class="c-rat" rows="1" placeholder="${c.is_correct ? "正答である理由" : "誤りである理由(誤答選択肢の解説)"}" aria-label="選択肢${i + 1}の解説">${esc(c.rationale)}</textarea></td>
        <td class="ok"><label class="inline" style="margin:0"><input type="checkbox" class="c-ok" ${c.is_correct ? "checked" : ""}>正答</label></td>
        <td class="ops"><button class="icon-btn c-up" title="上へ" aria-label="上へ">↑</button><button class="icon-btn c-down" title="下へ" aria-label="下へ">↓</button>
          <button class="icon-btn c-del" title="削除" aria-label="削除">×</button></td>
      </tr>`).join("");
  };
  renderChoices();

  const collect = () => {
    const e = S.editor;
    e.exam_code = $("#e_exam").value;
    e.syllabus_item_id = $("#e_syl").value ? +$("#e_syl").value : null;
    e.syllabus_detail = $("#e_detail").value;
    e.learning_objective = $("#e_obj").value;
    e.prerequisites = $("#e_pre").value;
    e.stem = $("#e_stem").value;
    e.explanation = $("#e_expl").value;
    e.estimated_difficulty = $("#e_diff").value ? +$("#e_diff").value : null;
    e.author = $("#e_author").value;
    e.tags = $("#e_tags").value;
    e.originality_basis = $("#e_basis").value;
    e.originality_declared = $("#e_decl").checked;
    $$("#choiceBody tr").forEach((tr, i) => {
      const c = e.choices[i];
      c.label = $(".c-label", tr).value.trim();
      c.text = $(".c-text", tr).value;
      c.rationale = $(".c-rat", tr).value;
      c.is_correct = $(".c-ok", tr).checked;
    });
    return e;
  };
  const markDirty = () => { S.dirty = true; $("#dirtyMark").hidden = false; liveCheck(); };

  let tab = "check";
  let lastIssues = detail ? detail.issues : [];
  const renderTab = () => {
    $$(".tabs button").forEach(b => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    const body = $("#tabBody");
    if (tab === "check") {
      const order = { error: 0, warning: 1, info: 2 };
      const iss = [...lastIssues].sort((a, b) => order[a.severity] - order[b.severity]);
      body.innerHTML = iss.length ? `<ul class="issue-list">${iss.map(i => `<li>${sevTag(i.severity)}<div><div class="t">${esc(i.code)} ${esc(i.title)}</div>
        <div class="m">${esc(i.message)}</div></div></li>`).join("")}</ul>` : `<div class="ok-box">指摘事項はありません。</div>`;
      body.insertAdjacentHTML("afterbegin", `<p class="hint">入力に合わせて自動で再チェックします(未保存の内容を含む)。</p>`);
    } else if (tab === "preview") {
      const e = collect();
      body.innerHTML = `<div class="qview">${rich(e.stem)}<ul class="qchoices">${e.choices.map(c =>
        `<li><button type="button" aria-pressed="false"><span class="l">${esc(c.label)}</span><span>${esc(c.text)}</span></button></li>`).join("")}</ul></div>
        <h3>正答: ${esc(e.choices.filter(c => c.is_correct).map(c => c.label).join("、") || "未設定")}</h3>
        <div class="qview small">${rich(e.explanation)}</div>
        <table class="data"><thead><tr><th>選択肢</th><th>区分</th><th>解説</th></tr></thead><tbody>
        ${e.choices.map(c => `<tr><td>${esc(c.label)}</td><td>${c.is_correct ? "正答" : "誤答"}</td><td>${esc(c.rationale)}</td></tr>`).join("")}</tbody></table>`;
    } else if (tab === "stats" && detail) {
      const st = detail.stats;
      const n = st.n;
      body.innerHTML = `
        <dl class="kv">
          <dt>推定難易度</dt><dd>${levelText(q.estimated_difficulty)} <span class="muted small">(作問時の見込み)</span></dd>
          <dt>実測難易度</dt><dd>${st.measured_level ? levelText(st.measured_level) : `算出不可 <span class="muted small">(回答 ${n} 件 / 必要 ${S.meta.settings.min_sample_size} 件)</span>`}</dd>
          <dt>正答率</dt><dd>${pct(st.p)} <span class="muted small">(${st.correct}/${n}、アプリ内 ${st.n_app}・外部 ${st.n_import})</span></dd>
          <dt>識別力</dt><dd>${st.discrimination ?? "―"} <span class="muted small">(点双列相関。アプリ内受験が最小標本数以上で算出)</span></dd>
        </dl>
        <h3>選択肢別の選択率</h3>
        ${n ? `<table class="data"><tbody>${q.choices.map(c => {
          const cnt = st.choice_counts[c.label] || 0;
          return `<tr><td style="width:3em">${esc(c.label)}${c.is_correct ? " ✓" : ""}</td><td><div class="bar"><span style="width:${(cnt / n * 100).toFixed(1)}%"></span></div></td>
            <td class="num" style="width:7em">${cnt} (${(cnt / n * 100).toFixed(0)}%)</td></tr>`;
        }).join("")}</tbody></table>` : `<p class="muted">回答データがありません。</p>`}
        ${detail.distractor_flags.map(f => `<div class="warn-box small">${esc(f)}</div>`).join("")}
        <h3>出題履歴</h3>
        ${detail.usage.length ? `<table class="data"><thead><tr><th>区分</th><th>名称</th><th>日時</th><th class="num">回答</th></tr></thead><tbody>
          ${detail.usage.map(u => `<tr><td>${esc(u.kind)}</td><td>${u.kind === "模擬試験" ? `<a href="#/mocks/${u.id}">${esc(u.title)}</a>` : esc(u.title)}</td>
          <td class="small">${fmtDate(u.created_at)}</td><td class="num">${u.kind === "模擬試験" ? u.attempts + " 回" : `${u.n_correct}/${u.n_total}`}</td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">出題履歴はありません。</p>`}`;
    } else if (tab === "history" && detail) {
      body.innerHTML = `<h3>改訂履歴(現在: 改訂 ${q.revision})</h3>
        ${detail.revisions.length ? `<table class="data"><thead><tr><th>改訂</th><th>日時</th><th>メモ</th><th></th></tr></thead><tbody>
        ${detail.revisions.map(r => `<tr><td class="num">${r.revision}</td><td class="small">${fmtDate(r.changed_at)}</td><td class="small">${esc(r.change_note)}</td>
          <td><button class="btn" data-revert="${r.id}" ${del ? "disabled" : ""}>この版に戻す</button></td></tr>`).join("")}</tbody></table>`
          : `<p class="muted">改訂履歴はありません。</p>`}
        <h3>レビュー記録</h3>
        ${detail.review_logs.length ? `<table class="data"><thead><tr><th>日時</th><th>変更</th><th>レビュアー</th><th>コメント</th></tr></thead><tbody>
        ${detail.review_logs.map(r => `<tr><td class="small">${fmtDate(r.created_at)}</td><td>${statusTag(r.from_status)} → ${statusTag(r.to_status)}</td>
          <td>${esc(r.reviewer)}</td><td class="small">${esc(r.comment)}</td></tr>`).join("")}</tbody></table>` : `<p class="muted">記録はありません。</p>`}`;
      $$("[data-revert]").forEach(b => b.addEventListener("click", async () => {
        if (!await confirmBox("改訂を戻す", "選択した版の内容で上書きします。現在の内容は改訂履歴に保存されます。")) return;
        try { await api("POST", `/api/questions/${id}/revert`, { revision_id: +b.dataset.revert }); S.dirty = false; toast("戻しました。", "ok"); viewEditor(id); }
        catch (e) { showErr(e); }
      }));
    }
  };
  const token = {};
  S.editorToken = token; // 画面遷移後に古い遅延チェックが結果を書き込まないようにする
  const liveCheck = debounce(async () => {
    if (S.editorToken !== token) return;
    try {
      const r = await api("POST", "/api/check/preview", { ...collect(), id: id, public_id: q.public_id || "(編集中)" });
      if (S.editorToken !== token) return;
      lastIssues = r.issues;
      if (tab === "check") renderTab();
    } catch (e) { /* 入力途中は無視 */ }
  }, 600);
  renderTab();
  if (!id) liveCheck();

  $$(".tabs button").forEach(b => b.addEventListener("click", () => { tab = b.dataset.tab; renderTab(); }));
  $("#e_exam").addEventListener("change", () => {
    const ex = $("#e_exam").value;
    $("#e_syl").innerHTML = sylOptions(ex, "", false);
    collect();
    const labels = labelsFor(ex);
    S.editor.choices.forEach((c, i) => { c.label = labels[i] || c.label; });
    renderChoices();
    markDirty();
  });
  $("#editorRoot").addEventListener("input", e => { if (e.target.closest(".panel") && !e.target.closest("#tabBody") && !e.target.id.startsWith("r_")) markDirty(); });
  $("#editorRoot").addEventListener("change", e => { if (e.target.closest(".panel") && !e.target.closest("#tabBody") && !e.target.id.startsWith("r_")) markDirty(); });
  $("#choiceBody").addEventListener("change", e => {
    if (e.target.classList.contains("c-ok") && e.target.checked) {
      // 単一正答形式: 他の正答を外す
      $$("#choiceBody .c-ok").forEach(cb => { if (cb !== e.target) cb.checked = false; });
    }
    if (e.target.classList.contains("c-ok")) { collect(); renderChoices(); markDirty(); }
  });
  $("#choiceBody").addEventListener("click", e => {
    const tr = e.target.closest("tr");
    if (!tr) return;
    const i = +tr.dataset.i;
    const ch = collect().choices;
    if (e.target.classList.contains("c-del")) {
      if (ch.length <= 2) return toast("選択肢は2つ以上必要です。");
      ch.splice(i, 1);
    } else if (e.target.classList.contains("c-up") && i > 0) { [ch[i - 1], ch[i]] = [ch[i], ch[i - 1]]; }
    else if (e.target.classList.contains("c-down") && i < ch.length - 1) { [ch[i + 1], ch[i]] = [ch[i], ch[i + 1]]; }
    else return;
    e.preventDefault();
    renderChoices();
    markDirty();
  });
  $("#addChoice").addEventListener("click", e => {
    e.preventDefault();
    const ch = collect().choices;
    if (ch.length >= 10) return toast("選択肢は10個までです。");
    const labels = labelsFor($("#e_exam").value);
    ch.push({ label: labels[ch.length] || "", text: "", is_correct: false, rationale: "" });
    renderChoices();
    markDirty();
  });
  $("#relabel").addEventListener("click", e => {
    e.preventDefault();
    const labels = labelsFor($("#e_exam").value);
    collect().choices.forEach((c, i) => { c.label = labels[i] || c.label; });
    renderChoices();
    markDirty();
  });

  const save = async () => {
    const data = collect();
    if (data.author) localStorage.setItem("eqs.author", data.author);
    try {
      if (id) {
        await api("PUT", `/api/questions/${id}`, data);
        S.dirty = false;
        toast("保存しました。", "ok");
        viewEditor(id);
      } else {
        const r = await api("POST", "/api/questions", { ...data, is_sample: $("#e_sample")?.checked });
        S.dirty = false;
        toast(`${r.question.public_id} を作成しました。`, "ok");
        location.hash = `#/q/${r.question.id}`;
      }
    } catch (e) { showErr(e); }
  };
  S.editorSave = save;
  $("#saveBtn").addEventListener("click", e => { e.preventDefault(); save(); });
  $("#restoreBtn")?.addEventListener("click", async () => {
    try { await api("POST", `/api/questions/${id}/restore`); toast("復元しました。", "ok"); viewEditor(id); } catch (e) { showErr(e); }
  });
  $("#dupBtn")?.addEventListener("click", async () => {
    if (S.dirty && !await confirmBox("未保存の変更", "未保存の変更は複製に含まれません。続けますか。")) return;
    try { const r = await api("POST", `/api/questions/${id}/duplicate`); S.dirty = false; toast(`${r.question.public_id} を作成しました。`, "ok"); location.hash = `#/q/${r.question.id}`; }
    catch (e) { showErr(e); }
  });
  $("#expBtn")?.addEventListener("click", () => exportDialog({ scope: "ids", ids: [id], title: q.public_id }));
  $("#trashBtn")?.addEventListener("click", async () => {
    if (!await confirmBox("ゴミ箱へ移動", `${esc(q.public_id)} をゴミ箱へ移動します。ゴミ箱から復元できます。`, "移動", true)) return;
    try { await api("POST", `/api/questions/${id}/delete`); S.dirty = false; toast("ゴミ箱へ移動しました。", "ok"); location.hash = "#/questions"; }
    catch (e) { showErr(e); }
  });
  $$("[data-status]").forEach(b => b.addEventListener("click", async () => {
    if (S.dirty) return toast("先に変更を保存してください。", "error");
    const reviewer = $("#r_reviewer").value;
    if (reviewer) localStorage.setItem("eqs.reviewer", reviewer);
    try {
      await api("POST", `/api/questions/${id}/status`, { status: b.dataset.status, reviewer, comment: $("#r_comment").value });
      toast(`状態を「${S.meta.statuses[b.dataset.status]}」にしました。`, "ok");
      viewEditor(id);
    } catch (e) { showErr(e); }
  }));
}

/* ---------------------------------------------------------------- quality */
async function viewQuality() {
  main().innerHTML = `<h1>品質チェック</h1><p class="lead">解答の一意性、選択肢の重複、表記揺れ、解説の矛盾、同一・類似問題、オリジナリティ宣言を一括で検査します。</p><div class="empty">検査中…</div>`;
  const r = await api("GET", "/api/quality");
  const fState = { sev: "", code: "", exam: "" };
  const codes = [...new Set(r.issues.map(i => i.code))].sort();
  const render = () => {
    const items = r.issues.filter(i => (!fState.sev || i.severity === fState.sev) && (!fState.code || i.code === fState.code)
      && (!fState.exam || (i.public_id || "").includes(`-${fState.exam}-`)));
    $("#qrows").innerHTML = items.length ? items.map(i => `<tr class="row-link" data-id="${i.question_id}">
      <td>${sevTag(i.severity)}</td><td class="mono small">${esc(i.public_id)}</td><td>${esc(i.code)} ${esc(i.title)}</td>
      <td class="small">${esc(i.message)}</td></tr>`).join("") : `<tr><td colspan="4" class="empty">該当する指摘はありません。</td></tr>`;
    $("#qcount").textContent = `${items.length} 件表示`;
  };
  main().innerHTML = `<h1>品質チェック</h1>
    <p class="lead">解答の一意性、選択肢の重複、表記揺れ、解説の矛盾、同一・類似問題、オリジナリティ宣言を一括で検査します(ルールベース・外部送信なし)。</p>
    <div class="grid cols-4">
      <div class="stat"><div class="v">${r.checked}</div><div class="k">検査した問題</div></div>
      <div class="stat"><div class="v" style="color:var(--err)">${r.summary.error}</div><div class="k">エラー(承認不可)</div></div>
      <div class="stat"><div class="v" style="color:var(--warn)">${r.summary.warning}</div><div class="k">警告(要確認)</div></div>
      <div class="stat"><div class="v" style="color:var(--info)">${r.summary.info}</div><div class="k">参考</div></div>
    </div>
    <div class="field-row" style="margin:12px 0">
      <div class="narrow"><label for="qsev">重大度</label><select id="qsev"><option value="">すべて</option><option value="error">エラー</option><option value="warning">警告</option><option value="info">参考</option></select></div>
      <div><label for="qcode">チェック項目</label><select id="qcode"><option value="">すべて</option>${codes.map(c => `<option value="${c}">${c} ${esc(S.meta.checks[c].title)}</option>`).join("")}</select></div>
      <div class="narrow"><label for="qexam">試験</label><select id="qexam">${examOptions("")}</select></div>
      <div class="narrow"><button class="btn" id="qrerun">再検査</button></div>
      <div class="narrow muted" id="qcount"></div>
    </div>
    <div class="table-wrap"><table class="data"><thead><tr><th>重大度</th><th>問題ID</th><th>項目</th><th>内容</th></tr></thead><tbody id="qrows"></tbody></table></div>
    <h2>チェック項目一覧</h2>
    <div class="table-wrap"><table class="data"><thead><tr><th>コード</th><th>重大度</th><th>内容</th></tr></thead><tbody>
      ${Object.entries(S.meta.checks).map(([k, v]) => `<tr><td>${k}</td><td>${sevTag(v.severity)}</td><td>${esc(v.title)}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="hint">表記揺れの推奨表記・類似度のしきい値は「設定・出題範囲」で変更できます。</p>`;
  $("#qsev").addEventListener("change", e => { fState.sev = e.target.value; render(); });
  $("#qcode").addEventListener("change", e => { fState.code = e.target.value; render(); });
  $("#qexam").addEventListener("change", e => { fState.exam = e.target.value; render(); });
  $("#qrerun").addEventListener("click", viewQuality);
  $("#qrows").addEventListener("click", e => { const tr = e.target.closest("tr[data-id]"); if (tr && tr.dataset.id !== "null") location.hash = `#/q/${tr.dataset.id}`; });
  render();
}

/* ---------------------------------------------------------------- builder */
async function viewBuilder() {
  const saved = JSON.parse(localStorage.getItem("eqs.builder") || "{}");
  const c = { exam_code: "IP", allocation_mode: "auto", total: 20, difficulty_min: 1, difficulty_max: 5, difficulty_basis: "estimated",
    statuses: ["approved"], sample_mode: "exclude", exclude_used_days: 0, prefer_less_used: true, shuffle: false, title: "", ...saved };
  const mocks = (await api("GET", "/api/mock-exams")).items;
  main().innerHTML = `
    <h1>模擬試験の編成</h1>
    <p class="lead">出題分野・問題数・難易度・制限時間などの条件から、登録済みの問題を自動で選びます。同じ条件・同じシードなら同じ結果になります。</p>
    <div class="split">
      <div>
        <div class="panel">
          <div class="field-row">
            <div><label for="b_exam">試験</label><select id="b_exam">${examOptions(c.exam_code, false)}</select></div>
            <div><label for="b_preset">試験形式の既定値</label><select id="b_preset"></select></div>
          </div>
          <label for="b_title">模擬試験名</label><input type="text" id="b_title" value="${esc(c.title)}" placeholder="例: 第1回 模擬試験(テクノロジ系)">
          <div class="field-row">
            <div class="narrow"><label for="b_total">問題数</label><input type="number" id="b_total" min="1" max="300" value="${c.total}"></div>
            <div class="narrow"><label for="b_time">制限時間(分)</label><input type="number" id="b_time" min="1" max="600" value="${c.time_limit_min || ""}" placeholder="自動"></div>
            <div><label for="b_mode">分野の配分</label><select id="b_mode">
              <option value="auto" ${c.allocation_mode === "auto" ? "selected" : ""}>自動(項目ごとに均等)</option>
              <option value="field" ${c.allocation_mode === "field" ? "selected" : ""}>分野ごとに問題数を指定</option>
              <option value="syllabus" ${c.allocation_mode === "syllabus" ? "selected" : ""}>シラバス項目ごとに指定</option></select></div>
          </div>
          <div id="allocBox"></div>
        </div>
        <div class="panel">
          <h2 style="margin-top:0">難易度</h2>
          <div class="field-row">
            <div class="narrow"><label for="b_dmin">下限</label><select id="b_dmin">${[1, 2, 3, 4, 5].map(n => `<option ${c.difficulty_min == n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
            <div class="narrow"><label for="b_dmax">上限</label><select id="b_dmax">${[1, 2, 3, 4, 5].map(n => `<option ${c.difficulty_max == n ? "selected" : ""}>${n}</option>`).join("")}</select></div>
            <div><label for="b_basis">難易度の基準</label><select id="b_basis">
              <option value="estimated" ${c.difficulty_basis === "estimated" ? "selected" : ""}>推定難易度(作問時)</option>
              <option value="measured_first" ${c.difficulty_basis === "measured_first" ? "selected" : ""}>実測を優先(不足時は推定)</option></select></div>
          </div>
          <label>難易度構成の目標比率(任意。空欄はすべて 0 扱い)</label>
          <div class="field-row">${[1, 2, 3, 4, 5].map(n => `<div class="narrow"><label for="b_mix${n}">${n} ${S.meta.levels[n]}</label>
            <input type="number" id="b_mix${n}" min="0" max="100" value="${(c.difficulty_mix || {})[n] ?? ""}"></div>`).join("")}</div>
        </div>
        <div class="panel">
          <h2 style="margin-top:0">対象とする問題</h2>
          <label>レビュー状態</label>
          <div>${Object.entries(S.meta.statuses).filter(([k]) => k !== "retired").map(([k, v]) =>
            `<label class="inline"><input type="checkbox" class="b_st" value="${k}" ${c.statuses.includes(k) ? "checked" : ""}>${v}</label>`).join("")}</div>
          <div class="field-row">
            <div><label for="b_sample">データ区分</label><select id="b_sample">
              <option value="exclude" ${c.sample_mode === "exclude" ? "selected" : ""}>実データのみ</option>
              <option value="only" ${c.sample_mode === "only" ? "selected" : ""}>サンプルのみ</option>
              <option value="include" ${c.sample_mode === "include" ? "selected" : ""}>両方</option></select></div>
            <div class="narrow"><label for="b_days">直近N日の出題を除外</label><input type="number" id="b_days" min="0" value="${c.exclude_used_days || 0}"></div>
            <div class="narrow"><label for="b_seed">乱数シード</label><input type="number" id="b_seed" value="${c.seed ?? ""}" placeholder="自動"></div>
          </div>
          <label for="b_exmock">次の模擬試験の問題を除外</label>
          <select id="b_exmock" multiple size="3">${mocks.map(m => `<option value="${m.id}" ${(c.exclude_mock_ids || []).map(String).includes(String(m.id)) ? "selected" : ""}>${esc(m.title)}(${m.n_questions}問)</option>`).join("")}</select>
          <div style="margin-top:8px"><label class="inline"><input type="checkbox" id="b_less" ${c.prefer_less_used ? "checked" : ""}>出題回数の少ない問題を優先</label>
          <label class="inline"><input type="checkbox" id="b_shuffle" ${c.shuffle ? "checked" : ""}>出題順を混ぜる(既定は分野順)</label></div>
        </div>
        <div class="btn-row"><button class="btn primary" id="b_run">編成する</button><button class="btn" id="b_reroll">別の組合せで再編成</button></div>
      </div>
      <div class="sticky-side"><div class="panel" id="b_result"><p class="muted">条件を指定して「編成する」を押してください。</p></div></div>
    </div>`;

  const presetFill = () => {
    const ex = S.meta.exams.find(e => e.code === $("#b_exam").value);
    $("#b_preset").innerHTML = `<option value="">(選択すると問題数・時間を設定)</option>` + ex.sections.map(s =>
      `<option value="${s.id}">${esc(s.name)}: ${s.question_count}問 / ${s.time_limit_min}分</option>`).join("");
  };
  const renderAlloc = () => {
    const mode = $("#b_mode").value;
    const ex = $("#b_exam").value;
    const alloc = c.allocation || {};
    const items = S.meta.syllabus.filter(s => s.exam_code === ex);
    if (mode === "auto") { $("#allocBox").innerHTML = `<p class="hint">条件を満たす問題があるシラバス項目へ均等に配分し、不足分は他の項目へ回します。</p>`; $("#b_total").disabled = false; return; }
    $("#b_total").disabled = true;
    const keys = mode === "field" ? [...new Set(items.map(s => s.field))].map(f => [f, f]) : items.map(s => [String(s.id), `${s.code} ${s.title}`]);
    $("#allocBox").innerHTML = `<div class="table-wrap" style="max-height:320px;overflow:auto"><table class="data"><thead><tr><th>${mode === "field" ? "分野" : "シラバス項目"}</th><th class="num">問題数</th></tr></thead><tbody>
      ${keys.map(([k, l]) => `<tr><td>${esc(l)}</td><td class="num"><input type="number" class="b_alloc" data-k="${esc(k)}" min="0" value="${alloc[k] ?? ""}"></td></tr>`).join("")}
      </tbody></table></div><p class="hint">合計 <span id="allocSum">0</span> 問</p>`;
    const sum = () => { $("#allocSum").textContent = $$(".b_alloc").reduce((a, i) => a + (+i.value || 0), 0); };
    $$(".b_alloc").forEach(i => i.addEventListener("input", sum));
    sum();
  };
  presetFill();
  renderAlloc();
  $("#b_exam").addEventListener("change", () => { c.allocation = {}; presetFill(); renderAlloc(); });
  $("#b_mode").addEventListener("change", () => { c.allocation = {}; renderAlloc(); });
  $("#b_preset").addEventListener("change", e => {
    const ex = S.meta.exams.find(x => x.code === $("#b_exam").value);
    const s = ex.sections.find(x => String(x.id) === e.target.value);
    if (s) { $("#b_total").value = s.question_count; $("#b_time").value = s.time_limit_min; $("#b_mode").value = "auto"; renderAlloc(); }
  });

  const readCond = () => {
    const mix = {};
    [1, 2, 3, 4, 5].forEach(n => { const v = $(`#b_mix${n}`).value; if (v !== "" && +v > 0) mix[n] = +v; });
    const alloc = {};
    $$(".b_alloc").forEach(i => { if (+i.value > 0) alloc[i.dataset.k] = +i.value; });
    const cond = {
      exam_code: $("#b_exam").value, title: $("#b_title").value, total: +$("#b_total").value,
      time_limit_min: $("#b_time").value ? +$("#b_time").value : null, allocation_mode: $("#b_mode").value, allocation: alloc,
      difficulty_min: +$("#b_dmin").value, difficulty_max: +$("#b_dmax").value, difficulty_basis: $("#b_basis").value,
      difficulty_mix: mix, statuses: $$(".b_st:checked").map(x => x.value), sample_mode: $("#b_sample").value,
      exclude_used_days: +$("#b_days").value || 0, exclude_mock_ids: [...$("#b_exmock").selectedOptions].map(o => +o.value),
      prefer_less_used: $("#b_less").checked, shuffle: $("#b_shuffle").checked,
      seed: $("#b_seed").value === "" ? null : +$("#b_seed").value,
    };
    localStorage.setItem("eqs.builder", JSON.stringify({ ...cond, seed: null }));
    return cond;
  };
  const run = async reroll => {
    const cond = readCond();
    if (reroll) { cond.seed = null; $("#b_seed").value = ""; }
    if (!cond.statuses.length) return toast("レビュー状態を1つ以上選択してください。", "error");
    try {
      const r = await api("POST", "/api/builder/preview", cond);
      S.builderResult = r;
      renderResult(r);
    } catch (e) { showErr(e); }
  };
  const renderResult = r => {
    const rep = r.report;
    const ex = Object.entries(rep.excluded).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join("、");
    $("#b_result").innerHTML = `
      <h2 style="margin-top:0">編成結果</h2>
      <dl class="kv"><dt>問題数</dt><dd><b>${rep.selected_total}</b> / 要求 ${rep.requested_total}</dd>
        <dt>制限時間</dt><dd>${rep.time_limit_min} 分(1問あたり ${rep.minutes_per_question ?? "―"} 分)</dd>
        <dt>平均難易度</dt><dd>${rep.mean_difficulty ?? "―"}(${rep.difficulty_basis === "estimated" ? "推定" : "実測優先"})</dd>
        <dt>候補数</dt><dd>${rep.pool_size} 問${ex ? `<span class="muted small">(除外: ${esc(ex)})</span>` : ""}</dd>
        <dt>シード</dt><dd class="mono">${rep.seed}</dd></dl>
      ${rep.warnings.map(w => `<div class="warn-box small">${esc(w)}</div>`).join("")}
      <h3>難易度構成</h3>
      <table class="data"><tbody>${[1, 2, 3, 4, 5].map(n => `<tr><td style="width:6em">${n} ${S.meta.levels[n]}</td>
        <td><div class="bar"><span style="width:${rep.selected_total ? rep.difficulty_distribution[n] / rep.selected_total * 100 : 0}%"></span></div></td>
        <td class="num" style="width:4em">${rep.difficulty_distribution[n]}</td></tr>`).join("")}</tbody></table>
      <h3>分野構成</h3>
      <table class="data"><tbody>${Object.entries(rep.field_distribution).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v}</td></tr>`).join("")}</tbody></table>
      <h3>問題</h3>
      <div class="table-wrap" style="max-height:300px;overflow:auto"><table class="data"><thead><tr><th>#</th><th>ID</th><th>項目</th><th class="num">難易度</th><th class="num">出題</th></tr></thead><tbody>
        ${r.questions.map((q, i) => `<tr><td>${i + 1}</td><td class="mono small"><a href="#/q/${q.id}">${esc(q.public_id)}</a></td><td class="small">${esc(q.syllabus)}</td>
        <td class="num">${q.level ?? "―"}</td><td class="num">${q.use_count}</td></tr>`).join("")}</tbody></table></div>
      <div class="btn-row"><button class="btn primary" id="b_save" ${r.questions.length ? "" : "disabled"}>この内容で模擬試験を保存</button></div>`;
    $("#b_save")?.addEventListener("click", async () => {
      const title = $("#b_title").value.trim() || `${examName(r.conditions.exam_code)} 模擬試験 ${new Date().toLocaleDateString("ja-JP")}`;
      try {
        const m = await api("POST", "/api/mock-exams", { title, exam_code: r.conditions.exam_code, time_limit_min: rep.time_limit_min,
          question_ids: r.question_ids, conditions: r.conditions, report: rep });
        toast("模擬試験を保存しました。", "ok");
        location.hash = `#/mocks/${m.mock_exam.id}`;
      } catch (e) { showErr(e); }
    });
  };
  $("#b_run").addEventListener("click", () => run(false));
  $("#b_reroll").addEventListener("click", () => run(true));
}

/* ---------------------------------------------------------------- mock exams */
async function viewMocks() {
  const r = await api("GET", "/api/mock-exams");
  main().innerHTML = `<h1>模擬試験一覧</h1>
    <div class="btn-row"><a class="btn primary" href="#/builder">新しく編成する</a></div>
    <div class="table-wrap"><table class="data"><thead><tr><th>名称</th><th>試験</th><th class="num">問題数</th><th class="num">制限時間</th>
      <th class="num">受験回数</th><th class="num">平均正答率</th><th>作成日時</th></tr></thead><tbody>
      ${r.items.map(m => `<tr class="row-link" data-id="${m.id}"><td>${esc(m.title)} ${sampleTag(m.is_sample)}</td><td>${esc(m.exam_code)}</td>
        <td class="num">${m.n_questions}</td><td class="num">${m.time_limit_min} 分</td><td class="num">${m.n_attempts}</td>
        <td class="num">${pct(m.avg_rate)}</td><td class="small">${fmtDate(m.created_at)}</td></tr>`).join("") ||
        `<tr><td colspan="7" class="empty">模擬試験はまだありません。</td></tr>`}
    </tbody></table></div>`;
  $("tbody").addEventListener("click", e => { const tr = e.target.closest("tr[data-id]"); if (tr) location.hash = `#/mocks/${tr.dataset.id}`; });
}

async function viewMock(id) {
  const m = await api("GET", `/api/mock-exams/${id}`);
  const rep = m.report || {};
  main().innerHTML = `<h1>${esc(m.title)} ${sampleTag(m.is_sample)}</h1>
    <div class="grid cols-4">
      <div class="stat"><div class="v">${m.questions.length}</div><div class="k">問題数</div></div>
      <div class="stat"><div class="v">${m.time_limit_min}</div><div class="k">制限時間(分)</div></div>
      <div class="stat"><div class="v">${m.attempts.filter(a => a.finished_at).length}</div><div class="k">受験回数</div></div>
      <div class="stat"><div class="v">${rep.mean_difficulty ?? "―"}</div><div class="k">平均難易度(編成時)</div></div>
    </div>
    <div class="btn-row">
      <a class="btn primary" href="#/take/${id}">受験する</a>
      <button class="btn" id="m_exp">出力(問題冊子・解答解説)</button>
      <button class="btn danger" id="m_del">削除</button>
      <a class="btn ghost" href="#/mocks">一覧へ戻る</a>
    </div>
    ${(rep.warnings || []).map(w => `<div class="warn-box small">${esc(w)}</div>`).join("")}
    <h2>問題</h2>
    <div class="table-wrap"><table class="data"><thead><tr><th>#</th><th>問題ID</th><th>シラバス項目</th><th>問題文</th><th class="num">推定</th><th>状態</th><th class="num">編成時の改訂</th></tr></thead><tbody>
    ${m.questions.map((q, i) => { const s = sylOf(q.syllabus_item_id) || {}; const it = m.items[i];
      return `<tr class="row-link" data-id="${q.id}"><td>${i + 1}</td><td class="mono small">${esc(q.public_id)}</td><td class="small">${esc(s.code || "")} ${esc(s.title || "")}</td>
      <td><div class="stem-cell">${esc(q.stem.slice(0, 120))}</div></td><td class="num">${q.estimated_difficulty ?? "―"}</td><td>${statusTag(q.review_status)}</td>
      <td class="num">${it.revision}${it.revision !== q.revision ? ` <span class="tag" title="編成後に問題が更新されています">現在 ${q.revision}</span>` : ""}</td></tr>`; }).join("")}
    </tbody></table></div>
    <h2>受験記録</h2>
    <div class="table-wrap"><table class="data"><thead><tr><th>受験者ラベル</th><th>開始</th><th>終了</th><th class="num">得点</th><th class="num">正答率</th></tr></thead><tbody>
    ${m.attempts.map(a => `<tr><td>${esc(a.taker_label) || `<span class="muted">(未入力)</span>`}</td><td class="small">${fmtDate(a.started_at)}</td><td class="small">${fmtDate(a.finished_at)}</td>
      <td class="num">${a.score ?? "―"} / ${a.total ?? "―"}</td><td class="num">${a.total ? pct(a.score / a.total) : "―"}</td></tr>`).join("") ||
      `<tr><td colspan="5" class="muted">受験記録はありません。</td></tr>`}</tbody></table></div>
    <h2>編成条件</h2>
    <pre class="code">${esc(JSON.stringify(m.conditions, null, 2))}</pre>`;
  $("tbody").addEventListener("click", e => { const tr = e.target.closest("tr[data-id]"); if (tr) location.hash = `#/q/${tr.dataset.id}`; });
  $("#m_exp").addEventListener("click", () => exportDialog({ scope: "mock", mock_exam_id: id, title: m.title }));
  $("#m_del").addEventListener("click", async () => {
    if (!await confirmBox("模擬試験の削除", "この模擬試験を一覧から削除します。受験記録と正答率データは保持されます。", "削除", true)) return;
    try { await api("DELETE", `/api/mock-exams/${id}`); toast("削除しました。", "ok"); location.hash = "#/mocks"; } catch (e) { showErr(e); }
  });
}

/* ---------------------------------------------------------------- take exam */
async function viewTake(id) {
  const t = await api("GET", `/api/mock-exams/${id}/take`);
  const key = `eqs.take.${id}`;
  let st = JSON.parse(localStorage.getItem(key) || "null");
  if (!st) {
    main().innerHTML = `<h1>${esc(t.title)}</h1>
      <div class="panel" style="max-width:640px">
        <dl class="kv"><dt>問題数</dt><dd>${t.questions.length} 問</dd><dt>制限時間</dt><dd>${t.time_limit_min} 分</dd></dl>
        <label for="t_label">受験者ラベル(任意)</label><input type="text" id="t_label" maxlength="50" placeholder="受験番号や仮名">
        <p class="hint">個人情報保護のため、実名ではなく受験番号・仮名の利用を推奨します。</p>
        <div class="btn-row"><button class="btn primary" id="t_start">開始する</button><a class="btn ghost" href="#/mocks/${id}">戻る</a></div>
        <p class="hint">操作: <kbd>1</kbd>〜<kbd>9</kbd> 選択肢、<kbd>←</kbd>/<kbd>→</kbd> 前後の問題、<kbd>F</kbd> 見直し印。途中の解答はこの端末に自動保存され、再読み込み後も再開できます。</p>
      </div>`;
    $("#t_start").addEventListener("click", () => {
      st = { label: $("#t_label").value, started: new Date().toISOString(), deadline: Date.now() + t.time_limit_min * 60000, answers: {}, flags: {}, cur: 0 };
      localStorage.setItem(key, JSON.stringify(st));
      viewTake(id);
    });
    return;
  }
  const persist = () => localStorage.setItem(key, JSON.stringify(st));
  S.takeState = { id, timer: null, key, keyHandler: null };
  main().innerHTML = `<h1>${esc(t.title)}</h1>
    <div class="take-layout">
      <div class="panel" id="t_q"></div>
      <div class="panel sticky-side">
        <div class="muted small">残り時間</div><div class="timer" id="t_timer">--:--</div>
        <div class="muted small" id="t_prog"></div>
        <div class="qnav" id="t_nav" style="margin-top:10px"></div>
        <div class="btn-row"><button class="btn primary" id="t_submit">提出する</button><button class="btn ghost" id="t_abort">中断して破棄</button></div>
      </div>
    </div>`;
  const renderQ = () => {
    const q = t.questions[st.cur];
    const sel = st.answers[q.id];
    $("#t_q").innerHTML = `<div class="muted">問 ${st.cur + 1} / ${t.questions.length} ${st.flags[q.id] ? `<span class="tag st-needs_revision">見直し</span>` : ""}</div>
      <div class="qview">${rich(q.stem)}</div>
      <ul class="qchoices">${q.choices.map((c, i) => `<li><button type="button" data-l="${esc(c.label)}" aria-pressed="${sel === c.label}">
        <span class="l">${esc(c.label)}</span><span>${esc(c.text)}</span></button></li>`).join("")}</ul>
      <div class="btn-row"><button class="btn" id="t_prev" ${st.cur === 0 ? "disabled" : ""}>前へ</button>
        <button class="btn" id="t_next" ${st.cur === t.questions.length - 1 ? "disabled" : ""}>次へ</button>
        <button class="btn" id="t_flag">${st.flags[q.id] ? "見直し印を外す" : "見直し印を付ける"}</button>
        <button class="btn ghost" id="t_clear" ${sel ? "" : "disabled"}>解答を消す</button></div>`;
    $$(".qchoices button").forEach(b => b.addEventListener("click", () => { st.answers[q.id] = b.dataset.l; persist(); renderQ(); }));
    $("#t_prev").addEventListener("click", () => go(st.cur - 1));
    $("#t_next").addEventListener("click", () => go(st.cur + 1));
    $("#t_flag").addEventListener("click", () => { st.flags[q.id] = !st.flags[q.id]; persist(); renderQ(); });
    $("#t_clear").addEventListener("click", () => { delete st.answers[q.id]; persist(); renderQ(); });
    $("#t_nav").innerHTML = t.questions.map((x, i) => `<button class="${st.answers[x.id] ? "answered" : ""} ${st.flags[x.id] ? "flagged" : ""} ${i === st.cur ? "current" : ""}"
      data-i="${i}" aria-label="問${i + 1}">${i + 1}</button>`).join("");
    $("#t_prog").textContent = `解答済み ${Object.keys(st.answers).length} / ${t.questions.length}`;
  };
  const go = i => { if (i >= 0 && i < t.questions.length) { st.cur = i; persist(); renderQ(); } };
  $("#t_nav").addEventListener("click", e => { const b = e.target.closest("button[data-i]"); if (b) go(+b.dataset.i); });
  const submit = async (auto = false) => {
    if (!auto) {
      const left = t.questions.length - Object.keys(st.answers).length;
      if (!await confirmBox("提出", left ? `未解答が ${left} 問あります。提出しますか。` : "提出して採点します。")) return;
    }
    clearInterval(S.takeState.timer);
    try {
      const r = await api("POST", `/api/mock-exams/${id}/attempts`, { answers: st.answers, taker_label: st.label, started_at: st.started });
      localStorage.removeItem(key);
      S.takeState = null;
      renderResult(r);
    } catch (e) { showErr(e); }
  };
  const tick = () => {
    const ms = st.deadline - Date.now();
    if (ms <= 0) { $("#t_timer").textContent = "00:00"; toast("制限時間になりました。自動で提出します。"); submit(true); return; }
    const s = Math.floor(ms / 1000);
    $("#t_timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    $("#t_timer").classList.toggle("low", s < 300);
  };
  $("#t_submit").addEventListener("click", () => submit(false));
  $("#t_abort").addEventListener("click", async () => {
    if (!await confirmBox("中断", "解答を破棄して中断します。記録は残りません。", "破棄", true)) return;
    clearInterval(S.takeState.timer); localStorage.removeItem(key); S.takeState = null; location.hash = `#/mocks/${id}`;
  });
  S.takeState.keyHandler = e => {
    const q = t.questions[st.cur];
    if (/^[1-9]$/.test(e.key) && q.choices[+e.key - 1]) { st.answers[q.id] = q.choices[+e.key - 1].label; persist(); renderQ(); return true; }
    if (e.key === "ArrowRight") { go(st.cur + 1); return true; }
    if (e.key === "ArrowLeft") { go(st.cur - 1); return true; }
    if (e.key.toLowerCase() === "f") { st.flags[q.id] = !st.flags[q.id]; persist(); renderQ(); return true; }
    return false;
  };
  renderQ();
  tick();
  S.takeState.timer = setInterval(tick, 1000);

  function renderResult(r) {
    main().innerHTML = `<h1>採点結果: ${esc(t.title)}</h1>
      <div class="grid cols-3"><div class="stat"><div class="v">${r.score} / ${r.total}</div><div class="k">得点</div></div>
      <div class="stat"><div class="v">${pct(r.score / r.total)}</div><div class="k">正答率</div></div>
      <div class="stat"><div class="v">${r.results.filter(x => !x.selected).length}</div><div class="k">未解答</div></div></div>
      <div class="btn-row"><a class="btn" href="#/mocks/${id}">模擬試験へ戻る</a></div>
      ${r.results.map((x, i) => `<div class="panel"><h3 style="margin-top:0">問${i + 1} <span class="${x.is_correct ? "result-ok" : "result-ng"}">${x.is_correct ? "正解" : "不正解"}</span>
        <span class="muted small">あなたの解答: ${esc(x.selected || "未解答")} / 正答: ${esc(x.correct.join("、"))} / ${esc(x.public_id)}</span></h3>
        <div class="qview small">${rich(x.explanation)}</div>
        ${x.selected && !x.is_correct ? `<div class="info-box small">${esc(x.selected)} の解説: ${esc((x.choices.find(c => c.label === x.selected) || {}).rationale || "")}</div>` : ""}
      </div>`).join("")}`;
  }
}

/* ---------------------------------------------------------------- analytics */
async function viewAnalytics() {
  const a = await api("GET", "/api/analytics");
  let fexam = "", fsort = "gap";
  const render = () => {
    const rows = a.rows.filter(r => !fexam || r.exam_code === fexam);
    const key = { gap: r => r.gap == null ? 1 : -Math.abs(r.gap), p: r => r.p ?? 2, n: r => -r.n, disc: r => r.discrimination ?? 9, id: r => r.public_id }[fsort];
    rows.sort((x, y) => { const a1 = key(x), b1 = key(y); return a1 < b1 ? -1 : a1 > b1 ? 1 : 0; });
    $("#a_rows").innerHTML = rows.map(r => `<tr class="row-link" data-id="${r.id}"><td class="mono small">${esc(r.public_id)} ${sampleTag(r.is_sample)}</td>
      <td class="small">${esc(r.syllabus)}</td><td class="num">${r.estimated ?? "―"}</td><td class="num">${r.measured ?? "―"}</td>
      <td class="num">${r.gap == null ? "―" : (r.gap > 0 ? "+" : "") + r.gap}</td><td class="num">${pct(r.p)}</td><td class="num">${r.n}</td>
      <td class="num">${r.discrimination ?? "―"}</td><td class="small">${r.flags.map(esc).join("<br>")}</td></tr>`).join("") ||
      `<tr><td colspan="9" class="empty">データがありません。</td></tr>`;
  };
  const m = a.matrix;
  main().innerHTML = `<h1>正答率・難易度分析</h1>
    <p class="lead">推定難易度(作問時の見込み)と実測難易度(回答データの正答率から算出)を区別して比較します。
      実測難易度は回答数が ${a.min_sample_size} 件以上の問題のみ算出します。</p>
    <div class="grid cols-3">
      <div class="stat"><div class="v">${a.compared}</div><div class="k">比較可能な問題(推定・実測の両方あり)</div></div>
      <div class="stat"><div class="v">${pct(a.exact_rate)}</div><div class="k">推定と実測の一致率</div></div>
      <div class="stat"><div class="v">${pct(a.within1_rate)}</div><div class="k">差が1以内の割合</div></div>
    </div>
    <div class="grid cols-2" style="margin-top:12px">
      <div><h2>推定 × 実測 の分布</h2>
        <div class="table-wrap"><table class="data matrix"><thead><tr><th>推定 \\ 実測</th>${[1, 2, 3, 4, 5].map(n => `<th>${n}</th>`).join("")}</tr></thead><tbody>
        ${[1, 2, 3, 4, 5].map(e => `<tr><th>${e} ${S.meta.levels[e]}</th>${[1, 2, 3, 4, 5].map(x => `<td class="${e === x ? "diag" : ""}">${m[`${e}-${x}`] || ""}</td>`).join("")}</tr>`).join("")}
        </tbody></table></div>
        <p class="hint">対角線(色付き)が一致。右上は推定より難しかった問題、左下は易しかった問題です。</p>
        <p class="hint">実測難易度の区分: 正答率 ${esc(S.meta.settings.p_thresholds)} 以上でそれぞれ 1〜4、それ未満は 5(設定で変更可)。</p></div>
      <div><h2>外部実施結果の取込(CSV)</h2>
        <p class="small">研修・紙試験などアプリ外で実施した結果を問題ごとに集計して取り込みます。見出し行:
          <span class="mono">問題ID,実施日,実施名,回答数,正答数,選択肢別人数</span>(選択肢別人数は <span class="mono">ア:10;イ:3</span> 形式・任意)</p>
        <input type="file" id="a_file" accept=".csv,text/csv"><div class="btn-row"><button class="btn" id="a_tpl">テンプレートCSVを保存</button></div>
      </div>
    </div>
    <h2>問題別</h2>
    <div class="field-row" style="margin-bottom:8px"><div class="narrow"><label for="a_exam">試験</label><select id="a_exam">${examOptions("")}</select></div>
      <div class="narrow"><label for="a_sort">並べ替え</label><select id="a_sort"><option value="gap">推定と実測の差が大きい順</option><option value="p">正答率の低い順</option>
      <option value="n">回答数の多い順</option><option value="disc">識別力の低い順</option><option value="id">問題ID順</option></select></div></div>
    <div class="table-wrap"><table class="data"><thead><tr><th>問題ID</th><th>シラバス項目</th><th class="num">推定</th><th class="num">実測</th><th class="num">差</th>
      <th class="num">正答率</th><th class="num">回答数</th><th class="num">識別力</th><th>誤答肢の指摘</th></tr></thead><tbody id="a_rows"></tbody></table></div>`;
  $("#a_exam").addEventListener("change", e => { fexam = e.target.value; render(); });
  $("#a_sort").addEventListener("change", e => { fsort = e.target.value; render(); });
  $("#a_rows").addEventListener("click", e => { const tr = e.target.closest("tr[data-id]"); if (tr) location.hash = `#/q/${tr.dataset.id}`; });
  $("#a_tpl").addEventListener("click", () => saveText("results_template.csv", "\ufeff問題ID,実施日,実施名,回答数,正答数,選択肢別人数\r\nQ-IP-000001,2026-12-01,社内研修A,30,21,ア:3;イ:21;ウ:4;エ:2\r\n", "text/csv"));
  $("#a_file").addEventListener("change", async e => {
    const f = e.target.files[0];
    if (!f) return;
    const text = await f.text();
    if (!await confirmBox("結果の取込", `${esc(f.name)} を取り込みます。取込前に自動でバックアップを作成します。`)) return;
    try { const r = await api("POST", "/api/results/import", { csv: text }); toast(`${r.imported} 件を取り込みました。`, "ok"); viewAnalytics(); }
    catch (err) { showErr(err); }
    e.target.value = "";
  });
  render();
}

function saveText(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------------------------------------------------------------- export / import */
async function exportDialog(scope) {
  const html = `<p>対象: ${esc(scope.title || "")}</p>
    <label for="x_fmt">形式</label><select id="x_fmt"><option value="html">HTML(印刷向け)</option><option value="docx">Word (.docx)</option>
      <option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV (UTF-8 BOM)</option></select>
    <div style="margin-top:8px"><label class="inline"><input type="checkbox" id="x_ans" checked>解答・解説を含める</label>
    <label class="inline"><input type="checkbox" id="x_meta" checked>問題ID・分野・難易度などの管理情報を含める</label></div>
    <p class="hint">Excel・CSV は常に全項目を出力します。出力ファイルは、ダウンロードとあわせてデータフォルダの exports にも保存されます(既存ファイルは上書きしません)。</p>`;
  const r = await modal("出力", html, [{ label: "キャンセル", value: "cancel" }, { label: "出力する", value: "ok", cls: "primary" }]);
  if (r !== "ok") return;
  const req = { ...scope, format: $("#x_fmt").value, include_answers: $("#x_ans").checked, include_meta: $("#x_meta").checked };
  try { const name = await api("POST", "/api/export", req, { download: true }); toast(`${name} を出力しました。`, "ok"); }
  catch (e) { showErr(e); }
}

async function viewIO() {
  const f = loadFilters();
  main().innerHTML = `<h1>出力・取込</h1>
    <div class="grid cols-2">
      <div class="panel"><h2 style="margin-top:0">出力</h2>
        <label for="o_scope">対象</label><select id="o_scope">
          <option value="filter">問題一覧の現在の絞り込み条件</option><option value="all">すべての問題(実データ+サンプル)</option>
          <option value="real">実データのみ</option><option value="approved">承認済の実データのみ</option></select>
        <label for="o_title">タイトル</label><input type="text" id="o_title" value="問題集">
        <div class="btn-row"><button class="btn primary" id="o_go">形式を選んで出力</button></div>
        <p class="hint">模擬試験単位の出力は「模擬試験一覧」から行います。現在の絞り込み: ${esc(Object.entries(f).filter(([k, v]) => v && !["sort", "order"].includes(k)).map(([k, v]) => `${k}=${v}`).join(", ") || "なし")}</p>
      </div>
      <div class="panel"><h2 style="margin-top:0">取込</h2>
        <label for="i_csv">問題CSV(本アプリのCSV出力と同じ列構成)</label><input type="file" id="i_csv" accept=".csv,text/csv">
        <label for="i_json">問題JSON(本アプリのJSONバックアップ、または questions 配列)</label><input type="file" id="i_json" accept=".json,application/json">
        <div class="btn-row"><button class="btn" id="i_tpl">CSVテンプレートを保存</button></div>
        <p class="hint">取込は追加のみです。同じ問題IDが既にある行はスキップし、既存データを上書きしません。取込前に自動でバックアップを作成します。
          取り込んだ問題は「作成中」から開始し、承認済で取り込む場合も品質チェックを通過したものだけが承認済になります。</p>
      </div>
    </div>`;
  $("#o_go").addEventListener("click", () => {
    const sc = $("#o_scope").value;
    const filter = sc === "filter" ? f : sc === "all" ? {} : sc === "real" ? { sample: "exclude" } : { sample: "exclude", status: "approved" };
    exportDialog({ scope: "filter", filter, title: $("#o_title").value || "問題集" });
  });
  $("#i_tpl").addEventListener("click", () => {
    const cols = ["public_id", "exam_code", "field", "syllabus_code", "syllabus_title", "syllabus_detail", "learning_objective", "stem",
      "choice1_label", "choice1_text", "choice1_rationale", "choice2_label", "choice2_text", "choice2_rationale",
      "choice3_label", "choice3_text", "choice3_rationale", "choice4_label", "choice4_text", "choice4_rationale",
      "correct_label", "explanation", "estimated_difficulty", "prerequisites", "author", "review_status", "originality_basis", "originality_declared", "tags"];
    const ex = ["", "IP", "", "11", "", "", "〇〇を説明できる。", "問題文", "ア", "選択肢ア", "解説", "イ", "選択肢イ", "解説", "ウ", "選択肢ウ", "解説", "エ", "選択肢エ", "解説",
      "イ", "解説本文", "2", "前提知識", "作問者名", "draft", "IPA 試験要綱 出題範囲 中分類11", "1", ""];
    saveText("questions_template.csv", "\ufeff" + cols.join(",") + "\r\n" + ex.map(v => `"${v}"`).join(",") + "\r\n", "text/csv");
  });
  const after = r => {
    toast(`追加 ${r.created} 件、スキップ ${r.skipped.length} 件(バックアップ: ${r.backup})`, "ok");
    r.errors.slice(0, 5).forEach(m => toast(m, "error"));
    if (r.errors.length > 5) toast(`ほか ${r.errors.length - 5} 件のエラー`, "error");
  };
  $("#i_csv").addEventListener("change", async e => {
    const file = e.target.files[0]; if (!file) return;
    if (!await confirmBox("CSV取込", `${esc(file.name)} を取り込みます。`)) return;
    try { after(await api("POST", "/api/import/csv", { csv: await file.text() })); } catch (err) { showErr(err); }
    e.target.value = "";
  });
  $("#i_json").addEventListener("change", async e => {
    const file = e.target.files[0]; if (!file) return;
    let payload;
    try { payload = JSON.parse(await file.text()); } catch { return toast("JSON を読み込めません。", "error"); }
    if (!await confirmBox("JSON取込", `${esc(file.name)} の問題を追加取込します。`)) return;
    try { after(await api("POST", "/api/import/json", { payload })); } catch (err) { showErr(err); }
    e.target.value = "";
  });
}

/* ---------------------------------------------------------------- backup */
async function viewBackup() {
  const b = await api("GET", "/api/backups");
  const d = await api("GET", "/api/dashboard");
  main().innerHTML = `<h1>バックアップ・復元</h1>
    <p class="lead">データは1つのファイル(SQLite)に保存されています: <span class="mono small">${esc(S.meta.data_dir)}</span></p>
    <div class="grid cols-2">
      <div class="panel"><h2 style="margin-top:0">バックアップ</h2>
        <div class="btn-row"><button class="btn primary" id="bk_new">今すぐバックアップ</button><button class="btn" id="bk_json">JSONで全データを保存</button></div>
        <p class="hint">復元・取込・サンプル削除・完全削除の前には自動でバックアップを作成します。バックアップは上書きされません。</p>
        <label for="bk_up">バックアップファイル(.db)から復元</label><input type="file" id="bk_up" accept=".db">
      </div>
      <div class="panel"><h2 style="margin-top:0">サンプルデータ</h2>
        <p>現在: 実データ ${d.real} 問 / サンプル ${d.sample} 問</p>
        <p class="small muted">サンプルは操作確認用の架空データです。問題IDが <span class="mono">SMP-</span> で始まり、一覧・出力・編成で実データと区別できます。</p>
        <div class="btn-row"><button class="btn" id="sm_load">サンプルを読み込む</button><button class="btn danger" id="sm_rm" ${d.sample ? "" : "disabled"}>サンプルを削除</button></div>
      </div>
    </div>
    <h2>バックアップ一覧</h2>
    <div class="table-wrap"><table class="data"><thead><tr><th>ファイル名</th><th>作成日時</th><th class="num">問題数</th><th class="num">サイズ</th><th></th></tr></thead><tbody>
      ${b.items.map(x => `<tr><td class="mono small">${esc(x.name)}</td><td class="small">${fmtDate(x.created_at)}</td><td class="num">${x.questions ?? "―"}</td>
        <td class="num">${(x.size / 1024).toFixed(0)} KB</td><td><button class="btn" data-restore="${esc(x.name)}">この時点に復元</button></td></tr>`).join("") ||
        `<tr><td colspan="5" class="muted">バックアップはありません。</td></tr>`}
    </tbody></table></div>
    <p class="hint">保存先: <span class="mono">${esc(b.dir)}</span></p>`;
  $("#bk_new").addEventListener("click", async () => { try { const r = await api("POST", "/api/backups"); toast(`${r.backup.name} を作成しました。`, "ok"); viewBackup(); } catch (e) { showErr(e); } });
  $("#bk_json").addEventListener("click", async () => { try { await api("GET", "/api/backups/json", undefined, { download: true }); } catch (e) { showErr(e); } });
  $$("[data-restore]").forEach(btn => btn.addEventListener("click", async () => {
    if (!await confirmBox("復元", `現在のデータを ${esc(btn.dataset.restore)} の状態に戻します。現在の状態は自動でバックアップされるため、この操作も元に戻せます。`, "復元する", true)) return;
    try { const r = await api("POST", "/api/backups/restore", { name: btn.dataset.restore }); toast(`復元しました(退避: ${r.safety_backup})。`, "ok"); await loadMeta(); viewBackup(); }
    catch (e) { showErr(e); }
  }));
  $("#bk_up").addEventListener("change", async e => {
    const f = e.target.files[0]; if (!f) return;
    if (!await confirmBox("ファイルから復元", `${esc(f.name)} の内容で現在のデータを置き換えます。現在の状態は自動でバックアップされます。`, "復元する", true)) { e.target.value = ""; return; }
    try { const r = await api("POST", "/api/backups/upload", await f.arrayBuffer()); toast(`復元しました(退避: ${r.safety_backup})。`, "ok"); await loadMeta(); viewBackup(); }
    catch (err) { showErr(err); }
  });
  $("#sm_load").addEventListener("click", async () => {
    try { const r = await api("POST", "/api/samples/load"); toast(`サンプル ${r.created} 問を追加(既存 ${r.skipped.length} 問はスキップ)。`, "ok"); viewBackup(); } catch (e) { showErr(e); }
  });
  $("#sm_rm").addEventListener("click", async () => {
    if (!await confirmBox("サンプルの削除", "サンプル問題・サンプル模擬試験・サンプル結果を削除します。実データは削除しません。削除前に自動でバックアップします。", "削除", true)) return;
    try {
      const r = await api("POST", "/api/samples/remove");
      toast(`サンプル ${r.removed} 問を削除しました。`, "ok");
      if (r.blocked.length) toast(`実データの模擬試験等で使用中のため残した問題: ${r.blocked.join(", ")}`, "error");
      viewBackup();
    } catch (e) { showErr(e); }
  });
}

/* ---------------------------------------------------------------- trash */
async function viewTrash() {
  const r = await api("GET", "/api/questions?trash=1&sort=updated_at&order=desc");
  main().innerHTML = `<h1>ゴミ箱</h1>
    <p class="lead">ゴミ箱の問題は一覧・編成・出力の対象外です。復元できます。完全削除は出題履歴のない問題のみ可能で、実行前に自動でバックアップします。</p>
    <div class="table-wrap"><table class="data"><thead><tr><th>問題ID</th><th>問題文</th><th>削除日時</th><th></th></tr></thead><tbody>
      ${r.items.map(x => `<tr><td class="mono small"><a href="#/q/${x.id}">${esc(x.public_id)}</a> ${sampleTag(x.is_sample)}</td><td><div class="stem-cell">${esc(x.stem_preview)}</div></td>
        <td class="small">${fmtDate(x.deleted_at)}</td><td style="white-space:nowrap"><button class="btn" data-restore="${x.id}">復元</button>
        <button class="btn danger" data-purge="${x.id}" data-pid="${esc(x.public_id)}">完全削除</button></td></tr>`).join("") ||
        `<tr><td colspan="4" class="empty">ゴミ箱は空です。</td></tr>`}
    </tbody></table></div>`;
  $$("[data-restore]").forEach(b => b.addEventListener("click", async () => {
    try { await api("POST", `/api/questions/${b.dataset.restore}/restore`); toast("復元しました。", "ok"); viewTrash(); } catch (e) { showErr(e); }
  }));
  $$("[data-purge]").forEach(b => b.addEventListener("click", async () => {
    if (!await confirmBox("完全削除", `${b.dataset.pid} を完全に削除します。削除前にバックアップを作成します。`, "完全削除", true)) return;
    try { const r = await api("POST", `/api/questions/${b.dataset.purge}/purge`); toast(`削除しました(バックアップ: ${r.backup})。`, "ok"); viewTrash(); } catch (e) { showErr(e); }
  }));
}

/* ---------------------------------------------------------------- settings */
async function viewSettings() {
  await loadMeta();
  const s = S.meta.settings;
  let sylExam = localStorage.getItem("eqs.sylExam") || "IP";
  main().innerHTML = `<h1>設定・出題範囲</h1>
    <div class="grid cols-2">
      <div class="panel"><h2 style="margin-top:0">評価・チェックの基準</h2>
        <label for="s_min">実測難易度を算出する最小回答数</label><input type="number" id="s_min" min="1" value="${esc(s.min_sample_size)}">
        <label for="s_th">実測難易度の正答率しきい値(降順4値、カンマ区切り)</label><input type="text" id="s_th" value="${esc(s.p_thresholds)}">
        <p class="hint">例 0.85,0.70,0.50,0.30 → 正答率 85%以上=1(易)、70%以上=2、50%以上=3、30%以上=4、それ未満=5(難)</p>
        <div class="field-row"><div><label for="s_stem">類似問題のしきい値(0.3〜1.0)</label><input type="text" id="s_stem" value="${esc(s.similar_stem_threshold)}"></div>
          <div><label for="s_ch">選択肢類似のしきい値(0.3〜1.0)</label><input type="text" id="s_ch" value="${esc(s.similar_choice_threshold)}"></div></div>
        <label for="s_style">表記ルール(1行に「推奨表記=揺れ表記|揺れ表記」)</label><textarea id="s_style" rows="10" class="mono">${esc(s.style_rules)}</textarea>
        <div class="btn-row"><button class="btn primary" id="s_save">設定を保存</button></div>
      </div>
      <div class="panel"><h2 style="margin-top:0">試験形式(模擬試験編成の既定値)</h2>
        <div class="table-wrap"><table class="data"><thead><tr><th>試験</th><th>区分</th><th class="num">問題数</th><th class="num">時間</th><th>合格基準など</th></tr></thead><tbody>
        ${S.meta.exams.flatMap(e => e.sections.map(x => `<tr><td>${esc(e.code)}</td><td>${esc(x.name)}</td><td class="num">${x.question_count}</td><td class="num">${x.time_limit_min} 分</td>
          <td class="small">${esc(x.pass_note)}<br><span class="muted">出典: ${esc(x.source)}</span></td></tr>`)).join("")}
        </tbody></table></div>
        ${S.meta.exams.map(e => e.note ? `<p class="hint">${esc(e.name)}: ${esc(e.note)}</p>` : "").join("")}
        <p class="hint">試験制度は改定されます。最新の公式情報を確認してください。</p>
      </div>
    </div>
    <h2>出題範囲(シラバス項目)</h2>
    <div class="field-row" style="margin-bottom:8px"><div class="narrow"><label for="s_exam">試験</label><select id="s_exam">${examOptions(sylExam, false)}</select></div>
      <div class="narrow"><button class="btn" id="s_add">項目を追加</button></div></div>
    <div class="table-wrap"><table class="data"><thead><tr><th>分野</th><th>大分類</th><th>番号</th><th>項目名</th><th>根拠資料</th><th class="num">順序</th><th></th></tr></thead><tbody id="s_rows"></tbody></table></div>`;
  const renderSyl = () => {
    $("#s_rows").innerHTML = S.meta.syllabus.filter(x => x.exam_code === sylExam).map(x => `<tr><td>${esc(x.field)}</td><td>${esc(x.major)}</td><td>${esc(x.code)}</td>
      <td>${esc(x.title)}</td><td class="small">${esc(x.source)}</td><td class="num">${x.sort_order}</td>
      <td style="white-space:nowrap"><button class="btn" data-edit="${x.id}">編集</button><button class="btn danger" data-del="${x.id}">削除</button></td></tr>`).join("");
    $$("[data-edit]").forEach(b => b.addEventListener("click", () => editSyl(S.meta.syllabus.find(x => x.id === +b.dataset.edit))));
    $$("[data-del]").forEach(b => b.addEventListener("click", async () => {
      if (!await confirmBox("項目の削除", "この項目を削除します。使用中の項目は削除できません。", "削除", true)) return;
      try { await api("DELETE", `/api/syllabus/${b.dataset.del}`); await loadMeta(); renderSyl(); toast("削除しました。", "ok"); } catch (e) { showErr(e); }
    }));
  };
  const editSyl = async item => {
    const x = item || { exam_code: sylExam, field: "", major: "", code: "", title: "", source: "", sort_order: 999 };
    const r = await modal(item ? "項目の編集" : "項目の追加", `
      <label for="m_field">分野</label><input type="text" id="m_field" value="${esc(x.field)}">
      <label for="m_major">大分類</label><input type="text" id="m_major" value="${esc(x.major)}">
      <div class="field-row"><div><label for="m_code">番号</label><input type="text" id="m_code" value="${esc(x.code)}"></div>
        <div><label for="m_order">表示順</label><input type="number" id="m_order" value="${x.sort_order}"></div></div>
      <label for="m_title">項目名</label><input type="text" id="m_title" value="${esc(x.title)}">
      <label for="m_src">根拠資料(資料名・版)</label><input type="text" id="m_src" value="${esc(x.source)}">`,
      [{ label: "キャンセル", value: "cancel" }, { label: "保存", value: "ok", cls: "primary" }]);
    if (r !== "ok") return;
    const body = { exam_code: x.exam_code, field: $("#m_field").value, major: $("#m_major").value, code: $("#m_code").value,
      title: $("#m_title").value, source: $("#m_src").value, sort_order: +$("#m_order").value || 0 };
    try { await api(item ? "PUT" : "POST", item ? `/api/syllabus/${item.id}` : "/api/syllabus", body); await loadMeta(); renderSyl(); toast("保存しました。", "ok"); }
    catch (e) { showErr(e); }
  };
  $("#s_exam").addEventListener("change", e => { sylExam = e.target.value; localStorage.setItem("eqs.sylExam", sylExam); renderSyl(); });
  $("#s_add").addEventListener("click", () => editSyl(null));
  $("#s_save").addEventListener("click", async () => {
    try {
      await api("PUT", "/api/settings", { min_sample_size: $("#s_min").value, p_thresholds: $("#s_th").value,
        similar_stem_threshold: $("#s_stem").value, similar_choice_threshold: $("#s_ch").value, style_rules: $("#s_style").value });
      await loadMeta();
      toast("設定を保存しました。", "ok");
    } catch (e) { showErr(e); }
  });
  renderSyl();
}

/* ---------------------------------------------------------------- keyboard */
function showHelp() {
  modal("キーボード操作", `<table class="data"><tbody>
    <tr><td><kbd>/</kbd></td><td>問題を検索</td></tr>
    <tr><td><kbd>N</kbd></td><td>問題の新規作成</td></tr>
    <tr><td><kbd>G</kbd> → <kbd>D</kbd> / <kbd>Q</kbd> / <kbd>C</kbd> / <kbd>B</kbd> / <kbd>M</kbd> / <kbd>A</kbd></td><td>ダッシュボード / 問題一覧 / 品質チェック / 編成 / 模擬試験 / 分析 へ移動</td></tr>
    <tr><td><kbd>J</kbd> / <kbd>K</kbd></td><td>一覧で行を移動</td></tr>
    <tr><td><kbd>Enter</kbd></td><td>一覧で選択行を開く</td></tr>
    <tr><td><kbd>X</kbd></td><td>一覧で選択行のチェックを切替</td></tr>
    <tr><td><kbd>Ctrl</kbd>+<kbd>S</kbd></td><td>編集中の問題を保存</td></tr>
    <tr><td><kbd>1</kbd>〜<kbd>9</kbd>, <kbd>←</kbd> <kbd>→</kbd>, <kbd>F</kbd></td><td>受験中: 選択肢を選ぶ、前後の問題、見直し印</td></tr>
    <tr><td><kbd>?</kbd></td><td>この一覧を表示</td></tr>
    <tr><td><kbd>Esc</kbd></td><td>ダイアログを閉じる</td></tr></tbody></table>`, [{ label: "閉じる", value: "ok", cls: "primary" }]);
}

document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (location.hash.startsWith("#/q/") && S.editorSave) { e.preventDefault(); S.editorSave(); }
    return;
  }
  const tag = (e.target.tagName || "").toLowerCase();
  if (["input", "textarea", "select"].includes(tag) || e.target.isContentEditable || $("#modal").open) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (S.takeState && S.takeState.keyHandler && location.hash.startsWith("#/take/")) { if (S.takeState.keyHandler(e)) { e.preventDefault(); return; } }
  if (S.keyChord === "g") {
    S.keyChord = null;
    const map = { d: "#/", q: "#/questions", c: "#/quality", b: "#/builder", m: "#/mocks", a: "#/analytics" };
    if (map[e.key.toLowerCase()]) { location.hash = map[e.key.toLowerCase()]; e.preventDefault(); }
    return;
  }
  if (e.key === "/") { e.preventDefault(); const fq = $("#fq") || $("#globalSearchInput"); fq.focus(); fq.select(); return; }
  if (e.key === "?") { showHelp(); return; }
  if (e.key.toLowerCase() === "n") { location.hash = "#/q/new"; return; }
  if (e.key.toLowerCase() === "g") { S.keyChord = "g"; setTimeout(() => { S.keyChord = null; }, 1200); return; }
  if (location.hash === "#/questions" && listKey(e)) e.preventDefault();
});

window.addEventListener("beforeunload", e => { if (S.dirty) { e.preventDefault(); e.returnValue = ""; } });

/* ---------------------------------------------------------------- init */
(async function init() {
  applyTheme(localStorage.getItem("eqs.theme") || "auto");
  $("#themeBtn").addEventListener("click", cycleTheme);
  $("#helpBtn").addEventListener("click", showHelp);
  $("#navToggle").addEventListener("click", () => {
    const open = $("#sidenav").classList.toggle("open");
    $("#navToggle").setAttribute("aria-expanded", String(open));
  });
  $("#globalSearch").addEventListener("submit", e => {
    e.preventDefault();
    saveFilters({ ...loadFilters(), q: $("#globalSearchInput").value });
    if (location.hash === "#/questions") viewQuestions(); else location.hash = "#/questions";
  });
  try { await loadMeta(); } catch (e) { main().innerHTML = `<div class="err-box">サーバに接続できません。</div>`; return; }
  window.addEventListener("hashchange", router);
  router();
})();
