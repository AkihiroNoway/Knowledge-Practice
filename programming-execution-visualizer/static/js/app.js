// 画面全体の制御: 教材一覧、エディター、ステップ操作、問題・演習、データ管理。
import { api } from "./api.js";
import { h, clear, $, $$ } from "./dom.js";
import { highlightLines } from "./highlight.js";
import { renderFrames, renderHeap, renderStackLine, drawArrows, highlightRef, primText } from "./viz.js";

const LEVEL = { 1: "初級", 2: "中級", 3: "上級" };
const KIND_LABEL = { samples: "サンプル", quizzes: "予測問題", exercises: "演習", snippets: "マイコード" };
const UI_KEY = "pev.ui";
const DRAFT_PREFIX = "pev.draft.";

const state = {
  config: null,
  content: { samples: [], quizzes: [], exercises: [] },
  user: { snippets: [], progress: {}, settings: {} },
  registered: new Set(),
  tab: "samples",
  current: null,          // { kind, item }
  original: { code: "", stdin: "" },
  trace: null,
  step: 0,
  view: "edit",          // edit | view
  breakpoints: new Set(),
  timer: null,
  ui: { theme: null, arrows: true, functions: true, speed: "800", sidebar: true },
  quizAnswered: false,
};

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------
async function init() {
  loadUi();
  applyTheme();
  bindEvents();
  try {
    const [config, content, user] = await Promise.all([api.config(), api.content(), api.userdata()]);
    state.config = config;
    state.content = content;
    state.user = user;
  } catch (e) {
    showToast(e.message, true);
    $("#item-title").textContent = "サーバーに接続できません";
    return;
  }
  buildRegistered();
  setupHeader();
  const saved = state.ui.last;
  state.tab = saved?.tab && KIND_LABEL[saved.tab] ? saved.tab : "samples";
  selectTab(state.tab, false);
  const item = saved ? findItem(saved.kind, saved.id) : null;
  if (item) openItem(saved.kind, item, { restore: true });
  else if (state.content.samples.length) {
    // 前回の項目が見つからない(削除済みなど)場合はサンプルの先頭を開く
    selectTab("samples", false);
    openItem("samples", state.content.samples[0]);
  }
}

function buildRegistered() {
  state.registered = new Set();
  for (const s of state.content.samples) state.registered.add(normalize(s.code));
  for (const q of state.content.quizzes) state.registered.add(normalize(q.code));
  for (const e of state.content.exercises) {
    state.registered.add(normalize(e.solution));
    state.registered.add(normalize(e.starter));
  }
}

function normalize(code) {
  return code.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").replace(/^\n+|\n+$/g, "");
}

function setupHeader() {
  const sel = $("#language-select");
  clear(sel);
  for (const lang of state.config.languages) {
    sel.append(h("option", { value: lang.id, disabled: !lang.available, text: lang.available ? lang.name : `${lang.name}(今後対応)` }));
  }
  sel.value = "python";
  const label = $("#mode-label");
  const custom = state.config.mode === "custom";
  label.textContent = custom ? "自由入力モード" : "サンプル限定モード";
  label.classList.toggle("custom", custom);
  label.title = state.config.mode_description;
  $("#help-mode").textContent = state.config.mode_description +
    ` 上限: ステップ ${state.config.limits.max_steps}、時間 ${state.config.limits.wall_seconds} 秒、出力 ${state.config.limits.max_output} 文字、メモリ ${state.config.limits.memory_mb} MB。`;
}

// ---------------------------------------------------------------------------
// UI 状態の保存(ブラウザの localStorage)
// ---------------------------------------------------------------------------
function loadUi() {
  try {
    Object.assign(state.ui, JSON.parse(localStorage.getItem(UI_KEY) || "{}"));
  } catch (e) { /* 壊れた設定は無視する */ }
  $("#opt-arrows").checked = state.ui.arrows !== false;
  $("#opt-functions").checked = state.ui.functions !== false;
  $("#speed").value = state.ui.speed || "800";
  setSidebar(state.ui.sidebar !== false);
}

function saveUi() {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(state.ui));
  } catch (e) { /* 保存できない環境では何もしない */ }
}

function applyTheme() {
  const theme = state.ui.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  $("#btn-theme").textContent = theme === "dark" ? "表示: ダーク" : "表示: ライト";
}

function draftKey() {
  if (!state.current) return null;
  const id = state.current.item.id || "new";
  return `${DRAFT_PREFIX}${state.current.kind}.${id}`;
}

function saveDraft() {
  const key = draftKey();
  if (!key) return;
  const code = $("#editor").value;
  const stdin = $("#stdin").value;
  try {
    if (code === state.original.code && stdin === state.original.stdin) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ code, stdin, saved: Date.now() }));
  } catch (e) { /* 容量超過などは無視 */ }
}

