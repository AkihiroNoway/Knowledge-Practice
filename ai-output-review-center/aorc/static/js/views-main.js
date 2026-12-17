/* ダッシュボード・成果物一覧・登録・指摘一覧・評価基準・データ管理・設定 */
"use strict";

/* ---------------------------------------------------------------- ダッシュボード */
async function viewDashboard() {
  const d = await api("GET", "/api/dashboard");
  const sev = d.unresolved_by_severity || {};
  const blocking = (sev.critical || 0) + (sev.major || 0);
  const stat = (k, v, desc, ng) => h("div", { class: "stat" }, h("div", { class: "k" }, k), h("div", { class: "v" + (ng && v ? " ng" : "") }, v), desc ? h("div", { class: "d" }, desc) : null);
  const statusRows = enumList("artifact_statuses").map((s) => ({ ...s, n: d.by_status[s.key] || 0 })).filter((s) => s.n);
  const maxN = Math.max(1, ...statusRows.map((s) => s.n));
  return h("div", null,
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "ダッシュボード"), h("p", { class: "lead" }, "レビュー状況の全体像と、次に対応が必要な成果物")),
      h("div", { class: "toolbar" },
        h("a", { class: "btn btn-primary", href: "#/artifacts/new" }, "成果物を登録 (n)"))),
    d.artifacts_total === 0 ? h("div", { class: "banner banner-ind" },
      "まだ成果物が登録されていません。「成果物を登録」から始めるか、",
      h("a", { href: "#/data" }, "データ管理"), "でサンプルデータを読み込んで操作を確認できます。") : null,
    h("div", { class: "stats" },
      stat("成果物", d.artifacts_total, `実データ ${d.artifacts_real} / サンプル ${d.artifacts_sample}`),
      stat("未解決の致命・重大", blocking, `致命 ${sev.critical || 0} / 重大 ${sev.major || 0}`, true),
      stat("未解決の軽微・参考", (sev.minor || 0) + (sev.info || 0), `軽微 ${sev.minor || 0} / 参考 ${sev.info || 0}`),
      stat("修正済・未検証", d.unverified_fixed, "再レビューで検証が必要"),
      stat("AI・自動の候補", d.candidates, "採否が未決定の指摘候補"),
      stat("実施中のレビュー", d.reviews_in_progress, "完了していないレビュー")),
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, "要対応の成果物"),
        dataTable({
          columns: [
            { label: "成果物", render: (r) => h("span", null, h("span", { class: "title-cell" }, r.title), " ", sampleTag(r.is_sample)) },
            { label: "状態", render: (r) => lbl("artifact_statuses", r.status) },
            { label: "致命・重大", num: true, render: (r) => r.blocking ? h("span", { class: "result-fail" }, r.blocking) : "0" },
            { label: "要検証", num: true, key: "to_verify" },
          ],
          rows: d.attention, onRowClick: (r) => go(`#/artifacts/${r.id}`), empty: "対応待ちの成果物はありません",
        })),
      h("section", { class: "panel" }, h("h2", null, "状態別の成果物"),
        statusRows.length ? h("table", { class: "kv" }, h("tbody", null, statusRows.map((s) =>
          h("tr", null, h("th", null, s.label), h("td", null,
            h("div", { style: "display:flex;gap:10px;align-items:center" },
              h("div", { class: "bar", style: "flex:1" }, h("span", { style: `width:${Math.round(100 * s.n / maxN)}%` })),
              h("span", { class: "nowrap" }, `${s.n}件`))))))) : h("p", { class: "muted" }, "データがありません"),
        h("h2", { style: "margin-top:18px" }, "最近の操作"),
        d.recent_events.length ? h("ul", { class: "event-list" }, d.recent_events.map((e) =>
          h("li", null, h("time", null, fmtDate(e.created_at)), h("span", null,
            e.artifact_id ? h("a", { href: `#/artifacts/${e.artifact_id}` }, truncate(e.artifact_title || "", 24)) : null,
            e.artifact_id ? " — " : "", e.summary)))) : h("p", { class: "muted" }, "操作履歴はありません"))));
}

