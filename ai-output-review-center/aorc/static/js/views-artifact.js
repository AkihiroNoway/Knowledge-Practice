/* 成果物詳細(ワークフロー8工程)・レビュー作業画面・指摘詳細・AI補助 */
"use strict";

const TABS = [
  ["overview", "概要"],
  ["versions", "バージョン"],
  ["requirements", "要求・完成条件"],
  ["criteria", "評価基準"],
  ["reviews", "レビュー"],
  ["findings", "指摘"],
  ["diff", "差分"],
  ["decision", "完成判定"],
  ["history", "履歴"],
];
// ワークフロー工程 → 対応するタブ
const STEP_TAB = { register: "versions", requirements: "requirements", criteria: "criteria", findings: "reviews",
  severity: "findings", diff: "diff", rereview: "reviews", decision: "decision" };

async function viewArtifact(params) {
  const id = Number(params.id);
  const tab = params.query.get("tab") || "overview";
  const d = await api("GET", `/api/artifacts/${id}`);
  const a = d.artifact;
  const base = `#/artifacts/${id}`;
  const counts = { versions: d.versions.length, requirements: d.requirements.length, criteria: d.criteria.length,
    reviews: d.reviews.length, findings: d.findings.filter((f) => !["rejected"].includes(f.status)).length };
  const wf = d.workflow;
  const workflow = h("nav", { class: "workflow", "aria-label": "レビューワークフロー" }, wf.steps.map((s) =>
    h("a", { class: `step ${s.state}${wf.current === s.no ? " current" : ""}`, href: `${base}?tab=${STEP_TAB[s.key]}`, title: s.detail },
      h("div", { class: "no" }, `${s.no}`), h("div", { class: "name" }, s.name), h("div", { class: "detail" }, s.detail))));
  const tabs = h("div", { class: "tabs", role: "tablist" }, TABS.map(([k, l], i) =>
    h("a", { href: `${base}?tab=${k}`, class: k === tab ? "active" : "", role: "tab", "aria-selected": k === tab ? "true" : "false", title: `${i + 1} キー` },
      l, counts[k] !== undefined ? h("span", { class: "cnt" }, counts[k]) : null)));
  const renderers = { overview: tabOverview, versions: tabVersions, requirements: tabRequirements, criteria: tabCriteria,
    reviews: tabReviews, findings: tabFindings, diff: tabDiff, decision: tabDecision, history: tabHistory };
  const body = await (renderers[tab] || tabOverview)(d, params);
  return h("div", null,
    h("div", { class: "page-head" },
      h("div", null,
        h("div", { class: "small muted" }, h("a", { href: "#/artifacts" }, "成果物"), ` / ID ${a.id}`),
        h("h1", null, a.title, " ", sampleTag(a.is_sample)),
        h("p", { class: "lead" }, `${lbl("artifact_types", a.artifact_type)} ・ 状態: ${lbl("artifact_statuses", a.status)} ・ 機密区分: ${lbl("confidentiality", a.confidentiality)}`)),
      h("div", { class: "toolbar" },
        h("button", { class: "btn", onclick: () => download(`/api/artifacts/${id}/report.md`) }, "レビュー報告書(MD)"),
        h("button", { class: "btn", onclick: () => download(`/api/artifacts/${id}/export.json`) }, "JSON出力"))),
    workflow, tabs, body);
}

/* ---------------------------------------------------------------- 概要 */
function tabOverview(d) {
  const a = d.artifact;
  const latest = d.versions[d.versions.length - 1];
  const editArtifact = () => formModal({
    title: "成果物情報の編集", fields: [...artifactFields(),
      [{ name: "status", label: "状態(通常は自動更新)", type: "select", options: enumList("artifact_statuses") },
        { name: "archived", label: "アーカイブ", type: "select", options: [{ key: "false", label: "通常" }, { key: "true", label: "アーカイブ済" }] }]],
    values: { ...a, archived: a.archived ? "true" : "false" }, wide: true,
    onSubmit: async (v) => { await api("PUT", `/api/artifacts/${a.id}`, { ...v, archived: v.archived === "true" }); toast("保存しました"); rerender(); },
  });
  const del = async () => {
    const t = await confirmDialog({ title: "成果物の削除", danger: true, confirmLabel: "削除する", requireText: a.title,
      message: ["この成果物と、すべてのバージョン・レビュー・指摘・判定を削除します。", "削除前に自動でバックアップを作成するため、「データ管理」から復元できます。通常はアーカイブをお勧めします。"] });
    if (!t) return;
    try { const r = await api("DELETE", `/api/artifacts/${a.id}`, { confirm_title: t }); toast(`削除しました(バックアップ: ${r.safety_backup})`); go("#/artifacts"); } catch (e) { showError(e); }
  };
  const g = d.gate;
  const nextStep = d.workflow.steps.find((s) => s.no === d.workflow.current);
  const indep = d.reviews.filter((r) => r.review_type === "independent");
  const ref = d.reviews.filter((r) => r.review_type !== "independent");
  return h("div", null,
    nextStep ? h("div", { class: "banner banner-ind" }, `次の作業: ${nextStep.no}. ${nextStep.name} — `,
      h("a", { href: `#/artifacts/${a.id}?tab=${STEP_TAB[nextStep.key]}` }, "この工程を開く")) : null,
    h("div", { class: "grid-2" },
      h("section", { class: "panel" },
        h("div", { class: "panel-head" }, h("h2", null, "成果物情報"), h("button", { class: "btn btn-sm", onclick: editArtifact }, "編集")),
        h("table", { class: "kv" }, h("tbody", null,
          [["作成者", a.author], ["目的・用途", a.purpose], ["対象者", a.audience], ["概要", a.description], ["タグ", a.tags],
            ["区分", a.is_sample ? "サンプルデータ" : "実データ"], ["登録日時", fmtDate(a.created_at)], ["更新日時", fmtDate(a.updated_at)]]
            .map(([k, v]) => h("tr", null, h("th", null, k), h("td", { class: "pre" }, v || h("span", { class: "muted" }, "-"))))))),
      h("section", { class: "panel" }, h("h2", null, "最新版"),
        latest ? h("table", { class: "kv" }, h("tbody", null,
          [["版", latest.version_label], ["AIモデル", latest.ai_model], ["生成日時", fmtDate(latest.generated_at)], ["作成者", latest.created_by],
            ["変更内容", latest.change_note], ["文字数", `${latest.content_length}文字`]]
            .map(([k, v]) => h("tr", null, h("th", null, k), h("td", { class: "pre" }, v || h("span", { class: "muted" }, "-"))))))
          : h("p", { class: "muted" }, "バージョンが未登録です"),
        h("h2", { style: "margin-top:14px" }, "完成判定条件"),
        h("ul", { class: "list-plain" }, g.checks.map((c) => h("li", null, gateMark(c.status), " ", c.label, h("span", { class: "small muted" }, ` — ${c.detail}`)))))),
    h("section", { class: "panel" }, h("h2", null, "レビュー履歴(独立レビューと参考評価を区別)"),
      h("div", { class: "grid-2" },
        h("div", null, h("h3", null, "独立レビュー(完成判定の根拠)"), reviewMiniList(indep)),
        h("div", null, h("h3", null, "AI自己評価・AI補助・自動チェック(参考)"), reviewMiniList(ref)))),
    h("div", { class: "toolbar" }, h("button", { class: "btn btn-danger", onclick: del }, "成果物を削除")));
}
function gateMark(st) {
  return h("span", { class: `result-${st} nowrap` }, { pass: "充足", fail: "未充足", warn: "要確認" }[st]);
}
function reviewMiniList(list) {
  if (!list.length) return h("p", { class: "muted" }, "なし");
  return h("ul", { class: "list-plain" }, list.map((r) => h("li", null,
    h("a", { href: `#/reviews/${r.id}` }, `第${r.round_no}回 v${r.version_no}`), " ", rtEl(r.review_type), " ",
    r.reviewer, " ・ ", r.verdict ? lbl("review_verdicts", r.verdict) : (r.status === "completed" ? "完了" : "実施中"),
    ` ・ 指摘${r.finding_count}件`)));
}

