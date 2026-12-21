"use strict";
// Career Asset Studio 管理画面。フォームはサーバーのスキーマ定義から生成する。
// 文字列はすべて textContent で挿入し、HTML として解釈しない。

const S = { schema: null, data: null, view: "home", sel: null, findings: [] };

// ---------------------------------------------------------------- DOM helper
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else if (k === "checked") e.checked = !!v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
const $main = () => document.getElementById("main");

function toast(msg, err) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "toast" + (err ? " err" : "");
  t.style.display = "block";
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.style.display = "none"), err ? 6000 : 2500);
}

async function api(method, path, body) {
  const r = await fetch("/api/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = r.headers.get("Content-Type") || "";
  const res = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw new Error(res.error || res || r.statusText);
  return res;
}

async function reload() {
  S.data = await api("GET", "data");
  S.findings = await api("GET", "validate");
}

// ---------------------------------------------------------------- 参照ヘルパー
const PREFIX = {};
function colOf(id) { return PREFIX[(id || "").split("-")[0]]; }
function getItem(id) {
  const c = colOf(id);
  return c ? (S.data[c] || []).find((x) => x.id === id) : null;
}
function titleOf(it, col) {
  col = col || colOf(it.id);
  const f = S.schema.collections[col].title_field;
  const t = (it[f] || "").toString().split("\n")[0];
  return t.length > 60 ? t.slice(0, 60) + "…" : t || "(無題)";
}
function linkedIds(id) {
  return S.data.links.filter((l) => l.a === id || l.b === id).map((l) => (l.a === id ? l.b : l.a));
}
function relationLabel(c1, c2) {
  const h = S.schema.relation_hints.find((x) => x.pair.includes(c1) && x.pair.includes(c2) && (c1 !== c2));
  return h ? h.label : "関連";
}
function period(it) {
  if (!it.start && !it.end) return it.created || it.acquired || it.date || "";
  return `${it.start || ""}～${it.end || (it.start ? "現在" : "")}`;
}

// ---------------------------------------------------------------- ナビゲーション
function nav() {
  const n = document.getElementById("nav");
  n.replaceChildren();
  const btn = (key, label, count) =>
    el("button", { class: S.view === key ? "active" : "", onclick: () => go(key) },
      el("span", {}, label), count !== undefined ? el("span", { class: "count" }, count) : null);
  n.append(btn("home", "概要"), btn("profile", "プロフィール"));
  n.append(el("div", { class: "group" }, "キャリア資産"));
  for (const [k, c] of Object.entries(S.schema.collections)) {
    if (k === "jobs") continue;
    n.append(btn(k, c.label, S.data[k].length));
  }
  n.append(el("div", { class: "group" }, "分析・出力"));
  n.append(btn("trace", "対応関係"));
  n.append(btn("jobs", S.schema.collections.jobs.label, S.data.jobs.length));
  const nerr = S.findings.filter((f) => f.severity !== "info").length;
  n.append(btn("validate", "検証(根拠・誇張・公開)", nerr));
  n.append(btn("output", "出力"));
  n.append(btn("data", "データの入出力"));
}

function go(view, sel) {
  S.view = view;
  S.sel = sel || null;
  render();
  $main().scrollTop = 0;
}

function render() {
  nav();
  const m = $main();
  m.replaceChildren();
  const v = S.view;
  if (v === "home") return renderHome(m);
  if (v === "profile") return renderProfile(m);
  if (v === "trace") return renderTrace(m);
  if (v === "validate") return renderValidate(m);
  if (v === "output") return renderOutput(m);
  if (v === "data") return renderData(m);
  if (S.schema.collections[v]) return S.sel ? renderEditor(m, v, S.sel) : renderList(m, v);
}

// ---------------------------------------------------------------- 概要
function renderHome(m) {
  m.append(el("h1", {}, "概要"));
  m.append(el("p", { class: "lead" },
    "経験・実績・成果物を、根拠・再現性・公開可否とともに登録し、スキルと関連付けて管理します。" +
    "出力は読者(公開用/応募用/本人用)に応じて、非公開・機密の項目を自動で除外します。"));
  const cards = el("div", { class: "cards" });
  for (const [k, c] of Object.entries(S.schema.collections)) {
    cards.append(el("div", { class: "c", onclick: () => go(k) },
      el("div", { class: "n" }, S.data[k].length), el("div", {}, c.label)));
  }
  cards.append(el("div", { class: "c", onclick: () => go("trace") },
    el("div", { class: "n" }, S.data.links.length), el("div", {}, "関連付け")));
  m.append(cards);
  const cnt = (s) => S.findings.filter((f) => f.severity === s).length;
  m.append(el("h2", {}, "検証結果"));
  m.append(el("p", {}, `要修正 ${cnt("error")} 件 / 要確認 ${cnt("warning")} 件 / 参考 ${cnt("info")} 件　`,
    el("button", { class: "btn", onclick: () => go("validate") }, "詳細を見る")));
  m.append(el("h2", {}, "使い方の順序"));
  m.append(el("ol", {},
    el("li", {}, "プロフィールに氏名・公開用表記・伏せ字にする語(顧客名など)を登録する"),
    el("li", {}, "職務経歴 → プロジェクト → 実績・改善事例 → 制作物の順に登録し、職務経歴とプロジェクトを関連付ける"),
    el("li", {}, "専門知識・保有技能を登録し、根拠となる実績・成果物・資格・評価と関連付ける"),
    el("li", {}, "実績には証明可能性・根拠資料・再現性・貢献範囲を必ず記録する"),
    el("li", {}, "「検証」で根拠不足・誇張表現・公開リスクを確認してから「出力」する")));
}

// ---------------------------------------------------------------- 一覧
function renderList(m, col) {
  const spec = S.schema.collections[col];
  m.append(el("h1", {}, spec.label));
  const q = el("input", { type: "search", placeholder: "絞り込み(名称・タグ・本文)", "aria-label": "絞り込み" });
  const visSel = el("select", { "aria-label": "公開可否で絞り込み" },
    el("option", { value: "" }, "公開可否: すべて"),
    ...Object.entries(S.schema.collections.positions.fields.find((f) => f.name === "visibility").options)
      .map(([k, v]) => el("option", { value: k }, v.split("(")[0])),
    el("option", { value: "_conf" }, "機密を含むもの"));
  const bar = el("div", { class: "toolbar" },
    el("button", { class: "btn primary", onclick: () => go(col, "new") }, "新規追加"),
    el("div", { style: "flex:1" }, q), el("div", { style: "width:220px" }, visSel));
  if (col === "jobs") visSel.parentNode && visSel.parentNode.remove();
  m.append(bar);
  const tbl = el("table", { class: "list" });
  const head = ["名称", "時期", "要点", col === "jobs" ? null : "公開", "関連"].filter(Boolean);
  tbl.append(el("thead", {}, el("tr", {}, head.map((h) => el("th", {}, h)))));
  const tb = el("tbody");
  tbl.append(tb);
  m.append(tbl);
  const keyField = {
    positions: "title", projects: "role", knowledge: "level", skills: "level", certifications: "status",
    deliverables: "category", achievements: "provability", evaluations: "source_type",
    learning: "status", improvements: "provability", jobs: "company",
  }[col];
  const fdef = spec.fields.find((f) => f.name === keyField);
  const draw = () => {
    tb.replaceChildren();
    const term = q.value.trim().toLowerCase();
    let items = [...S.data[col]];
    const sk = spec.sort;
    items.sort((a, b) => String(b[sk] || "").localeCompare(String(a[sk] || "")));
    for (const it of items) {
      if (term && !JSON.stringify(it).toLowerCase().includes(term)) continue;
      if (visSel.value === "_conf" && !it.confidential) continue;
      if (visSel.value && visSel.value !== "_conf" && it.visibility !== visSel.value) continue;
      let kv = it[keyField] || "";
      if (fdef && fdef.options && fdef.options[kv]) kv = fdef.options[kv];
      const tags = el("td", {});
      if (col !== "jobs") {
        tags.append(el("span", { class: "tag " + (it.visibility || "private") },
          { public: "公開可", application: "応募先限定", private: "非公開" }[it.visibility || "private"]));
        if (it.confidential) tags.append(el("span", { class: "tag conf" }, "機密"));
      }
      tb.append(el("tr", { class: "clickable", onclick: () => go(col, it.id) },
        el("td", {}, titleOf(it, col)), el("td", {}, period(it)), el("td", {}, kv),
        col === "jobs" ? null : tags, el("td", { class: "num" }, linkedIds(it.id).length)));
    }
    if (!tb.children.length) tb.append(el("tr", {}, el("td", { colspan: head.length, class: "muted" }, "該当する項目はありません")));
  };
  q.addEventListener("input", draw);
  visSel.addEventListener("change", draw);
  draw();
}

// ---------------------------------------------------------------- 入力フォーム
function field(f, value) {
  let input;
  if (f.type === "textarea") input = el("textarea", { name: f.name }, value || "");
  else if (f.type === "list") input = el("textarea", { name: f.name, rows: 3 }, (value || []).join("\n"));
  else if (f.type === "bool") input = el("input", { type: "checkbox", name: f.name, checked: !!value, id: "f_" + f.name });
  else if (f.type === "enum") {
    input = el("select", { name: f.name }, el("option", { value: "" }, "(未選択)"),
      ...Object.entries(f.options).map(([k, v]) => el("option", { value: k }, v)));
    input.value = value || "";
  } else if (f.type === "number") input = el("input", { type: "number", name: f.name, value: value ?? "", step: "any" });
  else input = el("input", { type: "text", name: f.name, value: value || "",
    placeholder: f.type === "date" ? "YYYY-MM" : "" });
  const label = el("label", { class: "k", for: "f_" + f.name }, f.label, f.required ? el("span", { class: "req" }, "必須") : null);
  input.id = "f_" + f.name;
  const right = f.type === "bool" ? el("div", {}, el("div", { class: "chk" }, input, el("span", {}, "はい")), f.help ? el("div", { class: "help" }, f.help) : null)
    : el("div", {}, input, f.help ? el("div", { class: "help" }, f.help) : null);
  return [label, right];
}

function readForm(form, fields, base) {
  const out = { ...base };
  for (const f of fields) {
    const e = form.querySelector(`[name="${f.name}"]`);
    if (!e) continue;
    if (f.type === "bool") out[f.name] = e.checked;
    else if (f.type === "list") out[f.name] = e.value.split("\n").map((x) => x.trim()).filter(Boolean);
    else if (f.type === "number") out[f.name] = e.value === "" ? "" : Number(e.value);
    else out[f.name] = e.value.trim();
  }
  return out;
}

function renderEditor(m, col, id) {
  const spec = S.schema.collections[col];
  const isNew = id === "new";
  const it = isNew ? { visibility: "private", confidential: false } : getItem(id);
  if (!it) return go(col);
  m.append(el("div", { class: "toolbar" },
    el("button", { class: "btn", onclick: () => go(col) }, "← " + spec.label + "の一覧")));
  m.append(el("h1", {}, isNew ? `${spec.label}を追加` : titleOf(it, col)));
  const mine = S.findings.filter((f) => f.item_id === id);
  if (mine.length) {
    const box = el("div", { class: "warnbox soft" });
    for (const f of mine) box.append(el("div", {}, `[${f.severity_label}] ${f.message}`, f.hint ? `(${f.hint})` : ""));
    m.append(box);
  }
  const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() });
  for (const f of spec.fields) form.append(...field(f, it[f.name]));
  m.append(form);
  const save = async () => {
    const body = readForm(form, spec.fields, isNew ? {} : it);
    try {
      const saved = isNew ? await api("POST", `items/${col}`, body) : await api("PUT", `items/${col}/${id}`, body);
      await reload();
      toast("保存しました");
      go(col, saved.id);
    } catch (e) { toast(e.message, true); }
  };
  const del = async () => {
    if (!confirm(`「${titleOf(it, col)}」を削除します。関連付けも解除されます。よろしいですか。`)) return;
    try { await api("DELETE", `items/${col}/${id}`); await reload(); toast("削除しました"); go(col); }
    catch (e) { toast(e.message, true); }
  };
  m.append(el("div", { class: "toolbar", style: "margin-top:16px" },
    el("button", { class: "btn primary", onclick: save }, isNew ? "追加する" : "保存する"),
    isNew ? null : el("button", { class: "btn danger", onclick: del }, "削除")));
  if (!isNew) m.append(linkSection(col, id));
}