/* ---------------------------------------------------------------- 成果物一覧 */
const artifactListState = { q: "", type: "", status: "", archived: "0", sort: "updated", order: "desc" };
async function viewArtifacts() {
  const st = artifactListState;
  const rows = await api("GET", "/api/artifacts" + qs({ ...st, sample: sampleMode() }));
  const search = h("input", { type: "search", value: st.q, placeholder: "タイトル・概要・タグ・作成者・AIモデルで検索", "data-search": "1", "aria-label": "成果物を検索" });
  let timer;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value; rerenderKeepFocus("[data-search]"); }, 250); });
  const sel = (key, name, allLabel) => {
    const s = h("select", { "aria-label": allLabel }, h("option", { value: "" }, allLabel), enumList(name).map((o) => h("option", { value: o.key, selected: st[key] === o.key }, o.label)));
    s.addEventListener("change", () => { st[key] = s.value; rerender(); });
    return s;
  };
  const arch = h("select", { "aria-label": "アーカイブ" },
    [["0", "通常"], ["1", "アーカイブ済"], ["all", "すべて"]].map(([v, l]) => h("option", { value: v, selected: st.archived === v }, l)));
  arch.addEventListener("change", () => { st.archived = arch.value; rerender(); });
  return h("div", null,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "成果物"), h("p", { class: "lead" }, "AIが作成した文章・教材・コード・調査報告書などの登録とレビュー状況")),
      h("a", { class: "btn btn-primary", href: "#/artifacts/new" }, "成果物を登録 (n)")),
    h("div", { class: "filters" }, search, sel("type", "artifact_types", "種別: すべて"), sel("status", "artifact_statuses", "状態: すべて"), arch,
      h("span", { class: "count" }, `${rows.length}件`)),
    dataTable({
      columns: [
        { label: "ID", num: true, key: "id" },
        { label: "タイトル", sort: "title", render: (r) => h("span", null, h("span", { class: "title-cell" }, r.title), " ", sampleTag(r.is_sample),
          r.tags ? h("div", { class: "small muted" }, r.tags) : null) },
        { label: "種別", sort: "type", render: (r) => lbl("artifact_types", r.artifact_type) },
        { label: "作成者", key: "author" },
        { label: "最新版 / AIモデル", render: (r) => r.latest_version_no ? h("span", null, `v${r.latest_version_no}`, h("div", { class: "small muted" }, r.latest_ai_model || "")) : h("span", { class: "muted" }, "未登録") },
        { label: "状態", sort: "status", render: (r) => lbl("artifact_statuses", r.status) },
        { label: "未解決", sort: "open", num: true, render: (r) => r.open_count ? h("span", null, r.open_count, r.blocking_count ? h("span", { class: "result-fail small" }, ` (重大以上${r.blocking_count})`) : null) : "0" },
        { label: "候補", num: true, render: (r) => r.candidate_count || "" },
        { label: "更新日時", sort: "updated", render: (r) => h("span", { class: "nowrap small" }, fmtDate(r.updated_at)) },
      ],
      rows, sortState: st, onSort: (k) => { toggleSort(st, k, k === "title" ? "asc" : "desc"); rerender(); },
      onRowClick: (r) => go(`#/artifacts/${r.id}`),
      empty: st.q || st.type || st.status ? "条件に一致する成果物はありません" : "成果物はまだ登録されていません",
    }));
}
async function rerenderKeepFocus(sel) {
  const el = $(sel);
  const pos = el ? el.selectionStart : null;
  await render();
  const n = $(sel);
  if (n) { n.focus(); if (pos !== null && n.setSelectionRange) n.setSelectionRange(pos, pos); }
}