/* ---------------------------------------------------------------- バージョン */
async function tabVersions(d, params) {
  const a = d.artifact;
  const vs = d.versions;
  const selNo = Number(params.query.get("v")) || (vs.length ? vs[vs.length - 1].version_no : 0);
  const sel = vs.find((v) => v.version_no === selNo);
  const full = sel ? await api("GET", `/api/versions/${sel.id}`) : null;
  const unresolved = d.findings.filter((f) => ["open", "reopened"].includes(f.status));
  const addVersion = () => {
    const fixBox = unresolved.length ? h("div", { class: "panel", style: "margin:0" }, h("h3", null, "この版で修正した指摘(修正済・未検証になります)"),
      h("div", null, unresolved.map((f) => h("label", { style: "display:block" },
        h("input", { type: "checkbox", name: "fixed_finding_ids", value: f.id }), " ", fno(f.finding_no), " ", sevEl(f.severity), " ", truncate(f.problem, 60))))) : null;
    const prev = vs[vs.length - 1];
    formModal({
      title: "新しいバージョン(修正版)の登録", wide: true, submitLabel: "登録",
      fields: [...versionFields(a.artifact_type), { name: "change_note", label: "変更内容", type: "textarea", rows: 3, placeholder: "何をどう修正したか" }],
      values: prev ? { ai_model: prev.ai_model, content_format: prev.content_format, generated_at: nowLocalInput(), content: full && full.version_no === prev.version_no ? full.content : "" } : { generated_at: nowLocalInput() },
      extra: fixBox,
      onSubmit: async (v) => {
        const r = await api("POST", `/api/artifacts/${a.id}/versions`, { ...v, fixed_finding_ids: (v.fixed_finding_ids || []).map(Number), created_by: a.author });
        rememberModel(v.ai_model);
        toast(`${r.version_label} を登録しました`);
        go(`#/artifacts/${a.id}?tab=versions&v=${r.version_no}`);
      },
    });
  };
  const editMeta = () => formModal({
    title: `${sel.version_label} の情報を編集`, wide: true,
    intro: h("p", { class: "small sub" }, "レビュー済みの版は本文を変更できません(記録の改ざん防止)。修正は新しいバージョンとして登録してください。"),
    fields: [[{ name: "version_label", label: "版ラベル" }, { name: "ai_model", label: "AIモデル" }, { name: "generated_at", label: "生成日時", type: "datetime-local" }],
      { name: "prompt", label: "プロンプト", type: "textarea", rows: 6, className: "code" }, { name: "change_note", label: "変更内容", type: "textarea", rows: 3 }],
    values: { ...full, generated_at: (full.generated_at || "").slice(0, 16) },
    onSubmit: async (v) => { await api("PUT", `/api/versions/${sel.id}`, v); toast("保存しました"); rerender(); },
  });
  const delVersion = async () => {
    if (!(await confirmDialog({ title: "バージョンの削除", danger: true, confirmLabel: "削除", message: `${sel.version_label} を削除します。レビュー済みの版は削除できません。` }))) return;
    try { await api("DELETE", `/api/versions/${sel.id}`); toast("削除しました"); go(`#/artifacts/${a.id}?tab=versions`); } catch (e) { showError(e); }
  };
  return h("div", null,
    h("div", { class: "panel-head" }, h("h2", null, "バージョン一覧"), h("button", { class: "btn btn-primary", onclick: addVersion }, vs.length ? "修正版を登録" : "初版を登録")),
    dataTable({
      columns: [
        { label: "版", render: (v) => h("strong", null, v.version_label) },
        { label: "AIモデル", key: "ai_model" },
        { label: "生成日時", render: (v) => fmtDate(v.generated_at) },
        { label: "作成者", key: "created_by" },
        { label: "変更内容", render: (v) => truncate(v.change_note, 60) },
        { label: "文字数", num: true, render: (v) => v.content_length },
      ],
      rows: vs, onRowClick: (v) => go(`#/artifacts/${a.id}?tab=versions&v=${v.version_no}`),
      rowClass: (v) => (v.version_no === selNo ? "hl" : ""), empty: "バージョンが未登録です。「初版を登録」からAI生成物を登録してください。",
    }),
    full ? h("section", { class: "panel", style: "margin-top:16px" },
      h("div", { class: "panel-head" }, h("h2", null, `${full.version_label} の本文`),
        h("div", { class: "toolbar" },
          h("a", { class: "btn btn-sm", href: `#/artifacts/${a.id}?tab=reviews&new=${full.id}` }, "この版をレビュー"),
          h("button", { class: "btn btn-sm", onclick: editMeta }, "情報を編集"),
          h("button", { class: "btn btn-sm btn-danger", onclick: delVersion }, "削除"))),
      h("details", { open: false, style: "margin-bottom:10px" }, h("summary", null, "プロンプト"),
        h("div", { class: "prompt-box" }, full.prompt || "(未記録)")),
      codeView(full.content)) : null);
}
function codeView(content, onLineClick) {
  const lines = (content || "").replace(/\r\n?/g, "\n").split("\n");
  return h("div", { class: "code-view" }, h("table", null, h("tbody", null, lines.map((l, i) => {
    const tr = h("tr", { dataset: { line: i + 1 } }, h("td", { class: "ln", title: onLineClick ? "クリックで該当箇所に設定" : null }, i + 1), h("td", null, l || " "));
    if (onLineClick) tr.firstChild.addEventListener("click", () => onLineClick(i + 1, l, tr));
    return tr;
  }))));
}