function linkSection(col, id) {
  const sec = el("div", { class: "section links" });
  sec.append(el("h2", {}, "関連付け"));
  sec.append(el("p", { class: "muted" },
    "スキル・知識と、それを裏付ける実績・成果物・資格・評価、所属する職務経歴・プロジェクトを結び付けます。" +
    "出力時、公開範囲外の項目は関連先からも自動で除外されます。"));
  const ids = linkedIds(id);
  const groups = {};
  for (const x of ids) (groups[colOf(x)] = groups[colOf(x)] || []).push(x);
  if (!ids.length) sec.append(el("p", { class: "muted" }, "まだ関連付けがありません。"));
  for (const [c, list] of Object.entries(groups)) {
    for (const x of list) {
      const t = getItem(x);
      if (!t) continue;
      const ln = S.data.links.find((l) => (l.a === id && l.b === x) || (l.b === id && l.a === x));
      sec.append(el("div", { class: "row" },
        el("span", { class: "rel" }, relationLabel(col, c)),
        el("span", { class: "col" }, S.schema.collections[c].label),
        el("a", { onclick: () => go(c, x) }, titleOf(t, c)),
        el("button", { class: "x", title: "関連付けを解除", "aria-label": "関連付けを解除",
          onclick: async () => { await api("DELETE", `links/${ln.id}`); await reload(); render(); } }, "解除")));
    }
  }
  const colSel = el("select", { "aria-label": "関連付ける種類" },
    ...Object.entries(S.schema.collections).filter(([k]) => k !== "jobs")
      .map(([k, c]) => el("option", { value: k }, c.label)));
  const itemSel = el("select", { "aria-label": "関連付ける項目" });
  const fill = () => {
    itemSel.replaceChildren();
    const cand = S.data[colSel.value].filter((x) => x.id !== id && !ids.includes(x.id));
    if (!cand.length) itemSel.append(el("option", { value: "" }, "(候補なし)"));
    for (const x of cand) itemSel.append(el("option", { value: x.id }, titleOf(x, colSel.value)));
  };
  const preferred = { skills: "achievements", knowledge: "achievements", projects: "positions",
    achievements: "skills", improvements: "skills", deliverables: "skills", evaluations: "achievements",
    certifications: "skills", learning: "skills", positions: "projects" }[col];
  if (preferred) colSel.value = preferred;
  colSel.addEventListener("change", fill);
  fill();
  sec.append(el("div", { class: "adder" }, colSel, itemSel,
    el("button", { class: "btn", onclick: async () => {
      if (!itemSel.value) return;
      try { await api("POST", "links", { a: id, b: itemSel.value }); await reload(); render(); toast("関連付けました"); }
      catch (e) { toast(e.message, true); }
    } }, "関連付ける")));
  return sec;
}

