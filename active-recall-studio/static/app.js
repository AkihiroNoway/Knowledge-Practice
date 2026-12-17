/* Active Recall Studio フロントエンド(依存ライブラリなし) */
"use strict";

// ------------------------------------------------------------------ 基本ユーティリティ
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** 安全なDOM生成: 文字列は常にテキストノードとして挿入する */
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v; // CSPで style 属性は不可のため CSSOM で設定
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, String(v));
    }
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const state = {
  meta: null,
  settings: null,
  domains: [],
  study: null,
  dirty: false,
  listSel: -1,
};

class ApiError extends Error {
  constructor(message, errors, status) { super(message); this.errors = errors || [message]; this.status = status; }
}

async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: { "X-ARS-Client": "1" } };
  if (opts.body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch (e) {
    throw new ApiError("サーバーに接続できません。アプリが起動しているか確認してください。");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `エラー(${res.status})`, data.errors, res.status);
  return data;
}

function toast(msg, type = "info") {
  const box = $("#toast");
  const el = h("div", { class: "msg" + (type === "error" ? " error" : "") }, msg);
  box.appendChild(el);
  setTimeout(() => el.remove(), type === "error" ? 7000 : 3500);
}

function showError(e, container) {
  const errs = (e && e.errors) || [String(e && e.message ? e.message : e)];
  if (container) {
    container.replaceChildren(h("div", { class: "errors", role: "alert" }, h("strong", null, e.message || "エラー"),
      errs.length > 1 || errs[0] !== e.message ? h("ul", null, errs.map((x) => h("li", null, x))) : null));
    container.scrollIntoView({ block: "nearest" });
  } else {
    toast(errs.join(" / "), "error");
  }
}

function fmtDate(iso, withTime = true) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const p = (n) => String(n).padStart(2, "0");
  const s = `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`;
  return withTime ? `${s} ${p(d.getHours())}:${p(d.getMinutes())}` : s;
}

function relDue(iso) {
  if (!iso) return "未学習";
  const diff = new Date(iso) - new Date();
  if (diff <= 0) return "復習期限";
  const days = diff / 86400000;
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}時間後`;
  return `${Math.round(days)}日後`;
}

const qtypeLabel = (code) => (state.meta?.qtypes.find((t) => t.code === code) || {}).label || code;
const qtypeInfo = (code) => state.meta?.qtypes.find((t) => t.code === code) || {};
const scoreLabel = (v) => (state.meta?.self_scores.find((s) => s.value === v) || {}).label || "-";

function masteryBar(m) {
  if (m === null || m === undefined) return h("span", { class: "muted small" }, "未学習");
  const pct = Math.round(m * 100);
  return h("span", { title: `習熟度 ${pct}%` }, h("span", { class: "bar" }, h("span", { style: `width:${pct}%` })), " ", h("span", { class: "small" }, `${pct}%`));
}

function sampleTag(isSample) { return isSample ? h("span", { class: "tag sample", title: "サンプルデータ" }, "サンプル") : null; }

// ------------------------------------------------------------------ Markdown(安全なサブセット)
function inlineMd(text) {
  const out = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(h("code", null, m[1].slice(1, -1)));
    else if (m[2]) out.push(h("strong", null, m[2].slice(2, -2)));
    else if (m[3]) out.push(h("a", { href: m[4], target: "_blank", rel: "noopener noreferrer" }, m[3].slice(1, m[3].indexOf("]"))));
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function md(text) {
  const root = h("div", { class: "md" });
  const lines = String(text || "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      root.appendChild(h("pre", null, h("code", null, buf.join("\n"))));
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = h("ul");
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) ul.appendChild(h("li", null, inlineMd(lines[i++].replace(/^\s*[-*+]\s+/, ""))));
      root.appendChild(ul);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol = h("ol");
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) ol.appendChild(h("li", null, inlineMd(lines[i++].replace(/^\s*\d+[.)]\s+/, ""))));
      root.appendChild(ol);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|[-*+]\s|\d+[.)]\s)/.test(lines[i])) buf.push(lines[i++]);
    const p = h("p");
    buf.forEach((b, j) => { if (j) p.appendChild(h("br")); inlineMd(b).forEach((n) => p.append(n)); });
    root.appendChild(p);
  }
  return root;
}

// ------------------------------------------------------------------ モーダル
function modal({ title, body, okText = "OK", cancelText = "キャンセル", danger = false, requireText = null }) {
  return new Promise((resolve) => {
    const dlg = $("#modal");
    const input = requireText ? h("input", { type: "text", "aria-label": "確認入力", autocomplete: "off" }) : null;
    const ok = h("button", { class: danger ? "danger" : "primary", type: "button" }, okText);
    const cancel = cancelText ? h("button", { type: "button" }, cancelText) : null;
    const close = (v) => { dlg.close(); resolve(v); };
    ok.addEventListener("click", () => {
      if (requireText && input.value.trim() !== requireText) { input.focus(); toast(`「${requireText}」と入力してください。`, "error"); return; }
      close(true);
    });
    if (cancel) cancel.addEventListener("click", () => close(false));
    dlg.onclose = () => resolve(false);
    dlg.oncancel = (ev) => { ev.preventDefault(); close(false); };
    dlg.replaceChildren(
      h("div", { class: "dlg-head", id: "modal-title" }, title),
      h("div", { class: "dlg-body" }, body instanceof Node ? body : h("p", null, body),
        requireText ? h("div", null, h("label", null, `確認のため「${requireText}」と入力してください`), input) : null),
      h("div", { class: "dlg-foot" }, cancel, ok),
    );
    dlg.showModal();
    (input || ok).focus();
  });
}

// ------------------------------------------------------------------ ルーティング
const routes = [
  [/^\/$/, viewHome, "home"],
  [/^\/study$/, viewStudySetup, "study"],
  [/^\/study\/run$/, () => (state.study ? showStudyQuestion() : viewStudySetup()), "study"],
  [/^\/study\/(\d+)$/, (m) => startSingle(Number(m[1])), "study"],
  [/^\/questions$/, viewQuestions, "questions"],
  [/^\/questions\/new$/, () => viewEdit(null), "new"],
  [/^\/questions\/(\d+)\/edit$/, (m) => viewEdit(Number(m[1])), "questions"],
  [/^\/import$/, viewImport, "import"],
  [/^\/history$/, viewHistory, "history"],
  [/^\/domains$/, viewDomains, "domains"],
  [/^\/settings$/, viewSettings, "settings"],
];

let lastHash = location.hash;
async function router() {
  const path = (location.hash || "#/").slice(1).split("?")[0] || "/";
  if (state.dirty && location.hash !== lastHash) {
    const go = await modal({ title: "未保存の変更", body: "編集中の内容は保存されていません。移動しますか。", okText: "破棄して移動", danger: true });
    if (!go) { history.replaceState(null, "", lastHash || "#/"); return; }
    state.dirty = false;
  }
  lastHash = location.hash;
  const tok = ++navSeq;
  if (state.study && !path.startsWith("/study")) stopTimer();
  for (const [re, fn, nav] of routes) {
    const m = path.match(re);
    if (m) {
      $$(".nav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === nav));
      const main = $("#main");
      main.replaceChildren(h("p", { class: "muted" }, "読み込み中..."));
      try {
        await fn(m);
      } catch (e) {
        if (e instanceof StaleRender || tok !== navSeq) return;
        main.replaceChildren(h("h1", null, "エラー"));
        const box = h("div");
        main.appendChild(box);
        showError(e, box);
      }
      if (tok !== navSeq) return;
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      return;
    }
  }
  location.hash = "#/";
}

// 画面遷移の世代番号. 読込中に別の画面へ移動した場合、古い画面の描画を破棄する
let navSeq = 0;
class StaleRender extends Error {}
function pageAt(tok, ...args) {
  if (tok !== navSeq) throw new StaleRender();
  return page(...args);
}

function page(title, lead, ...content) {
  const main = $("#main");
  document.title = `${title} - Active Recall Studio`;
  main.replaceChildren(...[h("h1", null, title), lead ? h("p", { class: "lead" }, lead) : null, ...content.flat(Infinity)].filter((x) => x !== null && x !== undefined && x !== false));
  return main;
}

async function loadDomains() {
  state.domains = (await api("/api/domains")).items;
  return state.domains;
}

function domainSelect(value, { all = true, includeArchived = false, name = "domain" } = {}) {
  return h("select", { name, "aria-label": "分野" },
    all ? h("option", { value: "" }, "すべての分野") : null,
    state.domains.filter((d) => includeArchived || !d.archived).map((d) =>
      h("option", { value: d.id, selected: String(d.id) === String(value) }, d.name + (d.is_sample && d.sample_count === d.question_count ? "(サンプル)" : ""))));
}

function typeSelect(value, { all = true, name = "type" } = {}) {
  return h("select", { name, "aria-label": "形式" },
    all ? h("option", { value: "" }, "すべての形式") : null,
    state.meta.qtypes.map((t) => h("option", { value: t.code, selected: t.code === value }, t.label)));
}

function sampleSelect(value) {
  return h("select", { name: "sample", "aria-label": "データ種別" },
    h("option", { value: "all", selected: value === "all" }, "実データとサンプル"),
    h("option", { value: "real", selected: value === "real" }, "実データのみ"),
    h("option", { value: "sample", selected: value === "sample" }, "サンプルのみ"));
}

// ------------------------------------------------------------------ ホーム
async function viewHome() {
  const navTok = navSeq;
  const [s] = await Promise.all([api("/api/stats"), loadDomains()]);
  const statBox = (v, l) => h("div", { class: "stat" }, h("div", { class: "v" }, v), h("div", { class: "l" }, l));
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    days.push(d.toISOString().slice(0, 10));
  }
  const byDay = Object.fromEntries(s.recent.map((r) => [r.day, r.n]));
  const maxN = Math.max(1, ...days.map((d) => byDay[d] || 0));

  const content = [];
  if (s.questions === 0) {
    content.push(h("div", { class: "panel notice" },
      h("h3", null, "はじめに"),
      h("p", null, "まだ問題がありません。次のいずれかから始めてください。"),
      h("div", { class: "btns" },
        h("button", { class: "primary", onclick: loadSamples }, "サンプル問題を読み込む"),
        h("a", { class: "btn", href: "#/questions/new" }, "問題を作成"),
        h("a", { class: "btn", href: "#/import" }, "ファイルから一括登録")),
      h("p", { class: "hint" }, "サンプル問題は「サンプル」と表示され、設定画面からまとめて削除できます。実データとは区別されます。")));
  }
  content.push(
    h("div", { class: "stats" },
      statBox(s.due, "復習期限の問題"), statBox(s.new, "未学習の問題"), statBox(s.weak, "苦手(習熟度50%未満)"),
      statBox(s.mastered, "定着(習熟度80%以上)"), statBox(s.attempts_today, "今日の解答数")),
    h("div", { class: "btns" },
      h("a", { class: "btn primary", href: "#/study" }, "学習を始める"),
      s.unrated ? h("a", { class: "btn", href: "#/history" }, `自己評価が未記録の解答 ${s.unrated}件`) : null),
    h("p", { class: "small muted" }, `問題数 ${s.questions}(実データ ${s.real_questions} / サンプル ${s.sample_questions})`),
  );

  const recs = h("section", null, h("h2", null, "おすすめの問題"));
  if (!s.recommendations.length) recs.appendChild(h("p", { class: "muted" }, "現在おすすめできる問題はありません。"));
  else recs.appendChild(recList(s.recommendations));
  content.push(recs);

  content.push(h("h2", null, "分野別の状況"),
    s.domains.length ? h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "分野"), h("th", { class: "num" }, "問題数"), h("th", null, "平均習熟度"), h("th", null, ""))),
      h("tbody", null, s.domains.map((d) => h("tr", null,
        h("td", null, d.name, " ", sampleTag(d.is_sample && d.sample_count === d.question_count)),
        h("td", { class: "num" }, d.question_count),
        h("td", null, masteryBar(d.question_count ? d.avg_mastery : null)),
        h("td", null, h("a", { href: `#/questions?domain=${d.id}` }, "一覧"), " ", h("button", { class: "link", onclick: () => startQueue({ mode: "mixed", domain: d.id }) }, "この分野を学習")))))))
      : h("p", { class: "muted" }, "分野がありません。"));

  content.push(h("h2", null, "形式別の習熟度"),
    h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "形式"), h("th", { class: "num" }, "問題数"), h("th", null, "平均習熟度"))),
      h("tbody", null, state.meta.qtypes.map((t) => {
        const r = s.by_type.find((x) => x.qtype === t.code);
        return h("tr", null, h("td", null, t.label), h("td", { class: "num" }, r ? r.n : 0), h("td", null, r ? masteryBar(r.m) : h("span", { class: "muted small" }, "-")));
      })))));

  content.push(h("h2", null, "直近14日間の解答数"),
    h("div", { class: "activity", role: "img", "aria-label": "直近14日間の日別解答数" },
      days.map((d) => h("div", { style: `height:${((byDay[d] || 0) / maxN) * 100}%`, title: `${d}: ${byDay[d] || 0}件` }))),
    h("div", { class: "activity-labels" }, days.map((d) => h("span", null, d.slice(8)))));

  pageAt(navTok, "ホーム", "能動的に思い出し、自分の言葉で説明することで、知識を定着させます。", ...content);
}