/* ---------------------------------------------------------------- 要求・完成条件 */
function tabRequirements(d) {
  const a = d.artifact;
  const fields = [[{ name: "kind", label: "区分", type: "select", options: enumList("requirement_kinds") },
    { name: "priority", label: "重要度", type: "select", options: enumList("requirement_priorities"), hint: "「必須」が完成判定の条件になります" }],
    { name: "text", label: "内容", type: "textarea", rows: 3, required: true },
    { name: "verification", label: "確認方法", type: "textarea", rows: 2, placeholder: "どうやって充足を確認するか(例: 手順どおり実行し期待結果と一致)" }];
  const edit = (r) => formModal({
    title: r ? "要求・完成条件の編集" : "要求・完成条件の追加", fields, values: r || { kind: "requirement", priority: "must" },
    onSubmit: async (v) => {
      if (r) await api("PUT", `/api/requirements/${r.id}`, v); else await api("POST", `/api/artifacts/${a.id}/requirements`, v);
      toast("保存しました"); rerender();
    },
  });
  const del = async (r) => {
    if (!(await confirmDialog({ title: "要求の削除", danger: true, confirmLabel: "削除", message: r.text }))) return;
    try { await api("DELETE", `/api/requirements/${r.id}`); rerender(); } catch (e) { showError(e); }
  };
  return h("div", null,
    h("div", { class: "panel-head" }, h("div", null, h("h2", null, "要求・完成条件"),
      h("p", { class: "small sub" }, "依頼内容(要求)と、完成とみなす条件(完成条件)、守るべき制約を登録します。独立レビューで1件ずつ充足を判定します。")),
      h("button", { class: "btn btn-primary", onclick: () => edit(null) }, "追加")),
    dataTable({
      columns: [
        { label: "区分", render: (r) => lbl("requirement_kinds", r.kind) },
        { label: "重要度", render: (r) => r.priority === "must" ? h("strong", null, "必須") : lbl("requirement_priorities", r.priority) },
        { label: "内容", render: (r) => h("span", { class: "pre" }, r.text) },
        { label: "確認方法", render: (r) => h("span", { class: "pre small" }, r.verification) },
        { label: "", render: (r) => h("span", { class: "toolbar" }, h("button", { class: "btn btn-sm", onclick: () => edit(r) }, "編集"), h("button", { class: "btn btn-sm btn-danger", onclick: () => del(r) }, "削除")) },
      ],
      rows: d.requirements, empty: "要求・完成条件が未登録です(完成判定には1件以上必要です)",
    }));
}

/* ---------------------------------------------------------------- 評価基準の選択 */
function tabCriteria(d) {
  const a = d.artifact;
  const selected = new Set(d.criteria.map((c) => c.id));
  const all = App.meta.criteria.filter((c) => c.active || selected.has(c.id));
  const form = h("form", null,
    h("div", null, all.map((c) => h("label", { style: "display:grid;grid-template-columns:auto 10em 1fr;gap:10px;padding:6px 0;border-bottom:1px solid var(--border)" },
      h("input", { type: "checkbox", name: "criterion_ids", value: c.id, checked: selected.has(c.id) }),
      h("strong", null, c.name), h("span", { class: "small sub" }, c.description)))),
    h("div", { class: "toolbar", style: "margin-top:12px" },
      h("button", { type: "submit", class: "btn btn-primary" }, "選択を保存"),
      h("button", { type: "button", class: "btn", onclick: () => $all("input[type=checkbox]", form).forEach((x) => { x.checked = true; }) }, "すべて選択"),
      h("a", { class: "btn btn-ghost", href: "#/criteria" }, "評価基準を追加・編集")));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("PUT", `/api/artifacts/${a.id}/criteria`, { criterion_ids: (readForm(form).criterion_ids || []).map(Number) });
      toast("評価基準を保存しました"); rerender();
    } catch (err) { showError(err); }
  });
  return h("section", { class: "panel" }, h("h2", null, "評価基準の選択"),
    h("p", { class: "small sub" }, "この成果物で評価する観点を選びます。選択した観点はすべて独立レビューで評点(1〜5)を付ける必要があります。"), form);
}

/* ---------------------------------------------------------------- レビュー一覧・開始 */
function tabReviews(d, params) {
  const a = d.artifact;
  const vs = d.versions;
  const start = (presetVid, type) => {
    if (!vs.length) return toast("先にバージョンを登録してください", "warn");
    formModal({
      title: "レビューの開始", submitLabel: "開始",
      intro: h("div", { class: "banner banner-ind small" }, "完成判定の根拠になるのは「独立レビュー」(人による第三者レビュー)だけです。AI自己評価・AI補助・自動チェックは参考情報として区別して記録します。"),
      fields: [[{ name: "version_id", label: "対象バージョン", type: "select", options: vs.slice().reverse().map((v) => ({ key: v.id, label: `${v.version_label}${v.ai_model ? " / " + v.ai_model : ""}` })) },
        { name: "review_type", label: "種別", type: "select", options: enumList("review_types").filter((t) => t.key !== "rule") }],
        { name: "reviewer", label: "レビュアー", placeholder: "独立レビューでは必須", hint: "AI自己評価の場合は空欄でモデル名を記録します" }],
      values: { version_id: presetVid || vs[vs.length - 1].id, review_type: type || "independent", reviewer: App.meta.settings.reviewer_name },
      onSubmit: async (v) => { const r = await api("POST", `/api/artifacts/${a.id}/reviews`, { ...v, version_id: Number(v.version_id) }); go(`#/reviews/${r.id}`); },
    });
  };
  if (params.query.get("new")) setTimeout(() => start(Number(params.query.get("new"))), 0);
  const latest = vs[vs.length - 1];
  const ruleCheck = async () => {
    if (!latest) return toast("先にバージョンを登録してください", "warn");
    try {
      const r = await api("POST", `/api/artifacts/${a.id}/rule-check`, { version_id: latest.id });
      toast(`自動ルールチェック: ${r.findings.length}件の候補を検出しました`);
      go(`#/reviews/${r.id}`);
    } catch (e) { showError(e); }
  };
  return h("div", null,
    h("div", { class: "panel-head" }, h("h2", null, "レビュー"),
      h("div", { class: "toolbar" },
        h("button", { class: "btn btn-primary", onclick: () => start() }, "独立レビューを開始"),
        h("button", { class: "btn", onclick: () => latest ? openAiAssist(d, latest) : toast("先にバージョンを登録してください", "warn") }, "AI補助・AI自己評価"),
        h("button", { class: "btn", onclick: ruleCheck, title: "外部APIを使わない機械的チェック" }, "自動ルールチェック"))),
    latest && latest.version_no > 1 && !d.reviews.some((r) => r.version_id === latest.id && r.review_type === "independent")
      ? h("div", { class: "banner banner-warn" }, `最新版 ${latest.version_label} は再レビューが必要です。前回までの指摘の修正状況を検証してください。 `,
        h("button", { class: "btn btn-sm btn-primary", onclick: () => start(latest.id, "independent") }, "再レビューを開始")) : null,
    dataTable({
      columns: [
        { label: "種別", render: (r) => rtEl(r.review_type) },
        { label: "回", num: true, render: (r) => `第${r.round_no}回` },
        { label: "対象版", render: (r) => `v${r.version_no}` },
        { label: "レビュアー", key: "reviewer" },
        { label: "判定", render: (r) => r.verdict ? h("span", { class: r.verdict === "pass" ? "result-pass" : r.verdict === "fail" ? "result-fail" : "result-warn" }, lbl("review_verdicts", r.verdict)) : h("span", { class: "muted" }, "-") },
        { label: "指摘", num: true, key: "finding_count" },
        { label: "平均評点", num: true, render: (r) => { const s = r.scores.filter((x) => x.score != null); return s.length ? (s.reduce((t, x) => t + x.score, 0) / s.length).toFixed(1) : "-"; } },
        { label: "状態", render: (r) => r.status === "completed" ? "完了" : h("strong", null, "実施中") },
        { label: "開始", render: (r) => h("span", { class: "small nowrap" }, fmtDate(r.started_at)) },
      ],
      rows: d.reviews.slice().reverse(), onRowClick: (r) => go(`#/reviews/${r.id}`), empty: "レビューはまだありません",
    }));
}

