/* Personal Digital Research Library - 画面 (外部ライブラリ不使用)
 * 方針: 利用者データは必ず textContent で描画し、innerHTML に入れない (XSS対策)。 */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const main = $("#main");
const S = { status: null, tags: [], kbIndex: -1, pollTimer: null, lastJobId: 0, doc: null, page: 1 };

/* ------------------------------------------------------------ DOM ヘルパ */
function h(tag, attrs, ...children) {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
      else if (k === "dataset") Object.assign(e.dataset, v);
      else if (k === "value") e.value = v;
      else if (k === "checked") e.checked = !!v;
      else e.setAttribute(k, v === true ? "" : v);
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
function segs(segments) {
  const f = document.createDocumentFragment();
  for (const [t, hit] of segments || []) f.append(hit ? h("mark", null, t) : document.createTextNode(t));
  return f;
}
function fmtBytes(n) {
  if (n == null) return "";
  const u = ["B", "KB", "MB", "GB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function statusLabel(code) { return (S.status && S.status.reading_statuses[code]) || code; }
function ocrLabel(code) { return (S.status && S.status.ocr_statuses[code]) || code; }
function ocrBadge(code) {
  const cls = { text: "ok", ocr_done: "ok", none: "warn", partial: "warn", ocr_failed: "danger", error: "danger" }[code] || "";
  return h("span", { class: `label ${cls}`, title: "OCR状態" }, ocrLabel(code));
}
function sampleBadge(isSample) { return isSample ? h("span", { class: "label sample", title: "サンプルデータ" }, "サンプル") : null; }
function pdfUrl(id, page, variant) {
  return `/api/documents/${id}/file${variant ? `?variant=${variant}` : ""}#page=${page || 1}`;
}
function openPdf(id, page, variant) { window.open(pdfUrl(id, page, variant), "_blank", "noopener"); }
function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== "" && v !== null && v !== undefined) u.set(k, v);
  const s = u.toString();
  return s ? `?${s}` : "";
}

/* ------------------------------------------------------------ API */
async function api(method, url, body, raw) {
  const opt = { method, headers: { "X-PDRL-Request": "1" } };
  if (raw) { opt.body = raw; opt.headers["Content-Type"] = "application/octet-stream"; }
  else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers["Content-Type"] = "application/json"; }
  let res;
  try { res = await fetch(url, opt); }
  catch (e) { throw new Error("サーバーに接続できません。アプリが起動しているか確認してください。"); }
  let data = null;
  try { data = await res.json(); } catch (e) { /* 非JSON */ }
  if (!res.ok) throw new Error((data && data.error) || `エラー (${res.status})`);
  return data;
}

/* ------------------------------------------------------------ 通知・ダイアログ */
let toastTimer = null;
function toast(msg, isError) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = "toast"; }, isError ? 7000 : 3500);
}
async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message, true); return undefined; }
}

function openDialog(title, body, buttons) {
  const d = $("#dialog");
  clear(d);
  return new Promise((resolve) => {
    const foot = h("div", { class: "dlg-foot" });
    for (const b of buttons) {
      foot.append(h("button", {
        type: b.submit ? "submit" : "button", class: b.cls || "",
        onclick: async (ev) => {
          ev.preventDefault();
          const v = b.value ? await b.value() : b.result;
          if (v === undefined) return; // 検証エラー等で閉じない
          d.close(); resolve(v);
        },
      }, b.label));
    }
    const form = h("form", { method: "dialog" }, h("div", { class: "dlg-head" }, title), h("div", { class: "dlg-body" }, body), foot);
    form.addEventListener("submit", (e) => { e.preventDefault(); foot.querySelector("button[type=submit]")?.click(); });
    d.append(form);
    d.onclose = () => resolve(null);
    d.showModal();
    const first = d.querySelector("input, textarea, select");
    (first || foot.lastChild).focus();
  });
}
function confirmDialog(title, message, okLabel = "実行", danger = false) {
  return openDialog(title, h("p", { style: "white-space:pre-wrap" }, message), [
    { label: "キャンセル", result: false },
    { label: okLabel, result: true, cls: danger ? "danger" : "primary", submit: true },
  ]);
}
/* fields: [{name,label,type,value,options,rows,required,hint,min,max}] */
function formDialog(title, fields, okLabel = "保存") {
  const grid = h("div", { class: "form-grid" });
  const inputs = {};
  const err = h("div", { class: "error-text full" });
  for (const f of fields) {
    let inp;
    const id = `f-${f.name}`;
    if (f.type === "textarea") inp = h("textarea", { id, rows: f.rows || 5, value: f.value ?? "" });
    else if (f.type === "select") {
      inp = h("select", { id }, f.options.map(([v, l]) => h("option", { value: v }, l)));
      inp.value = f.value ?? "";
    } else inp = h("input", { id, type: f.type || "text", value: f.value ?? "", min: f.min, max: f.max, list: f.list });
    inputs[f.name] = inp;
    if (f.type === "textarea") {
      grid.append(h("label", { for: id, class: "full" }, f.label), h("div", { class: "full" }, inp));
    } else grid.append(h("label", { for: id }, f.label), inp);
    if (f.hint) grid.append(h("div", { class: "hint full" }, f.hint));
  }
  grid.append(err);
  return openDialog(title, grid, [
    { label: "キャンセル", result: null },
    {
      label: okLabel, cls: "primary", submit: true,
      value: () => {
        const out = {};
        for (const f of fields) {
          const v = inputs[f.name].value;
          inputs[f.name].removeAttribute("aria-invalid");
          if (f.required && !String(v).trim()) {
            err.textContent = `${f.label}を入力してください。`;
            inputs[f.name].setAttribute("aria-invalid", "true");
            inputs[f.name].focus();
            return undefined;
          }
          out[f.name] = v;
        }
        return out;
      },
    },
  ]);
}

/* ------------------------------------------------------------ 状態・ジョブ */
async function loadStatus() {
  S.status = await api("GET", "/api/status");
  const st = S.status.stats;
  const ns = clear($("#nav-stats"));
  ns.append(...[
    h("div", null, `資料 ${st.documents} 件 / ${st.pages} ページ`),
    h("div", null, `引用 ${st.quotes} / 重要箇所 ${st.highlights}`),
    st.need_ocr ? h("div", null, `OCR要検討 ${st.need_ocr} 件`) : null,
    st.missing ? h("div", null, `所在不明 ${st.missing} 件`) : null,
    st.samples ? h("div", null, `うちサンプル ${st.samples} 件`) : null,
  ].filter(Boolean));
  if (S.status.jobs_busy) startPolling();
  return S.status;
}
async function loadTags() { S.tags = await api("GET", "/api/tags"); return S.tags; }

function startPolling() {
  if (S.pollTimer) return;
  const tick = async () => {
    let j;
    try { j = await api("GET", "/api/jobs"); } catch (e) { return; }
    const bar = clear($("#statusbar"));
    const cur = j.items.find((x) => x.status === "running") || j.items[0];
    if (cur) {
      const pct = cur.total ? ` ${cur.progress}/${cur.total}` : "";
      bar.append(h("span", { class: j.busy ? "busy" : "" },
        `${jobKind(cur.kind)}: ${jobStatus(cur.status)}${pct} ${cur.message ? "― " + cur.message.split("\n")[0] : ""}`));
    }
    if (!j.busy) {
      clearInterval(S.pollTimer); S.pollTimer = null;
      const done = j.items.filter((x) => x.id > S.lastJobId);
      for (const x of done) {
        toast(`${jobKind(x.kind)}: ${jobStatus(x.status)}\n${(x.message || "").slice(0, 300)}`, x.status === "failed");
      }
      if (j.items[0]) S.lastJobId = Math.max(S.lastJobId, j.items[0].id);
      await loadStatus();
      await loadTags();
      // 入力途中の内容を失わないよう、一覧系の画面と、処理対象の資料画面だけを再描画する
      const r = parseHash();
      const targets = done.map((x) => x.target);
      if (["folders", "library", "duplicates"].includes(r.name) || (r.name === "search" && !r.params.q)
          || (r.name === "doc" && targets.includes(`doc:${r.id}`))) route();
    }
  };
  S.pollTimer = setInterval(tick, 1200);
  tick();
}
function jobKind(k) { return { scan: "フォルダスキャン", ocr: "OCR", reindex: "再索引" }[k] || k; }
function jobStatus(s) {
  return { queued: "待機中", running: "実行中", done: "完了", failed: "失敗", interrupted: "中断" }[s] || s;
}

/* ------------------------------------------------------------ ルーティング */
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  const parts = (path || "search").split("/");
  return { name: parts[0] || "search", id: parts[1], params: Object.fromEntries(new URLSearchParams(query || "")) };
}
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }

const VIEWS = {};
async function route() {
  const r = parseHash();
  for (const a of $$(".sidenav a")) a.classList.toggle("active", a.dataset.nav === (r.name === "doc" ? "library" : r.name));
  S.kbIndex = -1;
  const view = VIEWS[r.name] || VIEWS.search;
  try { await view(r); }
  catch (e) {
    clear(main).append(h("h1", null, "エラー"), h("div", { class: "notice danger" }, e.message));
  }
}
window.addEventListener("hashchange", route);

/* ------------------------------------------------------------ 共通部品 */
function sampleSelect(value, onchange) {
  const s = h("select", { "aria-label": "データ区分", onchange },
    h("option", { value: "all" }, "すべて"), h("option", { value: "real" }, "実データのみ"), h("option", { value: "sample" }, "サンプルのみ"));
  s.value = value || "all";
  return s;
}
function tagSelect(value, onchange, label = "タグ") {
  const s = h("select", { "aria-label": label, onchange }, h("option", { value: "" }, "すべてのタグ"),
    S.tags.map((t) => h("option", { value: t.name }, `${t.name} (${t.doc_count})`)));
  s.value = value || "";
  return s;
}
function field(label, input) { return h("div", { class: "field" }, h("label", null, label), input); }

async function quoteDialog(doc, init = {}) {
  const v = await formDialog(init.id ? "引用を編集" : "引用を追加", [
    { name: "page_start", label: "開始ページ", type: "number", value: init.page_start ?? S.page ?? 1, min: 1, max: doc.page_count, required: true },
    { name: "page_end", label: "終了ページ", type: "number", value: init.page_end ?? "", min: 1, max: doc.page_count, hint: "1ページに収まる場合は空欄" },
    { name: "topic", label: "論点・テーマ", value: init.topic ?? "", hint: "引用を整理する見出し (任意)" },
    { name: "text", label: "引用文 (原文のまま)", type: "textarea", rows: 6, value: init.text ?? "", required: true },
    { name: "comment", label: "コメント", type: "textarea", rows: 3, value: init.comment ?? "" },
  ]);
  if (!v) return null;
  return guard(async () => {
    const r = init.id ? await api("PUT", `/api/quotes/${init.id}`, v) : await api("POST", "/api/quotes", { ...v, doc_id: doc.id });
    toast(init.id ? "引用を更新しました" : `引用を追加しました\n${r.citation}`);
    return r;
  });
}
async function highlightDialog(doc, init = {}) {
  const v = await formDialog(init.id ? "重要箇所を編集" : "重要箇所を追加", [
    { name: "page_no", label: "ページ", type: "number", value: init.page_no ?? S.page ?? 1, min: 1, max: doc.page_count, required: true },
    { name: "importance", label: "重要度", type: "select", value: String(init.importance ?? 2), options: [["3", "3 (最重要)"], ["2", "2 (重要)"], ["1", "1 (参考)"]] },
    { name: "text", label: "該当箇所", type: "textarea", rows: 5, value: init.text ?? "", required: true },
    { name: "note", label: "メモ", type: "textarea", rows: 3, value: init.note ?? "" },
  ]);
  if (!v) return null;
  return guard(async () => {
    const r = init.id ? await api("PUT", `/api/highlights/${init.id}`, v) : await api("POST", "/api/highlights", { ...v, doc_id: doc.id });
    toast(init.id ? "重要箇所を更新しました" : "重要箇所を追加しました");
    return r;
  });
}
function selectedText() {
  const s = window.getSelection();
  return s ? s.toString().trim() : "";
}
async function copyText(text, msg = "コピーしました") {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch (e) {
    const ta = h("textarea", { style: "position:fixed;left:-9999px" }, text);
    document.body.append(ta); ta.select();
    try { document.execCommand("copy"); toast(msg); } catch (e2) { toast("コピーできませんでした", true); }
    ta.remove();
  }
}

/* ------------------------------------------------------------ 全文検索 */
VIEWS.search = async (r) => {
  const p = r.params;
  const q = p.q || "";
  $("#global-q").value = q;
  clear(main);
  const input = h("input", { type: "search", value: q, placeholder: "例: 保存則 エネルギー  /  \"全文 検索\"  /  -除外語", style: "width:min(560px,50vw)", "aria-label": "検索語" });
  const tag = tagSelect(p.tag);
  const sample = sampleSelect(p.sample);
  const mode = h("select", { "aria-label": "表示形式" }, h("option", { value: "group" }, "資料ごと"), h("option", { value: "flat" }, "ヒット順 (ページ単位)"));
  mode.value = p.mode || "group";
  const submit = () => go(`#/search${qs({ q: input.value.trim(), tag: tag.value, sample: sample.value, mode: mode.value, docs: p.docs })}`);
  for (const el of [tag, sample, mode]) el.addEventListener("change", submit);
  const form = h("form", { class: "toolbar", onsubmit: (e) => { e.preventDefault(); submit(); } },
    field("検索語 (空白区切りでAND)", input), field("タグ", tag), field("データ区分", sample), field("表示", mode),
    h("button", { class: "primary", type: "submit" }, "検索"));
  main.append(h("h1", null, "全文検索"),
    h("p", { class: "lead" }, "登録済みPDFの本文を横断して検索します。結果のページ番号から本文表示・PDF表示・引用登録ができます。"),
    form);
  if (p.docs) main.append(h("div", { class: "notice" }, `対象を資料ID ${p.docs} に限定しています。`, " ",
    h("a", { href: `#/search${qs({ q, tag: p.tag, sample: p.sample, mode: p.mode })}` }, "限定を解除")));
  const out = h("div");
  main.append(out);
  if (!q) {
    const st = S.status.stats;
    out.append(h("div", { class: "cards" },
      stat(st.documents, "登録資料"), stat(st.pages, "総ページ"), stat(st.quotes, "引用"), stat(st.highlights, "重要箇所"),
      stat(st.reading, "読書中"), stat(st.need_ocr, "OCR要検討")));
    if (!st.documents) {
      out.append(h("div", { class: "empty" }, "資料がまだ登録されていません。",
        h("br"), h("a", { href: "#/folders" }, "取込・フォルダ"), " からPDFのあるフォルダを登録するか、サンプルデータを読み込んでください。"));
    } else {
      out.append(h("div", { class: "hint" }, "ヒント: 3文字以上の語は全文索引 (FTS5) で高速に検索し、1〜2文字の語は部分一致で補完します。"));
    }
    return;
  }
  const offset = Number(p.offset || 0);
  const res = await api("GET", `/api/search${qs({ q, tag: p.tag, sample: p.sample, mode: p.mode, docs: p.docs, offset, limit: 30 })}`);
  out.append(h("p", { class: "muted small" },
    `${res.total_docs} 資料 / ${res.total_pages} ページが該当`, res.truncated ? " (件数上限に達したため一部のみ)" : "",
    res.exclude.length ? `  除外: ${res.exclude.join(", ")}` : ""));
  if (!res.total_pages) {
    out.append(h("div", { class: "empty" }, "該当するページはありません。語を短くする、表記を変える、OCR未実施の資料がないか確認してください。"));
    return;
  }
  const hitRow = (docId, title, pg) => h("div", { class: "hit-row kb-item", dataset: { href: `#/doc/${docId}?page=${pg.page_no}&q=${encodeURIComponent(q)}`, doc: docId, page: pg.page_no } },
    h("div", { class: "page" }, `p.${pg.page_no}`),
    h("div", { class: "snippet" }, segs(pg.snippet)),
    h("div", { class: "actions" },
      h("a", { class: "btn btn-small", href: `#/doc/${docId}?page=${pg.page_no}&q=${encodeURIComponent(q)}` }, "本文"),
      h("button", { class: "btn-small", type: "button", onclick: () => openPdf(docId, pg.page_no), title: "PDFを該当ページで開く (o)" }, "PDF")));
  if (res.groups) {
    for (const g of res.groups) {
      out.append(h("section", { class: "result-group" },
        h("div", { class: "result-head" },
          h("a", { class: "title", href: `#/doc/${g.doc_id}?q=${encodeURIComponent(q)}` }, g.title),
          h("span", { class: "muted small" }, [g.author, g.publisher, g.pub_year].filter(Boolean).join(" / ")),
          sampleBadge(g.is_sample),
          h("span", { class: "small" }, `${g.hit_pages} ページ / ${g.hits} 箇所`)),
        g.pages.map((pg) => hitRow(g.doc_id, g.title, pg)),
        g.pages_truncated ? h("div", { class: "hit-row" }, h("div"), h("a", { href: `#/doc/${g.doc_id}?q=${encodeURIComponent(q)}` }, "この資料のその他の該当ページは資料詳細で確認できます")) : null));
    }
  } else {
    const box = h("section", { class: "result-group" });
    for (const it of res.items) {
      const row = hitRow(it.doc_id, it.title, it);
      row.querySelector(".snippet").prepend(h("div", { class: "small muted" }, it.title, " ", sampleBadge(it.is_sample)));
      box.append(row);
    }
    out.append(box);
  }
  const total = res.groups ? res.total_docs : res.total_pages;
  if (total > offset + res.limit || offset > 0) {
    out.append(h("div", { class: "pager" },
      offset > 0 ? h("a", { class: "btn", href: `#/search${qs({ ...p, offset: Math.max(0, offset - res.limit) })}` }, "前へ") : null,
      h("span", { class: "muted small" }, `${offset + 1}〜${Math.min(total, offset + res.limit)} / ${total}`),
      total > offset + res.limit ? h("a", { class: "btn", href: `#/search${qs({ ...p, offset: offset + res.limit })}` }, "次へ") : null));
  }
};
function stat(n, l) { return h("div", { class: "stat" }, h("div", { class: "n" }, String(n ?? 0)), h("div", { class: "l" }, l)); }