/* ---------------------------------------------------------------- 成果物登録 */
function artifactFields() {
  return [
    { name: "title", label: "タイトル", required: true, placeholder: "例: 新人研修 Git入門 第2章 テキスト" },
    [
      { name: "artifact_type", label: "種別", type: "select", options: enumList("artifact_types") },
      { name: "author", label: "作成者", placeholder: "成果物の作成責任者" },
      { name: "confidentiality", label: "機密区分", type: "select", options: enumList("confidentiality"), default: "internal", hint: "「機密」は外部AI APIへ送信しません" },
    ],
    [
      { name: "purpose", label: "目的・用途", placeholder: "例: 新人研修の自習用テキスト" },
      { name: "audience", label: "対象者", placeholder: "例: IT未経験の新入社員" },
    ],
    { name: "description", label: "概要", type: "textarea", rows: 3 },
    { name: "tags", label: "タグ", placeholder: "カンマ区切り(例: Git, 研修)" },
  ];
}
function versionFields(artifactType) {
  return [
    [
      { name: "version_label", label: "版ラベル", placeholder: "空欄なら v番号" },
      { name: "ai_model", label: "AIモデル", type: "datalist", options: knownModels(), placeholder: "例: claude-opus-5-5" },
      { name: "generated_at", label: "生成日時", type: "datetime-local" },
      { name: "content_format", label: "本文形式", type: "select", options: enumList("content_formats"), default: artifactType === "code" ? "code" : "text" },
    ],
    { name: "content", label: "本文", type: "textarea", required: true, className: "content-input", rows: 14, mono: true, placeholder: "AIが生成した成果物の本文を貼り付けます" },
    { name: "prompt", label: "プロンプト", type: "textarea", rows: 5, className: "code", mono: true, placeholder: "生成に使用したプロンプト(再現性と改善分析に使います)" },
  ];
}
function knownModels() {
  const s = new Set(JSON.parse(localStorage.getItem("aorc.models") || "[]"));
  return Array.from(s).slice(0, 30);
}
function rememberModel(m) {
  if (!m) return;
  const list = [m, ...knownModels().filter((x) => x !== m)].slice(0, 30);
  localStorage.setItem("aorc.models", JSON.stringify(list));
}
function nowLocalInput() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function viewArtifactNew() {
  const criteria = App.meta.criteria.filter((c) => c.active);
  const form = h("form", { novalidate: true });
  const critBox = h("div", { class: "checks" }, criteria.map((c) =>
    h("label", { title: c.description }, h("input", { type: "checkbox", name: "criterion_ids", value: c.id, checked: true }), c.name)));
  const reqArea = h("textarea", { name: "requirements_text", rows: 5, placeholder: "1行に1件。行頭に「完成条件:」「制約:」を付けると区分を設定できます。\n例: 対象者がGitの基本操作(clone/commit/push)を手順どおり実行できる\n完成条件: 演習問題に模範解答と解説がある" });
  appendChildren(form, [
    h("section", { class: "panel" }, h("h2", null, "1. 成果物の基本情報"), artifactFields().map((f) => Array.isArray(f) ? h("div", { class: "field-row" }, f.map((x) => field(x))) : field(f))),
    h("section", { class: "panel" }, h("h2", null, "2. 初版(AI生成物)"),
      h("p", { class: "sub small" }, "本文は後から「バージョン」タブで登録することもできます。"),
      versionFields("document").map((f) => Array.isArray(f) ? h("div", { class: "field-row" }, f.map((x) => field(x, x.name === "generated_at" ? nowLocalInput() : undefined))) : field(f))),
    h("section", { class: "panel" }, h("h2", null, "3. 要求・完成条件(任意)"), reqArea),
    h("section", { class: "panel" }, h("h2", null, "4. 評価基準の選択"), critBox,
      h("p", { class: "hint small muted" }, "評価基準は後から変更できます。独自の基準は「評価基準」画面で追加できます。")),
    h("div", { class: "toolbar" }, h("button", { type: "submit", class: "btn btn-primary" }, "登録する (Ctrl+Enter)"), h("a", { class: "btn", href: "#/artifacts" }, "キャンセル")),
  ]);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const d = readForm(form);
    const payload = {
      title: d.title, artifact_type: d.artifact_type, author: d.author, confidentiality: d.confidentiality,
      purpose: d.purpose, audience: d.audience, description: d.description, tags: d.tags,
      criterion_ids: (d.criterion_ids || []).map(Number),
    };
    if (d.content && d.content.trim()) {
      payload.initial_version = { content: d.content, ai_model: d.ai_model, prompt: d.prompt, generated_at: d.generated_at,
        version_label: d.version_label, content_format: d.content_format, created_by: d.author };
    }
    try {
      const a = await api("POST", "/api/artifacts", payload);
      rememberModel(d.ai_model);
      const lines = (d.requirements_text || "").split("\n").map((s) => s.trim()).filter(Boolean);
      for (const line of lines) {
        let kind = "requirement", text = line;
        const m = line.match(/^(完成条件|制約|要求)\s*[:：]\s*(.+)$/);
        if (m) { kind = { 完成条件: "acceptance", 制約: "constraint", 要求: "requirement" }[m[1]]; text = m[2]; }
        await api("POST", `/api/artifacts/${a.id}/requirements`, { text, kind, priority: "must" });
      }
      toast("成果物を登録しました");
      go(`#/artifacts/${a.id}`);
    } catch (e) {
      if (!markFieldError(form, e)) showError(e);
    }
  });
  return h("div", null, h("div", { class: "page-head" }, h("div", null, h("h1", null, "成果物の登録"),
    h("p", { class: "lead" }, "成果物・初版・要求・評価基準をまとめて登録します(ワークフロー 1〜3)"))), form);
}