/* ---------------------------------------------------------------- 指摘(成果物内) */
const artFindingState = { sort: "severity", order: "desc", status: "", severity: "" };
async function tabFindings(d) {
  const st = artFindingState;
  const rows = await api("GET", "/api/findings" + qs({ artifact_id: d.artifact.id, sort: st.sort, order: st.order, status: st.status, severity: st.severity }));
  const sel = (key, options, allLabel) => {
    const s = h("select", { "aria-label": allLabel }, h("option", { value: "" }, allLabel), options.map((o) => h("option", { value: o.key, selected: st[key] === o.key }, o.label)));
    s.addEventListener("change", () => { st[key] = s.value; rerender(); });
    return s;
  };
  return h("div", null,
    h("div", { class: "filters" },
      sel("status", [{ key: "unresolved", label: "未解決" }, { key: "closed", label: "完了" }, ...enumList("finding_statuses")], "状態: すべて"),
      sel("severity", enumList("severities"), "重大度: すべて"),
      h("span", { class: "count" }, `${rows.length}件`),
      h("button", { class: "btn btn-sm", onclick: () => download("/api/findings.csv" + qs({ artifact_id: d.artifact.id })) }, "CSV出力")),
    h("p", { class: "small sub" }, "指摘の追加はレビュー作業画面から行います。行を選ぶと詳細の確認・重大度と優先順位の変更・対応状況の更新ができます。"),
    findingTable(rows, st, () => rerender(), false));
}

/* ---------------------------------------------------------------- 差分 */
async function tabDiff(d, params) {
  const vs = d.versions;
  if (vs.length < 2) return h("div", { class: "panel" }, h("p", { class: "muted" }, "差分を表示するには2つ以上のバージョンが必要です。修正版を「バージョン」タブから登録してください。"));
  const fromId = Number(params.query.get("from")) || vs[vs.length - 2].id;
  const toId = Number(params.query.get("to")) || vs[vs.length - 1].id;
  const ignoreWs = params.query.get("ws") === "1";
  const mode = params.query.get("mode") || localStorage.getItem("aorc.diffmode") || "split";
  const r = await api("GET", "/api/diff" + qs({ from: fromId, to: toId, ignore_ws: ignoreWs ? "1" : "" }));
  const nav = (o) => {
    const p = { tab: "diff", from: fromId, to: toId, ws: ignoreWs ? "1" : "", mode, ...o };
    go(`#/artifacts/${d.artifact.id}` + qs(p));
  };
  const vsel = (cur, key) => {
    const s = h("select", { "aria-label": key === "from" ? "比較元" : "比較先" }, vs.map((v) => h("option", { value: v.id, selected: v.id === cur }, `${v.version_label}${v.ai_model ? " / " + v.ai_model : ""}`)));
    s.addEventListener("change", () => nav({ [key]: Number(s.value) }));
    return s;
  };
  const modeSel = h("select", { "aria-label": "表示形式" }, [["split", "左右並列"], ["unified", "一列"]].map(([k, l]) => h("option", { value: k, selected: mode === k }, l)));
  modeSel.addEventListener("change", () => { localStorage.setItem("aorc.diffmode", modeSel.value); nav({ mode: modeSel.value }); });
  const ws = h("input", { type: "checkbox", checked: ignoreWs, id: "diff-ws" });
  ws.addEventListener("change", () => nav({ ws: ws.checked ? "1" : "" }));
  const relevant = r.findings.filter((f) => f.fixed_in_version_id === r.to.id || (f.found_version_no <= r.from.version_no && !["verified", "wont_fix"].includes(f.status)));
  const s = r.stats;
  return h("div", null,
    h("div", { class: "filters" }, "比較元", vsel(fromId, "from"), "→ 比較先", vsel(toId, "to"), modeSel,
      h("label", { for: "diff-ws", class: "small" }, ws, " 空白の違いを無視"),
      h("button", { class: "btn btn-sm", onclick: () => download("/api/diff.txt" + qs({ from: fromId, to: toId })) }, "diff形式で保存")),
    h("div", { class: "diff-stats" },
      h("span", { class: "ins-c" }, `追加 ${s.added}行`), h("span", { class: "del-c" }, `削除 ${s.removed}行`),
      h("span", null, `変更 ${s.changed}行`), h("span", { class: "muted" }, `変更なし ${s.unchanged}行`), h("span", null, `類似度 ${s.similarity}%`),
      r.prompt_changed ? h("span", { class: "result-warn" }, "プロンプトも変更されています") : h("span", { class: "muted" }, "プロンプト変更なし")),
    h("div", { class: "grid-2", style: "margin-bottom:12px" },
      h("div", { class: "small" }, h("strong", null, `${r.from.version_label}`), ` ${r.from.ai_model || ""} ${fmtDate(r.from.generated_at)}`),
      h("div", { class: "small" }, h("strong", null, `${r.to.version_label}`), ` ${r.to.ai_model || ""} ${fmtDate(r.to.generated_at)}`, r.to.change_note ? h("div", { class: "sub pre" }, "変更内容: " + r.to.change_note) : null)),
    diffView(r.rows, mode),
    relevant.length ? h("section", { class: "panel", style: "margin-top:16px" }, h("h2", null, "関連する指摘(修正確認用)"),
      h("p", { class: "small sub" }, "比較先の版で修正済とされた指摘と、比較元までに検出され未完了の指摘です。差分と照らして再レビューで検証してください。"),
      findingTable(relevant, null, () => rerender(), false)) : null,
    r.prompt_changed ? h("details", { class: "panel", style: "margin-top:16px" }, h("summary", null, "プロンプトの差分を表示"),
      diffPrompt(r.from.prompt, r.to.prompt)) : null);
}
function diffPrompt(a, b) {
  const box = h("div", null, h("p", { class: "muted" }, "読み込み中…"));
  // サーバーの差分APIはバージョン本文用のため、プロンプトは簡易に左右表示する
  clear(box).appendChild(h("div", { class: "grid-2" }, h("div", { class: "prompt-box" }, a || "(なし)"), h("div", { class: "prompt-box" }, b || "(なし)")));
  return box;
}
function segs(list) {
  return (list || []).map(([t, s]) => t === "equal" ? document.createTextNode(s) : h("span", { class: `seg-${t}` }, s));
}
function diffView(rows, mode) {
  const CONTEXT = 3;
  // 変更箇所の前後 CONTEXT 行以外の連続する変更なし行は折りたたむ
  const keep = rows.map(() => false);
  rows.forEach((r, i) => { if (r.type !== "equal") for (let k = Math.max(0, i - CONTEXT); k <= Math.min(rows.length - 1, i + CONTEXT); k++) keep[k] = true; });
  const tbody = h("tbody");
  let i = 0;
  const cols = mode === "split" ? 6 : 4;
  const rowEl = (r) => {
    if (mode === "split") {
      const aCell = r.type === "replace" ? h("td", { class: "a" }, segs(r.a_seg)) : h("td", { class: "a" }, r.a ?? "");
      const bCell = r.type === "replace" ? h("td", { class: "b" }, segs(r.b_seg)) : h("td", { class: "b" }, r.b ?? "");
      return h("tr", { class: r.type },
        h("td", { class: "ln" }, r.a_no ?? ""), h("td", { class: "mk mk-a" }, r.type === "delete" || r.type === "replace" ? "-" : ""), aCell,
        h("td", { class: "ln" }, r.b_no ?? ""), h("td", { class: "mk mk-b" }, r.type === "insert" || r.type === "replace" ? "+" : ""), bCell);
    }
    if (r.type === "replace") {
      return [h("tr", { class: "delete" }, h("td", { class: "ln" }, r.a_no), h("td", { class: "ln" }, ""), h("td", { class: "mk mk-a" }, "-"), h("td", { class: "a" }, segs(r.a_seg))),
        h("tr", { class: "insert" }, h("td", { class: "ln" }, ""), h("td", { class: "ln" }, r.b_no), h("td", { class: "mk mk-b" }, "+"), h("td", { class: "b" }, segs(r.b_seg)))];
    }
    const text = r.type === "delete" ? r.a : r.b;
    return h("tr", { class: r.type }, h("td", { class: "ln" }, r.a_no ?? ""), h("td", { class: "ln" }, r.b_no ?? ""),
      h("td", { class: `mk ${r.type === "delete" ? "mk-a" : "mk-b"}` }, r.type === "delete" ? "-" : r.type === "insert" ? "+" : ""),
      h("td", { class: r.type === "delete" ? "a" : "b" }, text ?? ""));
  };
  while (i < rows.length) {
    if (keep[i]) { appendChildren(tbody, [rowEl(rows[i])]); i++; continue; }
    const start = i;
    while (i < rows.length && !keep[i]) i++;
    const hidden = rows.slice(start, i);
    const fold = h("tr", { class: "fold", tabindex: "0", title: "クリックで展開" }, h("td", { colspan: cols }, `… 変更のない ${hidden.length}行(クリックで表示)`));
    const expand = () => { const nodes = hidden.flatMap((r) => [rowEl(r)].flat()); fold.replaceWith(...nodes); };
    fold.addEventListener("click", expand);
    fold.addEventListener("keydown", (e) => { if (e.key === "Enter") expand(); });
    tbody.appendChild(fold);
  }
  const colgroup = mode === "split"
    ? h("colgroup", null, h("col", { style: "width:3.6em" }), h("col", { style: "width:1.4em" }), h("col"), h("col", { style: "width:3.6em" }), h("col", { style: "width:1.4em" }), h("col"))
    : h("colgroup", null, h("col", { style: "width:3.6em" }), h("col", { style: "width:3.6em" }), h("col", { style: "width:1.4em" }), h("col"));
  if (!rows.some((r) => r.type !== "equal")) return h("div", { class: "panel" }, h("p", { class: "muted" }, "差分はありません"));
  return h("div", { class: "diff" }, h("table", null, colgroup, tbody));
}

