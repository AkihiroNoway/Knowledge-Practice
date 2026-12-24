/* 分析・改善: 繰り返し不備の分析と、プロンプト・制作工程の改善アクション管理 */
"use strict";

async function viewAnalytics() {
  const since = localStorage.getItem("aorc.since") || "";
  const [r, imps] = await Promise.all([api("GET", "/api/analytics" + qs({ sample: sampleMode(), since })), api("GET", "/api/improvements")]);
  const sinceInput = h("input", { type: "date", value: since, "aria-label": "集計開始日", style: "width:auto" });
  sinceInput.addEventListener("change", () => { localStorage.setItem("aorc.since", sinceInput.value); rerender(); });
  const maxC = Math.max(1, ...r.by_criterion.map((x) => x.n));
  const bar = (n, max) => h("div", { style: "display:flex;gap:8px;align-items:center" }, h("div", { class: "bar", style: "flex:1" }, h("span", { style: `width:${Math.round(100 * n / max)}%` })), h("span", { class: "nowrap" }, n));
  const p = r.process;

  const editImp = (imp, preset) => formModal({
    title: imp ? "改善策の編集" : "改善策の登録", wide: true,
    fields: [{ name: "title", label: "改善策", required: true },
      [{ name: "target", label: "対象", type: "select", options: enumList("improvement_targets") },
        { name: "status", label: "状態", type: "select", options: enumList("improvement_statuses") },
        { name: "criterion_key", label: "関連観点", type: "select", options: [{ key: "", label: "(なし)" }, ...App.meta.criteria.map((c) => ({ key: c.key, label: c.name }))] },
        { name: "defect_type", label: "関連不備分類", type: "datalist", options: App.meta.defect_types }],
      { name: "description", label: "内容(プロンプトへの追記文・工程の変更点など)", type: "textarea", rows: 5 },
      { name: "effect_note", label: "効果メモ", type: "textarea", rows: 2, placeholder: "導入後に同種の指摘が減ったか等" }],
    values: imp || preset || { target: "prompt", status: "proposed" },
    onSubmit: async (v) => {
      if (imp) await api("PUT", `/api/improvements/${imp.id}`, v); else await api("POST", "/api/improvements", v);
      toast("保存しました"); rerender();
    },
  });
  const delImp = async (imp) => {
    if (!(await confirmDialog({ title: "改善策の削除", danger: true, confirmLabel: "削除", message: imp.title }))) return;
    try { await api("DELETE", `/api/improvements/${imp.id}`); rerender(); } catch (e) { showError(e); }
  };
  const promptBlock = () => {
    const adopted = imps.filter((i) => i.target === "prompt" && ["adopted", "done"].includes(i.status));
    if (!adopted.length) return toast("状態が「採用」「実施済」のプロンプト改善策がありません", "warn");
    const text = "# 品質上の注意(過去のレビューで繰り返し指摘された事項)\n" + adopted.map((i) => `- ${i.description || i.title}`).join("\n") + "\n";
    openModal({ title: "プロンプトに追記する注意事項", wide: true,
      body: h("div", null, h("p", { class: "small sub" }, "採用済みのプロンプト改善策をまとめた文面です。生成用プロンプトの末尾に追記して使います。"), h("div", { class: "prompt-box" }, text)),
      footer: [h("button", { class: "btn btn-primary", onclick: async () => { try { await navigator.clipboard.writeText(text); toast("コピーしました"); } catch (e) { toast("コピーできませんでした。選択してコピーしてください。", "warn"); } } }, "コピー")] });
  };

  return h("div", null,
    h("div", { class: "page-head" },
      h("div", null, h("h1", null, "分析・改善"), h("p", { class: "lead" }, "繰り返し発生する不備を把握し、プロンプトと制作工程の改善につなげます")),
      h("div", { class: "toolbar" }, h("label", { class: "small sub" }, "集計開始日 ", sinceInput),
        h("button", { class: "btn", onclick: () => download("/api/analytics.md" + qs({ sample: sampleMode(), since })) }, "改善レポート(MD)"))),
    h("div", { class: "banner small" }, `集計対象: 採用済みの指摘 ${r.total.n}件 / 成果物 ${r.total.artifacts}件(表示データ: ${({ all: "実データ+サンプル", real: "実データのみ", sample: "サンプルのみ" })[sampleMode()]})。候補・不採用の指摘は含みません。`),
    h("div", { class: "stats" },
      h("div", { class: "stat" }, h("div", { class: "k" }, "修正成功率(再レビュー)"), h("div", { class: "v" }, p.fix_success_rate == null ? "-" : p.fix_success_rate + "%"), h("div", { class: "d" }, `検証 ${p.verifications}件 / 再指摘 ${p.reopened}件`)),
      h("div", { class: "stat" }, h("div", { class: "k" }, "完成までの平均版数"), h("div", { class: "v" }, p.avg_versions_to_approval ?? "-"), h("div", { class: "d" }, `完成判定済 ${p.approved_artifacts}件`)),
      h("div", { class: "stat" }, h("div", { class: "k" }, "初版で完成"), h("div", { class: "v" }, p.first_pass), h("div", { class: "d" }, "修正なしで完成した成果物")),
      h("div", { class: "stat" }, h("div", { class: "k" }, "繰り返し不備"), h("div", { class: "v" + (r.recurring.length ? " ng" : "") }, r.recurring.length), h("div", { class: "d" }, "2成果物以上 or 3件以上の分類"))),
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, "評価観点別の指摘"),
        dataTable({ columns: [{ label: "観点", key: "name" }, { label: "件数", render: (x) => bar(x.n, maxC) },
          { label: "致命", num: true, render: (x) => x.critical || 0 }, { label: "重大", num: true, render: (x) => x.major || 0 },
          { label: "軽微", num: true, render: (x) => x.minor || 0 }, { label: "参考", num: true, render: (x) => x.info || 0 }, { label: "成果物", num: true, key: "artifacts" }],
        rows: r.by_criterion, empty: "指摘データがありません" })),
      h("section", { class: "panel" }, h("h2", null, "繰り返し発生している不備"),
        dataTable({ columns: [{ label: "不備分類", render: (x) => h("strong", null, x.defect_type) }, { label: "件数", num: true, key: "n" },
          { label: "成果物", num: true, key: "artifacts" }, { label: "致命・重大", num: true, render: (x) => x.blocking || 0 }, { label: "関連観点", render: (x) => h("span", { class: "small" }, (x.criteria || "").replace(/,/g, "、")) }],
        rows: r.recurring, empty: "繰り返し不備はまだ検出されていません(不備分類の記録が必要です)" }))),
    h("div", { class: "grid-2" },
      h("section", { class: "panel" }, h("h2", null, "AIモデル別の指摘"),
        dataTable({ columns: [{ label: "AIモデル", key: "ai_model" }, { label: "件数", num: true, key: "n" }, { label: "成果物", num: true, key: "artifacts" },
          { label: "致命・重大", num: true, render: (x) => x.blocking || 0 }, { label: "1成果物あたり", num: true, render: (x) => (x.n / x.artifacts).toFixed(1) }],
        rows: r.by_model, empty: "データがありません" }),
        h("p", { class: "small muted", style: "margin-top:6px" }, "成果物の種類・難易度・レビュー密度が異なるため、モデルの優劣の断定には使わず傾向把握に用います。")),
      h("section", { class: "panel" }, h("h2", null, "AI自己評価と独立レビューの差"),
        dataTable({ columns: [{ label: "観点", key: "name" }, { label: "自己評価", num: true, key: "self_avg" }, { label: "独立レビュー", num: true, key: "independent_avg" },
          { label: "差", num: true, render: (x) => h("span", { class: x.gap >= 1 ? "result-fail" : "" }, (x.gap > 0 ? "+" : "") + x.gap) }, { label: "比較数", num: true, key: "pairs" }],
        rows: r.self_eval_gap, empty: "同じ版にAI自己評価と独立レビューの両方の評点があると比較できます" }),
        h("p", { class: "small muted", style: "margin-top:6px" }, "差が +1 以上の観点は、AIが自分の成果物を過大評価する傾向を示します。"),
        r.candidate_quality.length ? h("div", { style: "margin-top:12px" }, h("h3", null, "AI・自動チェック候補の採用率"),
          dataTable({ columns: [{ label: "指摘元", key: "label" }, { label: "候補", num: true, key: "total" }, { label: "採用", num: true, key: "adopted" },
            { label: "不採用", num: true, key: "rejected" }, { label: "未採否", num: true, key: "pending" }, { label: "採用率", num: true, render: (x) => x.adoption_rate == null ? "-" : x.adoption_rate + "%" }],
          rows: r.candidate_quality })) : null)),
    h("section", { class: "panel" }, h("h2", null, "改善提案(集計から自動生成)"),
      h("p", { class: "small sub" }, "根拠となる件数とともに提示します。妥当なものを「改善策として登録」し、プロンプトや工程に反映してください。"),
      r.suggestions.length ? dataTable({
        columns: [{ label: "対象", render: (s) => lbl("improvement_targets", s.target) }, { label: "改善策", render: (s) => h("div", null, h("strong", null, s.title), h("div", { class: "small pre" }, s.description)) },
          { label: "根拠", render: (s) => h("span", { class: "small" }, s.basis) },
          { label: "", render: (s) => h("button", { class: "btn btn-sm", onclick: () => editImp(null, { title: s.title, target: s.target, description: s.description, criterion_key: s.criterion_key, defect_type: s.defect_type, status: "proposed" }) }, "改善策として登録") }],
        rows: r.suggestions }) : h("p", { class: "muted" }, "提案に必要なデータがまだありません(同じ観点の指摘が2件以上、または繰り返し不備が必要)")),
    h("section", { class: "panel" },
      h("div", { class: "panel-head" }, h("h2", null, "改善アクション"),
        h("div", { class: "toolbar" }, h("button", { class: "btn", onclick: promptBlock }, "プロンプト追記文を作成"), h("button", { class: "btn btn-primary", onclick: () => editImp(null) }, "改善策を登録"))),
      dataTable({
        columns: [{ label: "状態", render: (i) => lbl("improvement_statuses", i.status) }, { label: "対象", render: (i) => lbl("improvement_targets", i.target) },
          { label: "改善策", render: (i) => h("span", null, h("strong", null, i.title), " ", sampleTag(i.is_sample), h("div", { class: "small pre sub" }, truncate(i.description, 160))) },
          { label: "効果メモ", render: (i) => h("span", { class: "small" }, i.effect_note) }, { label: "更新", render: (i) => h("span", { class: "small nowrap" }, fmtDate(i.updated_at)) },
          { label: "", render: (i) => h("span", { class: "toolbar" }, h("button", { class: "btn btn-sm", onclick: () => editImp(i) }, "編集"), h("button", { class: "btn btn-sm btn-danger", onclick: () => delImp(i) }, "削除")) }],
        rows: imps, empty: "改善策はまだ登録されていません",
      })));
}