function loadDraft(kind, item) {
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${kind}.${item.id || "new"}`);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 教材一覧
// ---------------------------------------------------------------------------
function itemsOf(kind) {
  if (kind === "snippets") return state.user.snippets;
  return state.content[kind] || [];
}

function findItem(kind, id) {
  return itemsOf(kind).find((x) => x.id === id) || null;
}

function selectTab(tab, focus = true) {
  state.tab = tab;
  for (const t of $$(".tab")) t.setAttribute("aria-selected", String(t.dataset.tab === tab));
  $("#btn-new-snippet").hidden = tab !== "snippets";
  $("#filter-status").disabled = tab === "samples" || tab === "snippets";
  const cats = [...new Set(itemsOf(tab).map((x) => x.category).filter(Boolean))];
  const sel = $("#filter-category");
  const prev = sel.value;
  clear(sel).append(h("option", { value: "", text: "全カテゴリ" }), ...cats.map((c) => h("option", { value: c, text: c })));
  sel.value = cats.includes(prev) ? prev : "";
  renderList();
  if (focus) $("#search").focus();
}

function statusOf(id) {
  const p = state.user.progress[id];
  if (!p || !p.status || p.status === "viewed") return { key: "todo", label: "" };
  if (p.status === "correct" || p.status === "passed") return { key: "done", label: p.status === "passed" ? "合格" : "正解" };
  return { key: "retry", label: "要復習" };
}

function renderList() {
  const q = $("#search").value.trim().toLowerCase();
  const cat = $("#filter-category").value;
  const level = $("#filter-level").value;
  const st = $("#filter-status").value;
  const sort = $("#sort").value;
  let items = itemsOf(state.tab).map((item, index) => ({ item, index }));
  items = items.filter(({ item }) => {
    if (cat && item.category !== cat) return false;
    if (level && String(item.level) !== level) return false;
    if (st && statusOf(item.id).key !== st) return false;
    if (q) {
      const hay = [item.title, item.description, item.category, item.question, item.code, item.starter]
        .filter(Boolean).join("\n").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const cmp = {
    title: (a, b) => a.item.title.localeCompare(b.item.title, "ja"),
    level: (a, b) => (a.item.level || 0) - (b.item.level || 0) || a.index - b.index,
    updated: (a, b) => String(b.item.updated || "").localeCompare(String(a.item.updated || "")) || a.index - b.index,
    default: (a, b) => a.index - b.index,
  }[sort] || ((a, b) => a.index - b.index);
  items.sort(cmp);
  const list = clear($("#item-list"));
  if (!items.length) {
    list.append(h("li", { class: "empty", role: "presentation",
      text: state.tab === "snippets" && !state.user.snippets.length
        ? "マイコードはまだありません。「新しいマイコードを作成」またはサンプルの「複製」から作れます。"
        : "条件に一致する項目がありません。" }));
  }
  for (const { item } of items) {
    const s = statusOf(item.id);
    const selected = state.current && state.current.kind === state.tab && state.current.item.id === item.id;
    const meta = [item.category, item.level ? LEVEL[item.level] : null,
      state.tab === "snippets" && item.updated ? `更新 ${item.updated.slice(0, 16).replace("T", " ")}` : null].filter(Boolean).join(" / ");
    list.append(h("li", { role: "option", tabindex: "0", "aria-selected": String(!!selected), dataset: { id: item.id } },
      h("span", { class: "t", text: item.title }),
      h("span", { class: `s ${s.key}`, text: s.label }),
      h("span", { class: "m", text: meta })));
  }
  $("#list-count").textContent = `${items.length} 件 / 全 ${itemsOf(state.tab).length} 件(${KIND_LABEL[state.tab]})`;
}

// ---------------------------------------------------------------------------
// 教材を開く
// ---------------------------------------------------------------------------
function openItem(kind, item, { restore = false } = {}) {
  stopPlay();
  if (state.current) saveDraft();
  state.current = { kind, item };
  state.trace = null;
  state.step = 0;
  state.breakpoints = new Set();
  state.quizAnswered = false;
  const code = kind === "exercises" ? item.starter : item.code || "";
  state.original = { code, stdin: item.stdin || (kind === "exercises" ? item.tests?.[0]?.stdin || "" : "") };
  const draft = loadDraft(kind, item);
  $("#editor").value = draft ? draft.code : state.original.code;
  $("#stdin").value = draft ? draft.stdin : state.original.stdin;
  $("#stdin-box").open = !!$("#stdin").value;
  state.ui.last = { tab: state.tab, kind, id: item.id };
  saveUi();

  // ヘッダー
  const isUser = kind === "snippets";
  const badge = $("#item-badge");
  badge.textContent = isUser ? "マイコード" : `${KIND_LABEL[kind]}(同梱)`;
  badge.classList.toggle("user", isUser);
  $("#item-title").hidden = isUser;
  $("#item-title-input").hidden = !isUser;
  $("#item-title").textContent = item.title;
  $("#item-title-input").value = item.title || "";
  $("#item-desc").textContent = kind === "quizzes" ? "コードを読んで実行結果を予測し、下の問題に答えてください。" : (item.description || "");
  clear($("#item-points")).append(...(item.points || []).map((p) => h("li", { text: p })));
  $("#btn-delete").hidden = !isUser;
  $("#btn-duplicate").hidden = isUser;

  renderTaskPanel();
  clearTraceView();
  setView(kind === "exercises" || kind === "snippets" ? "edit" : "view");
  updateCodeState(draft && restore ? "前回の編集内容を復元しました" : draft ? "編集中の下書きを復元しました" : "");
  renderList();
  if (kind !== "snippets") {
    api.progress(item.id, "viewed").then((p) => {
      // 回答の結果が先に届いている場合は上書きしない(通信の到着順は保証されないため)
      const cur = state.user.progress[item.id];
      if (!cur || !cur.status || cur.status === "viewed") state.user.progress[item.id] = p;
    }).catch(() => {});
  }
}

function updateCodeState(message) {
  const el = $("#code-state");
  const code = $("#editor").value;
  const registered = state.registered.has(normalize(code));
  const custom = state.config?.mode === "custom";
  const parts = [];
  el.classList.remove("warn");
  if (registered) parts.push("登録済みコード");
  else if (!custom) {
    parts.push("編集済み: サンプル限定モードでは実行できません");
    el.classList.add("warn");
  } else parts.push("自由入力コード(制限付きで実行)");
  if (message) parts.push(message);
  el.textContent = parts.join(" / ");
  const differs = code !== state.original.code || $("#stdin").value !== state.original.stdin;
  let reset = $("#btn-reset-code");
  if (differs && state.current) {
    if (!reset) {
      reset = h("button", { type: "button", class: "btn", id: "btn-reset-code", text: "初期状態に戻す",
        title: "編集内容を破棄して、元のコードに戻します" });
      reset.addEventListener("click", resetCode);
      el.after(reset);
    }
  } else if (reset) reset.remove();
}

async function resetCode() {
  if (!(await confirmDialog("編集内容を破棄して、この教材の元のコードに戻しますか?"))) return;
  $("#editor").value = state.original.code;
  $("#stdin").value = state.original.stdin;
  saveDraft();
  clearTraceView();
  setView(state.current.kind === "exercises" || state.current.kind === "snippets" ? "edit" : "view");
  updateCodeState("元のコードに戻しました");
}

// ---------------------------------------------------------------------------
// エディターとコード表示
// ---------------------------------------------------------------------------
function setView(view) {
  state.view = view;
  $("#editor-wrap").hidden = view !== "edit";
  $("#code-view").hidden = view !== "view";
  $("#btn-edit").disabled = view === "edit";
  if (view === "edit") updateGutter();
  else renderCodeView();
}

function updateGutter() {
  const lines = $("#editor").value.split("\n").length;
  $("#editor-gutter").textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  $("#editor-gutter").scrollTop = $("#editor").scrollTop;
}

function renderCodeView() {
  const code = state.trace ? state.trace.source : $("#editor").value;
  const ol = clear($("#code-view"));
  const lines = highlightLines(code, $("#language-select").value);
  const step = state.trace?.steps?.[state.step];
  const err = state.trace?.error;
  let errLine = null;
  if (!state.trace?.steps?.length) errLine = err?.line;
  else if (state.trace.status === "exception" && err?.step !== undefined && state.step >= err.step) errLine = err.line;
  lines.forEach((frag, i) => {
    const n = i + 1;
    const cls = [];
    let mark = "";
    if (step) {
      if (step.line === n) {
        if (step.event === "exception") { cls.push("exc"); mark = "×"; }
        else { cls.push("cur"); mark = "→"; }
      } else if (step.prev_line === n) { cls.push("prev"); mark = "▸"; }
    }
    if (errLine === n && !cls.includes("cur") && !cls.includes("exc")) { cls.push("error-line"); mark = "×"; }
    if (state.breakpoints.has(n)) cls.push("bp");
    const ln = h("span", { class: "ln", text: state.breakpoints.has(n) ? `●${n}` : String(n), role: "button", tabindex: "-1",
      title: "クリックでブレークポイントを設定/解除", dataset: { line: String(n) } });
    ol.append(h("li", { class: cls.join(" ") || null, dataset: { line: String(n) } },
      ln, h("span", { class: "mk" + (mark === "×" ? " mk-exc" : mark === "→" ? " mk-cur" : " mk-prev"), text: mark }),
      h("span", { class: "src" }, frag.childNodes.length ? frag : " ")));
  });
  const cur = ol.querySelector("li.cur, li.exc, li.error-line");
  if (cur) {
    const top = cur.offsetTop - ol.offsetTop;
    if (top < ol.scrollTop || top > ol.scrollTop + ol.clientHeight - 40) ol.scrollTop = top - ol.clientHeight / 3;
  }
}

function toggleBreakpoint(line) {
  if (state.breakpoints.has(line)) state.breakpoints.delete(line);
  else state.breakpoints.add(line);
  renderCodeView();
  updateStepButtons();
}

// ---------------------------------------------------------------------------
// 実行とステップ表示
// ---------------------------------------------------------------------------
async function runCode() {
  stopPlay();
  const code = $("#editor").value;
  if (!code.trim()) {
    showToast("コードが空です。", true);
    return;
  }
  saveDraft();
  const btn = $("#btn-run");
  btn.disabled = true;
  btn.textContent = "実行中…";
  try {
    const trace = await api.run($("#language-select").value, code, $("#stdin").value);
    state.trace = trace;
    state.step = 0;
    setView("view");
    renderStep();
  } catch (e) {
    showToast(e.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "実行して可視化";
  }
}

function clearTraceView() {
  state.trace = null;
  state.step = 0;
  clear($("#explain-body")).append(h("p", { class: "placeholder", text: "「実行して可視化」を押すと、各ステップの解説がここに表示されます。" }));
  $("#event-tag").textContent = "";
  $("#event-tag").className = "event-tag";
  clear($("#frames"));
  clear($("#heap"));
  clear($("#arrows"));
  clear($("#stack-line"));
  clear($("#output")).append(h("span", { class: "muted", text: "(まだ実行していません)" }));
  $("#output-note").textContent = "";
  $("#error-panel").hidden = true;
  updateStepButtons();
}

function renderStep() {
  const trace = state.trace;
  const steps = trace?.steps || [];
  if (!steps.length) {
    clearTraceView();
    state.trace = trace;
    renderCodeView();
    renderError();
    updateStepButtons();
    clear($("#output")).append(h("span", { class: "muted", text: "(実行されませんでした)" }));
    return;
  }
  const step = steps[state.step];
  const opts = { showFunctions: $("#opt-functions").checked };
  renderCodeView();
  renderExplanation(step);
  renderStackLine($("#stack-line"), step);
  renderFrames($("#frames"), step, opts);
  renderHeap($("#heap"), step, opts);
  requestAnimationFrame(() => drawArrows($("#memory"), $("#arrows"), $("#opt-arrows").checked));
  renderOutput(step);
  renderError();
  updateStepButtons();
}

const EVENT_LABEL = { line: "行の実行", call: "関数呼び出し", return: "関数から戻る", exception: "例外" };

function renderExplanation(step) {
  const ex = step.explanation || {};
  const tag = $("#event-tag");
  tag.textContent = step.event === "return" && step.func === "<module>" ? "プログラム終了" : (EVENT_LABEL[step.event] || step.event);
  tag.className = `event-tag ${step.event}`;
  const body = clear($("#explain-body"));
  body.append(h("p", { class: "explain-title", text: ex.title || "" }));
  if (ex.result?.length) {
    body.append(h("p", { class: "explain-label", text: state.step === 0 ? "" : "直前の処理の結果" }),
      h("ul", { class: "explain-result" }, ex.result.map((r) => h("li", { text: r }))));
  }
  if (ex.next) {
    const label = step.event === "line" ? "次に実行する処理" : "この時点で起きていること";
    body.append(h("p", { class: "explain-label", text: label }), h("p", { class: "explain-next", text: ex.next }));
  }
  if (step.loops?.length) {
    body.append(h("p", { class: "loop-line" }, "実行中の繰り返し: ",
      step.loops.map((l, i) => [i ? "、" : "", h("b", { text: `${l.kind}(${l.line} 行目)` }), ` ${l.iteration} 回目`])));
  }
}

function renderOutput(step) {
  const out = clear($("#output"));
  const text = state.trace.stdout.slice(0, step.stdout_len);
  const prevLen = state.step > 0 ? state.trace.steps[state.step - 1].stdout_len : 0;
  if (!text) {
    out.append(h("span", { class: "muted", text: "(出力なし)" }));
  } else {
    out.append(text.slice(0, prevLen));
    if (step.stdout_len > prevLen) out.append(h("span", { class: "new", text: text.slice(prevLen) }));
  }
  out.scrollTop = out.scrollHeight;
  const total = state.trace.stdout.length;
  $("#output-note").textContent = step.stdout_len < total ? "この時点までの出力" : "";
}

const STATUS_TITLE = {
  exception: "例外が発生してプログラムが停止しました",
  syntax_error: "文法エラー(SyntaxError)",
  policy_error: "この学習環境では使えない機能が含まれています",
  rejected: "実行できません",
  step_limit: "ステップ数の上限に達しました",
  time_limit: "実行時間の上限に達しました",
  output_limit: "出力量の上限に達しました",
  internal_error: "実行環境でエラーが発生しました",
  busy: "実行が混み合っています",
  unsupported: "未対応の言語です",
};

function renderError() {
  const panel = $("#error-panel");
  const trace = state.trace;
  if (!trace || trace.status === "ok") {
    panel.hidden = true;
    return;
  }
  const err = trace.error || {};
  const steps = trace.steps || [];
  // 例外は、発生したステップに到達するまで表示しない(予測しながら進められるように)
  if (steps.length && trace.status === "exception" && err.step !== undefined && state.step < err.step) {
    panel.hidden = true;
    return;
  }
  const atEndOnly = ["step_limit", "time_limit", "output_limit"].includes(trace.status) ||
    (trace.status === "exception" && err.step === undefined);
  if (steps.length && atEndOnly && state.step < steps.length - 1) {
    panel.hidden = true;
    return;
  }
  clear(panel).append(h("h3", { text: STATUS_TITLE[trace.status] || "エラー" }));
  const where = err.line ? `${err.line} 行目: ` : "";
  panel.append(h("p", null, h("strong", { text: `${where}${err.type || ""}` }), err.message ? ` — ${err.message}` : ""));
  if (err.hint) panel.append(h("p", { text: err.hint }));
  if (err.problems?.length > 1) {
    panel.append(h("ul", null, err.problems.map((p) => h("li", { text: `${p.line} 行目: ${p.message}` }))));
  }
  if (steps.length && err.step !== undefined && state.step !== err.step) {
    panel.append(h("p", null, h("button", { type: "button", class: "btn", text: "例外が発生したステップへ移動",
      onclick: () => goTo(err.step) })));
  }
  panel.hidden = false;
}

function updateStepButtons() {
  const n = state.trace?.steps?.length || 0;
  const has = n > 0;
  $("#btn-first").disabled = !has || state.step === 0;
  $("#btn-prev").disabled = !has || state.step === 0;
  $("#btn-next").disabled = !has || state.step >= n - 1;
  $("#btn-last").disabled = !has || state.step >= n - 1;
  $("#btn-play").disabled = !has;
  $("#btn-bp").disabled = !has || !state.breakpoints.size || state.step >= n - 1;
  const range = $("#step-range");
  range.disabled = !has;
  range.max = String(Math.max(0, n - 1));
  range.value = String(state.step);
  $("#step-count").textContent = has ? `ステップ ${state.step + 1} / ${n}` : (state.trace ? "ステップなし" : "未実行");
  $("#btn-play").textContent = state.timer ? "停止" : "自動再生";
  $("#btn-play").setAttribute("aria-pressed", String(!!state.timer));
}

function goTo(i) {
  const n = state.trace?.steps?.length || 0;
  if (!n) return;
  state.step = Math.max(0, Math.min(n - 1, i));
  renderStep();
}

function nextBreakpoint() {
  const steps = state.trace?.steps || [];
  for (let i = state.step + 1; i < steps.length; i++) {
    if (steps[i].event === "line" && state.breakpoints.has(steps[i].line)) return goTo(i);
  }
  showToast("この先にブレークポイントの行はありません。最後のステップへ移動します。");
  goTo(steps.length - 1);
}

function togglePlay() {
  if (state.timer) return stopPlay();
  const n = state.trace?.steps?.length || 0;
  if (!n) return;
  if (state.step >= n - 1) goTo(0);
  state.timer = setInterval(() => {
    if (state.step >= state.trace.steps.length - 1) return stopPlay();
    goTo(state.step + 1);
  }, Number($("#speed").value));
  updateStepButtons();
}

function stopPlay() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  updateStepButtons();
}

// ---------------------------------------------------------------------------
// 予測問題・演習
// ---------------------------------------------------------------------------
function renderTaskPanel() {
  const panel = clear($("#task-panel"));
  const { kind, item } = state.current;
  if (kind === "quizzes") return renderQuiz(panel, item);
  if (kind === "exercises") return renderExercise(panel, item);
  panel.hidden = true;
}

function renderQuiz(panel, item) {
  panel.hidden = false;
  panel.append(h("h3", { text: "予測問題" }), h("p", { class: "question", text: item.question }));
  const prev = state.user.progress[item.id];
  let input;
  if (item.type === "choice") {
    input = h("ul", { class: "choices", role: "radiogroup", "aria-label": "選択肢" }, item.choices.map((c, i) =>
      h("li", null, h("label", null, h("input", { type: "radio", name: "quiz-choice", value: String(i) }), h("span", { text: `${i + 1}. ${c}` })))));
  } else {
    input = h("div", { class: "answer-row" }, h("input", { type: "text", id: "quiz-text", "aria-label": "予測した出力",
      placeholder: "予測した出力を入力(複数行は「/」で区切る)" }));
  }
  const feedback = h("div", { id: "quiz-feedback" });
  panel.append(input, h("div", { class: "answer-row" },
    h("button", { type: "button", class: "btn primary", text: "回答する", onclick: () => answerQuiz(item) }),
    h("button", { type: "button", class: "btn", text: "実行して確かめる", onclick: runCode }),
    prev?.status && prev.status !== "viewed" ? h("span", { class: "note", text: `前回: ${prev.status === "correct" ? "正解" : "不正解"}(回答 ${prev.attempts} 回)` }) : null),
  feedback);
}

async function answerQuiz(item) {
  let answer;
  let correct;
  if (item.type === "choice") {
    const checked = $('input[name="quiz-choice"]:checked');
    if (!checked) return showToast("選択肢を選んでください。", true);
    answer = Number(checked.value);
    correct = answer === item.answer;
  } else {
    answer = $("#quiz-text").value;
    if (!answer.trim()) return showToast("予測した出力を入力してください。", true);
    const norm = (s) => s.split(/\n|\//).map((x) => x.trim()).filter((x) => x !== "").join("\n");
    correct = norm(answer) === norm(item.answer) || norm(answer) === norm(item.expected_stdout || "");
  }
  const fb = clear($("#quiz-feedback"));
  const right = item.type === "choice" ? `${item.answer + 1}. ${item.choices[item.answer]}` : item.answer;
  fb.className = "feedback " + (correct ? "ok" : "ng");
  fb.append(h("strong", { text: correct ? "正解です。" : `不正解です。正解: ${right}` }), h("span", { text: item.explanation }),
    h("p", { class: "note", text: "「実行して確かめる」で、1ステップずつ実際の動きを確認できます。" }));
  try {
    state.user.progress[item.id] = await api.progress(item.id, correct ? "correct" : "incorrect", String(answer));
    renderList();
  } catch (e) {
    showToast(`学習記録を保存できませんでした: ${e.message}`, true);
  }
}

function renderExercise(panel, item) {
  panel.hidden = false;
  panel.append(h("h3", { text: "演習課題" }), h("p", { class: "question", text: item.description }));
  const table = h("table", { class: "result-table" }, h("thead", null, h("tr", null,
    h("th", { text: "テスト" }), h("th", { text: "標準入力" }), h("th", { text: "期待される出力" }))),
  h("tbody", null, item.tests.map((t, i) => h("tr", null, h("td", { text: String(i + 1) }),
    h("td", null, h("pre", { text: t.stdin || "(なし)" })), h("td", null, h("pre", { text: t.expected_stdout }))))));
  panel.append(table,
    h("details", null, h("summary", { text: "ヒントを見る" }), h("ol", { class: "hint-list" }, item.hints.map((x) => h("li", { text: x })))),
    h("div", { class: "answer-row" },
      h("button", { type: "button", class: "btn primary", text: "判定する", onclick: () => checkExercise(item) }),
      h("button", { type: "button", class: "btn", text: "模範解答をエディターに表示", onclick: () => showSolution(item) })),
    h("div", { id: "exercise-result" }));
  addRestoreMineButton(item);
  if (state.config.mode !== "custom") {
    panel.append(h("p", { class: "note", text: "サンプル限定モードでは、自分で書いたコードの判定・実行はできません。模範解答と初期コードの実行・可視化は利用できます。" }));
  }
}

async function checkExercise(item) {
  const box = clear($("#exercise-result"));
  box.append(h("p", { class: "note", text: "判定中…" }));
  try {
    const res = await api.checkExercise(item.id, $("#editor").value);
    clear(box);
    if (res.status === "rejected") {
      box.append(h("div", { class: "feedback ng" }, h("strong", { text: "判定できません" }), res.message));
      return;
    }
    const passed = res.status === "passed";
    box.append(h("div", { class: "feedback " + (passed ? "ok" : "ng") },
      h("strong", { text: passed ? "すべてのテストに合格しました。" : "合格していないテストがあります。" }),
      passed ? item.explanation : "実際の出力と期待される出力を比べ、「実行して可視化」で途中の状態を確認しましょう。"));
    box.append(h("table", { class: "result-table" }, h("thead", null, h("tr", null, h("th", { text: "テスト" }),
      h("th", { text: "結果" }), h("th", { text: "実際の出力" }))), h("tbody", null, res.results.map((r) =>
      h("tr", null, h("td", { text: String(r.index + 1) }), h("td", { text: r.passed ? "合格" : (r.error ? `不合格(${r.error.type})` : "不合格") }),
        h("td", null, h("pre", { text: r.actual || (r.error ? r.error.message : "(出力なし)") })))))));
    state.user.progress[item.id] = res.progress;
    renderList();
  } catch (e) {
    clear(box);
    showToast(e.message, true);
  }
}

async function showSolution(item) {
  const current = $("#editor").value;
  const stashKey = `${DRAFT_PREFIX}exercises.${item.id}.mine`;
  if (current !== item.solution && current !== item.starter) {
    if (!(await confirmDialog("エディターの内容を模範解答に置き換えます。いまのコードは保管され、「自分のコードに戻す」でいつでも戻せます。置き換えますか?"))) return;
    try { localStorage.setItem(stashKey, current); } catch (e) { /* 保存できない環境では保管しない */ }
  }
  $("#editor").value = item.solution;
  saveDraft();
  clearTraceView();
  setView("edit");
  updateCodeState("模範解答を表示しています");
  addRestoreMineButton(item);
}

function addRestoreMineButton(item) {
  const stashKey = `${DRAFT_PREFIX}exercises.${item.id}.mine`;
  let mine = null;
  try { mine = localStorage.getItem(stashKey); } catch (e) { mine = null; }
  const row = $("#task-panel .answer-row");
  if (!mine || !row || $("#btn-restore-mine")) return;
  row.append(h("button", { type: "button", class: "btn", id: "btn-restore-mine", text: "自分のコードに戻す", onclick: () => {
    $("#editor").value = mine;
    try { localStorage.removeItem(stashKey); } catch (e) { /* 無視 */ }
    saveDraft();
    clearTraceView();
    setView("edit");
    updateCodeState("自分のコードに戻しました");
    $("#btn-restore-mine")?.remove();
  } }));
}

// ---------------------------------------------------------------------------
// マイコード
// ---------------------------------------------------------------------------
async function saveSnippet() {
  const code = $("#editor").value;
  const stdin = $("#stdin").value;
  try {
    let saved;
    if (state.current?.kind === "snippets") {
      const title = $("#item-title-input").value.trim() || "無題";
      saved = await api.saveSnippet({ id: state.current.item.id || undefined, title, code, stdin, language: $("#language-select").value });
      const idx = state.user.snippets.findIndex((s) => s.id === saved.id);
      if (idx >= 0) state.user.snippets[idx] = saved; else state.user.snippets.push(saved);
      try { localStorage.removeItem(`${DRAFT_PREFIX}snippets.${state.current.item.id || "new"}`); } catch (e) { /* 無視 */ }
      state.current = null;
      state.tab = "snippets";
      selectTab("snippets", false);
      openItem("snippets", saved);
    } else {
      return duplicateAsSnippet();
    }
    showToast(`「${saved.title}」を保存しました。`);
  } catch (e) {
    showToast(e.message, true);
  }
}

async function duplicateAsSnippet() {
  if (!state.current) return;
  try {
    const saved = await api.saveSnippet({ title: `${state.current.item.title} のコピー`.slice(0, 100),
      code: $("#editor").value, stdin: $("#stdin").value, language: $("#language-select").value });
    state.user.snippets.push(saved);
    saveDraft();
    state.current = null;
    selectTab("snippets", false);
    openItem("snippets", saved);
    showToast(`マイコード「${saved.title}」として保存しました。`);
  } catch (e) {
    showToast(e.message, true);
  }
}

function newSnippet() {
  const item = { id: null, title: "新しいコード", code: "# ここにコードを書きます\nx = 1\nprint(x)\n", stdin: "", origin: "user" };
  openItem("snippets", item);
  $("#item-title-input").focus();
  $("#item-title-input").select();
}

async function deleteSnippet() {
  const item = state.current?.item;
  if (!item) return;
  if (!item.id) {
    state.current = null;
    selectTab("samples", false);
    return state.content.samples.length && openItem("samples", state.content.samples[0]);
  }
  if (!(await confirmDialog(`マイコード「${item.title}」を削除しますか?削除前に自動でバックアップを作成します(データ管理から復元できます)。`))) return;
  try {
    await api.deleteSnippet(item.id);
    state.user.snippets = state.user.snippets.filter((s) => s.id !== item.id);
    try { localStorage.removeItem(`${DRAFT_PREFIX}snippets.${item.id}`); } catch (e) { /* 無視 */ }
    state.current = null;
    renderList();
    showToast("削除しました。");
    if (state.user.snippets.length) openItem("snippets", state.user.snippets[0]);
    else if (state.content.samples.length) {
      selectTab("samples", false);
      openItem("samples", state.content.samples[0]);
    }
  } catch (e) {
    showToast(e.message, true);
  }
}

// ---------------------------------------------------------------------------
// データ管理
// ---------------------------------------------------------------------------
async function openDataDialog() {
  $("#data-status").textContent = "";
  await refreshBackups();
  $("#dlg-data").showModal();
}

async function refreshBackups() {
  const body = clear($("#backup-list"));
  try {
    const { backups } = await api.backups();
    if (!backups.length) body.append(h("tr", null, h("td", { colspan: "3", text: "バックアップはまだありません。" })));
    for (const b of backups) {
      body.append(h("tr", null, h("td", { class: "mono", text: b.name }), h("td", { class: "num", text: `${Math.ceil(b.size / 1024)} KB` }),
        h("td", null, h("button", { type: "button", class: "btn", text: "復元", onclick: () => restoreBackup(b.name) }))));
    }
  } catch (e) {
    setDataStatus(e.message, false);
  }
}

function setDataStatus(message, ok) {
  const el = $("#data-status");
  el.textContent = message;
  el.className = "status-line " + (ok ? "ok" : "ng");
}

async function exportData() {
  try {
    const data = await api.exportData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = h("a", { href: URL.createObjectURL(blob), download: `pev-userdata-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    setDataStatus(`エクスポートしました(マイコード ${data.snippets.length} 件、学習記録 ${Object.keys(data.progress).length} 件)。`, true);
  } catch (e) {
    setDataStatus(e.message, false);
  }
}