function recList(items) {
  return h("ul", { class: "rec-list" }, items.map((r) => h("li", null,
    h("div", null,
      h("div", null, h("span", { class: "tag type" }, qtypeLabel(r.qtype)), r.title),
      h("div", { class: "why" }, `${r.domain_name} / ${r.reason}`)),
    h("div", { class: "btns", style: "margin:0" }, masteryBar(r.mastery), h("a", { class: "btn", href: `#/study/${r.id}` }, "解く")))));
}

async function loadSamples() {
  try {
    const r = await api("/api/samples/load", { method: "POST", body: {} });
    toast(`サンプル問題を${r.created}件読み込みました${r.skipped ? `(既存${r.skipped}件はスキップ)` : ""}。`);
    router();
  } catch (e) { showError(e); }
}

// ------------------------------------------------------------------ 学習
function readHashParams() {
  const q = (location.hash.split("?")[1] || "");
  return Object.fromEntries(new URLSearchParams(q));
}

async function viewStudySetup() {
  const navTok = navSeq;
  stopTimer();
  state.study = null;
  await loadDomains();
  const pref = JSON.parse(localStorage.getItem("ars.studySetup") || "{}");
  const form = h("form", { class: "panel" },
    h("div", { class: "form-grid" },
      h("div", null, h("label", null, "出題方法"),
        h("select", { name: "mode" },
          [["mixed", "おすすめ順(復習期限 → 未学習 → 苦手)"], ["due", "復習期限の問題のみ"], ["new", "未学習の問題のみ"], ["weak", "苦手な問題のみ"], ["random", "ランダム"]]
            .map(([v, l]) => h("option", { value: v, selected: (pref.mode || "mixed") === v }, l)))),
      h("div", null, h("label", null, "分野"), domainSelect(pref.domain)),
      h("div", null, h("label", null, "形式"), typeSelect(pref.type)),
      h("div", null, h("label", null, "データ"), sampleSelect(pref.sample || state.settings.sample_filter)),
      h("div", null, h("label", null, "問題数"), h("input", { type: "number", name: "limit", min: 1, max: 100, value: pref.limit || 10 }))),
    h("div", { class: "btns" }, h("button", { class: "primary", type: "submit" }, "開始")));
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    localStorage.setItem("ars.studySetup", JSON.stringify(f));
    startQueue(f);
  });
  pageAt(navTok, "学習する", "問題を見て、まず何も見ずに思い出して書きます。次に、なぜそう言えるのかを説明します。", form,
    h("div", { class: "panel sub small" },
      h("h3", null, "学習の流れ"),
      h("ol", null,
        h("li", null, "問題を読み、模範解答を見ずに解答を書く(能動的想起)"),
        h("li", null, "根拠や理由を自分の言葉で説明する(自己説明)"),
        h("li", null, "提出後、模範解答・重要な要素・誤解しやすい点・関連知識を確認する"),
        h("li", null, "想起できた要素にチェックし、0から3の自己評価と振り返りを記録する"),
        h("li", null, "必要に応じてAI評価(任意)を受け、推薦された前提知識・類似問題に進む"))));
}

async function startQueue(f) {
  const p = new URLSearchParams({ mode: f.mode || "mixed", limit: f.limit || 10, sample: f.sample || "all" });
  if (f.domain) p.set("domain", f.domain);
  if (f.type) p.set("type", f.type);
  try {
    const r = await api("/api/study/queue?" + p);
    if (!r.ids.length) { toast("条件に合う問題がありません。条件を変えてください。", "error"); return; }
    runStudy({ queue: r.ids, pos: 0 });
  } catch (e) { showError(e); }
}