/* ---------------------------------------------------------------- 指摘一覧(横断) */
const findingListState = { q: "", status: "unresolved", severity: "", priority: "", source: "", criterion_id: "", sort: "severity", order: "desc" };
async function viewFindings(params) {
  const st = findingListState;
  if (params.query.get("status")) st.status = params.query.get("status");
  const query = { ...st, sample: sampleMode() };
  const rows = await api("GET", "/api/findings" + qs(query));
  const search = h("input", { type: "search", value: st.q, placeholder: "問題内容・該当箇所・根拠・修正案・成果物名で検索", "data-search": "1", "aria-label": "指摘を検索" });
  let timer;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value; rerenderKeepFocus("[data-search]"); }, 250); });
  const sel = (key, options, allLabel) => {
    const s = h("select", { "aria-label": allLabel }, h("option", { value: "" }, allLabel), options.map((o) => h("option", { value: o.key, selected: String(st[key]) === String(o.key) }, o.label)));
    s.addEventListener("change", () => { st[key] = s.value; rerender(); });
    return s;
  };
  const statusOptions = [{ key: "unresolved", label: "未解決(未対応・修正済・再指摘)" }, { key: "closed", label: "完了(検証済・対応不要・不採用)" }, ...enumList("finding_statuses")];
  return h("div", null,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "指摘一覧"), h("p", { class: "lead" }, "全成果物の指摘を横断して検索・絞り込み・並べ替え")),
      h("button", { class: "btn", onclick: () => download("/api/findings.csv" + qs(query)) }, "表示中の指摘をCSV出力")),
    h("div", { class: "filters" }, search,
      sel("status", statusOptions, "状態: すべて"), sel("severity", enumList("severities"), "重大度: すべて"),
      sel("priority", enumList("priorities"), "優先順位: すべて"), sel("source", enumList("review_types"), "指摘元: すべて"),
      sel("criterion_id", App.meta.criteria.map((c) => ({ key: c.id, label: c.name })), "観点: すべて"),
      h("span", { class: "count" }, `${rows.length}件`)),
    findingTable(rows, st, () => rerender(), true));
}
function findingTable(rows, st, onChange, showArtifact) {
  return dataTable({
    columns: [
      { label: "番号", sort: "no", render: (r) => h("span", { class: "mono nowrap" }, fno(r.finding_no)) },
      showArtifact ? { label: "成果物", sort: "artifact", render: (r) => h("span", null, truncate(r.artifact_title, 26), " ", sampleTag(r.is_sample)) } : null,
      { label: "重大度", sort: "severity", render: (r) => sevEl(r.severity) },
      { label: "優先", sort: "priority", render: (r) => h("span", { class: "nowrap" }, r.priority) },
      { label: "観点", render: (r) => r.criterion_name || h("span", { class: "muted" }, "-") },
      { label: "問題内容", render: (r) => h("span", null, truncate(r.problem, 70), h("div", { class: "small muted" }, "該当: " + truncate(r.location, 40))) },
      { label: "指摘元", render: (r) => rtEl(r.source) },
      { label: "検出版", render: (r) => h("span", { class: "nowrap" }, r.found_version_label, r.fixed_version_label ? h("span", { class: "small muted" }, ` → ${r.fixed_version_label}`) : null) },
      { label: "状態", sort: "status", render: (r) => statusEl(r.status) },
    ].filter(Boolean),
    rows, sortState: st,
    onSort: st ? (k) => { toggleSort(st, k, k === "severity" ? "desc" : "asc"); onChange(); } : null,
    onRowClick: (r) => openFindingModal(r.id, onChange),
    empty: "該当する指摘はありません",
  });
}