async function importData() {
  const file = $("#import-file").files[0];
  if (!file) return setDataStatus("インポートするファイルを選んでください。", false);
  if (file.size > 2 * 1024 * 1024) return setDataStatus("ファイルが大きすぎます(2MB まで)。", false);
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch (e) {
    return setDataStatus("JSON として読み込めませんでした。", false);
  }
  const mode = $('input[name="import-mode"]:checked').value;
  const msg = mode === "replace" ? "現在のマイコードと学習記録を、ファイルの内容で置き換えます。" : "ファイルの内容を現在のデータに統合します。";
  if (!(await confirmDialog(`${msg}実行前に自動でバックアップを作成します。よろしいですか?`))) return;
  try {
    const res = await api.importData(data, mode);
    state.user = await api.userdata();
    renderList();
    await refreshBackups();
    setDataStatus(`インポートしました(マイコード ${res.snippets} 件、学習記録 ${res.progress} 件)。バックアップ: ${res.backup}`, true);
  } catch (e) {
    setDataStatus(`インポートできませんでした: ${e.message}`, false);
  }
}

async function createBackup() {
  try {
    const { backup } = await api.createBackup();
    await refreshBackups();
    setDataStatus(`バックアップを作成しました: ${backup}`, true);
  } catch (e) {
    setDataStatus(e.message, false);
  }
}