/** 出題を開始する. 画面遷移はルーター経由で1回だけ行い、描画の競合を避ける */
function runStudy(study) {
  state.study = study;
  if (location.hash === "#/study/run") router();
  else location.hash = "#/study/run";
}

async function startSingle(id) {
  state.study = { queue: [id], pos: 0, single: true };
  await showStudyQuestion();
}

let timerHandle = null;
function stopTimer() { if (timerHandle) clearInterval(timerHandle); timerHandle = null; }

async function showStudyQuestion() {
  const navTok = navSeq;
  const st = state.study;
  const qid = st.queue[st.pos];
  const q = await api(`/api/questions/${qid}?study=1`);
  st.q = q; st.attempt = null; st.full = null; st.started = Date.now(); st.rated = false;
  const info = qtypeInfo(q.qtype);
  const answer = h("textarea", { id: "answer", rows: 8, placeholder: "模範解答を見ずに、思い出せることを書いてください。", "aria-label": "解答" });
  const expl = h("textarea", { id: "explanation", rows: 4, placeholder: info.explain || "", "aria-label": "自己説明" });
  const timer = h("span", { class: "timer", "aria-label": "経過時間" }, "00:00");
  stopTimer();
  timerHandle = setInterval(() => {
    const s = Math.floor((Date.now() - st.started) / 1000);
    timer.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
  const errBox = h("div");
  const submit = async (giveUp = false) => {
    const a = giveUp ? (answer.value.trim() || "(想起できなかった)") : answer.value;
    try {
      const r = await api("/api/attempts", { method: "POST", body: { question_id: qid, answer: a, explanation: expl.value, duration_sec: Math.round((Date.now() - st.started) / 1000) } });
      stopTimer();
      st.attempt = r.attempt; st.full = r.question;
      showStudyReview();
    } catch (e) { showError(e, errBox); }
  };
  answer.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submit(); } });
  expl.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); submit(); } });

  pageAt(navTok, "学習する", null,
    h("div", { class: "progress-line" }, st.single ? "個別出題" : `${st.pos + 1} / ${st.queue.length} 問`, "  ", timer),
    questionHeader(q),
    h("div", { class: "guide" }, info.guide),
    h("label", { for: "answer" }, "解答(能動的想起)"), answer,
    h("label", { for: "explanation" }, "自己説明: ", h("span", { class: "muted" }, info.explain)), expl,
    errBox,
    h("div", { class: "btns" },
      h("button", { class: "primary", onclick: () => submit() }, "提出して答え合わせ (Ctrl+Enter)"),
      h("button", { onclick: () => submit(true) }, "思い出せない"),
      !st.single && st.pos + 1 < st.queue.length ? h("button", { onclick: () => { st.pos++; showStudyQuestion(); } }, "スキップ") : null,
      h("a", { class: "btn", href: "#/study" }, "中断")));
  answer.focus();
}

function questionHeader(q) {
  return h("div", null,
    h("div", { class: "q-meta" },
      h("span", { class: "tag" }, q.domain_name),
      h("span", { class: "tag type" }, qtypeLabel(q.qtype)),
      h("span", { class: "tag" }, `難易度 ${q.difficulty}`),
      q.concept ? h("span", { class: "tag" }, `概念: ${q.concept}`) : null,
      sampleTag(q.is_sample)),
    h("div", { class: "q-title" }, q.title),
    h("div", { class: "prompt" }, md(q.prompt)),
    q.figure_text ? h("pre", { class: "figure", "aria-label": "図" }, q.figure_text) : null,
    q.figure_image ? h("img", { class: "figure-img", src: q.figure_image, alt: "問題の図" }) : null);
}

function showStudyReview() {
  const navTok = navSeq;
  const st = state.study;
  const q = st.full, a = st.attempt;
  const auto = a.auto_eval || {};
  const checks = (q.key_points || []).map((p, i) => {
    const ap = (auto.points || [])[i];
    return h("li", null,
      h("label", null, h("input", { type: "checkbox", name: "kp", value: i }), h("span", null, p)),
      ap ? h("span", { class: "auto-mark" + (ap.covered ? " hit" : ""), title: `一致率 ${Math.round(ap.ratio * 100)}%` }, ap.covered ? "簡易照合: 含む" : "簡易照合: 不明") : null);
  });
  let selected = null;
  const scoreBtns = state.meta.self_scores.map((s) => h("button", {
    type: "button", "aria-pressed": "false", dataset: { score: s.value },
    onclick: () => selectScore(s.value),
  }, h("span", { class: "k" }, s.value), s.label, h("span", { class: "d" }, s.desc)));
  function selectScore(v) {
    selected = v;
    scoreBtns.forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.score) === v)));
  }
  st.selectScore = selectScore;
  const conf = h("select", { name: "confidence", "aria-label": "確信度" },
    h("option", { value: "" }, "未選択"), h("option", { value: "1" }, "1: 自信がない"), h("option", { value: "2" }, "2: やや自信がある"), h("option", { value: "3" }, "3: 自信がある"));
  const refl = h("textarea", { rows: 3, placeholder: "抜けていた要素、誤解していた点、次に意識することなど", "aria-label": "振り返り" });
  const errBox = h("div");
  const after = h("div");
  const saveBtn = h("button", { class: "primary" }, "自己評価を保存");
  const save = async () => {
    if (selected === null) { showError(new ApiError("自己評価(0から3)を選んでください。"), errBox); return; }
    try {
      const checked = $$("input[name=kp]:checked").map((c) => Number(c.value));
      const r = await api(`/api/attempts/${a.id}/self`, { method: "PUT", body: { self_score: selected, checked_points: checked, confidence: conf.value || null, reflection: refl.value } });
      errBox.replaceChildren();
      st.rated = true;
      saveBtn.textContent = "自己評価を更新";
      renderAfter(r);
      toast("自己評価を保存しました。");
    } catch (e) { showError(e, errBox); }
  };
  saveBtn.addEventListener("click", save);
  st.saveSelf = save;

  function renderAfter(r) {
    const rec = r.recommendations;
    after.replaceChildren(
      h("div", { class: "panel sub" },
        h("p", null, `次回の復習: ${fmtDate(r.review.due_at)}(${relDue(r.review.due_at)})  習熟度: ${Math.round(r.review.mastery * 100)}%`),
        rec.message ? h("p", null, rec.message) : null,
        rec.prerequisites.length ? [h("h3", null, "前提知識の問題"), recList(rec.prerequisites)] : null,
        rec.similar.length ? [h("h3", null, "類似問題"), recList(rec.similar)] : null,
        !rec.prerequisites.length && !rec.similar.length ? h("p", { class: "muted" }, "関連する問題は見つかりませんでした。概念・前提知識・タグを設定すると推薦されます。") : null));
  }

  const main = pageAt(navTok, "学習する: 答え合わせ", null,
    h("div", { class: "progress-line" }, st.single ? "個別出題" : `${st.pos + 1} / ${st.queue.length} 問`, `  解答時間 ${a.duration_sec ?? "-"}秒`),
    questionHeader(q),
    h("div", { class: "cols" },
      h("div", null,
        h("div", { class: "panel sub" }, h("h3", null, "あなたの解答"), md(a.answer || "(空欄)"),
          a.explanation ? [h("h3", null, "あなたの自己説明"), md(a.explanation)] : null),
        auto.numeric ? h("div", { class: "panel auto" }, h("h3", null, "数値の自動照合(参考)"),
          h("p", { class: auto.numeric.match ? "ok" : "ng" },
            auto.numeric.match ? "一致しています。" : "一致しません。",
            ` 期待値 ${auto.numeric.expected}${q.unit ? " " + q.unit : ""}(許容誤差 ±${auto.numeric.tolerance})、読み取った値 ${auto.numeric.found ?? "なし"}`)) : null),
      h("div", null,
        h("div", { class: "panel" }, h("h3", null, "模範解答"), md(q.model_answer)))),
    h("div", { class: "panel" },
      h("h3", null, "重要な要素(想起できたものにチェック)"),
      checks.length ? h("ul", { class: "points" }, checks) : h("p", { class: "muted" }, "重要な要素は登録されていません。"),
      auto.points && auto.points.length ? h("p", { class: "hint" }, `簡易照合は文字の一致に基づく参考値です(一致 ${Math.round((auto.coverage || 0) * 100)}%)。言い換えは判定できないため、チェックは自分で判断してください。`) : null),
    q.misconceptions.length ? h("div", { class: "panel" }, h("h3", null, "誤解しやすい点"), h("ul", null, q.misconceptions.map((m) => h("li", null, m)))) : null,
    q.related ? h("div", { class: "panel" }, h("h3", null, "関連知識"), md(q.related)) : null,
    h("div", { class: "panel self" },
      h("h3", null, "自己評価(あなた自身の判定。復習間隔はこの評価で決まります)"),
      h("div", { class: "score-buttons", role: "group", "aria-label": "自己評価" }, scoreBtns),
      h("div", { class: "form-grid" }, h("div", null, h("label", null, "確信度"), conf)),
      h("label", null, "振り返り"), refl,
      errBox,
      h("div", { class: "btns" }, saveBtn, h("span", { class: "hint" }, "キー 0から3で評価を選択、Ctrl+Enter で保存"))),
    aiPanel(a),
    after,
    h("div", { class: "btns" }, h("a", { class: "btn", href: `#/questions/${q.id}/edit` }, "この問題を編集"), nextButtons()));
  refl.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); save(); } });
  main.querySelector(".score-buttons button").focus();
}

