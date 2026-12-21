// 実行状態(フレーム・ヒープ・参照の矢印)の描画。トレース形式だけに依存し、言語固有の処理を持たない。
import { h, clear, $$ } from "./dom.js";

const TYPE_JA = {
  list: "リスト list", tuple: "タプル tuple", dict: "辞書 dict", set: "集合 set", frozenset: "集合 frozenset",
  object: "オブジェクト", function: "関数", class: "クラス", module: "モジュール", builtin: "組み込み関数",
  method: "メソッド", range: "range", other: "オブジェクト", array: "配列",
};
const HIDEABLE = new Set(["function", "class", "module", "builtin", "method"]);

export function primText(enc) {
  if (!enc) return "?";
  const { t, v } = enc;
  if (t === "str") return JSON.stringify(v).replace(/^"|"$/g, "'").replace(/\\"/g, '"') + (enc.truncated ? "…" : "");
  if (t === "None") return "None";
  if (t === "bool") return v ? "True" : "False";
  return String(v);
}

function primNode(enc) {
  const cls = enc.t === "str" ? "prim-str" : (enc.t === "bool" || enc.t === "None") ? "prim-kw" : "prim-num";
  return h("span", { class: cls, text: primText(enc), title: typeLabel(enc.t) });
}

function typeLabel(t) {
  return { int: "整数 int", float: "小数 float", str: "文字列 str", bool: "真偽値 bool", None: "None", complex: "複素数" }[t] || t;
}

/** 値セル。参照は「#番号」で表示し、矢印の始点として data-ref-src を付ける。 */
export function valueNode(enc, heap, opts) {
  if (enc && enc.ref !== undefined) {
    const obj = heap[String(enc.ref)];
    if (obj && !opts.showFunctions && HIDEABLE.has(obj.type)) {
      return h("span", { class: "prim-kw", text: compactLabel(obj) });
    }
    const label = obj ? (obj.type === "object" ? obj.class : obj.type) : "";
    return h("span", { class: "ref", dataset: { refSrc: String(enc.ref) }, tabindex: "0",
      title: `オブジェクト #${enc.ref} を参照しています`, text: `#${enc.ref} ${label}` });
  }
  return primNode(enc);
}

function compactLabel(obj) {
  if (obj.type === "function") return `関数 ${obj.name}`;
  if (obj.type === "class") return `クラス ${obj.name}`;
  if (obj.type === "module") return `モジュール ${obj.name}`;
  return obj.name || obj.type;
}

function frameTitle(frame) {
  if (frame.kind === "global") return { fn: "グローバル", scope: "グローバルスコープ" };
  if (frame.kind === "class") return { fn: `class ${frame.name}`, scope: "クラス本体" };
  return { fn: `${frame.name}()`, scope: "ローカルスコープ" };
}

export function renderFrames(container, step, opts) {
  clear(container);
  const changed = new Set((step.changes?.vars || []).filter((c) => c.kind !== "deleted").map((c) => `${c.frame}:${c.name}`));
  const frames = step.frames || [];
  frames.forEach((frame, i) => {
    const isCurrent = i === frames.length - 1;
    const t = frameTitle(frame);
    const rows = frame.vars.map(([name, val]) => h("tr", { class: changed.has(`${frame.id}:${name}`) ? "changed" : null },
      h("td", { class: "name", text: name }), h("td", { class: "val" }, valueNode(val, step.heap, opts))));
    if (isCurrent && step.event === "return" && frame.kind === "function") {
      rows.push(h("tr", { class: "ret-row" }, h("td", { class: "name", text: "戻り値" }),
        h("td", { class: "val" }, step.return_value ? valueNode(step.return_value, step.heap, opts) : "(例外で終了)")));
    }
    if (!rows.length) rows.push(h("tr", { class: "empty-row" }, h("td", { colspan: "2", text: "(変数なし)" })));
    const notes = [];
    if (frame.free_vars?.length) notes.push(`外側の関数の変数を使用: ${frame.free_vars.join(", ")}`);
    if (frame.globals_used?.length) {
      const names = frame.globals_used.filter((n) => !["print", "len", "range"].includes(n));
      if (names.length) notes.push(`参照するグローバル名: ${names.join(", ")}`);
    }
    container.append(h("div", { class: "frame" + (isCurrent ? " current" : ""), dataset: { frameId: String(frame.id) } },
      h("div", { class: "frame-head" }, h("span", { class: "fn", text: t.fn }),
        h("span", { class: "scope", text: `${t.scope}${isCurrent ? "(実行中)" : ""}` })),
      notes.map((n) => h("div", { class: "frame-note", text: n })),
      h("table", { class: "vars" }, h("tbody", null, rows))));
  });
}

export function renderStackLine(container, step) {
  clear(container);
  container.append(h("span", { class: "sub", text: "コールスタック:" }));
  const frames = step.frames || [];
  frames.forEach((f, i) => {
    if (i > 0) container.append(h("span", { class: "sep", text: "→" }));
    container.append(h("span", { class: "sf" + (i === frames.length - 1 ? " cur" : ""),
      text: f.kind === "global" ? "グローバル" : f.name, title: `${f.line} 行目` }));
  });
  container.append(h("span", { class: "sub", text: `(深さ ${frames.length})` }));
}

/** 変数から辿れる順にヒープオブジェクトを並べる(矢印の交差を減らすため)。 */
function heapOrder(step, opts) {
  const order = [];
  const seen = new Set();
  const visit = (enc) => {
    if (!enc || enc.ref === undefined) return;
    const id = String(enc.ref);
    if (seen.has(id)) return;
    const obj = step.heap[id];
    if (!obj) return;
    if (!opts.showFunctions && HIDEABLE.has(obj.type)) return;
    seen.add(id);
    order.push(id);
    children(obj).forEach(visit);
  };
  for (const frame of step.frames || []) for (const [, v] of frame.vars) visit(v);
  if (step.return_value) visit(step.return_value);
  return order;
}

function children(obj) {
  if (obj.items) return obj.items;
  if (obj.entries) return obj.entries.flat();
  if (obj.attrs) return obj.attrs.map(([, v]) => v);
  return [];
}

export function renderHeap(container, step, opts) {
  clear(container);
  const changes = new Map((step.changes?.heap || []).map((c) => [String(c.id), c]));
  const order = heapOrder(step, opts);
  if (!order.length) {
    container.append(h("p", { class: "heap-empty", text: "(オブジェクトなし)" }));
    return;
  }
  for (const id of order) {
    const obj = step.heap[id];
    const ch = changes.get(id);
    const paths = new Set((ch?.paths || []).map(String));
    let body;
    if (["list", "tuple", "set", "frozenset", "array"].includes(obj.type)) {
      if (!obj.items.length) body = h("div", { class: "heap-empty", text: "(空)" });
      else {
        body = h("div", { class: "seq" }, obj.items.map((v, i) => h("div", { class: "cell" + (paths.has(String(i)) ? " changed" : "") },
          obj.type === "set" || obj.type === "frozenset" ? null : h("span", { class: "idx", text: String(i) }),
          h("span", { class: "v" }, valueNode(v, step.heap, opts)))));
      }
    } else if (obj.type === "dict") {
      body = obj.entries.length ? h("table", { class: "kv" }, h("tbody", null, obj.entries.map(([k, v]) =>
        h("tr", { class: paths.has(JSON.stringify(sortKeys(k))) ? "changed" : null },
          h("td", { class: "k" }, valueNode(k, step.heap, opts)), h("td", null, valueNode(v, step.heap, opts))))))
        : h("div", { class: "heap-empty", text: "(空)" });
    } else if (obj.type === "object") {
      body = obj.attrs.length ? h("table", { class: "kv" }, h("tbody", null, obj.attrs.map(([k, v]) =>
        h("tr", { class: paths.has(k) ? "changed" : null },
          h("td", { class: "k", text: k }), h("td", null, valueNode(v, step.heap, opts))))))
        : h("div", { class: "heap-empty", text: "(属性なし)" });
    } else if (obj.type === "function") {
      body = h("div", { class: "heap-simple", text: `def ${obj.name}(${(obj.params || []).join(", ")})` +
        (obj.line ? `  … ${obj.line} 行目` : "") });
    } else if (obj.type === "class") {
      body = h("div", { class: "heap-simple", text: `class ${obj.name}` });
    } else if (obj.type === "module") {
      body = h("div", { class: "heap-simple", text: `module ${obj.name}` });
    } else {
      body = h("div", { class: "heap-simple", text: obj.repr || obj.name || obj.type });
    }
    const tname = obj.type === "object" ? `${obj.class} のインスタンス` : (TYPE_JA[obj.type] || obj.type);
    const size = obj.len !== undefined ? ` 要素数 ${obj.len}${obj.truncated ? "(一部表示)" : ""}` : "";
    container.append(h("div", { class: "heap-obj" + (ch ? " changed" : ""), dataset: { heapId: id } },
      h("div", { class: "heap-head" }, h("span", { class: "hid", text: `#${id}` }),
        h("span", { class: "htype", text: tname + size })), body));
  }
}

// diff.py と同じ規則(キーをソートした JSON)で辞書キーを文字列化する
function sortKeys(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

/** 参照の矢印を直線の折れ線で描く。 */
export function drawArrows(memoryEl, svg, enabled) {
  clear(svg);
  if (!enabled) return;
  const base = memoryEl.getBoundingClientRect();
  const ns = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(ns, "defs");
  const marker = document.createElementNS(ns, "marker");
  marker.setAttribute("id", "arrowhead");
  marker.setAttribute("markerWidth", "8");
  marker.setAttribute("markerHeight", "8");
  marker.setAttribute("refX", "7");
  marker.setAttribute("refY", "4");
  marker.setAttribute("orient", "auto");
  const tip = document.createElementNS(ns, "path");
  tip.setAttribute("d", "M0,0 L8,4 L0,8 z");
  tip.setAttribute("fill", getComputedStyle(memoryEl).getPropertyValue("--arrow").trim() || "#0070C0");
  marker.append(tip);
  defs.append(marker);
  svg.append(defs);
  const heapCol = memoryEl.querySelector("#heap");
  const heapRect = heapCol ? heapCol.getBoundingClientRect() : base;
  let laneLeft = 0;
  let laneRight = 0;
  for (const src of $$("[data-ref-src]", memoryEl)) {
    const target = memoryEl.querySelector(`[data-heap-id="${src.dataset.refSrc}"]`);
    if (!target) continue;
    const s = src.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    if (!s.width || !t.width) continue;
    const sy = s.top + s.height / 2 - base.top;
    const ty = t.top + 10 - base.top;
    let points;
    if (src.closest("#frames")) {
      const sx = s.right - base.left + 2;
      const tx = t.left - base.left;
      const mid = Math.max(sx + 6, Math.min(tx - 8, heapRect.left - base.left - 30 + (laneLeft++ % 6) * 4));
      points = [[sx, sy], [mid, sy], [mid, ty], [tx, ty]];
    } else {
      // ヒープ内の参照: 右側の通路を通って対象の右端へ
      const sx = s.right - base.left;
      const lane = heapRect.right - base.left + 8 + (laneRight++ % 5) * 5;
      const tx = t.right - base.left;
      points = [[sx, sy], [lane, sy], [lane, ty], [tx + 1, ty]];
    }
    const line = document.createElementNS(ns, "polyline");
    line.setAttribute("points", points.map((p) => p.join(",")).join(" "));
    line.setAttribute("marker-end", "url(#arrowhead)");
    line.dataset.ref = src.dataset.refSrc;
    svg.append(line);
  }
}

/** 参照先の強調(マウスオーバー/フォーカス時)。 */
export function highlightRef(memoryEl, svg, refId) {
  for (const el of $$(".heap-obj.hl, .ref.hl", memoryEl)) el.classList.remove("hl");
  for (const l of svg.querySelectorAll("polyline")) {
    l.classList.toggle("hl", refId !== null && l.dataset.ref === refId);
    l.classList.toggle("dim", refId !== null && l.dataset.ref !== refId);
  }
  if (refId === null) return;
  memoryEl.querySelector(`[data-heap-id="${refId}"]`)?.classList.add("hl");
  for (const el of $$(`[data-ref-src="${refId}"]`, memoryEl)) el.classList.add("hl");
}