/* ---------------------------------------------------------------- 完成判定 */
function tabDecision(d) {
  const a = d.artifact;
  const g = d.gate;
  const form = h("form", { novalidate: true },
    h("div", { class: "field-row" },
      field({ name: "decision", label: "判定", type: "select", options: enumList("decisions") }, g.can_approve ? "approved" : "conditional"),
      field({ name: "judged_by", label: "判定者", required: true }, App.meta.settings.reviewer_name)),
    field({ name: "reason", label: "判定理由・条件", type: "textarea", rows: 4, hint: "条件付き完成・差戻し・保留では必須。条件付き完成では残課題と対応期限を記録してください。" }),
    h("button", { type: "submit", class: "btn btn-primary" }, "判定を記録"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const v = readForm(form);
      await api("POST", `/api/artifacts/${a.id}/decisions`, v);
      toast(`完成判定を記録しました: ${lbl("decisions", v.decision)}`);
      App.meta.settings.reviewer_name || (App.meta.settings.reviewer_name = v.judged_by);
      rerender();
    } catch (err) { if (!markFieldError(form, err)) showError(err); }
  });
  return h("div", null,
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, `完成判定条件(最新版: ${g.version_label || "-"})`),
        h("div", { class: "banner " + (g.can_approve ? "banner-ok" : "banner-ng") },
          g.can_approve ? "必須条件をすべて満たしています。「完成(合格)」として判定できます。" : "未充足の必須条件があります。「完成(合格)」にはできません(理由を付けた条件付き完成・差戻し・保留は可能)。"),
        dataTable({
          columns: [{ label: "条件", key: "label" }, { label: "結果", render: (c) => gateMark(c.status) }, { label: "詳細", render: (c) => h("span", { class: "small" }, c.detail) }],
          rows: g.checks,
        })),
      h("section", { class: "panel" }, h("h2", null, "判定の記録"), g.version_id ? form : h("p", { class: "muted" }, "バージョンが未登録のため判定できません"))),
    h("section", { class: "panel" }, h("h2", null, "判定履歴"),
      dataTable({
        columns: [
          { label: "日時", render: (x) => fmtDate(x.created_at) }, { label: "対象版", render: (x) => `v${x.version_no}` },
          { label: "判定", render: (x) => h("strong", null, lbl("decisions", x.decision)) }, { label: "判定者", key: "judged_by" },
          { label: "理由", render: (x) => h("span", { class: "pre" }, x.reason) },
        ],
        rows: d.decisions.slice().reverse(), empty: "判定はまだありません",
      })));
}

/* ---------------------------------------------------------------- 履歴 */
async function tabHistory(d) {
  const ev = await api("GET", `/api/artifacts/${d.artifact.id}/events`);
  return h("section", { class: "panel" }, h("h2", null, "操作履歴"),
    ev.length ? h("ul", { class: "event-list" }, ev.map((e) => h("li", null, h("time", null, fmtDate(e.created_at)),
      h("span", null, e.summary, e.actor ? h("span", { class: "small muted" }, `(${e.actor})`) : null)))) : h("p", { class: "muted" }, "履歴はありません"));
}