function nextButtons() {
  const st = state.study;
  const hasNext = st && !st.single && st.pos + 1 < st.queue.length;
  return h("span", { class: "btns", style: "margin:0" },
    hasNext ? h("button", { class: "primary", onclick: goNext }, "次の問題へ (n)") : h("a", { class: "btn", href: "#/study" }, "学習を終える"));
}

function goNext() {
  const st = state.study;
  if (!st || st.single || st.pos + 1 >= st.queue.length) return;
  if (st.attempt && !st.rated) {
    modal({ title: "自己評価が未保存です", body: "自己評価を保存せずに次へ進みますか。解答は保存済みで、後から履歴画面で評価できます。", okText: "次へ進む" }).then((ok) => {
      if (ok) { st.pos++; showStudyQuestion(); }
    });
    return;
  }
  st.pos++;
  showStudyQuestion();
}

function aiPanel(a) {
  const box = h("div", { class: "panel ai" });
  const s = state.settings;
  const render = (att) => {
    box.replaceChildren(h("h3", null, "AI評価(任意・参考情報。自己評価や復習間隔には影響しません)"));
    if (att.ai_eval) { box.appendChild(aiResult(att.ai_eval)); return; }
    if (!s.ai_enabled) {
      box.appendChild(h("p", { class: "small muted" }, "AI評価は無効です。使う場合は「設定・データ」で有効にしてください。AIを使わなくても、自己評価と簡易照合で学習を進められます。"));
      return;
    }
    const err = h("div");
    const btn = h("button", null, "AIに評価を依頼する");
    btn.addEventListener("click", async () => {
      btn.disabled = true; btn.textContent = "評価中...";
      try { render(await api(`/api/attempts/${att.id}/ai`, { method: "POST", body: {} })); }
      catch (e) { btn.disabled = false; btn.textContent = "AIに評価を依頼する"; showError(e, err); }
    });
    box.append(h("p", { class: "small" }, "問題・模範解答・あなたの解答が外部のAI API(Anthropic)に送信されます。個人情報や機密情報を含む解答は送信しないでください。"), h("div", { class: "btns" }, btn), err);
  };
  render(a);
  return box;
}

function aiResult(r) {
  return h("div", null,
    h("p", null, h("span", { class: "badge ai" }, `AI評価 ${r.score}点 / ${r.verdict}`), " ", h("span", { class: "small muted" }, r.model || "")),
    md(r.feedback || ""),
    r.missing_points?.length ? [h("h3", null, "不足している要素"), h("ul", null, r.missing_points.map((x) => h("li", null, x)))] : null,
    r.misconceptions_found?.length ? [h("h3", null, "見られた誤解"), h("ul", null, r.misconceptions_found.map((x) => h("li", null, x)))] : null,
    r.next_steps?.length ? [h("h3", null, "次の学習"), h("ul", null, r.next_steps.map((x) => h("li", null, x)))] : null);
}

// ------------------------------------------------------------------ 問題一覧
async function viewQuestions() {
  const navTok = navSeq;
  await loadDomains();
  const hp = readHashParams();
  const saved = JSON.parse(sessionStorage.getItem("ars.qfilter") || "{}");
  const f = Object.assign({ q: "", domain: "", type: "", difficulty: "", status: "", sample: state.settings.sample_filter, tag: "", archived: "0", sort: "updated", order: "desc" }, saved, hp);
  const search = h("input", { type: "search", id: "q-search", placeholder: "キーワード検索(タイトル・問題文・概念・タグ・模範解答)  /", value: f.q, "aria-label": "検索" });
  const status = h("select", { name: "status", "aria-label": "学習状況" },
    [["", "すべての状況"], ["due", "復習期限"], ["new", "未学習"], ["weak", "苦手"], ["mastered", "定着"]].map(([v, l]) => h("option", { value: v, selected: f.status === v }, l)));
  const diff = h("select", { name: "difficulty", "aria-label": "難易度" }, h("option", { value: "" }, "すべての難易度"), [1, 2, 3, 4, 5].map((n) => h("option", { value: n, selected: String(f.difficulty) === String(n) }, `難易度 ${n}`)));
  const tag = h("select", { name: "tag", "aria-label": "タグ" }, h("option", { value: "" }, "すべてのタグ"), state.meta.tags.map((t) => h("option", { value: t, selected: f.tag === t }, t)));
  const archived = h("select", { name: "archived", "aria-label": "アーカイブ" }, h("option", { value: "0", selected: f.archived === "0" }, "有効な問題"), h("option", { value: "1", selected: f.archived === "1" }, "アーカイブ済み"));
  const sort = h("select", { name: "sort", "aria-label": "並べ替え" },
    [["updated", "更新日"], ["created", "作成日"], ["title", "タイトル"], ["domain", "分野"], ["type", "形式"], ["difficulty", "難易度"], ["mastery", "習熟度"], ["due", "次回復習"]].map(([v, l]) => h("option", { value: v, selected: f.sort === v }, `並べ替え: ${l}`)));
  const order = h("select", { name: "order", "aria-label": "順序" }, h("option", { value: "desc", selected: f.order === "desc" }, "降順"), h("option", { value: "asc", selected: f.order === "asc" }, "昇順"));
  const controls = [domainSelect(f.domain), typeSelect(f.type), diff, status, sampleSelect(f.sample), tag, archived, sort, order];
  const listBox = h("div");
  const countLine = h("p", { class: "small muted" });
  let items = [], limit = 100;

  async function load() {
    const params = { q: search.value };
    controls.forEach((c) => { params[c.name] = c.value; });
    sessionStorage.setItem("ars.qfilter", JSON.stringify(params));
    const p = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== ""));
    p.set("limit", limit);
    const r = await api("/api/questions?" + p);
    items = r.items;
    state.listSel = -1;
    countLine.textContent = `${r.total}件中 ${items.length}件を表示`;
    if (!items.length) { listBox.replaceChildren(h("div", { class: "empty" }, "条件に合う問題はありません。")); return; }
    listBox.replaceChildren(h("div", { class: "table-wrap" }, h("table", { id: "q-table" },
      h("thead", null, h("tr", null, ["タイトル", "分野", "形式", "難易度", "習熟度", "次回復習", "解答数", "更新日", "操作"].map((t, i) => h("th", { class: [3, 6].includes(i) ? "num" : null }, t)))),
      h("tbody", null, items.map((q, i) => h("tr", { dataset: { idx: i } },
        h("td", null, h("a", { href: `#/study/${q.id}` }, q.title), " ", sampleTag(q.is_sample), q.concept ? h("div", { class: "small muted" }, `概念: ${q.concept}`) : null),
        h("td", null, q.domain_name),
        h("td", null, qtypeLabel(q.qtype)),
        h("td", { class: "num" }, q.difficulty),
        h("td", null, masteryBar(q.mastery)),
        h("td", null, relDue(q.due_at)),
        h("td", { class: "num" }, q.attempt_count),
        h("td", { class: "small" }, fmtDate(q.updated_at, false)),
        h("td", { style: "white-space:nowrap" },
          h("a", { href: `#/study/${q.id}` }, "解く"), " | ",
          h("a", { href: `#/questions/${q.id}/edit` }, "編集"), " | ",
          h("button", { class: "link", onclick: () => toggleArchive(q) }, q.archived ? "復元" : "アーカイブ"))))))),
      r.total > items.length ? h("div", { class: "btns" }, h("button", { onclick: () => { limit += 100; load(); } }, "さらに表示")) : null);
  }
  async function toggleArchive(q) {
    if (!q.archived) {
      const ok = await modal({ title: "問題のアーカイブ", body: `「${q.title}」をアーカイブします。学習や一覧には表示されなくなりますが、解答履歴は残り、いつでも復元できます。`, okText: "アーカイブする" });
      if (!ok) return;
    }
    try { await api(`/api/questions/${q.id}/archive`, { method: "POST", body: { archived: !q.archived } }); toast(q.archived ? "復元しました。" : "アーカイブしました。"); load(); }
    catch (e) { showError(e); }
  }
  let t;
  search.addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });
  controls.forEach((c) => c.addEventListener("change", load));
  pageAt(navTok, "問題一覧", null,
    h("div", { class: "toolbar" }, search, h("a", { class: "btn primary", href: "#/questions/new" }, "新規作成")),
    h("div", { class: "toolbar" }, controls,
      h("button", { onclick: () => {
        // 画面を作り直さずにその場で既定値へ戻す(描画の競合を避ける)
        search.value = "";
        const defaults = { sample: state.settings.sample_filter, archived: "0", sort: "updated", order: "desc" };
        controls.forEach((c) => { c.value = defaults[c.name] ?? ""; });
        history.replaceState(null, "", "#/questions");
        load();
      } }, "条件をクリア"),
      h("button", { onclick: () => {
        const ids = items.map((q) => q.id);
        if (!ids.length) return;
        runStudy({ queue: ids, pos: 0 });
      } }, "表示中の問題を学習")),
    countLine, listBox,
    h("p", { class: "hint" }, "キーボード: / で検索、j / k で行を移動、Enter で解く、e で編集"));
  state.listItems = () => items;
  await load();
}