async function restoreBackup(name) {
  if (!(await confirmDialog(`バックアップ ${name} の内容に戻しますか?現在の状態も自動でバックアップされます。`))) return;
  try {
    const res = await api.restoreBackup(name);
    state.user = await api.userdata();
    renderList();
    await refreshBackups();
    setDataStatus(`復元しました。復元前の状態は ${res.backup} に保存されています。`, true);
  } catch (e) {
    setDataStatus(e.message, false);
  }
}

async function resetProgress() {
  if (!(await confirmDialog("予測問題・演習の学習記録をすべてリセットしますか?(マイコードは残ります。リセット前に自動でバックアップを作成します)"))) return;
  try {
    await api.resetProgress();
    state.user = await api.userdata();
    renderList();
    await refreshBackups();
    setDataStatus("学習記録をリセットしました。", true);
  } catch (e) {
    setDataStatus(e.message, false);
  }
}

// ---------------------------------------------------------------------------
// 共通 UI
// ---------------------------------------------------------------------------
function confirmDialog(message) {
  const dlg = $("#dlg-confirm");
  $("#confirm-message").textContent = message;
  return new Promise((resolve) => {
    const onClose = () => {
      dlg.removeEventListener("close", onClose);
      resolve(dlg.returnValue === "ok");
    };
    dlg.returnValue = "";
    dlg.addEventListener("close", onClose);
    dlg.showModal();
    $("#confirm-ok").focus();
  });
}