// ---------------------------------------------------------------- プロフィール
function renderProfile(m) {
  m.append(el("h1", {}, "プロフィール"));
  const fields = S.schema.profile_fields;
  const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() });
  for (const f of fields) form.append(...field(f, S.data.profile[f.name]));
  m.append(form);
  m.append(el("div", { class: "toolbar", style: "margin-top:16px" },
    el("button", { class: "btn primary", onclick: async () => {
      try { await api("PUT", "profile", readForm(form, fields, S.data.profile)); await reload(); toast("保存しました"); render(); }
      catch (e) { toast(e.message, true); }
    } }, "保存する")));
}

// ---------------------------------------------------------------- 対応関係
function renderTrace(m) {
  m.append(el("h1", {}, "対応関係(スキル × 根拠 × 職務経験)"));
  m.append(el("p", { class: "lead" },
    "各スキル・知識に関連付けた根拠と、その根拠が属する職務経歴を一覧します。空欄の多い行は、根拠の登録または水準の見直しが必要です。"));
  const cols = ["positions", "projects", "achievements", "improvements", "deliverables", "certifications", "evaluations", "learning"];
  const tbl = el("table", { class: "list matrix" });
  tbl.append(el("thead", {}, el("tr", {}, el("th", {}, "スキル・知識"), el("th", {}, "水準"),
    cols.map((c) => el("th", {}, S.schema.collections[c].label)))));
  const tb = el("tbody");
  const skills = [...S.data.skills.map((s) => ["skills", s]), ...S.data.knowledge.map((s) => ["knowledge", s])];
  skills.sort((a, b) => (b[1].level || 0) - (a[1].level || 0));
  for (const [sc, s] of skills) {
    const direct = linkedIds(s.id);
    const posSet = new Set(direct.filter((x) => colOf(x) === "positions"));
    for (const x of direct) {
      for (const y of linkedIds(x)) {
        if (colOf(y) === "positions") posSet.add(y);
        if (colOf(y) === "projects") for (const z of linkedIds(y)) if (colOf(z) === "positions") posSet.add(z);
      }
    }
    const cell = (c) => {
      const ids = c === "positions" ? [...posSet] : direct.filter((x) => colOf(x) === c);
      return el("td", {}, ids.map((x) => { const t = getItem(x); return t ? el("a", { onclick: () => go(c, x) }, titleOf(t, c)) : null; }));
    };
    const lv = s.level || "";
    tb.append(el("tr", {}, el("td", {}, el("a", { onclick: () => go(sc, s.id) }, s.name)),
      el("td", {}, lv + (s.target_level ? `→${s.target_level}` : "")), cols.map(cell)));
  }
  if (!skills.length) tb.append(el("tr", {}, el("td", { colspan: cols.length + 2, class: "muted" }, "スキル・知識が未登録です")));
  tbl.append(tb);
  m.append(tbl);
}