function moveListSel(delta) {
  const rows = $$("#q-table tbody tr");
  if (!rows.length) return;
  state.listSel = Math.max(0, Math.min(rows.length - 1, state.listSel + delta));
  rows.forEach((r, i) => r.classList.toggle("sel", i === state.listSel));
  rows[state.listSel].scrollIntoView({ block: "nearest" });
}

// ------------------------------------------------------------------ 問題の作成・編集
async function viewEdit(id) {
  const navTok = navSeq;
  await loadDomains();
  const q = id ? await api(`/api/questions/${id}`) : { qtype: "definition", difficulty: 2, key_points: [], misconceptions: [], prerequisites: [], tags: [], domain_id: state.domains.find((d) => !d.archived)?.id };
  const errBox = h("div");
  const field = (name, label, el, hint) => h("div", null, h("label", { for: "f-" + name }, label), el, hint ? h("p", { class: "hint" }, hint) : null);
  const inp = (name, value, attrs = {}) => h("input", Object.assign({ type: "text", id: "f-" + name, name, value: value ?? "" }, attrs));
  const ta = (name, value, rows = 4, attrs = {}) => h("textarea", Object.assign({ id: "f-" + name, name, rows }, attrs), value ?? "");
  const domainSel = domainSelect(q.domain_id, { all: false, includeArchived: true, name: "domain_id" });
  domainSel.id = "f-domain_id";
  domainSel.appendChild(h("option", { value: "__new" }, "+ 新しい分野を作成..."));
  const newDomain = inp("new_domain", "", { placeholder: "新しい分野名", hidden: true });
  domainSel.addEventListener("change", () => { newDomain.hidden = domainSel.value !== "__new"; if (!newDomain.hidden) newDomain.focus(); });
  const typeSel = typeSelect(q.qtype, { all: false, name: "qtype" }); typeSel.id = "f-qtype";
  const calcBox = h("div", { class: "form-grid" },
    field("answer_value", "数値解答(計算問題の自動照合)", inp("answer_value", q.answer_value, { inputmode: "decimal" })),
    field("tolerance", "許容誤差(±)", inp("tolerance", q.tolerance, { inputmode: "decimal" }), "空欄の場合は数値解答の1%"),
    field("unit", "単位", inp("unit", q.unit)));
  const figImg = { value: q.figure_image || "" };
  const imgPreview = h("div");
  const renderImg = () => imgPreview.replaceChildren(figImg.value ? h("div", null, h("img", { class: "figure-img", src: figImg.value, alt: "図のプレビュー", style: "max-height:200px" }), h("div", null, h("button", { type: "button", class: "link", onclick: () => { figImg.value = ""; state.dirty = true; renderImg(); } }, "画像を削除"))) : "");
  renderImg();
  const fileIn = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/svg+xml", "aria-label": "図の画像" });
  fileIn.addEventListener("change", () => {
    const file = fileIn.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast("画像は2MB以内にしてください。", "error"); fileIn.value = ""; return; }
    const rd = new FileReader();
    rd.onload = () => { figImg.value = rd.result; state.dirty = true; renderImg(); };
    rd.readAsDataURL(file);
  });
  const concepts = h("datalist", { id: "concept-list" }, state.meta.concepts.map((c) => h("option", { value: c })));
  const form = h("form", { novalidate: true },
    h("div", { class: "form-grid" },
      field("domain_id", "分野(必須)", h("div", null, domainSel, newDomain)),
      field("qtype", "形式(必須)", typeSel),
      field("difficulty", "難易度(1から5)", inp("difficulty", q.difficulty, { type: "number", min: 1, max: 5 }))),
    field("title", "タイトル(必須)", inp("title", q.title, { maxlength: 200, style: "width:100%" })),
    field("prompt", "問題文(必須)", ta("prompt", q.prompt, 5), "Markdownの一部(箇条書き、番号付きリスト、```コード```、`インライン`)が使えます。"),
    h("details", { open: q.qtype === "diagram" || !!q.figure_text || !!q.figure_image },
      h("summary", null, "図(図の説明問題などで使用)"),
      field("figure_text", "図(テキスト・アスキーアート)", ta("figure_text", q.figure_text, 6, { class: "code" })),
      h("label", null, "図(画像ファイル)"), fileIn, imgPreview),
    field("model_answer", "模範解答(必須)", ta("model_answer", q.model_answer, 6)),
    field("key_points", "重要な要素(1行に1つ)", ta("key_points", (q.key_points || []).join("\n"), 5), "答え合わせで「想起できた要素」をチェックする単位になります。"),
    field("misconceptions", "誤解しやすい点(1行に1つ)", ta("misconceptions", (q.misconceptions || []).join("\n"), 3)),
    field("related", "関連知識", ta("related", q.related, 3)),
    h("div", { class: "form-grid" },
      field("concept", "概念(この問題が扱う知識の名前)", inp("concept", q.concept, { list: "concept-list" }), "推薦に使います。同じ概念の問題が類似問題になります。"),
      field("prerequisites", "前提知識(概念名をカンマ区切り)", inp("prerequisites", (q.prerequisites || []).join(", "), { list: "concept-list" }), "理解が不十分なとき、ここに挙げた概念の問題を推薦します。"),
      field("tags", "タグ(カンマ区切り)", inp("tags", (q.tags || []).join(", ")))),
    calcBox,
    field("source", "出典", inp("source", q.source, { style: "width:100%" })),
    concepts, errBox,
    h("div", { class: "btns" },
      h("button", { class: "primary", type: "submit" }, "保存 (Ctrl+S)"),
      id ? h("a", { class: "btn", href: `#/study/${id}` }, "この問題を解く") : null,
      h("a", { class: "btn", href: "#/questions" }, "一覧へ戻る")));
  form.addEventListener("input", () => { state.dirty = true; });
  const doSave = async () => {
    const fd = Object.fromEntries(new FormData(form));
    const body = {
      qtype: fd.qtype, title: fd.title, prompt: fd.prompt, figure_text: fd.figure_text, figure_image: figImg.value,
      model_answer: fd.model_answer, key_points: fd.key_points, misconceptions: fd.misconceptions, related: fd.related,
      concept: fd.concept, prerequisites: fd.prerequisites, tags: fd.tags, difficulty: fd.difficulty,
      answer_value: fd.answer_value, tolerance: fd.tolerance, unit: fd.unit, source: fd.source,
    };
    if (fd.domain_id === "__new") body.domain = fd.new_domain; else body.domain_id = fd.domain_id;
    try {
      const saved = id ? await api(`/api/questions/${id}`, { method: "PUT", body }) : await api("/api/questions", { method: "POST", body });
      state.dirty = false;
      await refreshMeta();
      toast("保存しました。");
      if (!id) location.hash = `#/questions/${saved.id}/edit`;
      else errBox.replaceChildren();
    } catch (e) { showError(e, errBox); }
  };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); doSave(); });
  state.saveForm = doSave;
  pageAt(navTok, id ? "問題を編集" : "問題を作成", id ? `ID ${id}${q.is_sample ? "(サンプルデータ)" : ""}` : "問題を1件ずつ登録します。まとめて登録する場合は「一括登録」を使ってください。", form);
  $("#f-title").focus();
}