/* ------------------------------------------------------------ 蔵書一覧 */
VIEWS.library = async (r) => {
  const p = r.params;
  clear(main);
  const q = h("input", { type: "search", value: p.q || "", placeholder: "書名・著者・出版社・ISBN・分類・メモ・タグ", style: "width:min(380px,45vw)", "aria-label": "絞り込み" });
  const status = h("select", { "aria-label": "読書状況" }, h("option", { value: "" }, "すべて"),
    Object.entries(S.status.reading_statuses).map(([k, v]) => h("option", { value: k }, v)));
  status.value = p.status || "";
  const ocr = h("select", { "aria-label": "OCR状態" }, h("option", { value: "" }, "すべて"), h("option", { value: "need" }, "OCR要検討"),
    Object.entries(S.status.ocr_statuses).map(([k, v]) => h("option", { value: k }, v)));
  ocr.value = p.ocr || "";
  const tag = tagSelect(p.tag);
  const sample = sampleSelect(p.sample);
  const sort = p.sort || "title", order = p.order || "asc";
  const apply = (extra = {}) => go(`#/library${qs({ q: q.value.trim(), status: status.value, ocr: ocr.value, tag: tag.value, sample: sample.value, sort, order, ...extra })}`);
  for (const el of [status, ocr, tag, sample]) el.addEventListener("change", () => apply());
  main.append(h("h1", null, "蔵書一覧"),
    h("form", { class: "toolbar", onsubmit: (e) => { e.preventDefault(); apply(); } },
      field("絞り込み", q), field("読書状況", status), field("OCR", ocr), field("タグ", tag), field("データ区分", sample),
      h("button", { type: "submit", class: "primary" }, "絞り込む")));
  const res = await api("GET", `/api/documents${qs({ q: p.q, status: p.status, ocr: p.ocr, tag: p.tag, sample: p.sample, sort, order, limit: 500, offset: p.offset || 0 })}`);
  const selected = new Set();
  const selInfo = h("span", { class: "muted small" }, "");
  const updateSel = () => { selInfo.textContent = selected.size ? `${selected.size} 件選択中` : ""; };
  main.append(h("div", { class: "toolbar" },
    h("span", { class: "small" }, `${res.total} 件`), selInfo,
    h("button", { type: "button", class: "btn-small", onclick: () => {
      if (!selected.size) return toast("資料を選択してください", true);
      go(`#/search${qs({ docs: [...selected].join(",") })}`);
      setTimeout(() => $("#main input[type=search]")?.focus(), 50);
    } }, "選択資料内を検索"),
    h("button", { type: "button", class: "btn-small", onclick: () => {
      if (!selected.size) return toast("資料を選択してください", true);
      go(`#/export${qs({ docs: [...selected].join(",") })}`);
    } }, "選択資料をAI用出力")));
  if (!res.items.length) {
    main.append(h("div", { class: "empty" }, res.total === 0 && !p.q && !p.status && !p.ocr && !p.tag ? "資料がありません。「取込・フォルダ」から登録してください。" : "条件に一致する資料はありません。"));
    return;
  }
  const th = (key, label, cls) => {
    const mark = sort === key ? (order === "asc" ? " ▲" : " ▼") : "";
    return h("th", { class: `sortable ${cls || ""}`, tabindex: 0, scope: "col", title: "クリックで並べ替え",
      onclick: () => apply({ sort: key, order: sort === key && order === "asc" ? "desc" : "asc" }),
      onkeydown: (e) => { if (e.key === "Enter") e.target.click(); } }, label + mark);
  };
  const allBox = h("input", { type: "checkbox", "aria-label": "すべて選択", onchange: (e) => {
    $$(".row-check").forEach((c) => { c.checked = e.target.checked; c.dispatchEvent(new Event("change")); });
  } });
  const tbody = h("tbody");
  for (const d of res.items) {
    const cb = h("input", { type: "checkbox", class: "row-check", "aria-label": `${d.title} を選択`, onchange: (e) => {
      if (e.target.checked) selected.add(d.id); else selected.delete(d.id);
      e.target.closest("tr").classList.toggle("selected", e.target.checked); updateSel();
    } });
    tbody.append(h("tr", { class: "kb-item", dataset: { href: `#/doc/${d.id}`, doc: d.id, page: d.current_page || 1 } },
      h("td", null, cb),
      h("td", null, h("a", { href: `#/doc/${d.id}` }, d.title), " ", sampleBadge(d.is_sample),
        d.is_missing ? h("span", { class: "label danger" }, "所在不明") : null,
        h("div", null, d.tags.map((t) => h("span", { class: "tag" }, t)))),
      h("td", null, d.author),
      h("td", null, d.publisher),
      h("td", { class: "num" }, d.pub_year || ""),
      h("td", null, d.classification),
      h("td", { class: "nowrap" }, statusLabel(d.reading_status)),
      h("td", null, ocrBadge(d.ocr_status)),
      h("td", { class: "num" }, d.page_count),
      h("td", { class: "num" }, `${d.quote_count}/${d.highlight_count}`)));
  }
  main.append(h("div", { class: "table-wrap" }, h("table", { class: "data" },
    h("thead", null, h("tr", null, h("th", null, allBox), th("title", "タイトル"), th("author", "著者"), h("th", null, "出版社"),
      th("pub_year", "刊行年", "num"), th("classification", "分類"), th("reading_status", "読書状況"), h("th", null, "OCR"),
      th("page_count", "頁", "num"), h("th", { class: "num", title: "引用数/重要箇所数" }, "引用/重要"))),
    tbody)));
};