/* ---------------------------------------------------------------- 評価基準 */
async function viewCriteria() {
  const rows = await api("GET", "/api/criteria");
  const edit = (c) => formModal({
    title: c ? `評価基準の編集: ${c.name}` : "評価基準の追加",
    fields: [
      { name: "name", label: "名称", required: true },
      { name: "description", label: "説明(レビュー時の観点)", type: "textarea", rows: 4 },
      c ? { name: "active", label: "利用", type: "select", options: [{ key: "true", label: "有効" }, { key: "false", label: "無効(新規選択不可)" }] } : null,
    ].filter(Boolean),
    values: c ? { ...c, active: c.active ? "true" : "false" } : {},
    onSubmit: async (d) => {
      if (c) await api("PUT", `/api/criteria/${c.id}`, { ...d, active: d.active === "true" });
      else await api("POST", "/api/criteria", d);
      App.meta = await api("GET", "/api/meta");
      toast("保存しました");
      rerender();
    },
  });
  return h("div", null,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "評価基準"),
      h("p", { class: "lead" }, "既定の8観点に加え、組織・案件固有の観点を追加できます。既定の観点は削除できませんが無効化できます。")),
      h("button", { class: "btn btn-primary", onclick: () => edit(null) }, "評価基準を追加")),
    dataTable({
      columns: [
        { label: "名称", render: (c) => h("span", { class: "title-cell" }, c.name) },
        { label: "説明", render: (c) => c.description },
        { label: "区分", render: (c) => c.is_builtin ? "既定" : "独自" },
        { label: "利用", render: (c) => c.active ? "有効" : h("span", { class: "muted" }, "無効") },
        { label: "", render: (c) => h("button", { class: "btn btn-sm", onclick: () => edit(c) }, "編集") },
      ],
      rows, onRowClick: (c) => edit(c),
    }));
}

