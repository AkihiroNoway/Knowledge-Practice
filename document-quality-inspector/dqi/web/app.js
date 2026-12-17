/* Document Quality Inspector - Web UI(依存ライブラリなし) */
"use strict";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem("dqi." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("dqi." + k, JSON.stringify(v)); } catch {} },
};
const SEV = {error: "エラー", warning: "警告", info: "情報"};
const SEV_ORDER = {error: 0, warning: 1, info: 2};
const KIND = {pptx: "PowerPoint", docx: "Word", xlsx: "Excel"};
const state = {results: [], current: null, findings: [], view: [], sel: -1, sort: LS.get("sort", null), fixPlan: null, info: null};

async function api(path, opt = {}) {
  const r = await fetch(path, opt);
  const ct = r.headers.get("Content-Type") || "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error((data && data.error) || `HTTP ${r.status}`);
  return data;
}
function toast(msg, err = false) {
  const d = document.createElement("div");
  d.textContent = msg; if (err) d.className = "err";
  $("#toast").appendChild(d); setTimeout(() => d.remove(), err ? 9000 : 4500);
}

/* ---------------- タブ ---------------- */
function showTab(name) {
  $$(".tab").forEach(t => t.classList.toggle("active", t.id === "tab-" + name));
  $$(".tabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === name));
  LS.set("tab", name);
  if (name === "rules") loadRulesTab();
  if (name === "data") loadDataTab();
}

/* ---------------- テーマ ---------------- */
function applyTheme(t) {
  if (t === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  $("#themeBtn").textContent = "表示: " + ({auto: "自動", light: "ライト", dark: "ダーク"}[t]);
  LS.set("theme", t);
}

/* ---------------- 履歴 ---------------- */
async function loadHistory() {
  state.results = await api("/api/results");
  renderHistory();
}
function renderHistory() {
  const q = $("#histQ").value.toLowerCase(), k = $("#histKind").value, d = $("#histData").value, s = $("#histSort").value;
  LS.set("hist", {q, k, d, s});
  let list = state.results.filter(r => (!q || r.file_name.toLowerCase().includes(q)) && (!k || r.file_kind === k) &&
    (!d || (d === "sample") === !!r.is_sample));
  const cmp = {new: (a, b) => b.id.localeCompare(a.id), old: (a, b) => a.id.localeCompare(b.id),
    err: (a, b) => b.summary.by_severity.error - a.summary.by_severity.error, name: (a, b) => a.file_name.localeCompare(b.file_name, "ja")}[s];
  list.sort(cmp);
  const ul = $("#histList"); ul.innerHTML = "";
  if (!list.length) { ul.innerHTML = `<li class="muted">履歴はありません</li>`; return; }
  for (const r of list) {
    const li = document.createElement("li");
    li.tabIndex = 0; li.dataset.id = r.id;
    if (state.current && state.current.id === r.id) li.setAttribute("aria-current", "true");
    const sv = r.summary.by_severity;
    li.innerHTML = `<div class="fn">${esc(r.file_name)} ${r.is_sample ? '<span class="badge sample">サンプル</span>' : ''}</div>
      <div class="meta"><span class="v-${esc(r.summary.verdict)}">${esc(r.summary.verdict)}</span> ・ E${sv.error} W${sv.warning} I${sv.info} ・ ${esc(KIND[r.file_kind] || r.file_kind)}<br>${esc(r.started_at.replace("T", " "))}${r.fixed && r.fixed.length ? " ・ 修正版あり" : ""}</div>`;
    li.addEventListener("click", () => openResult(r.id));
    li.addEventListener("keydown", e => { if (e.key === "Enter") openResult(r.id); });
    ul.appendChild(li);
  }
}

/* ---------------- 検査 ---------------- */
async function inspectFiles(files) {
  const rs = $("#rulesetSel").value, vis = $("#visualChk").checked ? "1" : "0";
  let last = null;
  for (const f of files) {
    if (!/\.(pptx|docx|xlsx|pptm|docm|xlsm)$/i.test(f.name)) { toast(`対象外の形式です: ${f.name}`, true); continue; }
    const row = document.createElement("div");
    row.textContent = `検査中… ${f.name}`; $("#queue").prepend(row);
    document.body.classList.add("busy");
    try {
      const data = await api(`/api/inspect?name=${encodeURIComponent(f.name)}&ruleset=${encodeURIComponent(rs)}&visual=${vis}`,
        {method: "POST", body: f, headers: {"Content-Type": "application/octet-stream"}});
      row.innerHTML = `完了:${esc(f.name)} — <span class="v-${esc(data.summary.verdict)}">${esc(data.summary.verdict)}</span>(エラー ${data.summary.by_severity.error}/警告 ${data.summary.by_severity.warning})`;
      last = data.id;
    } catch (e) { row.textContent = `失敗:${f.name} — ${e.message}`; toast(e.message, true); }
    finally { document.body.classList.remove("busy"); }
  }
  await loadHistory();
  if (last) openResult(last);
}
async function inspectSample(name) {
  const rs = $("#rulesetSel").value, vis = $("#visualChk").checked ? "1" : "0";
  toast(`サンプルを検査中: ${name}`);
  document.body.classList.add("busy");
  try {
    const data = await api(`/api/samples/${encodeURIComponent(name)}/inspect?ruleset=${encodeURIComponent(rs)}&visual=${vis}`, {method: "POST"});
    await loadHistory(); openResult(data.id);
  } catch (e) { toast(e.message, true); } finally { document.body.classList.remove("busy"); }
}

/* ---------------- 結果 ---------------- */
async function openResult(id) {
  try {
    const data = await api(`/api/results/${id}`);
    state.current = data; LS.set("current", id);
    state.findings = data.findings; state.sel = -1;
    renderResult(); renderHistory(); showTab("result");
  } catch (e) { toast(`結果を開けません: ${e.message}`, true); LS.set("current", null); }
}
function renderResult() {
  const d = state.current;
  $("#resultEmpty").hidden = true; $("#resultView").hidden = false;
  $("#resName").innerHTML = `${esc(d.file_name)} ${d.is_sample ? '<span class="badge sample">サンプル</span>' : '<span class="badge real">実データ</span>'}`;
  const v = d.visual || {};
  const vtxt = v.status === "done" ? `実施(${esc(v.renderer)}・${v.page_count}頁・${v.seconds}秒)` : (v.status === "failed" ? `失敗:${esc(v.reason)}` : `未実施:${esc(v.reason || "")}`);
  $("#resMeta").innerHTML = `${esc(KIND[d.file_kind] || d.file_kind)} ・ ${d.file_size.toLocaleString()} バイト ・ ${esc(d.started_at.replace("T", " "))} ・ ルール「${esc(d.ruleset_name)}」v${esc(d.ruleset_version)}(${d.rules_executed.length}件実行) ・ 描画検査:${vtxt}`;
  for (const [id, fmt] of [["#dlMd", "md"], ["#dlHtml", "html"], ["#dlXlsx", "xlsx"], ["#dlJson", "json"]]) $(id).href = `/api/results/${d.id}/report/${fmt}`;
  const s = d.summary;
  $("#cards").innerHTML = [
    [`<span class="v-${esc(s.verdict)}">${esc(s.verdict)}</span>`, "判定"], [s.by_severity.error, "エラー"], [s.by_severity.warning, "警告"], [s.by_severity.info, "情報"],
    [s.by_method.structure || 0, "構造検査"], [s.by_method.visual || 0, "視覚検査"], [s.excepted, "例外適用"], [s.fixable, "自動修正可"]]
    .map(([n, l]) => `<div><span class="n">${n}</span><span class="l">${l}</span></div>`).join("");
  $("#errorsBox").innerHTML = d.errors.length ? `<h2>検査時のエラー・未検査項目</h2><ul>${d.errors.map(e => `<li class="ng">${esc(e)}</li>`).join("")}</ul>` : "";
  const rules = [...new Set(d.findings.map(f => f.rule_id))].sort();
  $("#frule").innerHTML = `<option value="">ルール:すべて</option>` + rules.map(r => `<option>${esc(r)}</option>`).join("");
  const f = LS.get("filters", {});
  for (const k of ["fsev", "fcat", "fmet", "fst", "frule"]) { const el = $("#" + k); if (f[k] !== undefined && [...el.options].some(o => o.value === f[k])) el.value = f[k]; }
  if (f.fq !== undefined) $("#fq").value = f.fq;
  $("#ffix").checked = !!f.ffix;
  applyFilters();
  // 描画画像
  if (v.status === "done" && v.pages && v.pages.length) {
    $("#pagesBox").innerHTML = `<h2>描画結果(視覚検査に使用)</h2><p class="muted small">LibreOffice による互換描画です。Office 本体の表示と異なる場合があります。</p><div class="pages">` +
      v.pages.slice(0, 60).map((p, i) => `<figure><img loading="lazy" alt="描画 ${i + 1} 頁" src="/api/results/${d.id}/page/${i + 1}"><figcaption>描画 ${i + 1} 頁</figcaption></figure>`).join("") + "</div>";
  } else $("#pagesBox").innerHTML = "";
  renderFixed();
  $("#fixBtn").disabled = !s.fixable && !(d.meta && d.meta.fixed);
}
function renderFixed() {
  const d = state.current, fx = (d.meta && d.meta.fixed) || [];
  $("#fixedBox").innerHTML = fx.length ? `<h2>修正版ファイル</h2><ul class="plain">` + fx.map(x =>
    `<li><a class="btn" href="/api/results/${d.id}/fixed/${encodeURIComponent(x.output_name)}">${esc(x.output_name)}</a>
     <span class="small muted">${esc(x.created.replace("T", " "))} ・ 適用 ${x.applied_count} 件 ・ エラー ${x.before.by_severity.error}→${x.after.by_severity.error}、警告 ${x.before.by_severity.warning}→${x.after.by_severity.warning}(構造検査)</span></li>`).join("") + "</ul>" : "";
}
function applyFilters() {
  const q = $("#fq").value.toLowerCase(), sev = $("#fsev").value, cat = $("#fcat").value, met = $("#fmet").value,
    st = $("#fst").value, rule = $("#frule").value, fix = $("#ffix").checked;
  LS.set("filters", {fq: $("#fq").value, fsev: sev, fcat: cat, fmet: met, fst: st, frule: rule, ffix: fix});
  let v = state.findings.filter(f => (!sev || f.severity === sev) && (!cat || f.category === cat) && (!met || f.method === met) &&
    (!st || f.status === st) && (!rule || f.rule_id === rule) && (!fix || f.fixable) &&
    (!q || [f.message, f.evidence, f.location_label, f.rule_id, f.title, f.suggestion].join(" ").toLowerCase().includes(q)));
  if (state.sort) {
    const {k, dir} = state.sort;
    const key = {sev: f => SEV_ORDER[f.severity], cat: f => f.category_label, met: f => f.method, rule: f => f.rule_id,
      loc: f => { const n = f.location.slide ?? f.location.paragraph ?? f.location.page; return n != null ? n : f.location_label; }, msg: f => f.message}[k];
    v.sort((a, b) => { const x = key(a), y = key(b); return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ja")) * dir; });
  }
  $$("#ftable th").forEach(th => th.setAttribute("aria-sort", state.sort && state.sort.k === th.dataset.k ? (state.sort.dir > 0 ? "ascending" : "descending") : "none"));
  state.view = v;
  const tb = $("#ftable tbody"); tb.innerHTML = "";
  v.forEach((f, i) => {
    const tr = document.createElement("tr");
    tr.dataset.i = i; tr.setAttribute("aria-selected", "false");
    if (f.status === "excepted") tr.className = "exc";
    tr.innerHTML = `<td class="sev-${f.severity}">${SEV[f.severity]}</td><td>${esc(f.category_label)}</td><td>${f.method === "visual" ? "視覚" : "構造"}</td>
      <td>${esc(f.rule_id)}</td><td>${esc(f.location_label)}</td><td>${esc(f.message)}${f.fixable ? ' <span class="badge">修正可</span>' : ""}</td>`;
    tr.addEventListener("click", () => select(i));
    tb.appendChild(tr);
  });
  $("#fcount").textContent = `${v.length} / ${state.findings.length} 件`;
  if (!v.length) tb.innerHTML = `<tr><td colspan="6" class="muted">該当する検出はありません</td></tr>`;
  state.sel = -1; $("#detail").innerHTML = `<p class="muted">行を選択すると詳細(検出根拠・修正案)を表示します。j / k で移動。</p>`;
}
function select(i) {
  if (i < 0 || i >= state.view.length) return;
  state.sel = i;
  $$("#ftable tbody tr").forEach(tr => tr.setAttribute("aria-selected", String(+tr.dataset.i === i)));
  const tr = $(`#ftable tbody tr[data-i="${i}"]`); tr && tr.scrollIntoView({block: "nearest"});
  const f = state.view[i], L = f.location;
  const pageLink = L.page && state.current.visual && state.current.visual.status === "done"
    ? `<dt>描画画像</dt><dd><img alt="描画 ${L.page} 頁" style="max-width:100%;border:1px solid var(--line)" src="/api/results/${state.current.id}/page/${L.page}"></dd>` : "";
  $("#detail").innerHTML = `<dl>
    <dt>重大度・区分・方法</dt><dd><span class="sev-${f.severity}">${SEV[f.severity]}</span> ・ ${esc(f.category_label)} ・ ${esc(f.method_label)}</dd>
    <dt>ルール</dt><dd>${esc(f.rule_id)} ${esc(f.title)}</dd>
    <dt>検出箇所</dt><dd>${esc(f.location_label)}${L.part ? `<div class="ev muted">${esc(L.part)}</div>` : ""}</dd>
    <dt>内容</dt><dd>${esc(f.message)}</dd>
    <dt>検出根拠</dt><dd class="ev">${esc(f.evidence)}</dd>
    <dt>修正案</dt><dd>${esc(f.suggestion)}${f.fixable ? "<div class='small ok'>自動修正の対象です(「自動修正…」から実行)</div>" : ""}</dd>
    ${f.status === "excepted" ? `<dt>例外</dt><dd>${esc(f.exception_id)}:${esc(f.exception_reason)}</dd>` : ""}
    ${L.xpath ? `<dt>XPath</dt><dd class="ev muted">${esc(L.xpath)}</dd>` : ""}
    ${pageLink}<dt>検出ID</dt><dd class="ev muted">${esc(f.id)}</dd></dl>`;
}

/* ---------------- 自動修正 ---------------- */
async function openFix() {
  const d = state.current;
  try {
    const plan = await api(`/api/results/${d.id}/fix/preview`, {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"});
    state.fixPlan = plan;
    if (!plan.count) { toast("自動修正できる項目はありません"); return; }
    const tb = $("#fixTable tbody"); tb.innerHTML = "";
    for (const a of plan.actions) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td><input type="checkbox" checked data-id="${esc(a.id)}" aria-label="適用する"></td><td>${esc(a.rule_id)}</td><td>${esc(a.location)}</td>
        <td>${esc(a.description)}</td><td class="code">${esc(a.before)}</td><td class="code">${esc(a.after)}</td>`;
      tr.addEventListener("click", e => { if (e.target.tagName !== "INPUT") { const c = $("input", tr); c.checked = !c.checked; } fixCount(); });
      tb.appendChild(tr);
    }
    $("#fixQ").value = ""; fixCount(); $("#fixDlg").showModal();
  } catch (e) { toast(e.message, true); }
}
function fixCount() {
  const all = $$("#fixTable tbody input"), on = all.filter(c => c.checked);
  $("#fixCount").textContent = `${on.length} / ${all.length} 件を適用`;
  $("#fixApply").disabled = !on.length;
}
async function applyFix() {
  const ids = $$("#fixTable tbody input").filter(c => c.checked).map(c => c.dataset.id);
  if (!ids.length) return;
  if (!confirm(`${ids.length} 件の修正を適用した別ファイルを作成します。原本は変更しません。よろしいですか?`)) return;
  $("#fixApply").disabled = true; document.body.classList.add("busy");
  try {
    const r = await api(`/api/results/${state.current.id}/fix/apply`, {method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ids, approved: true})});
    $("#fixDlg").close();
    toast(`修正版を出力しました:${r.output_name}(適用 ${r.applied_count} 件、エラー ${r.before.by_severity.error}→${r.after.by_severity.error})`);
    await openResult(state.current.id); await loadHistory();
  } catch (e) { toast(e.message, true); } finally { $("#fixApply").disabled = false; document.body.classList.remove("busy"); }
}

/* ---------------- ルール ---------------- */
async function loadRulesets(selectName) {
  const list = await api("/api/rulesets");
  const cur = (state.info && state.info.settings.ruleset) || "default";
  const opts = list.map(r => `<option value="${esc(r.name)}">${esc(r.name)}${r.builtin ? "(組み込み)" : ""}${r.valid ? "" : "(不正)"}${r.name === cur ? " ★既定" : ""}</option>`).join("");
  $("#rulesetSel").innerHTML = opts; $("#rsEditSel").innerHTML = opts;
  $("#rulesetSel").value = LS.get("rulesetSel", cur);
  if (!$("#rulesetSel").value) $("#rulesetSel").value = cur;
  $("#rsEditSel").value = selectName || LS.get("rsEdit", "default");
  if (!$("#rsEditSel").value) $("#rsEditSel").value = "default";
}
async function loadRulesTab() {
  await loadRulesets();
  await loadRuleset($("#rsEditSel").value);
  if (!$("#checkTable tbody").children.length) {
    const checks = await api("/api/checks");
    $("#checkTable tbody").innerHTML = checks.map(c => `<tr><td class="code">${esc(c.check)}</td><td>${esc(c.target)}</td><td>${esc((c.doc || "").split("\n")[0])}</td></tr>`).join("");
  }
}
async function loadRuleset(name) {
  LS.set("rsEdit", name);
  const r = await api(`/api/rulesets/${encodeURIComponent(name)}`);
  const draft = LS.get("draft." + name, null);
  $("#yaml").value = draft !== null && draft !== r.text ? draft : r.text;
  if (draft !== null && draft !== r.text) $("#rsMsg").innerHTML = `<span class="muted">未保存の編集内容を復元しました</span>`; else $("#rsMsg").textContent = "";
  $("#rsName").value = r.builtin ? "" : name;
  $("#rsDelBtn").disabled = r.builtin;
  state.rulesCache = r; renderRuleTable();
  $("#excList").innerHTML = r.exceptions.length ? r.exceptions.map(e => `<div>・<b>${esc(e.id)}</b> 対象 ${esc(e.rules.join(", "))}:${esc(e.reason)}</div>`).join("") : `<span class="muted">例外は定義されていません</span>`;
}
function renderRuleTable() {
  const q = $("#ruleQ").value.toLowerCase(), r = state.rulesCache;
  if (!r) return;
  const CAT = {required: "必須", prohibited: "禁止", recommended: "推奨"};
  $("#ruleTable tbody").innerHTML = r.rules.filter(x => !q || (x.id + x.title + x.check).toLowerCase().includes(q)).map(x =>
    `<tr><td class="code">${esc(x.id)}</td><td>${esc(x.target)}${x.method === "visual" ? "(視覚)" : ""}</td><td>${CAT[x.category]}</td><td class="sev-${x.severity}">${SEV[x.severity]}</td><td>${esc(x.title)}</td><td>${x.enabled ? "有効" : "無効"}</td></tr>`).join("");
}
async function validateYaml() {
  const r = await api("/api/rulesets/validate", {method: "POST", body: $("#yaml").value});
  $("#rsMsg").innerHTML = r.valid ? `<span class="ok">OK:ルール ${r.rules} 件・例外 ${r.exceptions} 件</span>${r.warnings.length ? `<div class="small">${r.warnings.map(esc).join("<br>")}</div>` : ""}`
    : `<span class="ng" style="white-space:pre-wrap">${esc(r.error)}</span>`;
  return r.valid;
}
async function saveYaml() {
  const name = $("#rsName").value.trim();
  if (!name) { toast("保存名を入力してください", true); $("#rsName").focus(); return; }
  if (name === "default") { toast("default は組み込みのため上書きできません。別名で保存してください", true); return; }
  if (!(await validateYaml())) return;
  try {
    const r = await api(`/api/rulesets/${encodeURIComponent(name)}`, {method: "PUT", body: $("#yaml").value});
    localStorage.removeItem("dqi.draft." + $("#rsEditSel").value);
    toast(`保存しました:${name}${r.backup ? "(以前の内容はバックアップ済み)" : ""}`);
    await loadRulesets(name); await loadRuleset(name);
  } catch (e) { toast(e.message, true); }
}

/* ---------------- データ管理 ---------------- */
async function loadDataTab() {
  $("#dataDir").textContent = `データ保存先:${state.info ? state.info.data_dir : ""}`;
  const bk = await api("/api/backups");
  $("#bkList").innerHTML = bk.length ? bk.map(b => `<li><a class="btn" href="/api/backups/${encodeURIComponent(b.name)}">${esc(b.name)}</a><span class="small muted">${(b.size / 1024).toFixed(0)} KB</span></li>`).join("") : `<li class="muted">バックアップはありません</li>`;
  const tr = await api("/api/trash");
  $("#trashList").innerHTML = tr.length ? tr.map(t => `<li><span>${esc(t)}</span>${/^(result_|ruleset_)/.test(t) ? `<button data-trash="${esc(t)}">元に戻す</button>` : '<span class="small muted">(復元前の旧データ。バックアップからの復元で戻せます)</span>'}</li>`).join("") : `<li class="muted">ごみ箱は空です</li>`;
  $$("#trashList button").forEach(b => b.addEventListener("click", async () => {
    try { await api(`/api/trash/${encodeURIComponent(b.dataset.trash)}/restore`, {method: "POST"}); toast("元に戻しました"); loadDataTab(); loadHistory(); }
    catch (e) { toast(e.message, true); }
  }));
}

/* ---------------- 初期化 ---------------- */
async function init() {
  const savedTab = LS.get("tab", "inspect");
  applyTheme(LS.get("theme", "auto"));
  $("#themeBtn").addEventListener("click", () => { const t = LS.get("theme", "auto"); applyTheme({auto: "light", light: "dark", dark: "auto"}[t]); });
  $("#helpBtn").addEventListener("click", () => $("#helpDlg").showModal());
  $$(".tabs button").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));
  try { state.info = await api("/api/info"); } catch (e) { toast("サーバーに接続できません: " + e.message, true); return; }
  $("#ver").textContent = "v" + state.info.version;
  $("#renderer").textContent = state.info.renderer ? "描画検査: 利用可" : "描画検査: LibreOffice未検出";
  if (!state.info.renderer) { $("#visualNote").textContent = "LibreOffice が見つからないため、描画検査は「未実施」として記録されます"; }
  $("#visualChk").checked = LS.get("visual", true);
  $("#visualChk").addEventListener("change", () => LS.set("visual", $("#visualChk").checked));
  // 履歴フィルター復元
  const h = LS.get("hist", {});
  $("#histQ").value = h.q || ""; $("#histKind").value = h.k || ""; $("#histData").value = h.d || ""; $("#histSort").value = h.s || "new";
  ["#histQ", "#histKind", "#histData", "#histSort"].forEach(s => $(s).addEventListener("input", renderHistory));
  // ドロップ
  const drop = $("#drop");
  drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("over"); inspectFiles([...e.dataTransfer.files]); });
  drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("#fileInput").click(); } });
  $("#fileInput").addEventListener("change", e => { inspectFiles([...e.target.files]); e.target.value = ""; });
  $("#rulesetSel").addEventListener("change", () => LS.set("rulesetSel", $("#rulesetSel").value));
  // サンプル
  const samples = await api("/api/samples");
  $("#samples").innerHTML = samples.map(s => `<button data-s="${esc(s.name)}">${esc(s.name)}</button>`).join("") || `<span class="muted">サンプルがありません</span>`;
  $$("#samples button").forEach(b => b.addEventListener("click", () => inspectSample(b.dataset.s)));
  // 結果フィルター
  ["#fq", "#fsev", "#fcat", "#fmet", "#fst", "#frule", "#ffix"].forEach(s => $(s).addEventListener("input", applyFilters));
  $$("#ftable th").forEach(th => th.addEventListener("click", () => {
    const k = th.dataset.k; state.sort = state.sort && state.sort.k === k ? {k, dir: -state.sort.dir} : {k, dir: 1};
    LS.set("sort", state.sort); applyFilters();
  }));
  $("#fixBtn").addEventListener("click", openFix);
  $("#fixApply").addEventListener("click", applyFix);
  $("#fixAll").addEventListener("click", () => { $$("#fixTable tbody tr").filter(tr => tr.style.display !== "none").forEach(tr => $("input", tr).checked = true); fixCount(); });
  $("#fixNone").addEventListener("click", () => { $$("#fixTable tbody input").forEach(c => c.checked = false); fixCount(); });
  $("#fixQ").addEventListener("input", () => { const q = $("#fixQ").value.toLowerCase(); $$("#fixTable tbody tr").forEach(tr => tr.style.display = !q || tr.innerText.toLowerCase().includes(q) ? "" : "none"); });
  $("#delBtn").addEventListener("click", async () => {
    const d = state.current;
    if (!confirm(`「${d.file_name}」の検査履歴をごみ箱へ移動します(データ管理タブから元に戻せます)。よろしいですか?`)) return;
    try { await api(`/api/results/${d.id}`, {method: "DELETE"}); toast("ごみ箱へ移動しました"); state.current = null; LS.set("current", null);
      $("#resultView").hidden = true; $("#resultEmpty").hidden = false; loadHistory(); } catch (e) { toast(e.message, true); }
  });
  // ルール
  $("#rsEditSel").addEventListener("change", () => loadRuleset($("#rsEditSel").value));
  $("#ruleQ").addEventListener("input", renderRuleTable);
  $("#rsValidate").addEventListener("click", validateYaml);
  $("#rsSave").addEventListener("click", saveYaml);
  $("#yaml").addEventListener("input", () => LS.set("draft." + $("#rsEditSel").value, $("#yaml").value));
  $("#yaml").addEventListener("keydown", e => { if (e.key === "Tab") { e.preventDefault(); const t = e.target, s = t.selectionStart; t.setRangeText("  ", s, t.selectionEnd, "end"); } });
  $("#rsUseBtn").addEventListener("click", async () => { const n = $("#rsEditSel").value; state.info.settings = await api("/api/settings", {method: "PUT", body: JSON.stringify({ruleset: n})}); toast(`既定のルールセットを「${n}」にしました`); LS.set("rulesetSel", n); loadRulesets(n); });
  $("#rsDelBtn").addEventListener("click", async () => { const n = $("#rsEditSel").value; if (!confirm(`ルールセット「${n}」をごみ箱へ移動します。よろしいですか?`)) return;
    try { await api(`/api/rulesets/${encodeURIComponent(n)}`, {method: "DELETE"}); toast("ごみ箱へ移動しました"); LS.set("rsEdit", "default"); loadRulesTab(); } catch (e) { toast(e.message, true); } });
  // データ管理
  $("#bkBtn").addEventListener("click", async () => { try { const r = await api(`/api/backup?originals=${$("#bkOrig").checked ? 1 : 0}`, {method: "POST"}); toast(`作成しました:${r.name}`); loadDataTab(); } catch (e) { toast(e.message, true); } });
  $("#restoreBtn").addEventListener("click", async () => {
    const f = $("#rsFile").files[0]; if (!f) { toast("バックアップ(ZIP)を選択してください", true); return; }
    if (!confirm("現在の検査履歴・ルールセット・設定をバックアップの内容で置き換えます。現在の状態は自動でバックアップされます。よろしいですか?")) return;
    try { const r = await api("/api/restore?confirm=1", {method: "POST", body: f}); toast(`復元しました(履歴 ${r.results} 件)`); state.info = await api("/api/info"); loadDataTab(); loadHistory(); loadRulesets(); }
    catch (e) { toast(e.message, true); }
  });
  // キーボード
  document.addEventListener("keydown", e => {
    if (e.altKey && /^[1-4]$/.test(e.key)) { e.preventDefault(); showTab(["inspect", "result", "rules", "data"][+e.key - 1]); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === "s" && $("#tab-rules").classList.contains("active")) { e.preventDefault(); saveYaml(); return; }
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (e.key === "Escape" && typing) { document.activeElement.blur(); return; }
    if (typing || document.querySelector("dialog[open]")) return;
    if (!$("#tab-result").classList.contains("active")) return;
    if (e.key === "/") { e.preventDefault(); $("#fq").focus(); }
    else if (e.key === "j") select(Math.min(state.view.length - 1, state.sel + 1));
    else if (e.key === "k") select(Math.max(0, state.sel - 1));
  });
  await loadRulesets();
  await loadHistory();
  const cur = LS.get("current", null);
  if (cur) await openResult(cur);
  showTab(savedTab);
}
init();