// ------------------------------------------------------------------ 一括登録
async function viewImport() {
  const navTok = navSeq;
  await loadDomains();
  const fmt = h("select", { name: "format", "aria-label": "形式" }, h("option", { value: "" }, "自動判定(ファイル拡張子)"), h("option", { value: "md" }, "Markdown"), h("option", { value: "csv" }, "CSV / TSV"), h("option", { value: "json" }, "JSON"));
  const file = h("input", { type: "file", accept: ".md,.markdown,.csv,.tsv,.txt,.json", "aria-label": "ファイル" });
  const text = h("textarea", { rows: 12, class: "code", placeholder: "ファイルを選ぶか、ここに内容を貼り付けてください。", "aria-label": "取込内容" });
  const defDomain = h("input", { type: "text", placeholder: "例: IT", list: "dom-list", "aria-label": "既定の分野" });
  const asSample = h("input", { type: "checkbox" });
  const skipDup = h("input", { type: "checkbox", checked: true });
  const skipInvalid = h("input", { type: "checkbox" });
  let filename = "";
  const result = h("div");
  const errBox = h("div");
  file.addEventListener("change", async () => {
    const fl = file.files[0];
    if (!fl) return;
    if (fl.size > 5 * 1024 * 1024) { toast("ファイルは5MB以内にしてください。", "error"); return; }
    filename = fl.name;
    const buf = await fl.arrayBuffer();
    let s;
    try { s = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { s = new TextDecoder("shift_jis").decode(buf); }
    text.value = s.replace(/^\ufeff/, "");
    if (!fmt.value) { const ext = fl.name.split(".").pop().toLowerCase(); fmt.value = ext === "json" ? "json" : ["md", "markdown"].includes(ext) ? "md" : "csv"; }
  });
  const body = () => ({ format: fmt.value || null, filename, content: text.value, default_domain: defDomain.value, as_sample: asSample.checked, skip_duplicates: skipDup.checked, skip_invalid: skipInvalid.checked });
  const preview = async () => {
    errBox.replaceChildren();
    try {
      const r = await api("/api/import/preview", { method: "POST", body: body() });
      result.replaceChildren(
        h("h2", null, "確認結果"),
        h("p", null, `全${r.total}件  登録可能 ${r.valid}件  エラー ${r.invalid}件  重複 ${r.duplicates}件`),
        h("div", { class: "table-wrap" }, h("table", null,
          h("thead", null, h("tr", null, ["#", "行", "状態", "分野", "形式", "タイトル", "メッセージ"].map((t) => h("th", null, t)))),
          h("tbody", null, r.items.map((it) => h("tr", null,
            h("td", { class: "num" }, it.index + 1), h("td", { class: "num" }, it.line ?? "-"),
            h("td", null, it.errors.length ? h("span", { class: "ng" }, "エラー") : it.duplicate ? h("span", { class: "muted" }, it.duplicate === "existing" ? "登録済み" : "ファイル内重複") : h("span", { class: "ok" }, it.warnings.length ? "登録可(注意)" : "登録可")),
            h("td", null, it.data.domain), h("td", null, qtypeLabel(it.data.qtype)), h("td", null, it.data.title),
            h("td", { class: "small" }, [...it.errors.map((e) => h("div", { class: "ng" }, e)), ...it.warnings.map((w) => h("div", { class: "muted" }, w))])))))),
        h("div", { class: "btns" }, h("button", { class: "primary", onclick: commit, disabled: r.valid === 0 }, `登録する(${r.valid - (skipDup.checked ? r.duplicates : 0)}件の見込み)`)));
    } catch (e) { result.replaceChildren(); showError(e, errBox); }
  };
  const commit = async () => {
    try {
      const r = await api("/api/import/commit", { method: "POST", body: body() });
      await refreshMeta();
      result.replaceChildren(h("div", { class: "panel sub" },
        h("p", null, `${r.created}件を登録しました。重複スキップ ${r.skipped_duplicates}件、エラー除外 ${r.skipped_invalid}件。`),
        h("p", { class: "small muted" }, `登録前のバックアップ: ${r.backup.name}`),
        h("div", { class: "btns" }, h("a", { class: "btn primary", href: "#/questions" }, "問題一覧を見る"))));
      toast(`${r.created}件を登録しました。`);
    } catch (e) { showError(e, errBox); }
  };
  pageAt(navTok, "一括登録", "Markdown・CSV・JSON から問題をまとめて登録します。登録前に内容を検証し、登録時には自動でバックアップを作成します。",
    h("div", { class: "panel" },
      h("div", { class: "form-grid" },
        h("div", null, h("label", null, "ファイル"), file),
        h("div", null, h("label", null, "形式"), fmt),
        h("div", null, h("label", null, "既定の分野(分野の指定がない問題に適用)"), defDomain, h("datalist", { id: "dom-list" }, state.domains.map((d) => h("option", { value: d.name }))))),
      h("label", null, "内容"), text,
      h("div", { class: "btns" },
        h("label", { class: "inline" }, skipDup, "重複(同じ分野・タイトル・問題文)を登録しない"),
        h("label", { class: "inline" }, skipInvalid, "エラーのある行を除外して登録する"),
        h("label", { class: "inline" }, asSample, "サンプルデータとして登録する")),
      errBox,
      h("div", { class: "btns" }, h("button", { class: "primary", onclick: preview }, "内容を確認する"))),
    result,
    h("h2", null, "テンプレート"),
    h("p", null, "各形式の記入例をダウンロードして編集できます。列名・見出しの詳細は USER_GUIDE.md を参照してください。"),
    h("div", { class: "btns" },
      h("a", { class: "btn", href: "/templates/template.md", download: "template.md" }, "Markdown テンプレート"),
      h("a", { class: "btn", href: "/templates/template.csv", download: "template.csv" }, "CSV テンプレート"),
      h("a", { class: "btn", href: "/templates/template.json", download: "template.json" }, "JSON テンプレート")),
    h("div", { class: "panel sub small" },
      h("h3", null, "主な項目"),
      h("p", null, "必須: 分野、形式、タイトル、問題文、模範解答。任意: 重要な要素、誤解しやすい点、関連知識、図、概念、前提知識、タグ、難易度、数値解答、許容誤差、単位、出典。"),
      h("p", null, "形式は「用語の定義」などの日本語名、または definition などのコードで指定します。CSVのリスト項目は | で区切ります。CSVは UTF-8(BOM付き可)と Shift_JIS に対応します。")));
}

// ------------------------------------------------------------------ 履歴
async function viewHistory() {
  const navTok = navSeq;
  await loadDomains();
  const search = h("input", { type: "search", placeholder: "問題タイトル・解答・振り返りを検索", "aria-label": "検索" });
  const rated = h("select", { name: "rated", "aria-label": "自己評価" }, h("option", { value: "" }, "すべて"), h("option", { value: "1" }, "自己評価済み"), h("option", { value: "0" }, "自己評価が未記録"));
  const aiSel = h("select", { name: "ai", "aria-label": "AI評価" }, h("option", { value: "" }, "AI評価の有無を問わない"), h("option", { value: "1" }, "AI評価あり"));
  const controls = [domainSelect(""), typeSelect(""), rated, aiSel];
  const box = h("div");
  async function load() {
    const p = new URLSearchParams({ q: search.value, limit: 200 });
    controls.forEach((c) => c.value && p.set(c.name, c.value));
    const r = await api("/api/attempts?" + p);
    if (!r.items.length) { box.replaceChildren(h("div", { class: "empty" }, "解答履歴はありません。")); return; }
    box.replaceChildren(h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, ["日時", "問題", "形式", "自己評価", "簡易照合", "AI評価", "時間", ""].map((t) => h("th", null, t)))),
      h("tbody", null, r.items.map((a) => {
        const detail = h("tr", { hidden: true }, h("td", { colspan: 8 },
          h("div", { class: "cols" },
            h("div", null, h("h3", null, "解答"), md(a.answer || "(空欄)"), a.explanation ? [h("h3", null, "自己説明"), md(a.explanation)] : null),
            h("div", null,
              h("h3", null, "振り返り"), md(a.reflection || "(なし)"),
              a.ai_eval ? h("div", { class: "panel ai" }, h("h3", null, "AI評価(参考)"), aiResult(a.ai_eval)) : null))));
        return [h("tr", null,
          h("td", { class: "small" }, fmtDate(a.created_at)),
          h("td", null, a.question_title, h("div", { class: "small muted" }, a.domain_name)),
          h("td", null, qtypeLabel(a.qtype)),
          h("td", null, a.self_score === null ? h("a", { href: `#/study/${a.question_id}` }, "未記録(再挑戦)") : h("span", { class: `badge s${a.self_score}` }, `${a.self_score} ${scoreLabel(a.self_score)}`)),
          h("td", { class: "small" }, a.auto_eval && a.auto_eval.coverage !== null ? `要素 ${Math.round(a.auto_eval.coverage * 100)}%` : "-", a.auto_eval?.numeric ? (a.auto_eval.numeric.match ? " / 数値一致" : " / 数値不一致") : ""),
          h("td", null, a.ai_eval ? h("span", { class: "badge ai" }, `${a.ai_eval.score}点`) : h("span", { class: "muted small" }, "-")),
          h("td", { class: "num" }, a.duration_sec !== null ? `${a.duration_sec}秒` : "-"),
          h("td", null, h("button", { class: "link", onclick: (ev) => { detail.hidden = !detail.hidden; ev.target.textContent = detail.hidden ? "詳細" : "閉じる"; } }, "詳細"))), detail];
      })))));
  }
  let t;
  search.addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 250); });
  controls.forEach((c) => c.addEventListener("change", load));
  pageAt(navTok, "解答履歴", "自己評価(学習者の判定)と AI評価(任意・参考)は別々に記録されます。", h("div", { class: "toolbar" }, search, controls), box);
  await load();
}