/* ---------------------------------------------------------------- データ管理 */
async function viewData() {
  const [backups, dash] = await Promise.all([api("GET", "/api/backups"), api("GET", "/api/dashboard")]);
  const redact = h("input", { type: "checkbox", id: "exp-redact" });
  const withSamples = h("input", { type: "checkbox", id: "exp-samples", checked: true });
  const fileInput = h("input", { type: "file", accept: ".json,application/json", "aria-label": "取り込むJSONファイル" });
  const importAs = h("select", { "aria-label": "取り込み区分" },
    h("option", { value: "keep" }, "ファイル内の区分を維持"), h("option", { value: "real" }, "実データとして取り込む"), h("option", { value: "sample" }, "サンプルとして取り込む"));
  const dbInput = h("input", { type: "file", accept: ".db", "aria-label": "アップロードするバックアップファイル" });

  const doImport = async () => {
    const f = fileInput.files[0];
    if (!f) return toast("JSONファイルを選択してください", "warn");
    let data;
    try { data = JSON.parse(await f.text()); } catch (e) { return toast("JSONとして読み込めません", "error"); }
    const n = (data.artifacts || []).length;
    const ok = await confirmDialog({ title: "データの取り込み", message: [`「${f.name}」から成果物 ${n}件を新規データとして追加します。`, "既存データは変更・削除されません。取り込み前に自動でバックアップを作成します。"], confirmLabel: "取り込む" });
    if (!ok) return;
    try {
      const r = await api("POST", "/api/import", { data, as: importAs.value });
      toast(`取り込みました(成果物 ${r.imported.artifacts}件、指摘 ${r.imported.findings}件)`);
      rerender();
    } catch (e) { showError(e); }
  };
  const doRestore = async (b) => {
    const ok = await confirmDialog({
      title: "バックアップから復元", danger: true, confirmLabel: "復元する", requireText: "復元",
      message: [`現在のデータを「${b.name}」の内容で置き換えます。`, "復元前の状態は自動でバックアップされるため、元に戻すことができます。"],
    });
    if (!ok) return;
    try {
      const r = await api("POST", "/api/backups/restore", { name: b.name });
      App.meta = await api("GET", "/api/meta");
      toast(`復元しました(復元前の状態: ${r.safety_backup})`);
      rerender();
    } catch (e) { showError(e); }
  };
  const doUpload = async () => {
    const f = dbInput.files[0];
    if (!f) return toast("バックアップファイル(.db)を選択してください", "warn");
    try {
      const r = await api("POST", "/api/backups/upload", await f.arrayBuffer(), { raw: true });
      toast(`バックアップ一覧に追加しました: ${r.name}(復元は一覧から実行します)`);
      rerender();
    } catch (e) { showError(e); }
  };
  const loadSample = async () => {
    try {
      const r = await api("POST", "/api/sample/load");
      toast(`サンプルデータを読み込みました(成果物 ${r.imported.artifacts}件)`);
      rerender();
    } catch (e) { showError(e); }
  };
  const deleteSample = async () => {
    const ok = await confirmDialog({ title: "サンプルデータの削除", danger: true, confirmLabel: "削除する",
      message: ["サンプル区分のデータだけを削除します。実データは削除されません。", "削除前に自動でバックアップを作成します。"] });
    if (!ok) return;
    try {
      const r = await api("DELETE", "/api/sample");
      toast(`サンプルを削除しました(成果物 ${r.artifacts}件)`);
      rerender();
    } catch (e) { showError(e); }
  };
  return h("div", null,
    h("div", { class: "page-head" }, h("div", null, h("h1", null, "データ管理"),
      h("p", { class: "lead" }, "エクスポート、取り込み、バックアップと復元、サンプルデータの管理"))),
    h("div", { class: "banner" }, "データ保存先: ", h("code", null, App.meta.data_dir), "(ローカルのSQLiteファイル。外部へは送信しません)"),
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, "エクスポート"),
        h("div", { class: "checks", style: "margin-bottom:10px" },
          h("label", { for: "exp-redact" }, redact, "機密区分の本文・プロンプトを除外する"),
          h("label", { for: "exp-samples" }, withSamples, "サンプルデータを含める")),
        h("div", { class: "toolbar" },
          h("button", { class: "btn btn-primary", onclick: () => download("/api/export.json" + qs({ redact: redact.checked ? "1" : "", samples: withSamples.checked ? "1" : "0" })) }, "全データをJSONで保存"),
          h("button", { class: "btn", onclick: () => download("/api/findings.csv" + qs({ sample: withSamples.checked ? "all" : "real" })) }, "全指摘をCSVで保存"),
          h("button", { class: "btn", onclick: () => download("/api/analytics.md" + qs({ sample: sampleMode() })) }, "分析レポート(Markdown)")),
        h("p", { class: "small muted", style: "margin-top:8px" }, "CSVはExcelで開けるようBOM付きUTF-8で出力します。")),
      h("section", { class: "panel" }, h("h2", null, "取り込み(JSON)"),
        h("p", { class: "small sub" }, "エクスポートしたJSONを新規データとして追加します。既存データの上書き・削除は行いません。"),
        h("div", { class: "toolbar" }, fileInput, importAs, h("button", { class: "btn", onclick: doImport }, "取り込む")))),
    h("section", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", null, "バックアップと復元"),
        h("div", { class: "toolbar" },
          h("button", { class: "btn btn-primary", onclick: async () => { try { const b = await api("POST", "/api/backups"); toast(`作成しました: ${b.name}`); rerender(); } catch (e) { showError(e); } } }, "今すぐバックアップ"))),
      h("p", { class: "small sub" }, "復元・取り込み・削除の前には自動でバックアップを作成します。バックアップファイルは data/backups に保存されます。"),
      dataTable({
        columns: [
          { label: "ファイル名", render: (b) => h("code", null, b.name) },
          { label: "作成理由", render: (b) => ({ manual: "手動", before_restore: "復元前(自動)", before_import: "取り込み前(自動)", before_delete: "削除前(自動)", before_sample_delete: "サンプル削除前(自動)", uploaded: "アップロード" })[b.reason] || b.reason },
          { label: "サイズ", num: true, render: (b) => `${(b.size / 1024).toFixed(1)} KB` },
          { label: "日時", render: (b) => fmtDate(b.modified) },
          { label: "", render: (b) => h("span", { class: "toolbar" },
            h("button", { class: "btn btn-sm", onclick: () => download("/api/backups/download" + qs({ name: b.name })) }, "保存"),
            h("button", { class: "btn btn-sm btn-danger", onclick: () => doRestore(b) }, "復元")) },
        ],
        rows: backups, empty: "バックアップはまだありません",
      }),
      h("div", { class: "toolbar", style: "margin-top:10px" }, h("span", { class: "small sub" }, "別環境のバックアップを追加:"), dbInput, h("button", { class: "btn btn-sm", onclick: doUpload }, "一覧に追加"))),
    h("section", { class: "panel" }, h("h2", null, "サンプルデータ"),
      h("p", { class: "small sub" }, "操作確認用のサンプルです。サンプルは一覧で「サンプル」と表示され、画面上部の「表示データ」で実データと分けて表示できます。"),
      h("p", null, `現在のサンプル成果物: ${dash.artifacts_sample}件`),
      h("div", { class: "toolbar" },
        h("button", { class: "btn", onclick: loadSample, disabled: !App.meta.sample_available || dash.artifacts_sample > 0 }, "サンプルを読み込む"),
        h("button", { class: "btn btn-danger", onclick: deleteSample, disabled: dash.artifacts_sample === 0 }, "サンプルを削除"))));
}