/* ------------------------------------------------------------ 資料詳細 */
VIEWS.doc = async (r) => {
  const id = Number(r.id);
  const p = r.params;
  const d = await api("GET", `/api/documents/${id}`);
  S.doc = d;
  S.page = Math.min(Math.max(1, Number(p.page || d.current_page || 1)), Math.max(1, d.page_count));
  const hq = p.q || "";
  clear(main);
  const head = h("div", null,
    h("div", { class: "small muted" }, h("a", { href: "#/library" }, "蔵書一覧"), " / 資料詳細"),
    h("h1", null, d.title, " ", sampleBadge(d.is_sample)),
    h("div", { class: "small muted" }, d.citation));
  if (!d.file_exists) head.append(h("div", { class: "notice danger" }, "原本ファイルが見つかりません。移動した場合はフォルダを再スキャンすると自動で追跡します。", h("div", { class: "mono" }, d.file_path)));
  if (["none", "partial", "ocr_failed"].includes(d.ocr_status)) {
    head.append(h("div", { class: "notice warn" },
      `この資料は${d.ocr_status === "none" ? "テキストを含みません" : d.ocr_status === "partial" ? "一部のページにテキストがありません" : "OCRに失敗しています"} (テキストあり ${d.text_pages}/${d.page_count} ページ)。全文検索の対象にするにはOCRを実行してください。`,
      " ", h("button", { class: "btn-small", type: "button", onclick: () => runOcr(d) }, "OCRを実行"),
      d.ocr_message ? h("div", { class: "small muted" }, d.ocr_message) : null));
  }
  main.append(head);

  const left = h("div", { class: "panel" });
  const right = h("div", { class: "reader" });
  main.append(h("div", { class: "doc-layout" }, left, right));

  // ---- タブ
  const tabsDef = [["meta", "書誌"], ["reading", "読書・メモ"], ["hl", `重要箇所 (${d.highlight_count})`], ["quotes", `引用 (${d.quote_count})`], ["links", `関連 (${d.links.length})`], ["file", "ファイル"]];
  let tab = p.tab || "meta";
  const tabBar = h("div", { class: "tabs", role: "tablist" });
  const body = h("div");
  const showTab = async (t) => {
    tab = t;
    for (const b of tabBar.children) b.setAttribute("aria-selected", b.dataset.tab === t ? "true" : "false");
    clear(body);
    await guard(() => TABS[t](d, body));
  };
  for (const [k, l] of tabsDef) tabBar.append(h("button", { type: "button", role: "tab", dataset: { tab: k }, onclick: () => showTab(k) }, l));
  left.append(tabBar, body);
  showTab(tab);

  // ---- 本文リーダー
  const pageInput = h("input", { type: "number", min: 1, max: d.page_count, value: S.page, "aria-label": "ページ番号" });
  const hqInput = h("input", { type: "search", value: hq, placeholder: "ページ内で強調", "aria-label": "強調語", style: "width:150px" });
  const text = h("div", { class: "reader-text", tabindex: 0, "aria-label": "ページ本文" });
  const info = h("span", { class: "small muted" });
  const load = async (n) => {
    n = Math.min(Math.max(1, n), Math.max(1, d.page_count));
    S.page = n; pageInput.value = n;
    const pg = await guard(() => api("GET", `/api/documents/${id}/pages/${n}${qs({ q: hqInput.value.trim() })}`));
    if (!pg) return;
    clear(text).append(pg.text ? segs(pg.segments) : h("span", { class: "muted" }, "(このページにはテキストがありません。スキャン画像のみの可能性があります)"));
    info.textContent = `${pg.chars} 文字`;
    history.replaceState(null, "", `#/doc/${id}${qs({ page: n, q: hqInput.value.trim(), tab })}`);
    text.querySelector("mark")?.scrollIntoView({ block: "center" });
  };
  S.loadPage = load;
  pageInput.addEventListener("change", () => load(Number(pageInput.value)));
  hqInput.addEventListener("change", () => load(S.page));
  right.append(h("div", { class: "panel" },
    h("div", { class: "reader-bar" },
      h("button", { type: "button", class: "btn-small", title: "前のページ ( [ または ← )", onclick: () => load(S.page - 1) }, "前"),
      pageInput, h("span", { class: "small" }, `/ ${d.page_count}`),
      h("button", { type: "button", class: "btn-small", title: "次のページ ( ] または → )", onclick: () => load(S.page + 1) }, "次"),
      hqInput, info),
    h("div", { class: "reader-bar" },
      h("button", { type: "button", class: "btn-small primary", title: "PDFをこのページで開く (o)", onclick: () => openPdf(id, S.page) }, "PDFをこのページで開く"),
      d.has_ocr_file ? h("button", { type: "button", class: "btn-small", onclick: () => openPdf(id, S.page, "ocr") }, "OCR版PDF") : null,
      h("button", { type: "button", class: "btn-small", title: "選択した文章を引用に追加", onclick: async () => {
        const r2 = await quoteDialog(d, { text: selectedText(), page_start: S.page });
        if (r2) go(`#/doc/${id}${qs({ page: S.page, q: hqInput.value.trim(), tab: "quotes" })}`);
      } }, "選択範囲を引用"),
      h("button", { type: "button", class: "btn-small", title: "選択した文章を重要箇所に追加", onclick: async () => {
        const r2 = await highlightDialog(d, { text: selectedText(), page_no: S.page });
        if (r2) go(`#/doc/${id}${qs({ page: S.page, q: hqInput.value.trim(), tab: "hl" })}`);
      } }, "選択範囲を重要箇所に"),
      h("button", { type: "button", class: "btn-small", title: "現在のページを読書位置として記録", onclick: async () => {
        await guard(async () => { await api("PUT", `/api/documents/${id}`, { current_page: S.page, reading_status: d.reading_status === "unread" ? "reading" : d.reading_status }); toast(`読書位置を p.${S.page} に記録しました`); });
      } }, "読書位置を記録")),
    text));
  await load(S.page);
};

async function runOcr(d) {
  const caps = S.status.ocr;
  if (!caps.available) {
    await openDialog("OCRを利用できません", h("div", null, h("p", null, caps.help), h("p", { class: "hint" }, "導入後にアプリを再起動してください。")), [{ label: "閉じる", result: true, submit: true }]);
    return;
  }
  const ok = await confirmDialog("OCRの実行",
    `「${d.title}」にOCRを実行します。\n\n・原本ファイルは変更しません。テキスト層を付けた派生PDFをデータフォルダ内に作成します。\n・既にテキストのあるページはそのまま利用します。\n・言語: ${S.status.settings.ocr_language}\n・ページ数によっては時間がかかります (バックグラウンドで処理)。`, "OCRを開始");
  if (!ok) return;
  await guard(async () => {
    await api("POST", `/api/documents/${d.id}/ocr`, {});
    toast("OCRを開始しました。進捗は画面下部に表示されます。");
    startPolling();
  });
}