// ------------------------------------------------------------------ 分野
async function viewDomains() {
  const navTok = navSeq;
  await loadDomains();
  const name = h("input", { type: "text", placeholder: "分野名(例: ネットワーク)", maxlength: 50, "aria-label": "分野名" });
  const desc = h("input", { type: "text", placeholder: "説明(任意)", maxlength: 500, "aria-label": "説明", style: "min-width:280px" });
  const errBox = h("div");
  const add = async (ev) => {
    ev.preventDefault();
    try { await api("/api/domains", { method: "POST", body: { name: name.value, description: desc.value } }); toast("分野を追加しました。"); viewDomains(); }
    catch (e) { showError(e, errBox); }
  };
  const rows = state.domains.map((d) => {
    const n = h("input", { type: "text", value: d.name, maxlength: 50, "aria-label": "分野名" });
    const ds = h("input", { type: "text", value: d.description, maxlength: 500, "aria-label": "説明", style: "width:100%" });
    const save = async (extra = {}) => {
      try { await api(`/api/domains/${d.id}`, { method: "PUT", body: Object.assign({ name: n.value, description: ds.value }, extra) }); toast("保存しました。"); viewDomains(); }
      catch (e) { showError(e, errBox); }
    };
    return h("tr", null,
      h("td", null, n, " ", sampleTag(d.is_sample && d.sample_count === d.question_count), d.archived ? h("span", { class: "tag" }, "アーカイブ") : null),
      h("td", null, ds),
      h("td", { class: "num" }, d.question_count),
      h("td", null, masteryBar(d.question_count ? d.avg_mastery : null)),
      h("td", { style: "white-space:nowrap" },
        h("button", { onclick: () => save() }, "保存"), " ",
        h("button", { onclick: () => save({ archived: !d.archived }) }, d.archived ? "復元" : "アーカイブ")));
  });
  pageAt(navTok, "学習分野", "IT・英語・数学・物理・ビジネススキルなど、学習分野ごとに問題を管理します。アーカイブした分野の問題は学習対象から外れます(削除はされません)。",
    h("form", { class: "toolbar", onsubmit: add }, name, desc, h("button", { class: "primary", type: "submit" }, "分野を追加")),
    errBox,
    state.domains.length ? h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, ["分野名", "説明", "問題数", "平均習熟度", "操作"].map((t, i) => h("th", { class: i === 2 ? "num" : null }, t)))),
      h("tbody", null, rows))) : h("div", { class: "empty" }, "分野がありません。"));
}