let toastTimer = null;
function showToast(message, error = false) {
  const t = $("#toast");
  t.textContent = message;
  t.classList.toggle("ng", error);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 6000 : 3000);
}

function setSidebar(show) {
  state.ui.sidebar = show;
  $("#layout").classList.toggle("no-sidebar", !show);
  $("#btn-sidebar").setAttribute("aria-expanded", String(show));
  saveUi();
  if (state.trace) requestAnimationFrame(() => drawArrows($("#memory"), $("#arrows"), $("#opt-arrows").checked));
}

function isTyping(el) {
  return el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["radio", "checkbox", "range", "button"].includes(el.type)) || el.tagName === "SELECT");
}

// ---------------------------------------------------------------------------
// イベント
// ---------------------------------------------------------------------------
function bindEvents() {
  for (const t of $$(".tab")) t.addEventListener("click", () => selectTab(t.dataset.tab));
  for (const id of ["#filter-category", "#filter-level", "#filter-status", "#sort"]) $(id).addEventListener("change", renderList);
  $("#search").addEventListener("input", renderList);

  const list = $("#item-list");
  list.addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (li) openItem(state.tab, findItem(state.tab, li.dataset.id));
  });
  list.addEventListener("keydown", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openItem(state.tab, findItem(state.tab, li.dataset.id));
      list.querySelector(`li[data-id="${CSS.escape(li.dataset.id)}"]`)?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const sib = e.key === "ArrowDown" ? li.nextElementSibling : li.previousElementSibling;
      if (sib?.dataset.id) {
        openItem(state.tab, findItem(state.tab, sib.dataset.id));
        list.querySelector(`li[data-id="${CSS.escape(sib.dataset.id)}"]`)?.focus();
      }
    }
  });

  const editor = $("#editor");
  let draftTimer = null;
  editor.addEventListener("input", () => {
    updateGutter();
    updateCodeState("");
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  });
  editor.addEventListener("scroll", () => { $("#editor-gutter").scrollTop = editor.scrollTop; });
  editor.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // Tab は4文字の空白を挿入(Esc の直後の Tab はフォーカス移動に使えるようにする)
      if (editor.dataset.escaped === "1") { editor.dataset.escaped = "0"; return; }
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en, value } = editor;
      editor.value = value.slice(0, s) + "    " + value.slice(en);
      editor.selectionStart = editor.selectionEnd = s + 4;
      editor.dispatchEvent(new Event("input"));
    } else if (e.key === "Escape") {
      editor.dataset.escaped = "1";
    } else {
      editor.dataset.escaped = "0";
    }
  });
  $("#stdin").addEventListener("input", () => { updateCodeState(""); saveDraft(); });
  $("#item-title-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveSnippet(); } });

  $("#code-view").addEventListener("click", (e) => {
    const ln = e.target.closest(".ln");
    if (ln) toggleBreakpoint(Number(ln.dataset.line));
  });

  $("#btn-run").addEventListener("click", runCode);
  $("#btn-edit").addEventListener("click", () => { stopPlay(); setView("edit"); $("#editor").focus(); });
  $("#btn-save").addEventListener("click", saveSnippet);
  $("#btn-duplicate").addEventListener("click", duplicateAsSnippet);
  $("#btn-delete").addEventListener("click", deleteSnippet);
  $("#btn-new-snippet").addEventListener("click", newSnippet);
  $("#btn-first").addEventListener("click", () => goTo(0));
  $("#btn-prev").addEventListener("click", () => goTo(state.step - 1));
  $("#btn-next").addEventListener("click", () => goTo(state.step + 1));
  $("#btn-last").addEventListener("click", () => goTo(Infinity));
  $("#btn-play").addEventListener("click", togglePlay);
  $("#btn-bp").addEventListener("click", nextBreakpoint);
  $("#step-range").addEventListener("input", (e) => goTo(Number(e.target.value)));
  $("#speed").addEventListener("change", (e) => {
    state.ui.speed = e.target.value;
    saveUi();
    if (state.timer) { stopPlay(); togglePlay(); }
  });
  $("#opt-arrows").addEventListener("change", (e) => { state.ui.arrows = e.target.checked; saveUi(); if (state.trace?.steps?.length) renderStep(); });
  $("#opt-functions").addEventListener("change", (e) => { state.ui.functions = e.target.checked; saveUi(); if (state.trace?.steps?.length) renderStep(); });

  const memory = $("#memory");
  memory.addEventListener("mouseover", (e) => {
    const ref = e.target.closest("[data-ref-src]")?.dataset.refSrc || e.target.closest("[data-heap-id]")?.dataset.heapId;
    highlightRef(memory, $("#arrows"), ref ?? null);
  });
  memory.addEventListener("mouseleave", () => highlightRef(memory, $("#arrows"), null));
  memory.addEventListener("focusin", (e) => {
    const ref = e.target.closest("[data-ref-src]")?.dataset.refSrc;
    highlightRef(memory, $("#arrows"), ref ?? null);
  });

  $("#btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme;
    state.ui.theme = cur === "dark" ? "light" : "dark";
    saveUi();
    applyTheme();
    if (state.trace?.steps?.length) renderStep();
  });
  $("#btn-sidebar").addEventListener("click", () => setSidebar(!state.ui.sidebar));
  $("#btn-help").addEventListener("click", () => $("#dlg-help").showModal());
  $("#btn-data").addEventListener("click", openDataDialog);
  $("#btn-export").addEventListener("click", exportData);
  $("#btn-import").addEventListener("click", importData);
  $("#btn-backup").addEventListener("click", createBackup);
  $("#btn-reset-progress").addEventListener("click", resetProgress);

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (state.trace?.steps?.length) drawArrows($("#memory"), $("#arrows"), $("#opt-arrows").checked); }, 100);
  });
  window.addEventListener("beforeunload", saveDraft);

  document.addEventListener("keydown", (e) => {
    if (document.querySelector("dialog[open]")) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key === "Enter") { e.preventDefault(); runCode(); return; }
    if (ctrl && (e.key === "s" || e.key === "S")) { e.preventDefault(); saveSnippet(); return; }
    if (e.key === "Escape") { stopPlay(); return; }
    if (isTyping(document.activeElement) || ctrl || e.altKey) return;
    const handled = {
      ArrowRight: () => goTo(state.step + 1),
      ArrowLeft: () => goTo(state.step - 1),
      Home: () => goTo(0),
      End: () => goTo(Infinity),
      " ": togglePlay,
      b: nextBreakpoint, B: nextBreakpoint,
      e: () => { setView("edit"); $("#editor").focus(); }, E: () => { setView("edit"); $("#editor").focus(); },
      "/": () => $("#search").focus(),
      "?": () => $("#dlg-help").showModal(),
    }[e.key];
    if (!handled) return;
    if (document.activeElement?.closest?.("#item-list") && (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
    if (e.key === " " && document.activeElement?.tagName === "BUTTON") return;
    if ((e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === " " || e.key === "Home" || e.key === "End" || e.key.toLowerCase() === "b") && !state.trace?.steps?.length) return;
    e.preventDefault();
    handled();
  });
}

init();

// テスト・デバッグ用に最小限の状態を公開する(画面操作には使用しない)
window.__pev = { state, primText };