const TABS = {};
TABS.meta = async (d, body) => {
  const f = (name, label, opts = {}) => {
    const inp = h("input", { id: `m-${name}`, type: opts.type || "text", value: d[name] ?? "", placeholder: opts.ph || "" });
    return [h("label", { for: `m-${name}` }, label), inp];
  };
  const tagInput = h("input", { id: "m-tags", type: "text", value: d.tags.join(", "), placeholder: "カンマ区切り (例: 物理, 教材候補)", list: "tag-list" });
  const dl = h("datalist", { id: "tag-list" }, S.tags.map((t) => h("option", { value: t.name })));
  const err = h("div", { class: "error-text full" });
  const form = h("form", { class: "form-grid", onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = "";
    const data = {};
    for (const k of ["title", "author", "isbn", "publisher", "pub_year", "classification"]) data[k] = $(`#m-${k}`).value;
    data.tags = tagInput.value.split(/[,、，]/).map((s) => s.trim()).filter(Boolean);
    try {
      await api("PUT", `/api/documents/${d.id}`, data);
      await loadTags();
      toast("書誌情報を保存しました");
      route();
    } catch (ex) { err.textContent = ex.message; }
  } },
    ...f("title", "タイトル"), ...f("author", "著者", { ph: "複数はカンマ区切り" }),
    ...f("isbn", "ISBN", { ph: "10桁または13桁 (ハイフン可)" }), ...f("publisher", "出版社"),
    ...f("pub_year", "刊行年", { type: "number", ph: "例: 2021" }), ...f("classification", "分類", { ph: "例: NDC 420 / 物理学" }),
    h("label", { for: "m-tags" }, "タグ"), tagInput, dl,
    err,
    h("div", { class: "full" }, h("button", { type: "submit", class: "primary" }, "保存"),
      h("span", { class: "hint" }, "  ISBNはチェックディジットを検証し13桁に統一して保存します。")));
  body.append(form);
};
TABS.reading = async (d, body) => {
  const st = h("select", { id: "r-status" }, Object.entries(S.status.reading_statuses).map(([k, v]) => h("option", { value: k }, v)));
  st.value = d.reading_status;
  const rating = h("select", { id: "r-rating" }, h("option", { value: "" }, "未評価"), [5, 4, 3, 2, 1].map((n) => h("option", { value: n }, `${n}`)));
  rating.value = d.rating ?? "";
  const memo = h("textarea", { id: "r-memo", rows: 14, value: d.memo, placeholder: "要旨、疑問、他資料との関係、研修での使いどころなど (Markdown可)" });
  const err = h("div", { class: "error-text full" });
  body.append(h("form", { class: "form-grid", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    try {
      await api("PUT", `/api/documents/${d.id}`, {
        reading_status: st.value, rating: rating.value, current_page: $("#r-page").value,
        started_on: $("#r-start").value, finished_on: $("#r-end").value, memo: memo.value,
      });
      toast("読書情報を保存しました");
    } catch (ex) { err.textContent = ex.message; }
  } },
    h("label", { for: "r-status" }, "読書状況"), st,
    h("label", { for: "r-page" }, "読書位置"), h("input", { id: "r-page", type: "number", min: 1, max: d.page_count, value: d.current_page ?? "" }),
    h("label", { for: "r-start" }, "開始日"), h("input", { id: "r-start", type: "date", value: d.started_on ?? "" }),
    h("label", { for: "r-end" }, "読了日"), h("input", { id: "r-end", type: "date", value: d.finished_on ?? "" }),
    h("label", { for: "r-rating" }, "評価"), rating,
    h("label", { for: "r-memo", class: "full" }, "読書メモ"), h("div", { class: "full" }, memo),
    err, h("div", { class: "full" }, h("button", { type: "submit", class: "primary" }, "保存"), h("span", { class: "hint" }, "  Ctrl+Enter でも保存できます"))));
  memo.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); memo.form.requestSubmit(); } });
};
TABS.hl = async (d, body) => {
  const items = await api("GET", `/api/highlights?doc_id=${d.id}`);
  body.append(h("div", { class: "toolbar" }, h("button", { type: "button", class: "primary btn-small", onclick: async () => {
    if (await highlightDialog(d, { text: selectedText() })) route();
  } }, "重要箇所を追加")));
  if (!items.length) { body.append(h("div", { class: "empty" }, "重要箇所はまだありません。本文を選択して「選択範囲を重要箇所に」でも追加できます。")); return; }
  body.append(h("ul", { class: "item-list" }, items.map((x) => h("li", null,
    h("div", { class: "small" }, h("a", { href: "#", onclick: (e) => { e.preventDefault(); S.loadPage(x.page_no); } }, `p.${x.page_no}`), "  重要度 ", "★".repeat(x.importance)),
    h("div", { class: "item-text" }, x.text),
    x.note ? h("div", { class: "small muted" }, "メモ: ", x.note) : null,
    h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn-small", onclick: async () => { if (await highlightDialog(d, x)) route(); } }, "編集"),
      h("button", { type: "button", class: "btn-small", onclick: () => openPdf(d.id, x.page_no) }, "PDF"),
      h("button", { type: "button", class: "btn-small danger", onclick: async () => {
        if (await confirmDialog("重要箇所の削除", `p.${x.page_no} の重要箇所を削除します。`, "削除", true)) await guard(async () => { await api("DELETE", `/api/highlights/${x.id}`); route(); });
      } }, "削除"))))));
};
TABS.quotes = async (d, body) => {
  const res = await api("GET", `/api/quotes?doc_id=${d.id}`);
  body.append(h("div", { class: "toolbar" }, h("button", { type: "button", class: "primary btn-small", onclick: async () => {
    if (await quoteDialog(d, { text: selectedText() })) route();
  } }, "引用を追加")));
  if (!res.items.length) { body.append(h("div", { class: "empty" }, "引用はまだありません。本文を選択して「選択範囲を引用」でも追加できます。")); return; }
  body.append(h("ul", { class: "item-list" }, res.items.map((x) => quoteItem(x, d))));
};
function quoteItem(x, doc) {
  const pages = x.page_end ? `pp.${x.page_start}-${x.page_end}` : `p.${x.page_start}`;
  return h("li", null,
    h("div", { class: "small" }, x.topic ? h("span", { class: "label" }, x.topic) : null, " ",
      doc ? h("a", { href: "#", onclick: (e) => { e.preventDefault(); S.loadPage(x.page_start); } }, pages)
        : h("a", { href: `#/doc/${x.doc_id}?page=${x.page_start}&tab=quotes` }, `${x.title} ${pages}`),
      " ", sampleBadge(x.is_sample)),
    h("blockquote", null, x.text),
    h("div", { class: "citation" }, x.citation),
    x.comment ? h("div", { class: "small muted" }, "コメント: ", x.comment) : null,
    h("div", { class: "row-actions" },
      h("button", { type: "button", class: "btn-small", onclick: () => copyText(`「${x.text}」(${x.citation})`, "引用文と出典をコピーしました") }, "出典付きでコピー"),
      h("button", { type: "button", class: "btn-small", onclick: () => openPdf(x.doc_id, x.page_start) }, "PDF"),
      h("button", { type: "button", class: "btn-small", onclick: async () => {
        const dd = doc || await api("GET", `/api/documents/${x.doc_id}`);
        if (await quoteDialog(dd, x)) route();
      } }, "編集"),
      h("button", { type: "button", class: "btn-small danger", onclick: async () => {
        if (await confirmDialog("引用の削除", `${pages} の引用を削除します。`, "削除", true)) await guard(async () => { await api("DELETE", `/api/quotes/${x.id}`); route(); });
      } }, "削除")));
}
TABS.links = async (d, body) => {
  const docs = await api("GET", "/api/documents?limit=1000&sort=title");
  const sel = h("select", { id: "l-doc" }, h("option", { value: "" }, "(資料を選ばない)"),
    docs.items.filter((x) => x.id !== d.id).map((x) => h("option", { value: x.id }, x.title)));
  const url = h("input", { id: "l-url", type: "text", placeholder: "https://… / doi:… / ファイルパス" });
  const label = h("input", { id: "l-label", type: "text", placeholder: "表示名 (任意)" });
  const note = h("input", { id: "l-note", type: "text", placeholder: "関係の説明 (例: 第2章の元論文)" });
  body.append(h("form", { class: "form-grid", onsubmit: async (e) => {
    e.preventDefault();
    await guard(async () => { await api("POST", `/api/documents/${d.id}/links`, { target_doc: sel.value || null, url: url.value, label: label.value, note: note.value }); toast("関連を追加しました"); route(); });
  } }, h("label", { for: "l-doc" }, "関連資料"), sel, h("label", { for: "l-url" }, "またはURL"), url,
    h("label", { for: "l-label" }, "表示名"), label, h("label", { for: "l-note" }, "説明"), note,
    h("div", { class: "full" }, h("button", { type: "submit", class: "primary btn-small" }, "関連を追加"))));
  if (!d.links.length) { body.append(h("p", { class: "muted" }, "関連はまだありません。")); return; }
  body.append(h("ul", { class: "item-list" }, d.links.map((l) => h("li", null,
    l.direction === "in" ? h("span", { class: "label" }, "被参照") : h("span", { class: "label" }, "参照"), " ",
    l.direction === "in" ? h("a", { href: `#/doc/${l.doc_id}` }, l.source_title)
      : l.target_doc ? h("a", { href: `#/doc/${l.target_doc}` }, l.label || l.target_title)
        : /^https?:\/\//.test(l.url) ? h("a", { href: l.url, target: "_blank", rel: "noopener noreferrer" }, l.label || l.url) : h("span", { class: "mono" }, l.label ? `${l.label} (${l.url})` : l.url),
    l.note ? h("div", { class: "small muted" }, l.note) : null,
    l.direction === "out" ? h("div", { class: "row-actions" }, h("button", { type: "button", class: "btn-small danger", onclick: async () => {
      if (await confirmDialog("関連の削除", "この関連付けを削除します。", "削除", true)) await guard(async () => { await api("DELETE", `/api/links/${l.id}`); route(); });
    } }, "削除")) : null))));
};
TABS.file = async (d, body) => {
  body.append(h("dl", { class: "meta-list" },
    h("dt", null, "ファイル"), h("dd", { class: "mono" }, d.file_path),
    h("dt", null, "サイズ"), h("dd", null, fmtBytes(d.file_size)),
    h("dt", null, "SHA-256"), h("dd", { class: "mono" }, d.sha256),
    h("dt", null, "ページ"), h("dd", null, `${d.page_count} (テキストあり ${d.text_pages})`),
    h("dt", null, "文字数"), h("dd", null, d.text_chars.toLocaleString()),
    h("dt", null, "OCR状態"), h("dd", null, ocrBadge(d.ocr_status), d.ocr_message ? h("div", { class: "small muted" }, d.ocr_message) : null),
    d.ocr_path ? h("dt", null, "OCR版") : null, d.ocr_path ? h("dd", { class: "mono" }, d.ocr_path) : null,
    h("dt", null, "登録日時"), h("dd", null, d.created_at),
    h("dt", null, "索引日時"), h("dd", null, d.indexed_at || ""),
    h("dt", null, "区分"), h("dd", null, d.is_sample ? "サンプルデータ" : "実データ")));
  if (d.duplicates.length) body.append(h("div", { class: "notice warn" }, "同一内容のファイルが他にも登録されています: ",
    d.duplicates.map((x) => h("div", null, h("a", { href: `#/doc/${x.id}` }, x.title), h("span", { class: "mono small" }, " ", x.file_path)))));
  body.append(h("div", { class: "toolbar" },
    h("button", { type: "button", onclick: () => runOcr(d) }, "OCRを実行"),
    h("button", { type: "button", onclick: async () => {
      await guard(async () => { await api("POST", `/api/documents/${d.id}/reindex`); toast("再索引を開始しました"); startPolling(); });
    } }, "本文を再抽出"),
    h("button", { type: "button", class: "danger", onclick: async () => {
      if (!await confirmDialog("登録の解除", `「${d.title}」の登録を解除します。\n\n・原本PDFは削除しません。\n・この資料の読書メモ・重要箇所・引用・関連はデータベースから削除されます。\n・事前にバックアップを作成することを推奨します。`, "登録を解除", true)) return;
      await guard(async () => { await api("DELETE", `/api/documents/${d.id}`); toast("登録を解除しました (原本は残っています)"); await loadStatus(); go("#/library"); });
    } }, "登録を解除")));
};