/* ---------------------------------------------------------------- レビュー作業画面 */
async function viewReview(params) {
  const rid = Number(params.id);
  const r = await api("GET", `/api/reviews/${rid}`);
  const d = await api("GET", `/api/artifacts/${r.artifact_id}`);
  const v = await api("GET", `/api/versions/${r.version_id}`);
  const a = d.artifact;
  const isInd = r.review_type === "independent";
  const done = r.status === "completed";
  const scoreMap = Object.fromEntries(r.scores.map((s) => [s.criterion_id, s]));
  const checkMap = Object.fromEntries(r.checks.map((c) => [c.requirement_id, c]));
  const criteria = d.criteria.length ? d.criteria : App.meta.criteria.filter((c) => scoreMap[c.id]);

  // 評価フォーム(評点・要求充足・総評・判定)
  const evalForm = h("form", { novalidate: true });
  const scoreRows = criteria.map((c) => {
    const sel = h("select", { name: `score_${c.id}`, "aria-label": `${c.name}の評点`, disabled: done },
      h("option", { value: "" }, "未評価"), [5, 4, 3, 2, 1].map((n) => h("option", { value: n, selected: scoreMap[c.id] && scoreMap[c.id].score === n }, `${n} ${["", "不可", "要改善", "可", "良", "優"][n]}`)));
    const cm = h("input", { type: "text", name: `comment_${c.id}`, value: (scoreMap[c.id] && scoreMap[c.id].comment) || "", placeholder: "評価理由", "aria-label": `${c.name}の評価理由`, disabled: done });
    return [h("div", { title: c.description }, h("strong", null, c.name)), sel, cm];
  });
  const reqRows = d.requirements.map((q) => {
    const sel = h("select", { name: `check_${q.id}`, "aria-label": "充足判定", disabled: done },
      h("option", { value: "" }, "未判定"), enumList("requirement_results").map((o) => h("option", { value: o.key, selected: checkMap[q.id] && checkMap[q.id].result === o.key }, o.label)));
    const note = h("input", { type: "text", name: `checknote_${q.id}`, value: (checkMap[q.id] && checkMap[q.id].note) || "", placeholder: "判定メモ", disabled: done });
    return [h("div", { class: "small" }, q.priority === "must" ? h("strong", null, "[必須] ") : `[${lbl("requirement_priorities", q.priority)}] `, q.text), sel, note];
  });
  appendChildren(evalForm, [
    h("h3", null, "評価観点ごとの評点(1〜5)"),
    criteria.length ? h("div", { class: "score-grid" }, h("div", { class: "h" }, "観点"), h("div", { class: "h" }, "評点"), h("div", { class: "h" }, "評価理由"), scoreRows.flat())
      : h("p", { class: "muted small" }, "評価基準が未選択です。成果物の「評価基準」タブで選択してください。"),
    isInd ? h("h3", { style: "margin-top:14px" }, "要求・完成条件の充足") : null,
    isInd ? (d.requirements.length ? h("div", { class: "req-grid" }, reqRows.flat()) : h("p", { class: "muted small" }, "要求・完成条件が未登録です。")) : null,
    h("div", { style: "margin-top:14px" }, field({ name: "summary", label: "総評", type: "textarea", rows: 3 }, r.summary)),
    h("div", { class: "field-row" },
      field({ name: "verdict", label: "判定", type: "select", options: enumList("review_verdicts") }, r.verdict),
      field({ name: "reviewer", label: "レビュアー" }, r.reviewer)),
  ]);
  if (done) $all("textarea, select, input", evalForm).forEach((x) => { x.disabled = true; });
  const collect = () => {
    const f = readForm(evalForm);
    return {
      summary: f.summary, verdict: f.verdict, reviewer: f.reviewer,
      scores: criteria.map((c) => ({ criterion_id: c.id, score: f[`score_${c.id}`] ? Number(f[`score_${c.id}`]) : null, comment: f[`comment_${c.id}`] || "" })),
      checks: isInd ? d.requirements.map((q) => ({ requirement_id: q.id, result: f[`check_${q.id}`] || null, note: f[`checknote_${q.id}`] || "" })) : undefined,
    };
  };
  const save = async (quiet) => {
    try { await api("PUT", `/api/reviews/${rid}`, collect()); if (!quiet) toast("評価を保存しました"); return true; }
    catch (e) { if (!markFieldError(evalForm, e)) showError(e); return false; }
  };
  const complete = async () => {
    if (!(await save(true))) return;
    try {
      const res = await api("POST", `/api/reviews/${rid}/complete`);
      toast("レビューを完了しました");
      (res.warnings || []).forEach((w) => toast(w, "warn"));
      rerender();
    } catch (e) { if (!markFieldError(evalForm, e)) showError(e); }
  };
  const reopen = async () => { try { await api("POST", `/api/reviews/${rid}/reopen`); rerender(); } catch (e) { showError(e); } };
  const delReview = async () => {
    if (!(await confirmDialog({ title: "レビューの削除", danger: true, confirmLabel: "削除", message: "このレビューを削除します。採用済みの指摘を含む場合は削除できません。" }))) return;
    try { await api("DELETE", `/api/reviews/${rid}`); go(`#/artifacts/${a.id}?tab=reviews`); } catch (e) { showError(e); }
  };

  // 指摘の追加・検証後は画面を再描画する。入力途中の評点・総評を失わないよう、先に保存する。
  const refresh = async () => { if (!done) await save(true); await render(); };

  // 本文(行番号クリックで指摘の該当箇所に設定)
  const viewer = codeView(v.content, (n) => openFindingForm(r, d, { location: `行${n}` }, refresh));

  // 前回指摘の検証(再レビュー)
  const carry = isInd && r.carry_over.length ? h("section", { class: "panel" },
    h("h2", null, `前回までの指摘の検証(${r.carry_over.length}件)`),
    h("p", { class: "small sub" }, "修正版で問題が解消したかを確認し、「検証済」または「再指摘」を記録します。"),
    r.carry_over.map((f) => findingCard(f, refresh, { review: r, verify: !done }))) : null;

  const verified = r.verifications.length ? h("section", { class: "panel" },
    h("h2", null, `このレビューでの検証記録(${r.verifications.length}件)`),
    h("ul", { class: "list-plain small" }, r.verifications.map((x) => h("li", null,
      h("span", { class: "mono" }, fno(x.finding_no)), " ", h("span", { class: x.result === "verified" ? "result-pass" : "result-fail" }, x.result === "verified" ? "検証済" : "再指摘"),
      x.note ? ` — ${x.note}` : "")))) : null;
  const banner = isInd
    ? h("div", { class: "banner banner-ind" }, h("strong", null, "独立レビュー"), " — この結果は完成判定の根拠になります。登録した指摘は直ちに「未対応」になります。")
    : h("div", { class: "banner banner-ref" }, h("strong", null, lbl("review_types", r.review_type)), " — 参考情報です。完成判定の根拠になりません。指摘は「候補」として登録され、採用したものだけが対応対象になります。");
  const candidates = r.findings.filter((f) => f.status === "candidate");
  const bulkAdopt = async (adopt) => {
    if (!(await confirmDialog({ title: adopt ? "候補の一括採用" : "候補の一括不採用", confirmLabel: adopt ? "すべて採用" : "すべて不採用", message: `未採否の候補 ${candidates.length}件を${adopt ? "採用" : "不採用に"}します。` }))) return;
    try { for (const f of candidates) await api("POST", `/api/findings/${f.id}/adopt`, { adopt }); toast("更新しました"); await refresh(); } catch (e) { showError(e); }
  };

  return h("div", null,
    h("div", { class: "page-head" },
      h("div", null,
        h("div", { class: "small muted" }, h("a", { href: "#/artifacts" }, "成果物"), " / ", h("a", { href: `#/artifacts/${a.id}?tab=reviews` }, a.title)),
        h("h1", null, `${lbl("review_types", r.review_type)} 第${r.round_no}回 — ${r.version_label}`),
        h("p", { class: "lead" }, `レビュアー: ${r.reviewer || "-"} ・ 開始: ${fmtDate(r.started_at)} ・ 状態: ${done ? "完了 " + fmtDate(r.completed_at) : "実施中"}`)),
      h("div", { class: "toolbar" },
        !done ? h("button", { class: "btn", onclick: () => save(false), "data-save-shortcut": "1" }, "評価を保存 (Ctrl+S)") : null,
        !done ? h("button", { class: "btn btn-primary", onclick: complete }, "レビューを完了") : h("button", { class: "btn", onclick: reopen }, "再開"),
        !done ? h("button", { class: "btn btn-danger", onclick: delReview }, "削除") : null)),
    banner,
    h("div", { class: "review-layout" },
      h("div", { class: "sticky" },
        h("div", { class: "panel-head" }, h("h2", null, "成果物本文"), h("span", { class: "small muted" }, "行番号をクリックすると、その行への指摘を追加できます")),
        viewer,
        h("details", { style: "margin-top:8px" }, h("summary", null, "生成プロンプト・メタ情報"),
          h("table", { class: "kv small" }, h("tbody", null, [["AIモデル", v.ai_model], ["生成日時", fmtDate(v.generated_at)], ["作成者", v.created_by]]
            .map(([k, x]) => h("tr", null, h("th", null, k), h("td", null, x || "-"))))),
          h("div", { class: "prompt-box" }, v.prompt || "(未記録)"))),
      h("div", null,
        carry, verified,
        h("section", { class: "panel" },
          h("div", { class: "panel-head" }, h("h2", null, `このレビューの指摘(${r.findings.length}件)`),
            h("div", { class: "toolbar" },
              candidates.length ? h("button", { class: "btn btn-sm", onclick: () => bulkAdopt(true) }, `候補を一括採用(${candidates.length})`) : null,
              candidates.length ? h("button", { class: "btn btn-sm", onclick: () => bulkAdopt(false) }, "一括不採用") : null,
              !done ? h("button", { class: "btn btn-primary btn-sm", onclick: () => openFindingForm(r, d, {}, refresh) }, "指摘を追加") : null)),
          r.findings.length ? r.findings.map((f) => findingCard(f, refresh, { review: r })) : h("p", { class: "muted" }, "指摘はまだありません")),
        h("section", { class: "panel" }, h("h2", null, "評価"), evalForm))));
}