/* ---------------------------------------------------------------- 設定 */
async function viewSettings() {
  const s = await api("GET", "/api/settings");
  const ai = App.meta.ai;
  const form = h("form", { novalidate: true },
    field({ name: "reviewer_name", label: "レビュアー名(既定)", hint: "独立レビューの開始時と操作履歴の記録に使います" }, s.reviewer_name),
    field({ name: "ai_model", label: "AI補助レビューのモデル", hint: `空欄なら ${ai.default_model}(環境変数 AORC_AI_MODEL で変更可)` }, s.ai_model),
    h("button", { type: "submit", class: "btn btn-primary" }, "保存"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("PUT", "/api/settings", readForm(form));
      App.meta = await api("GET", "/api/meta");
      toast("設定を保存しました");
    } catch (err) { if (!markFieldError(form, err)) showError(err); }
  });
  const themeSel = h("select", { "aria-label": "テーマ" }, [["auto", "OSの設定に合わせる"], ["light", "ライト"], ["dark", "ダーク"]].map(([v, l]) => h("option", { value: v, selected: (localStorage.getItem("aorc.theme") || "auto") === v }, l)));
  themeSel.addEventListener("change", () => { localStorage.setItem("aorc.theme", themeSel.value); applyTheme(); });
  const fsSel = h("select", { "aria-label": "文字サイズ" }, [["small", "小"], ["medium", "標準"], ["large", "大"]].map(([v, l]) => h("option", { value: v, selected: (localStorage.getItem("aorc.fs") || "medium") === v }, l)));
  fsSel.addEventListener("change", () => { localStorage.setItem("aorc.fs", fsSel.value); applyTheme(); });
  return h("div", null,
    h("div", { class: "page-head" }, h("h1", null, "設定")),
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, "レビュー設定"), form),
      h("section", { class: "panel" }, h("h2", null, "表示"),
        h("table", { class: "kv" }, h("tbody", null,
          h("tr", null, h("th", null, "テーマ"), h("td", null, themeSel)),
          h("tr", null, h("th", null, "文字サイズ"), h("td", null, fsSel)))),
        h("p", { class: "small muted", style: "margin-top:8px" }, "表示設定はこのブラウザにのみ保存されます。"))),
    h("section", { class: "panel" }, h("h2", null, "AI補助レビュー(外部API)"),
      h("table", { class: "kv" }, h("tbody", null,
        h("tr", null, h("th", null, "状態"), h("td", null, ai.available ? h("span", { class: "result-pass" }, "利用可能") : h("span", { class: "result-warn" }, "無効"))),
        h("tr", null, h("th", null, "SDK"), h("td", null, ai.sdk_installed ? "anthropic パッケージ導入済" : "未導入(pip install anthropic)")),
        h("tr", null, h("th", null, "認証情報"), h("td", null, ai.credentials_configured ? "設定済(値は表示しません)" : "未設定")))),
      h("p", { class: "small sub", style: "margin-top:8px" },
        "APIを使わない場合も、「AI補助」で生成したプロンプトを任意のAIに貼り付け、回答(JSON)を取り込めます。APIキーは環境変数で渡し、本アプリのDBやエクスポートには保存しません。API利用には料金が発生します。")),
    h("section", { class: "panel" }, h("h2", null, "このアプリについて"),
      h("p", null, `${App.meta.app} ${App.meta.version}`),
      h("button", { class: "btn", onclick: showShortcuts }, "キーボードショートカット一覧")));
}