/* ------------------------------------------------------------ 引用・重要箇所 一覧 */
VIEWS.quotes = async (r) => {
  const p = r.params;
  clear(main);
  const q = h("input", { type: "search", value: p.q || "", placeholder: "引用文・コメント・書名", "aria-label": "絞り込み" });
  const res = await api("GET", `/api/quotes${qs({ q: p.q, topic: p.topic, sample: p.sample })}`);
  const topic = h("select", { "aria-label": "論点" }, h("option", { value: "" }, "すべての論点"), res.topics.map((t) => h("option", { value: t }, t)));
  topic.value = p.topic || "";
  const sample = sampleSelect(p.sample);
  const apply = () => go(`#/quotes${qs({ q: q.value.trim(), topic: topic.value, sample: sample.value })}`);
  topic.addEventListener("change", apply); sample.addEventListener("change", apply);
  main.append(h("h1", null, "引用"), h("p", { class: "lead" }, "出典とページ番号を保持した引用の一覧です。論点ごとに整理し、出典付きでコピーできます。"),
    h("form", { class: "toolbar", onsubmit: (e) => { e.preventDefault(); apply(); } }, field("絞り込み", q), field("論点", topic), field("データ区分", sample),
      h("button", { type: "submit", class: "primary" }, "絞り込む"),
      h("button", { type: "button", onclick: () => {
        const md = res.items.map((x) => `> ${x.text.replace(/\n/g, "\n> ")}\n\n— ${x.citation}${x.comment ? `\n\nコメント: ${x.comment}` : ""}`).join("\n\n---\n\n");
        copyText(md, `${res.items.length} 件の引用をMarkdownでコピーしました`);
      } }, "表示中の引用をMarkdownでコピー")));
  if (!res.items.length) { main.append(h("div", { class: "empty" }, "引用はありません。資料詳細の本文で文章を選択し「選択範囲を引用」から登録できます。")); return; }
  main.append(h("p", { class: "small muted" }, `${res.items.length} 件`), h("ul", { class: "item-list panel" }, res.items.map((x) => quoteItem(x, null))));
};
VIEWS.highlights = async (r) => {
  const p = r.params;
  clear(main);
  const q = h("input", { type: "search", value: p.q || "", placeholder: "本文・メモ", "aria-label": "絞り込み" });
  const sample = sampleSelect(p.sample);
  const apply = () => go(`#/highlights${qs({ q: q.value.trim(), sample: sample.value })}`);
  sample.addEventListener("change", apply);
  main.append(h("h1", null, "重要箇所"), h("form", { class: "toolbar", onsubmit: (e) => { e.preventDefault(); apply(); } }, field("絞り込み", q), field("データ区分", sample), h("button", { type: "submit", class: "primary" }, "絞り込む")));
  const items = await api("GET", `/api/highlights${qs({ q: p.q, sample: p.sample })}`);
  if (!items.length) { main.append(h("div", { class: "empty" }, "重要箇所はありません。")); return; }
  const table = h("table", { class: "data" }, h("thead", null, h("tr", null, h("th", null, "資料"), h("th", { class: "num" }, "頁"), h("th", null, "重要度"), h("th", null, "該当箇所・メモ"))),
    h("tbody", null, items.map((x) => h("tr", { class: "kb-item", dataset: { href: `#/doc/${x.doc_id}?page=${x.page_no}&tab=hl`, doc: x.doc_id, page: x.page_no } },
      h("td", null, h("a", { href: `#/doc/${x.doc_id}?tab=hl` }, x.title)),
      h("td", { class: "num" }, h("a", { href: `#/doc/${x.doc_id}?page=${x.page_no}&tab=hl` }, x.page_no)),
      h("td", { class: "nowrap" }, "★".repeat(x.importance)),
      h("td", null, h("div", { class: "item-text" }, x.text), x.note ? h("div", { class: "small muted" }, x.note) : null)))));
  main.append(h("div", { class: "table-wrap" }, table));
};

/* ------------------------------------------------------------ AI用出力 */
VIEWS.export = async (r) => {
  const p = r.params;
  clear(main);
  const docs = await api("GET", "/api/documents?limit=1000&sort=title");
  const chosen = new Set((p.docs || "").split(",").filter(Boolean).map(Number));
  const filter = h("input", { type: "search", placeholder: "資料を絞り込み", "aria-label": "資料の絞り込み" });
  const list = h("div", { style: "max-height:260px;overflow-y:auto;border:1px solid var(--border);padding:6px 10px;background:var(--surface)" });
  const renderList = () => {
    clear(list);
    const f = filter.value.trim().toLowerCase();
    for (const d of docs.items) {
      if (f && !`${d.title} ${d.author}`.toLowerCase().includes(f)) continue;
      list.append(h("div", null, h("label", { class: "check" }, h("input", { type: "checkbox", checked: chosen.has(d.id), onchange: (e) => { if (e.target.checked) chosen.add(d.id); else chosen.delete(d.id); } }),
        `D${d.id} ${d.title}`, sampleBadge(d.is_sample))));
    }
  };
  filter.addEventListener("input", renderList);
  renderList();
  const query = h("input", { type: "text", value: p.q || "", placeholder: "全文検索の結果も含める場合に入力", style: "width:100%" });
  const title = h("input", { type: "text", placeholder: "例: エネルギー保存則の教え方の調査", style: "width:100%" });
  const purpose = h("input", { type: "text", placeholder: "例: 新人研修の教材の論点整理", style: "width:100%" });
  const opts = { include_meta: "書誌一覧", include_memo: "読書メモ", include_highlights: "重要箇所", include_quotes: "引用", include_hits: "検索ヒット箇所" };
  const optBoxes = Object.fromEntries(Object.keys(opts).map((k) => [k, h("input", { type: "checkbox", checked: true })]));
  const maxChars = h("input", { type: "number", value: 60000, min: 2000, max: 500000, step: 1000 });
  const sample = sampleSelect(p.sample || "all");
  const preview = h("textarea", { class: "preview", readonly: true, rows: 20, "aria-label": "出力プレビュー" });
  const info = h("span", { class: "small muted" });
  let last = null;
  main.append(h("h1", null, "AI調査用コンテキスト出力"),
    h("p", { class: "lead" }, "選択した資料の書誌・読書メモ・重要箇所・引用と、全文検索のヒット箇所を、出典 (参照キーとページ) 付きのMarkdownにまとめます。外部AIへの送信は行いません。内容を確認したうえでご自身で利用してください。"),
    h("div", { class: "notice warn" }, "著作権のある資料の抜粋を含みます。個人の調査目的に限り、外部公開・再配布はしないでください。AIサービスへ入力する場合は、そのサービスのデータ取扱いを確認してください。"),
    h("div", { class: "form-grid", style: "max-width:980px" },
      h("label", null, "対象資料"), h("div", null, filter, list, h("div", { class: "hint" }, "資料を選ばずに検索語だけを指定すると、ヒットした資料が自動で対象になります。")),
      h("label", null, "検索語"), query,
      h("label", null, "見出し"), title,
      h("label", null, "調査目的"), purpose,
      h("label", null, "含める内容"), h("div", null, Object.entries(opts).map(([k, l]) => h("label", { class: "check", style: "margin-right:14px" }, optBoxes[k], l))),
      h("label", null, "データ区分"), sample,
      h("label", null, "最大文字数"), maxChars,
      h("div", { class: "full" }, h("button", { type: "button", class: "primary", onclick: async () => {
        const body = { doc_ids: [...chosen], query: query.value.trim(), title: title.value, purpose: purpose.value, max_chars: Number(maxChars.value), sample: sample.value };
        for (const k of Object.keys(opts)) body[k] = optBoxes[k].checked;
        last = await guard(() => api("POST", "/api/export/context", body));
        if (last) { preview.value = last.markdown; info.textContent = `${last.documents} 資料 / ${last.chars.toLocaleString()} 文字${last.truncated ? " (上限により一部省略)" : ""} / 保存先: data/exports/${last.filename}`; }
      } }, "Markdownを生成"),
      " ", h("button", { type: "button", onclick: () => last ? copyText(last.markdown, "Markdownをコピーしました") : toast("先に生成してください", true) }, "コピー"),
      " ", h("button", { type: "button", onclick: () => {
        if (!last) return toast("先に生成してください", true);
        const a = h("a", { href: URL.createObjectURL(new Blob([last.markdown], { type: "text/markdown" })), download: last.filename });
        document.body.append(a); a.click(); a.remove();
      } }, "ダウンロード"))),
    h("h2", null, "プレビュー"), info, preview);
};