/* ---------------------------------------------------------------- 指摘の入力フォーム */
function findingFields(criteria) {
  return [
    [{ name: "severity", label: "重大度", type: "select", options: enumList("severities"), required: true, default: "major",
      hint: "致命: 使用不可・重大な誤り / 重大: 要求未達・誤解を招く / 軽微: 品質低下 / 参考: 改善提案" },
    { name: "priority", label: "優先順位", type: "select", options: [{ key: "", label: "重大度から自動設定" }, ...enumList("priorities")] },
    { name: "criterion_id", label: "評価観点", type: "select", options: [{ key: "", label: "(観点なし)" }, ...criteria.map((c) => ({ key: c.id, label: c.name }))] }],
    { name: "location", label: "該当箇所", required: true, placeholder: "例: 行12-15 / 第2章「環境構築」/ 関数 load_config" },
    { name: "problem", label: "問題内容", type: "textarea", rows: 3, required: true },
    { name: "evidence", label: "根拠", type: "textarea", rows: 2, placeholder: "なぜ問題と言えるか(確認した事実・仕様・出典・基準)" },
    { name: "impact", label: "影響", type: "textarea", rows: 2, placeholder: "放置した場合に何が起きるか(誰に、どの程度)" },
    { name: "suggestion", label: "修正案", type: "textarea", rows: 2, placeholder: "具体的な修正方法・修正後の文例" },
    { name: "defect_type", label: "不備分類", type: "datalist", options: App.meta.defect_types, hint: "繰り返し不備の分析に使います。候補から選ぶか自由入力" },
  ];
}
function openFindingForm(review, detail, preset, onDone) {
  const criteria = detail.criteria.length ? detail.criteria : App.meta.criteria.filter((c) => c.active);
  formModal({
    title: `指摘の追加(${lbl("review_types", review.review_type)})`, wide: true, submitLabel: "登録",
    fields: findingFields(criteria), values: { severity: "major", ...preset },
    onSubmit: async (v) => {
      await api("POST", `/api/reviews/${review.id}/findings`, { ...v, criterion_id: v.criterion_id ? Number(v.criterion_id) : null, priority: v.priority || null });
      toast("指摘を登録しました");
      await (onDone ? onDone() : render());
    },
  });
}

/* ---------------------------------------------------------------- 指摘カード */
function findingCard(f, onChange, opts) {
  opts = opts || {};
  const act = async (fn) => { try { await fn(); await onChange(); } catch (e) { showError(e); } };
  const verify = (result) => {
    formModal({
      title: `${fno(f.finding_no)} の検証: ${result === "verified" ? "検証済" : "再指摘"}`, submitLabel: "記録",
      fields: [{ name: "note", label: result === "verified" ? "検証メモ(任意)" : "未解決の内容(必須)", type: "textarea", rows: 3, required: result === "reopened" }],
      onSubmit: async (v) => { await api("POST", `/api/findings/${f.id}/verify`, { result, note: v.note, review_id: opts.review ? opts.review.id : null }); toast("検証結果を記録しました"); await onChange(); },
    });
  };
  const missing = ["evidence", "impact", "suggestion"].filter((k) => !f[k]);
  return h("article", { class: `finding sev-b-${f.severity}` },
    h("div", { class: "f-head" },
      h("span", { class: "f-no" }, fno(f.finding_no)), sevEl(f.severity), h("span", { class: "nowrap" }, f.priority), statusEl(f.status), rtEl(f.source),
      f.criterion_name ? h("span", { class: "tag" }, f.criterion_name) : null, f.defect_type ? h("span", { class: "tag" }, f.defect_type) : null,
      h("span", { class: "small muted" }, `検出 ${f.found_version_label}${f.fixed_version_label ? " → 修正 " + f.fixed_version_label : ""}`)),
    h("dl", null,
      h("dt", null, "該当箇所"), h("dd", null, f.location),
      h("dt", null, "問題内容"), h("dd", null, f.problem),
      h("dt", null, "根拠"), h("dd", { class: f.evidence ? "" : "missing" }, f.evidence || "(未記入)"),
      h("dt", null, "影響"), h("dd", { class: f.impact ? "" : "missing" }, f.impact || "(未記入)"),
      h("dt", null, "修正案"), h("dd", { class: f.suggestion ? "" : "missing" }, f.suggestion || "(未記入)"),
      f.resolution_note ? [h("dt", null, "対応メモ"), h("dd", null, f.resolution_note)] : null),
    h("div", { class: "f-actions" },
      h("button", { class: "btn btn-sm", onclick: () => openFindingModal(f.id, onChange) }, "詳細・編集"),
      f.status === "candidate" ? [
        h("button", { class: "btn btn-sm btn-primary", onclick: () => act(() => api("POST", `/api/findings/${f.id}/adopt`, { adopt: true })) }, "採用"),
        h("button", { class: "btn btn-sm", onclick: () => act(() => api("POST", `/api/findings/${f.id}/adopt`, { adopt: false })) }, "不採用"),
        h("button", { class: "btn btn-sm btn-ghost", onclick: () => act(() => api("DELETE", `/api/findings/${f.id}`)) }, "削除")] : null,
      opts.verify && ["fixed", "open", "reopened"].includes(f.status) ? [
        h("button", { class: "btn btn-sm btn-primary", onclick: () => verify("verified") }, "検証済にする"),
        h("button", { class: "btn btn-sm", onclick: () => verify("reopened") }, "再指摘")] : null,
      missing.length && f.status !== "candidate" ? h("span", { class: "small result-warn" }, `未記入: ${missing.map((k) => ({ evidence: "根拠", impact: "影響", suggestion: "修正案" })[k]).join("・")}`) : null));
}