// ------------------------------------------------------------------ 設定・データ
async function viewSettings() {
  const navTok = navSeq;
  const [{ settings, ai }, backups] = await Promise.all([api("/api/settings"), api("/api/backups")]);
  const errBox = h("div");
  const sel = (name, opts, value) => h("select", { name, "aria-label": name }, opts.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
  const theme = sel("theme", [["system", "OSの設定に合わせる"], ["light", "ライト"], ["dark", "ダーク"]], settings.theme);
  const font = sel("font_size", [["small", "小"], ["normal", "標準"], ["large", "大"]], settings.font_size);
  const sampleF = sel("sample_filter", [["all", "実データとサンプル"], ["real", "実データのみ"], ["sample", "サンプルのみ"]], settings.sample_filter);
  const aiOn = h("input", { type: "checkbox", checked: settings.ai_enabled });
  const model = h("input", { type: "text", value: settings.ai_model, "aria-label": "モデル" });
  const effort = sel("ai_effort", [["low", "low(速い・安い)"], ["medium", "medium(標準)"], ["high", "high(丁寧)"]], settings.ai_effort);
  const key = h("input", { type: "password", placeholder: ai.stored_key ? "保存済み(変更する場合のみ入力)" : "sk-ant-...", autocomplete: "off", "aria-label": "APIキー", style: "min-width:280px" });
  const saveSettings = async (body) => {
    try { const r = await api("/api/settings", { method: "PUT", body }); state.settings = r.settings; applySettings(); toast("設定を保存しました。"); viewSettings(); }
    catch (e) { showError(e, errBox); }
  };
  const saveKey = async (value) => {
    try { await api("/api/settings/api-key", { method: "PUT", body: { api_key: value } }); toast(value ? "APIキーを保存しました。" : "APIキーを削除しました。"); viewSettings(); }
    catch (e) { showError(e, errBox); }
  };
  const restoreInput = h("input", { type: "file", accept: ".json", "aria-label": "バックアップファイル" });
  const doRestore = async (body, label) => {
    const ok = await modal({ title: "データの復元", body: `${label} から全データを復元します。現在のデータは復元前に自動でバックアップされます。`, okText: "復元する", danger: true, requireText: "復元" });
    if (!ok) return;
    try {
      const r = await api("/api/restore", { method: "POST", body });
      toast(`復元しました(問題 ${r.restored.questions}件)。復元前のバックアップ: ${r.backup.name}`);
      await refreshMeta(); await loadSettings(); viewSettings();
    } catch (e) { showError(e, errBox); }
  };
  restoreInput.addEventListener("change", async () => {
    const f = restoreInput.files[0];
    if (f) await doRestore({ content: await f.text() }, `ファイル「${f.name}」`);
    restoreInput.value = "";
  });
  const removeSamples = async () => {
    const ok = await modal({ title: "サンプルデータの削除", body: "サンプルとして登録された問題と、その解答履歴を削除します。実データは削除されません。削除前に自動でバックアップを作成します。", okText: "削除する", danger: true, requireText: "サンプル削除" });
    if (!ok) return;
    try { const r = await api("/api/samples/remove", { method: "POST", body: { confirm: "サンプル削除" } }); toast(`サンプル問題 ${r.removed_questions}件を削除しました。`); await refreshMeta(); viewSettings(); }
    catch (e) { showError(e, errBox); }
  };
  pageAt(navTok, "設定・データ", null, errBox,
    h("h2", null, "表示"),
    h("div", { class: "form-grid" },
      h("div", null, h("label", null, "テーマ"), theme),
      h("div", null, h("label", null, "文字サイズ"), font),
      h("div", null, h("label", null, "既定のデータ表示"), sampleF)),
    h("div", { class: "btns" }, h("button", { class: "primary", onclick: () => saveSettings({ theme: theme.value, font_size: font.value, sample_filter: sampleF.value }) }, "表示設定を保存")),

    h("h2", null, "AI評価(任意機能)"),
    h("div", { class: "panel notice small" },
      h("p", null, "AI評価を有効にすると、答え合わせ画面の「AIに評価を依頼する」ボタンを押したときだけ、問題・模範解答・あなたの解答が Anthropic の API に送信されます。自動送信は行いません。"),
      h("p", null, "AI評価は参考情報です。自己評価・復習間隔には影響しません。AIを使わない場合も、自己評価と簡易照合(文字一致)で学習できます。")),
    h("p", null, "状態: ",
      `SDK ${ai.sdk_installed ? "導入済み" : "未導入(pip install anthropic)"} / `,
      `APIキー ${ai.stored_key ? "アプリに保存済み" : ai.env_key ? "環境変数 ANTHROPIC_API_KEY" : "未設定(ant auth login のプロファイルも利用可)"}`),
    h("label", { class: "inline" }, aiOn, "AI評価を有効にする"),
    h("div", { class: "form-grid" },
      h("div", null, h("label", null, "モデル"), model),
      h("div", null, h("label", null, "評価の丁寧さ(effort)"), effort)),
    h("div", { class: "btns" }, h("button", { class: "primary", onclick: () => saveSettings({ ai_enabled: aiOn.checked, ai_model: model.value, ai_effort: effort.value }) }, "AI設定を保存")),
    h("label", null, "APIキー(data/secrets.json に保存。画面には再表示せず、エクスポート・バックアップにも含めません)"),
    h("div", { class: "toolbar" }, key, h("button", { onclick: () => saveKey(key.value.trim()), }, "キーを保存"), ai.stored_key ? h("button", { class: "danger", onclick: () => saveKey("") }, "保存したキーを削除") : null),

    h("h2", null, "エクスポート"),
    h("p", { class: "small muted" }, "全データ(問題・解答履歴・習熟度・設定)のJSONはバックアップとして復元に使えます。問題のみのファイルは一括登録で取り込めます。"),
    h("div", { class: "btns" },
      h("a", { class: "btn", href: "/api/export?scope=all" }, "全データ(JSON)"),
      h("a", { class: "btn", href: "/api/export?scope=real" }, "実データのみ(JSON)"),
      h("a", { class: "btn", href: "/api/export/questions?format=json&scope=real" }, "問題(JSON)"),
      h("a", { class: "btn", href: "/api/export/questions?format=csv&scope=real" }, "問題(CSV)"),
      h("a", { class: "btn", href: "/api/export/questions?format=md&scope=real" }, "問題(Markdown)")),

    h("h2", null, "バックアップと復元"),
    h("p", { class: "small muted" }, `保存先: ${backups.dir}  一括登録・復元・サンプル削除の前には自動でバックアップを作成します。既存のバックアップは上書きしません。`),
    h("div", { class: "btns" },
      h("button", { class: "primary", onclick: async () => { try { const b = await api("/api/backups", { method: "POST", body: {} }); toast(`バックアップを作成しました: ${b.name}`); viewSettings(); } catch (e) { showError(e, errBox); } } }, "今すぐバックアップ"),
      h("label", { class: "inline" }, "ファイルから復元: ", restoreInput)),
    backups.items.length ? h("div", { class: "table-wrap" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "ファイル名"), h("th", null, "作成日時"), h("th", { class: "num" }, "サイズ"), h("th", null, ""))),
      h("tbody", null, backups.items.slice(0, 30).map((b) => h("tr", null,
        h("td", { class: "mono small" }, b.name), h("td", null, fmtDate(b.modified)), h("td", { class: "num" }, `${Math.ceil(b.size / 1024)} KB`),
        h("td", null, h("button", { class: "link", onclick: () => doRestore({ name: b.name }, `「${b.name}」`) }, "このバックアップから復元"))))))) : h("p", { class: "muted" }, "バックアップはまだありません。"),

    h("h2", null, "サンプルデータ"),
    h("p", { class: "small muted" }, "サンプルデータは「サンプル」と表示され、実データとは区別されます。"),
    h("div", { class: "btns" }, h("button", { onclick: loadSamples }, "サンプル問題を読み込む"), h("button", { class: "danger", onclick: removeSamples }, "サンプルデータを削除")),

    h("h2", null, "アプリ情報"),
    h("p", { class: "small" }, `バージョン ${state.meta.version}  データ保存先: ${state.meta.data_dir}`));
}

// ------------------------------------------------------------------ キーボード操作
const shortcuts = [
  ["?", "このヘルプを表示"], ["/", "検索欄へ移動(問題一覧・履歴)"], ["g h / g s / g q", "ホーム / 学習 / 問題一覧へ"],
  ["g i / g r / g d / g c", "一括登録 / 履歴 / 分野 / 設定へ"], ["n", "新規作成(答え合わせ画面では次の問題へ)"],
  ["Ctrl+Enter", "解答を提出 / 自己評価を保存"], ["0 から 3", "答え合わせ画面で自己評価を選択"],
  ["j / k / Enter / e", "問題一覧で行を移動 / 解く / 編集"], ["Ctrl+S", "問題編集画面で保存"], ["Esc", "ダイアログを閉じる"],
];
function showHelp() {
  modal({ title: "キーボード操作", body: h("table", null, h("tbody", null, shortcuts.map(([k, d]) => h("tr", null, h("td", null, h("kbd", null, k)), h("td", null, d))))), okText: "閉じる", cancelText: null });
}

let gPending = false;
document.addEventListener("keydown", (ev) => {
  if ($("#modal").open) return;
  const tag = (ev.target.tagName || "").toLowerCase();
  const typing = ["input", "textarea", "select"].includes(tag) || ev.target.isContentEditable;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s" && location.hash.match(/^#\/questions\/(new|\d+\/edit)/)) {
    ev.preventDefault(); state.saveForm && state.saveForm(); return;
  }
  if (ev.ctrlKey || ev.metaKey || ev.altKey) {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter" && state.study?.attempt && location.hash.startsWith("#/study") && !typing) { ev.preventDefault(); state.study.saveSelf(); }
    return;
  }
  if (typing) return;
  const hash = location.hash || "#/";
  if (gPending) {
    gPending = false;
    const map = { h: "#/", s: "#/study", q: "#/questions", i: "#/import", r: "#/history", d: "#/domains", c: "#/settings" };
    if (map[ev.key]) { ev.preventDefault(); location.hash = map[ev.key]; }
    return;
  }
  if (ev.key === "g") { gPending = true; setTimeout(() => { gPending = false; }, 1200); return; }
  if (ev.key === "?") { ev.preventDefault(); showHelp(); return; }
  if (ev.key === "/") { const s = $("input[type=search]"); if (s) { ev.preventDefault(); s.focus(); s.select(); } return; }
  const inReview = hash.startsWith("#/study") && state.study?.attempt;
  if (inReview && ["0", "1", "2", "3"].includes(ev.key)) { ev.preventDefault(); state.study.selectScore(Number(ev.key)); return; }
  if (ev.key === "n") { ev.preventDefault(); if (inReview) goNext(); else location.hash = "#/questions/new"; return; }
  if (hash.startsWith("#/questions") && !hash.includes("/edit") && !hash.includes("/new")) {
    if (ev.key === "j") { ev.preventDefault(); moveListSel(1); }
    else if (ev.key === "k") { ev.preventDefault(); moveListSel(-1); }
    else if ((ev.key === "Enter" || ev.key === "e") && state.listSel >= 0) {
      const q = state.listItems()[state.listSel];
      if (q) { ev.preventDefault(); location.hash = ev.key === "e" ? `#/questions/${q.id}/edit` : `#/study/${q.id}`; }
    }
  }
});

window.addEventListener("beforeunload", (ev) => {
  if (state.dirty) { ev.preventDefault(); ev.returnValue = ""; }
});

// ------------------------------------------------------------------ 起動
function applySettings() {
  const s = state.settings;
  document.documentElement.dataset.theme = s.theme;
  document.documentElement.dataset.font = s.font_size;
}
async function loadSettings() { state.settings = (await api("/api/settings")).settings; applySettings(); }
async function refreshMeta() { state.meta = await api("/api/meta"); $("#app-version").textContent = `v${state.meta.version}`; }

async function init() {
  $("#help-btn").addEventListener("click", showHelp);
  try {
    await Promise.all([refreshMeta(), loadSettings()]);
  } catch (e) {
    $("#main").replaceChildren(h("h1", null, "起動エラー"), h("p", null, e.message));
    return;
  }
  window.addEventListener("hashchange", router);
  router();
}
init();