// ---------------------------------------------------------------- 検証
function renderValidate(m) {
  m.append(el("h1", {}, "検証(根拠・誇張・公開リスク)"));
  m.append(el("p", { class: "lead" },
    "根拠の不足、誇張と受け取られやすい表現、機密・権利・引用同意の問題を検出します。自動では書き換えません。"));
  const tbl = el("table", { class: "list" });
  tbl.append(el("thead", {}, el("tr", {}, ["区分", "対象", "内容", "対処"].map((h) => el("th", {}, h)))));
  const tb = el("tbody");
  for (const f of S.findings) {
    const it = f.item_id && f.collection !== "profile" && f.collection !== "links" ? getItem(f.item_id) : null;
    const target = it ? el("a", { onclick: () => go(f.collection, f.item_id), style: "color:#17365D;cursor:pointer;text-decoration:underline" },
      `${S.schema.collections[f.collection].label}: ${titleOf(it, f.collection)}`)
      : f.collection === "profile" ? el("a", { onclick: () => go("profile"), style: "color:#17365D;cursor:pointer;text-decoration:underline" }, "プロフィール") : f.item_id;
    tb.append(el("tr", { class: "sev-" + f.severity }, el("td", {}, f.severity_label), el("td", {}, target),
      el("td", {}, f.message), el("td", {}, f.hint || "")));
  }
  if (!S.findings.length) tb.append(el("tr", {}, el("td", { colspan: 4 }, "検出事項はありません。")));
  tbl.append(tb);
  m.append(tbl);
}