/* ------------------------------------------------------------ 取込・フォルダ */
VIEWS.folders = async () => {
  clear(main);
  const [folders, jobs] = await Promise.all([api("GET", "/api/folders"), api("GET", "/api/jobs")]);
  const path = h("input", { type: "text", placeholder: "例: D:\\Scans\\Books  または  /Users/name/Scans", style: "width:min(560px,60vw)", "aria-label": "フォルダのパス" });
  const rec = h("input", { type: "checkbox", checked: true });
  main.append(h("h1", null, "取込・フォルダ"),
    h("p", { class: "lead" }, "PDFを保存しているフォルダを登録すると、配下のPDFを読み取り専用で取り込みます (原本は移動・変更しません)。再スキャンで追加・更新・移動・所在不明を検出します。"),
    h("form", { class: "toolbar", onsubmit: async (e) => {
      e.preventDefault();
      await guard(async () => {
        await api("POST", "/api/folders", { path: path.value, recursive: rec.checked });
        toast("フォルダを登録しました。スキャンを開始します。"); startPolling(); route();
      });
    } }, field("フォルダのパス", path), h("label", { class: "check" }, rec, "サブフォルダも対象"), h("button", { type: "submit", class: "primary" }, "登録してスキャン"),
      h("button", { type: "button", onclick: async () => { await guard(async () => { await api("POST", "/api/scan"); toast("全フォルダの再スキャンを開始しました"); startPolling(); }); } }, "すべて再スキャン")),
    h("div", { class: "hint" }, "ブラウザの制約によりフォルダ選択ダイアログは使えません。エクスプローラー/Finderでフォルダのパスをコピーして貼り付けてください。"));
  if (folders.length) {
    main.append(h("div", { class: "table-wrap" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, h("th", null, "フォルダ"), h("th", { class: "num" }, "資料数"), h("th", null, "最終スキャン"), h("th", null, "操作"))),
      h("tbody", null, folders.map((f) => h("tr", null,
        h("td", null, h("span", { class: "mono" }, f.path), " ", f.is_sample ? h("span", { class: "label sample" }, "サンプル") : null,
          f.exists ? null : h("span", { class: "label danger" }, "フォルダなし"), f.recursive ? null : h("span", { class: "label" }, "直下のみ")),
        h("td", { class: "num" }, f.doc_count),
        h("td", { class: "nowrap" }, f.last_scan || "未"),
        h("td", { class: "nowrap" },
          h("button", { type: "button", class: "btn-small", onclick: async () => { await guard(async () => { await api("POST", `/api/folders/${f.id}/scan`); toast("スキャンを開始しました"); startPolling(); }); } }, "再スキャン"), " ",
          h("button", { type: "button", class: "btn-small danger", onclick: async () => {
            const v = await openDialog("フォルダ登録の解除", h("div", null,
              h("p", null, `「${f.path}」の登録を解除します。フォルダ内のファイルは削除しません。`),
              h("label", { class: "check" }, h("input", { type: "checkbox", id: "rm-docs" }), "このフォルダの資料の登録も解除する (メモ・引用も削除)")),
            [{ label: "キャンセル", result: null }, { label: "解除", cls: "danger", submit: true, value: () => ({ docs: $("#rm-docs").checked }) }]);
            if (!v) return;
            await guard(async () => { await api("DELETE", `/api/folders/${f.id}${v.docs ? "?remove_documents=1" : ""}`); toast("登録を解除しました"); await loadStatus(); route(); });
          } }, "解除"))))))));
  } else main.append(h("div", { class: "empty" }, "登録済みのフォルダはありません。"));

  main.append(h("h2", null, "サンプルデータ"),
    h("p", null, "動作確認用の架空資料 (5ファイル: テキストPDF 3点、同一内容のコピー 1点、テキストなしPDF 1点) を読み込みます。サンプルは一覧で「サンプル」と表示され、実データと区別されます。"),
    h("div", { class: "toolbar" },
      h("button", { type: "button", onclick: async () => { await guard(async () => { await api("POST", "/api/samples"); toast("サンプルを読み込んでいます"); startPolling(); }); } }, "サンプルを読み込む"),
      h("button", { type: "button", class: "danger", onclick: async () => {
        if (!await confirmDialog("サンプルの登録解除", "サンプルデータ (と、それに付けたメモ・引用) の登録を解除します。実データには影響しません。", "解除", true)) return;
        await guard(async () => { const r2 = await api("DELETE", "/api/samples"); toast(`サンプル ${r2.removed} 件の登録を解除しました`); await loadStatus(); route(); });
      } }, "サンプルの登録を解除")));

  main.append(h("h2", null, "処理履歴"));
  if (!jobs.items.length) main.append(h("p", { class: "muted" }, "処理履歴はありません。"));
  else main.append(h("div", { class: "table-wrap" }, h("table", { class: "data" },
    h("thead", null, h("tr", null, h("th", null, "開始"), h("th", null, "種類"), h("th", null, "状態"), h("th", null, "結果"))),
    h("tbody", null, jobs.items.map((j) => h("tr", null, h("td", { class: "nowrap" }, j.created_at), h("td", null, jobKind(j.kind)),
      h("td", null, jobStatus(j.status)), h("td", { class: "small", style: "white-space:pre-wrap" }, j.message)))))));
};

/* ------------------------------------------------------------ 重複検出 */
VIEWS.duplicates = async () => {
  clear(main);
  const res = await api("GET", "/api/duplicates");
  main.append(h("h1", null, "重複検出"),
    h("p", { class: "lead" }, "ファイル内容のハッシュ (SHA-256) が一致するものを「完全一致」、ISBNやタイトルが一致するものを「候補」として表示します。不要な登録は資料詳細の「ファイル」タブから解除できます (原本は削除されません)。"));
  const block = (title, groups, empty) => {
    main.append(h("h2", null, `${title} (${groups.length} グループ)`));
    if (!groups.length) { main.append(h("p", { class: "muted" }, empty)); return; }
    for (const g of groups) {
      main.append(h("div", { class: "result-group" },
        h("div", { class: "result-head" }, h("span", null, g.reason), h("span", { class: "mono small muted" }, g.key)),
        g.documents.map((d) => h("div", { class: "hit-row kb-item", dataset: { href: `#/doc/${d.id}?tab=file`, doc: d.id, page: 1 } },
          h("div", { class: "page" }, `D${d.id}`),
          h("div", null, h("a", { href: `#/doc/${d.id}?tab=file` }, d.title), " ", sampleBadge(d.is_sample), d.is_missing ? h("span", { class: "label danger" }, "所在不明") : null,
            h("div", { class: "mono small muted" }, d.file_path)),
          h("div", { class: "small nowrap" }, `${d.page_count} 頁 / ${fmtBytes(d.file_size)}`)))));
    }
  };
  block("完全一致", res.exact, "完全一致する重複はありません。");
  block("重複候補", res.candidates, "重複候補はありません。");
};

/* ------------------------------------------------------------ バックアップ */
VIEWS.backup = async () => {
  clear(main);
  const list = await api("GET", "/api/backups");
  const note = h("input", { type: "text", placeholder: "例: 大量取込の前", style: "width:min(360px,100%)" });
  const incOcr = h("input", { type: "checkbox" });
  const file = h("input", { type: "file", accept: ".zip,application/zip" });
  main.append(h("h1", null, "バックアップと復元"),
    h("p", { class: "lead" }, "データベース (書誌・本文索引・メモ・重要箇所・引用・タグ・関連) をZIPに保存します。原本PDFは含みません (原本は各自のフォルダで管理してください)。"),
    h("div", { class: "toolbar" }, field("メモ", note), h("label", { class: "check" }, incOcr, "OCR派生PDFも含める"),
      h("button", { type: "button", class: "primary", onclick: async () => {
        await guard(async () => { const b = await api("POST", "/api/backups", { note: note.value, include_ocr: incOcr.checked }); toast(`バックアップを作成しました\n${b.name}`); route(); });
      } }, "バックアップを作成")),
    h("h2", null, "目録のエクスポート"),
    h("div", { class: "toolbar" }, h("a", { class: "btn", href: "/api/export/catalog?format=csv" }, "CSV (Excel向け)"), h("a", { class: "btn", href: "/api/export/catalog?format=json" }, "JSON (全項目)")),
    h("h2", null, "バックアップ一覧"));
  if (!list.length) main.append(h("p", { class: "muted" }, "バックアップはありません。"));
  else main.append(h("div", { class: "table-wrap" }, h("table", { class: "data" },
    h("thead", null, h("tr", null, h("th", null, "ファイル"), h("th", null, "作成日時"), h("th", { class: "num" }, "資料"), h("th", { class: "num" }, "サイズ"), h("th", null, "メモ"), h("th", null, "操作"))),
    h("tbody", null, list.map((b) => h("tr", null,
      h("td", { class: "mono small" }, b.name, b.error ? h("div", { class: "error-text" }, b.error) : null),
      h("td", { class: "nowrap" }, (b.created_at || "").replace("T", " ")),
      h("td", { class: "num" }, b.counts ? b.counts.documents : ""),
      h("td", { class: "num nowrap" }, fmtBytes(b.size)),
      h("td", { class: "small" }, b.note || ""),
      h("td", { class: "nowrap" },
        h("a", { class: "btn btn-small", href: `/api/backups/${encodeURIComponent(b.name)}` }, "保存"), " ",
        h("button", { type: "button", class: "btn-small danger", disabled: !!b.error, onclick: async () => {
          if (!await confirmDialog("バックアップから復元", `「${b.name}」の内容で現在のデータを置き換えます。\n\n・復元の直前に、現在の状態を自動でバックアップします (元に戻せます)。\n・原本PDFには影響しません。`, "復元する", true)) return;
          await guard(async () => { const r2 = await api("POST", "/api/backups/restore", { name: b.name }); toast(`復元しました。復元前の状態: ${r2.pre_restore_backup}`); await loadStatus(); await loadTags(); route(); });
        } }, "復元"))))))));
  main.append(h("h2", null, "バックアップファイルの取り込み"),
    h("p", { class: "small" }, "他のPCで作成したバックアップZIPを取り込みます。取り込み時に形式と整合性を検査し、一覧に追加します (この時点では復元しません)。"),
    h("div", { class: "toolbar" }, file, h("button", { type: "button", onclick: async () => {
      const f = file.files[0];
      if (!f) return toast("ZIPファイルを選択してください", true);
      await guard(async () => { const r2 = await api("POST", "/api/backups/import", undefined, await f.arrayBuffer()); toast(`取り込みました: ${r2.name}`); route(); });
    } }, "取り込む")));
};