/* ---------------------------------------------------------------- 指摘詳細モーダル */
async function openFindingModal(fid, onChange) {
  let f;
  try { f = await api("GET", `/api/findings/${fid}`); } catch (e) { return showError(e); }
  const criteria = App.meta.criteria;
  const statusOpts = enumList("finding_statuses").filter((s) => s.key !== "verified" || f.status === "verified");
  const fields = [...findingFields(criteria),
    [{ name: "status", label: "状態", type: "select", options: statusOpts, hint: "検証済への変更は再レビューで行います" }],
    { name: "resolution_note", label: "対応メモ", type: "textarea", rows: 2, hint: "対応不要・不採用とする場合は理由が必須です" }];
  const history = f.verifications.length ? h("div", { class: "panel", style: "margin:0" }, h("h3", null, "検証履歴"),
    h("ul", { class: "list-plain small" }, f.verifications.map((x) => h("li", null, `${fmtDate(x.created_at)} ${x.version_label || ""} ${x.result === "verified" ? "検証済" : "再指摘"} ${x.verified_by ? "(" + x.verified_by + ")" : ""} ${x.note}`)))) : null;
  formModal({
    title: `${fno(f.finding_no)} — ${truncate(f.artifact_title, 30)}`, wide: true,
    intro: h("p", { class: "small sub" }, `指摘元: ${lbl("review_types", f.source)} 第${f.review_round}回(${f.reviewer || "-"}) ・ 検出版 ${f.found_version_label} ・ `,
      h("a", { href: `#/reviews/${f.review_id}` }, "レビューを開く")),
    fields, values: { ...f, criterion_id: f.criterion_id || "", priority: f.priority }, extra: history,
    onSubmit: async (v) => {
      await api("PUT", `/api/findings/${f.id}`, { ...v, criterion_id: v.criterion_id ? Number(v.criterion_id) : null, priority: v.priority || null });
      toast("保存しました");
      if (onChange) onChange();
    },
  });
}

/* ---------------------------------------------------------------- AI補助・AI自己評価 */
function openAiAssist(d, latest) {
  const a = d.artifact;
  const ai = App.meta.ai;
  const modeSel = h("select", { "aria-label": "種別" }, h("option", { value: "assist" }, "AI補助レビュー(第三者視点の候補)"), h("option", { value: "self" }, "AI自己評価(生成AI自身の評価)"));
  const verSel = h("select", { "aria-label": "対象バージョン" }, d.versions.slice().reverse().map((v) => h("option", { value: v.id }, v.version_label)));
  const promptBox = h("div", { class: "prompt-box" }, "「プロンプトを生成」を押してください");
  let promptText = "";
  const paste = h("textarea", { rows: 8, class: "code", placeholder: "AIの回答(JSON)をここに貼り付けます", "aria-label": "AIの回答" });
  const reviewer = h("input", { type: "text", placeholder: "使用したAIモデル名(例: claude-opus-5-5)", "aria-label": "AIモデル名" });
  const genPrompt = async () => {
    try {
      const r = await api("GET", `/api/artifacts/${a.id}/ai-prompt` + qs({ version_id: verSel.value, mode: modeSel.value }));
      promptText = r.prompt;
      clear(promptBox).appendChild(document.createTextNode(r.prompt));
      if (r.confidential) toast("機密区分の成果物です。外部AIへの貼り付けは社内規程を確認してください。", "warn");
    } catch (e) { showError(e); }
  };
  const copy = async () => {
    if (!promptText) await genPrompt();
    try { await navigator.clipboard.writeText(promptText); toast("プロンプトをコピーしました"); }
    catch (e) { toast("コピーできませんでした。表示されたプロンプトを選択してコピーしてください。", "warn"); }
  };
  const importResult = async () => {
    try {
      const r = await api("POST", `/api/artifacts/${a.id}/ai-import`, { version_id: Number(verSel.value), mode: modeSel.value, text: paste.value, reviewer: reviewer.value });
      m.close();
      toast(`取り込みました: 候補 ${r.findings.length}件` + (r.skipped.length ? `(除外 ${r.skipped.length}件)` : ""));
      go(`#/reviews/${r.id}`);
    } catch (e) { showError(e); }
  };
  const runApi = async () => {
    let allow = false;
    if (a.confidentiality === "confidential") {
      allow = await confirmDialog({ title: "機密成果物の外部送信", danger: true, confirmLabel: "送信を許可", message: "この成果物は「機密」区分です。本文を外部AI APIへ送信します。社内規程上問題がないことを確認しましたか?" });
      if (!allow) return;
    }
    runBtn.disabled = true; runBtn.textContent = "実行中…(数分かかることがあります)";
    try {
      const r = await api("POST", `/api/artifacts/${a.id}/ai-run`, { version_id: Number(verSel.value), mode: modeSel.value, allow_confidential: allow });
      m.close();
      toast(`AIレビュー完了: 候補 ${r.findings.length}件`);
      go(`#/reviews/${r.id}`);
    } catch (e) { showError(e); runBtn.disabled = false; runBtn.textContent = "APIで実行"; }
  };
  const runBtn = h("button", { class: "btn btn-primary", onclick: runApi, disabled: !ai.available }, "APIで実行");
  const body = h("div", null,
    h("div", { class: "banner banner-ref small" }, "AIの評価は参考情報として記録され、完成判定の根拠になりません。挙がった指摘は「候補」となり、レビュアーが採否を決めます。"),
    h("div", { class: "filters" }, modeSel, verSel),
    h("h3", null, "方法A: API不要(任意のAIチャットを使う)"),
    h("ol", { class: "list-plain small" }, h("li", null, "プロンプトを生成してコピーし、任意のAIに貼り付けて実行します。"), h("li", null, "AIの回答(JSON)を下の欄に貼り付けて取り込みます。")),
    h("div", { class: "toolbar", style: "margin-bottom:8px" }, h("button", { class: "btn", onclick: genPrompt }, "プロンプトを生成"), h("button", { class: "btn", onclick: copy }, "コピー")),
    promptBox,
    h("div", { style: "margin-top:10px" }, reviewer),
    h("div", { style: "margin-top:6px" }, paste),
    h("div", { class: "toolbar", style: "margin-top:8px" }, h("button", { class: "btn btn-primary", onclick: importResult }, "回答を取り込む")),
    h("h3", { style: "margin-top:18px" }, "方法B: Anthropic API で自動実行"),
    ai.available ? h("p", { class: "small sub" }, `モデル: ${App.meta.settings.ai_model || ai.default_model}。API利用料金が発生します。`)
      : h("p", { class: "small muted" }, ai.note + "(設定画面参照)"),
    runBtn);
  const m = openModal({ title: "AI補助レビュー / AI自己評価", body, wide: true });
}