// ---------------------------------------------------------------- 出力
function renderOutput(m) {
  m.append(el("h1", {}, "出力"));
  m.append(el("p", { class: "lead" },
    "公開用は「公開可」のみ、応募用は「公開可」と「応募先限定」を使い、機密フラグのある項目は常に除外します。" +
    "本人用は全件を根拠区分つきで出力します。市場価値や適合率などの数値スコアは出力しません。"));
  const rep = el("select", { id: "o_kind" }, Object.entries(S.schema.reports).map(([k, r]) => el("option", { value: k }, r.label)));
  const aud = el("select", { id: "o_aud" }, Object.entries(S.schema.audiences).map(([k, v]) => el("option", { value: k }, v)));
  const job = el("select", { id: "o_job" }, el("option", { value: "" }, "(指定しない)"),
    S.data.jobs.map((j) => el("option", { value: j.id }, `${j.title}${j.company ? " / " + j.company : ""}`)));
  const unv = el("input", { type: "checkbox", id: "o_unv" });
  const syncAud = () => {
    aud.value = S.schema.reports[rep.value].default_audience;
    if (S.schema.reports[rep.value].needs_job && !job.value && S.data.jobs.length) job.value = S.data.jobs[0].id;
  };
  rep.addEventListener("change", syncAud);
  syncAud();
  m.append(el("div", { class: "out-grid" },
    el("label", { for: "o_kind" }, "出力の種類"), rep,
    el("label", { for: "o_aud" }, "読者(公開範囲)"), aud,
    el("label", { for: "o_job" }, "求人・目標職種"), job,
    el("label", { for: "o_unv" }, "本人記録のみの実績"),
    el("div", { class: "chk" }, unv, el("span", {}, "応募用・公開用にも含める(既定は除外)"))));
  const warn = el("div");
  const frame = el("iframe", { class: "preview", title: "プレビュー", sandbox: "" });
  const q = (fmt, dl) => {
    const p = new URLSearchParams({ audience: aud.value, format: fmt });
    if (job.value) p.set("job", job.value);
    if (unv.checked) p.set("include_unverified", "1");
    if (dl) p.set("download", "1");
    return `/api/report/${rep.value}?${p}`;
  };
  const preview = async () => {
    warn.replaceChildren();
    const r = await fetch(q("html"));
    if (!r.ok) { const e = await r.json(); toast(e.error, true); return; }
    const ws = JSON.parse(decodeURIComponent(r.headers.get("X-CAS-Warnings") || "%5B%5D"));
    for (const w of ws) warn.append(el("div", { class: "warnbox" + (w.includes("出力に") ? "" : " soft") }, "注意: " + w));
    frame.srcdoc = await r.text();
  };
  const fmts = S.schema.formats;
  const dlBtn = (fmt, label) => el("button", { class: "btn", onclick: async () => {
    // 生成エラーを画面に出すため先に確認し、ダウンロード自体はサーバーの添付ファイル応答に任せる
    const r = await fetch(q(fmt, false));
    if (!r.ok) { const e = await r.json(); toast(e.error, true); return; }
    const a = el("a", { href: q(fmt, true) });
    document.body.append(a); a.click(); a.remove();
  } }, label);
  m.append(el("div", { class: "toolbar", style: "margin-top:14px" },
    el("button", { class: "btn primary", onclick: preview }, "プレビュー"),
    fmts.includes("docx") ? dlBtn("docx", "Word(.docx)") : null,
    dlBtn("html", "HTML(印刷してPDF化)"), dlBtn("md", "Markdown")));
  m.append(warn, frame);
  preview();
}