/* ------------------------------------------------------------ 設定・状態 */
VIEWS.settings = async () => {
  await loadStatus();
  clear(main);
  const s = S.status, o = s.ocr;
  const lang = h("input", { type: "text", value: s.settings.ocr_language, style: "width:160px" });
  const tags = await loadTags();
  main.append(h("h1", null, "設定・状態"),
    h("dl", { class: "meta-list panel" },
      h("dt", null, "バージョン"), h("dd", null, `${s.app} ${s.version}`),
      h("dt", null, "データフォルダ"), h("dd", { class: "mono" }, s.data_dir),
      h("dt", null, "全文検索"), h("dd", null, "SQLite FTS5 (trigram)"),
      h("dt", null, "OCR"), h("dd", null, o.available ? `利用可 (${o.mode === "ocrmypdf" ? "OCRmyPDF: 派生PDFを作成" : "Tesseract: テキストのみ"})` : "利用不可",
        o.available ? h("div", { class: "small muted" }, `言語データ: ${o.languages.join(", ") || "不明"}${o.japanese ? "" : " (日本語 jpn がありません)"}`) : h("div", { class: "small" }, o.help))),
    h("h2", null, "OCR言語"),
    h("div", { class: "toolbar" }, field("Tesseract言語 (例: jpn+eng, jpn_vert)", lang), h("button", { type: "button", class: "primary", onclick: async () => {
      await guard(async () => { await api("PUT", "/api/settings", { ocr_language: lang.value.trim() }); toast("保存しました"); await loadStatus(); });
    } }, "保存")),
    h("h2", null, "タグの管理"));
  if (!tags.length) main.append(h("p", { class: "muted" }, "タグはありません。"));
  else main.append(h("div", { class: "table-wrap" }, h("table", { class: "data" },
    h("thead", null, h("tr", null, h("th", null, "タグ"), h("th", { class: "num" }, "資料数"), h("th", null, "操作"))),
    h("tbody", null, tags.map((t) => h("tr", null, h("td", null, h("a", { href: `#/library?tag=${encodeURIComponent(t.name)}` }, t.name)), h("td", { class: "num" }, t.doc_count),
      h("td", null,
        h("button", { type: "button", class: "btn-small", onclick: async () => {
          const v = await formDialog("タグ名の変更", [{ name: "name", label: "新しい名前", value: t.name, required: true, hint: "既存のタグと同じ名前にすると統合されます" }]);
          if (v) await guard(async () => { await api("PUT", `/api/tags/${t.id}`, v); await loadTags(); route(); });
        } }, "名前変更"), " ",
        h("button", { type: "button", class: "btn-small danger", onclick: async () => {
          if (await confirmDialog("タグの削除", `タグ「${t.name}」を削除します (資料からも外れます)。`, "削除", true)) await guard(async () => { await api("DELETE", `/api/tags/${t.id}`); await loadTags(); route(); });
        } }, "削除"))))))));
  main.append(h("h2", null, "キーボード操作"), shortcutTable());
};

function shortcutTable() {
  const rows = [
    ["/", "全文検索欄にフォーカス"], ["?", "キーボード操作の一覧"], ["Esc", "入力欄から離れる・ダイアログを閉じる"],
    ["s / l / q / h / e", "全文検索 / 蔵書一覧 / 引用 / 重要箇所 / AI用出力"], ["f / d / b / ,", "取込・フォルダ / 重複検出 / バックアップ / 設定"],
    ["j / k", "一覧・検索結果の項目を移動"], ["Enter", "選択中の項目を開く"], ["o", "選択中の検索結果、または表示中のページをPDFで開く"],
    ["[ / ]  または ← / →", "資料詳細で前 / 次のページ"], ["Ctrl+Enter", "読書メモを保存"],
  ];
  return h("table", { class: "data", style: "max-width:720px" }, h("tbody", null, rows.map(([k, v]) => h("tr", null, h("td", { class: "nowrap" }, h("kbd", null, k)), h("td", null, v)))));
}

/* ------------------------------------------------------------ キーボード */
function isTyping(e) {
  const t = e.target;
  return t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
}
function moveSel(delta) {
  const items = $$(".kb-item", main);
  if (!items.length) return;
  S.kbIndex = Math.min(Math.max(0, S.kbIndex + delta), items.length - 1);
  items.forEach((x, i) => x.classList.toggle("selected", i === S.kbIndex));
  items[S.kbIndex].scrollIntoView({ block: "nearest" });
}
document.addEventListener("keydown", (e) => {
  if ($("#dialog").open) return;
  if (e.key === "Escape" && isTyping(e)) { e.target.blur(); return; }
  if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
  const r = parseHash();
  const nav = { s: "search", l: "library", q: "quotes", h: "highlights", e: "export", f: "folders", d: "duplicates", b: "backup", ",": "settings" };
  if (e.key === "/") { e.preventDefault(); $("#global-q").focus(); $("#global-q").select(); return; }
  if (e.key === "?") { e.preventDefault(); openDialog("キーボード操作", shortcutTable(), [{ label: "閉じる", result: true, submit: true }]); return; }
  if (r.name === "doc" && S.loadPage) {
    if (e.key === "[" || e.key === "ArrowLeft") { e.preventDefault(); S.loadPage(S.page - 1); return; }
    if (e.key === "]" || e.key === "ArrowRight") { e.preventDefault(); S.loadPage(S.page + 1); return; }
    if (e.key === "o") { e.preventDefault(); openPdf(S.doc.id, S.page); return; }
  }
  if (e.key === "j") { e.preventDefault(); moveSel(1); return; }
  if (e.key === "k") { e.preventDefault(); moveSel(-1); return; }
  const items = $$(".kb-item", main);
  const cur = items[S.kbIndex];
  if (e.key === "Enter" && cur && cur.dataset.href) { e.preventDefault(); go(cur.dataset.href); return; }
  if (e.key === "o" && cur && cur.dataset.doc) { e.preventDefault(); openPdf(cur.dataset.doc, cur.dataset.page); return; }
  if (nav[e.key]) { e.preventDefault(); go(`#/${nav[e.key]}`); }
});

/* ------------------------------------------------------------ 初期化 */
$("#global-search").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("#global-q").value.trim();
  $("#global-q").blur(); // 検索後すぐ j / k で結果を移動できるように
  go(`#/search${qs({ q })}`);
});
$("#theme-toggle").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("pdrl-theme", next); } catch (err) { /* 保存不可でも動作 */ }
  toast(next === "dark" ? "ダークテーマ" : "ライトテーマ");
});
$("#help-btn").addEventListener("click", () => openDialog("キーボード操作", shortcutTable(), [{ label: "閉じる", result: true, submit: true }]));

(async function init() {
  try {
    await loadStatus();
    await loadTags();
    const j = await api("GET", "/api/jobs");
    S.lastJobId = j.items[0] ? j.items[0].id : 0;
    if (j.busy) startPolling();
  } catch (e) {
    clear(main).append(h("div", { class: "notice danger" }, e.message));
    return;
  }
  route();
})();