// ---------------------------------------------------------------- データ
function renderData(m) {
  m.append(el("h1", {}, "データの入出力"));
  m.append(el("p", {}, "保存先: ", el("code", {}, S.schema.data_path)));
  m.append(el("p", { class: "muted" }, "保存のたびに、直前の版を同じフォルダの .backup/ に10世代まで残します。" +
    "このファイルには非公開・機密の情報が含まれます。公開リポジトリやクラウド共有フォルダに置く場合は注意してください。"));
  m.append(el("h2", {}, "書き出し"));
  m.append(el("button", { class: "btn", onclick: () => {
    const blob = new Blob([JSON.stringify(S.data, null, 2)], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: "career_assets.json" });
    document.body.append(a); a.click(); a.remove();
  } }, "JSONを書き出す(全件)"));
  m.append(el("h2", {}, "読み込み(置き換え)"));
  const file = el("input", { type: "file", accept: ".json,application/json" });
  m.append(file, el("button", { class: "btn danger", style: "margin-left:8px", onclick: async () => {
    if (!file.files[0]) return toast("ファイルを選んでください", true);
    if (!confirm("現在のデータを、選んだファイルの内容で置き換えます(直前の版はバックアップされます)。よろしいですか。")) return;
    try {
      const data = JSON.parse(await file.files[0].text());
      await api("POST", "import", data);
      await reload(); toast("読み込みました"); go("home");
    } catch (e) { toast(e.message, true); }
  } }, "読み込む"));
}

// ---------------------------------------------------------------- 起動
(async function init() {
  try {
    S.schema = await api("GET", "schema");
    for (const [k, p] of Object.entries(S.schema.id_prefix)) PREFIX[p] = k;
    document.getElementById("datapath").textContent = "データ: " + S.schema.data_path;
    await reload();
    render();
  } catch (e) {
    $main().append(el("div", { class: "warnbox" }, "起動に失敗しました: " + e.message));
  }
})();
