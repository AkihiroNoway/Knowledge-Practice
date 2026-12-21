/*
 * 画面(DOM)。外部由来の文字列(AI応答・利用者入力)は必ず textContent で描画する。
 */
(function () {
  "use strict";
  var ISE = window.ISE, E = ISE.engine;
  var storage = safeStorage();
  var state = ISE.store.load(storage);
  var ds;
  var ui = { tab: "explore", source: "", selected: "", dictFilter: "", noteFilter: "" };

  var BASE = {
    domains: ISE.DOMAINS, primitives: ISE.PRIMITIVES, levels: ISE.LEVELS,
    concepts: ISE.CONCEPTS, relations: ISE.RELATIONS, distance: ISE.DEFAULT_DOMAIN_DISTANCE
  };
  var LEVEL = E.indexBy(ISE.LEVELS, "id");
  var STATUS = E.indexBy(ISE.STATUSES, "id");

  function safeStorage() {
    try {
      var k = "__ise_test__";
      window.localStorage.setItem(k, "1");
      window.localStorage.removeItem(k);
      return window.localStorage;
    } catch (e) {
      var mem = {};
      return {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
        setItem: function (k, v) { mem[k] = String(v); },
        removeItem: function (k) { delete mem[k]; },
        volatile: true
      };
    }
  }

  function rebuild() { ds = E.buildDataset(BASE, { concepts: state.concepts, relations: state.relations }); }
  function persist() { ISE.store.save(storage, state); }

  /* ---------- DOMヘルパー ---------- */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else if (k === "checked" || k === "selected" || k === "disabled" || k === "value") el[k] = v;
      else el.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function extLink(url, label) {
    if (!/^https:\/\//.test(url)) return h("span", { text: label });
    return h("a", { href: url, target: "_blank", rel: "noopener noreferrer", text: label });
  }
  function domainName(id) { return (ds.domainById[id] || { name: id }).name; }
  function domainShort(id) { return (ds.domainById[id] || { short: id }).short; }
  function primName(id) { return (ds.primitiveById[id] || { name: id }).name; }
  function conceptName(id) { return (ds.conceptById[id] || { name: id }).name; }
  function today() { return new Date().toISOString().slice(0, 10); }

  function levelTag(level) {
    var lv = LEVEL[level] || LEVEL.L0;
    return h("span", { class: "tag lv-" + lv.id, title: lv.desc, text: lv.label });
  }
  function originTag(origin) {
    var o = ISE.ORIGINS[origin || "curated"];
    return h("span", { class: "tag origin-" + (origin || "curated"), title: o.desc, text: o.name });
  }
  function statusTag(relId) {
    var ev = state.evaluations[relId];
    var st = STATUS[(ev && ev.status) || "unverified"];
    return h("span", { class: "tag st-" + st.id, title: st.desc, text: st.name });
  }

  function toast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 2600);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast("コピーしました"); }, function () { fallbackCopy(text); });
    } else fallbackCopy(text);
  }
  function fallbackCopy(text) {
    var ta = h("textarea", { class: "offscreen" });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast("コピーしました"); } catch (e) { toast("コピーできませんでした。手動で選択してください"); }
    document.body.removeChild(ta);
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type || "text/plain;charset=utf-8" });
    var a = h("a", { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 0);
  }

  /* ---------- 共通部品 ---------- */
  function conceptSelect(value, onchange, opts) {
    opts = opts || {};
    var sel = h("select", { onchange: function () { onchange(sel.value); }, "aria-label": opts.label || "概念" });
    if (opts.placeholder) sel.appendChild(h("option", { value: "", text: opts.placeholder }));
    var known = state.profile.known.filter(function (id) { return ds.conceptById[id]; });
    if (known.length && !opts.noKnown) {
      var g0 = h("optgroup", { label: "自分の既知概念" });
      known.forEach(function (id) { g0.appendChild(h("option", { value: id, text: conceptName(id) })); });
      sel.appendChild(g0);
    }
    ds.domains.forEach(function (d) {
      var g = h("optgroup", { label: d.name });
      ds.concepts.filter(function (c) { return c.domain === d.id; }).forEach(function (c) {
        g.appendChild(h("option", { value: c.id, text: c.name + (c.origin === "ai" ? "(AI)" : c.origin === "user" ? "(自作)" : "") }));
      });
      sel.appendChild(g);
    });
    sel.value = value || "";
    return sel;
  }

  function domainChecks(selected, onchange, exclude) {
    var wrap = h("div", { class: "checks" });
    ds.domains.forEach(function (d) {
      if (exclude && exclude === d.id) return;
      var cb = h("input", { type: "checkbox", checked: selected.indexOf(d.id) >= 0, onchange: function () {
        var cur = selected.slice();
        if (cb.checked) { if (cur.indexOf(d.id) < 0) cur.push(d.id); } else cur = cur.filter(function (x) { return x !== d.id; });
        onchange(cur);
      } });
      wrap.appendChild(h("label", { class: "check" }, cb, d.name));
    });
    return wrap;
  }

  function levelLegend() {
    return h("div", { class: "legend" },
      h("div", { class: "legend-title", text: "対応レベルの区別" }),
      ISE.LEVELS.map(function (lv) {
        return h("div", { class: "legend-row" }, levelTag(lv.id), h("span", { text: lv.desc }));
      }));
  }

  /* ---------- タブ ---------- */
  var TABS = [
    { id: "explore", name: "探索" },
    { id: "profile", name: "関心と既知概念" },
    { id: "notes", name: "評価ノート" },
    { id: "ai", name: "AI連携" },
    { id: "dict", name: "概念辞典" },
    { id: "help", name: "使い方" }
  ];

  function renderTabs() {
    var nav = clear(document.getElementById("tabs"));
    TABS.forEach(function (t) {
      nav.appendChild(h("button", {
        class: "tab" + (ui.tab === t.id ? " active" : ""), role: "tab", "aria-selected": ui.tab === t.id ? "true" : "false",
        text: t.name, onclick: function () { ui.tab = t.id; render(); }
      }));
    });
  }

  function render() {
    rebuild();
    renderTabs();
    var main = clear(document.getElementById("main"));
    var fn = { explore: renderExplore, profile: renderProfile, notes: renderNotes, ai: renderAI, dict: renderDict, help: renderHelp }[ui.tab];
    fn(main);
    if (storage.volatile) main.insertBefore(h("p", { class: "warn", text: "このブラウザでは保存領域が使えないため、ページを閉じると記録が消えます。評価ノートの書き出しで保存してください。" }), main.firstChild);
  }

  /* ---------- 探索 ---------- */
  function renderExplore(main) {
    var s = state.settings;
    if (!ui.source) ui.source = state.lastSource || state.profile.known[0] || "feedback_control";
    if (!ds.conceptById[ui.source]) ui.source = "feedback_control";
    var src = ds.conceptById[ui.source];

    var side = h("section", { class: "panel side" },
      h("h2", { text: "起点となる概念" }),
      conceptSelect(ui.source, function (v) { ui.source = v; ui.selected = ""; state.lastSource = v; persist(); render(); }, { label: "起点概念" }),
      h("p", { class: "concept-summary", text: src.summary || "" }),
      h("div", { class: "prims" }, (src.primitives || []).map(function (p) { return h("span", { class: "prim", title: (ds.primitiveById[p] || {}).desc, text: primName(p) }); })),
      src.formal ? h("p", { class: "formal", text: src.formal }) : null,
      h("h3", { text: "探索の設定" }),
      h("label", { class: "field" }, h("span", { text: "セレンディピティ(" + Math.round(s.serendipity * 100) + ")" }),
        h("input", { type: "range", min: "0", max: "100", step: "5", value: String(Math.round(s.serendipity * 100)), oninput: function (e) {
          s.serendipity = Number(e.target.value) / 100; persist(); render();
        } }),
        h("span", { class: "range-labels" }, h("span", { text: "構造が近い" }), h("span", { text: "分野が遠い" }))),
      h("div", { class: "field" }, h("span", { text: "対象分野(未選択=すべて)" }),
        domainChecks(s.targetDomains, function (v) { s.targetDomains = v; persist(); render(); }, s.excludeSameDomain ? src.domain : null)),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: s.excludeSameDomain, onchange: function (e) { s.excludeSameDomain = e.target.checked; persist(); render(); } }), "同じ分野を除く"),
      h("label", { class: "field" }, h("span", { text: "最低の対応レベル" }),
        (function () {
          var sel = h("select", { onchange: function () { s.minLevel = sel.value; persist(); render(); } },
            ISE.LEVELS.map(function (lv) { return h("option", { value: lv.id, text: lv.id === "L0" ? "すべて(未判定を含む)" : lv.label + " 以上" }); }));
          sel.value = s.minLevel; return sel;
        })()),
      h("label", { class: "field" }, h("span", { text: "出所" }),
        (function () {
          var sel = h("select", { onchange: function () { s.origin = sel.value; persist(); render(); } },
            h("option", { value: "", text: "すべて" }),
            Object.keys(ISE.ORIGINS).map(function (k) { return h("option", { value: k, text: ISE.ORIGINS[k].name }); }));
          sel.value = s.origin || ""; return sel;
        })()),
      h("button", { class: "btn", text: "偶然の出会い(遠い分野から1件)", onclick: function () {
        var ids = state.profile.known.length ? state.profile.known : [ui.source];
        var r = E.randomEncounter(ds, ids);
        if (!r) { toast("候補が見つかりませんでした"); return; }
        ui.source = r.source.id; state.lastSource = r.source.id; ui.selected = r.cand.relation.id; persist(); render();
        toast(r.source.name + " → " + r.cand.target.name);
      } }),
      levelLegend()
    );

    var cands = E.findCandidates(ds, ui.source, {
      serendipity: s.serendipity, excludeSameDomain: s.excludeSameDomain, targetDomains: s.targetDomains, minLevel: s.minLevel
    }).filter(function (c) { return !s.origin || (c.relation.origin || "curated") === s.origin; });

    if (!ui.selected || !cands.some(function (c) { return c.relation.id === ui.selected; })) {
      if (!(ui.selected && findRelation(ui.selected))) ui.selected = cands.length ? cands[0].relation.id : "";
    }

    var list = h("section", { class: "panel list" },
      h("h2", { text: "異分野の候補(" + cands.length + "件)" }),
      h("p", { class: "hint", text: "並び順:構造要素の重なり(珍しい要素ほど重い)と分野の遠さを、セレンディピティの値で配合した得点順。" }),
      cands.length ? h("ol", { class: "cands" }, cands.map(function (c) {
        var r = c.relation;
        return h("li", { class: "cand" + (r.id === ui.selected ? " selected" : "") },
          h("button", { class: "cand-btn", onclick: function () { ui.selected = r.id; render(); } },
            h("span", { class: "cand-name", text: c.target.name }),
            h("span", { class: "cand-domain", text: domainShort(c.target.domain) }),
            h("span", { class: "cand-tags" }, levelTag(r.level), originTag(r.origin), statusTag(r.id)),
            h("span", { class: "cand-meta", text: "共通要素:" + (c.shared.length ? c.shared.map(primName).join("・") : "なし") + " / 構造類似 " + c.similarity.toFixed(2) + " / 分野距離 " + c.distance.toFixed(1) })));
      })) : h("p", { text: "条件に合う候補がありません。対象分野や最低レベルを広げてください。" })
    );

    var detail = h("section", { class: "panel detail" });
    var rel = ui.selected ? findRelation(ui.selected) : null;
    if (rel) renderRelation(detail, rel); else detail.appendChild(h("p", { text: "候補を選ぶと詳細が表示されます。" }));

    main.appendChild(h("div", { class: "explore" }, side, list, detail));
  }

  function findRelation(id) {
    if (ds.relationById[id]) return ds.relationById[id];
    var m = /^auto_(.+)__(.+)$/.exec(id);
    if (m && ds.conceptById[m[1]] && ds.conceptById[m[2]]) return E.buildAutoRelation(ds, ds.conceptById[m[1]], ds.conceptById[m[2]]);
    return null;
  }

  function section(title, body) {
    if (body === null || body === undefined || (Array.isArray(body) && !body.length) || body === "") return null;
    return h("div", { class: "sec" }, h("h3", { text: title }), typeof body === "string" ? h("p", { text: body }) : body);
  }
  function ul(items) { return items && items.length ? h("ul", null, items.map(function (x) { return h("li", { text: x }); })) : null; }

  function renderRelation(box, rel) {
    var a = ds.conceptById[rel.a] || { name: rel.a, domain: "" }, b = ds.conceptById[rel.b] || { name: rel.b, domain: "" };
    var origin = rel.origin || "curated";
    var warnText = {
      curated: "編集者が整理した探索の出発点です。確定した知見ではありません。参考文献・根拠を確認し、下の評価欄に判断を記録してください。",
      auto: "構造要素のタグが一致しただけの機械生成候補です(未検証)。内容は調べるための足場であり、主張ではありません。",
      ai: "生成AIが提示した候補です(未検証)。対応レベルの判断・参考文献の実在・内容のいずれも確認されていません。",
      user: "あなたが記録した関連です。"
    }[origin];

    box.appendChild(h("div", { class: "rel-head" },
      h("h2", { text: rel.title || a.name + " × " + b.name }),
      h("p", { class: "rel-pair" }, a.name + "(" + domainName(a.domain) + ") × " + b.name + "(" + domainName(b.domain) + ")"),
      h("div", { class: "cand-tags" }, levelTag(rel.level), originTag(origin), statusTag(rel.id))));
    box.appendChild(h("p", { class: origin === "curated" || origin === "user" ? "note" : "warn", text: warnText }));

    box.appendChild(section("対応レベルの判断理由", rel.levelReason));
    var lv = LEVEL[rel.level];
    if (lv) box.appendChild(h("p", { class: "hint", text: "次の段階へ:" + lv.next }));
    box.appendChild(section("共通構造", rel.common));
    if (rel.formalModel) box.appendChild(section("共通の形式モデル", h("p", { class: "formal", text: rel.formalModel })));
    if (rel.mapping && rel.mapping.length) {
      box.appendChild(section("対応表(写像)", h("table", { class: "grid" },
        h("thead", null, h("tr", null, h("th", { text: a.name }), h("th", { text: b.name }), h("th", { text: "注記" }))),
        h("tbody", null, rel.mapping.map(function (m) { return h("tr", null, h("td", { text: m[0] }), h("td", { text: m[1] }), h("td", { text: m[2] || "" })); })))));
    }
    if (rel.id === "r_euclid_rhythm") box.appendChild(euclidTool());
    box.appendChild(section("相違点", ul(rel.differences)));
    box.appendChild(section("成立条件", ul(rel.conditions)));
    box.appendChild(section("成り立たない条件・反例", ul(rel.breaks)));
    box.appendChild(section("新しい問い", ul(rel.questions)));
    box.appendChild(section("調査テーマ", ul(rel.themes)));
    if (rel.refs && rel.refs.length) {
      box.appendChild(section("参考文献候補(書誌・内容は要確認)", h("ul", { class: "refs" }, rel.refs.map(function (r) {
        var q = E.refQuery(r.cite);
        return h("li", null,
          h("span", { text: r.cite }),
          r.unconfirmed ? h("span", { class: "tag warn-tag", text: "AI提示・実在未確認" }) : null,
          r.why ? h("span", { class: "why", text: " ― " + r.why }) : null,
          h("span", { class: "links" }, E.searchLinks(q).slice(0, 3).map(function (l) { return extLink(l.url, l.name); })));
      }))));
    }
    var queries = rel.searchQueries || [(a.en || a.name) + " " + (b.en || b.name)];
    box.appendChild(section("既存研究を探す", h("div", { class: "search" }, queries.map(function (q) {
      return h("div", { class: "search-row" }, h("code", { text: q }), h("span", { class: "links" }, E.searchLinks(q).map(function (l) { return extLink(l.url, l.name); })));
    }))));
    box.appendChild(section("小規模実験", rel.experiment));
    box.appendChild(section("制作物のアイデア", ul(rel.artifacts)));
    box.appendChild(section("根拠の確かめ方", ul(rel.checks)));
    box.appendChild(evaluationPanel(rel));
  }

  /* 互除法×リズムの検算ツール */
  function euclidTool() {
    var out = h("div", { class: "euclid-out" });
    var kIn = h("input", { type: "number", min: "0", max: "32", value: "3", "aria-label": "打点数 k" });
    var nIn = h("input", { type: "number", min: "1", max: "32", value: "8", "aria-label": "拍数 n" });
    var audio = null, timer = null;
    function run() {
      clear(out);
      try {
        var k = Number(kIn.value), n = Number(nIn.value);
        var p = E.euclideanRhythm(k, n);
        var g = E.gcdSteps(n, k || n);
        out.appendChild(h("div", { class: "rhythm" }, p.map(function (x) { return h("span", { class: "beat" + (x ? " on" : ""), text: x ? "x" : "." }); })));
        out.appendChild(h("p", { class: "hint", text: "互除法 gcd(" + n + ", " + k + "):" + g.steps.map(function (s) { return s.a + " = " + s.q + "×" + s.b + " + " + s.r; }).join(" → ") + "(最大公約数 " + g.gcd + ")" }));
      } catch (e) { out.appendChild(h("p", { class: "warn", text: e.message })); }
    }
    function play() {
      stop();
      var p;
      try { p = E.euclideanRhythm(Number(kIn.value), Number(nIn.value)); } catch (e) { return; }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { toast("このブラウザは音声再生に対応していません"); return; }
      audio = audio || new AC();
      var i = 0, step = 60 / 100 / 2;
      timer = setInterval(function () {
        var beats = out.querySelectorAll(".beat");
        beats.forEach(function (b, j) { b.classList.toggle("now", j === i % p.length); });
        var t = audio.currentTime, o = audio.createOscillator(), gN = audio.createGain();
        o.frequency.value = p[i % p.length] ? (i % p.length === 0 ? 1200 : 900) : 300;
        gN.gain.setValueAtTime(p[i % p.length] ? 0.3 : 0.04, t);
        gN.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        o.connect(gN); gN.connect(audio.destination); o.start(t); o.stop(t + 0.09);
        i++;
        if (i >= p.length * 4) stop();
      }, step * 1000);
    }
    function stop() { if (timer) { clearInterval(timer); timer = null; } }
    kIn.addEventListener("input", run);
    nIn.addEventListener("input", run);
    run();
    return h("div", { class: "sec tool" },
      h("h3", { text: "検算:ユークリッド・リズム E(k, n)" }),
      h("div", { class: "row" }, h("label", null, "k ", kIn), h("label", null, "n ", nIn),
        h("button", { class: "btn small", text: "再生(4周)", onclick: play }), h("button", { class: "btn small ghost", text: "停止", onclick: stop })),
      out);
  }

  function evaluationPanel(rel) {
    var ev = state.evaluations[rel.id] || { status: "unverified", userLevel: "", interest: 0, notes: [] };
    function saveEv(patch) {
      var cur = state.evaluations[rel.id] || { status: "unverified", userLevel: "", interest: 0, notes: [] };
      state.evaluations[rel.id] = Object.assign(cur, patch, { updated: new Date().toISOString(), title: rel.title || (conceptName(rel.a) + " × " + conceptName(rel.b)) });
      persist(); render();
    }
    var stSel = h("select", { onchange: function () { saveEv({ status: stSel.value }); } }, ISE.STATUSES.map(function (s) { return h("option", { value: s.id, text: s.name + " ― " + s.desc }); }));
    stSel.value = ev.status || "unverified";
    var lvSel = h("select", { onchange: function () { saveEv({ userLevel: lvSel.value }); } },
      h("option", { value: "", text: "(まだ判定しない)" }),
      ISE.LEVELS.filter(function (l) { return l.id !== "L0"; }).map(function (l) { return h("option", { value: l.id, text: l.label }); }));
    lvSel.value = ev.userLevel || "";
    var interest = h("select", { onchange: function () { saveEv({ interest: Number(interest.value) }); } },
      [0, 1, 2, 3, 4, 5].map(function (n) { return h("option", { value: String(n), text: n ? "★".repeat(n) + "☆".repeat(5 - n) : "未設定" }); }));
    interest.value = String(ev.interest || 0);
    var noteIn = h("textarea", { rows: "3", placeholder: "確認した根拠・反例・考えたこと" });
    var srcIn = h("input", { type: "text", placeholder: "出典(URL、書誌、ページ番号など)" });
    var notes = (ev.notes || []).map(function (n, i) {
      return h("li", null, h("span", { class: "date", text: n.date }), " ", h("span", { text: n.text }),
        n.source ? h("span", { class: "src" }, " 出典:", /^https:\/\//.test(n.source) ? extLink(n.source, n.source) : n.source) : null,
        h("button", { class: "btn tiny ghost", text: "削除", onclick: function () {
          var arr = (state.evaluations[rel.id].notes || []).slice(); arr.splice(i, 1); saveEv({ notes: arr });
        } }));
    });
    return h("div", { class: "sec eval" },
      h("h3", { text: "あなたの評価(根拠を調べて判断する)" }),
      h("div", { class: "eval-grid" },
        h("label", { class: "field" }, h("span", { text: "検証ステータス" }), stSel),
        h("label", { class: "field" }, h("span", { text: "自分の判定レベル" }), lvSel),
        h("label", { class: "field" }, h("span", { text: "関心度" }), interest)),
      notes.length ? h("ul", { class: "notes" }, notes) : h("p", { class: "hint", text: "検証メモはまだありません。" }),
      h("div", { class: "field" }, noteIn, srcIn,
        h("button", { class: "btn", text: "検証メモを追加", onclick: function () {
          var t = noteIn.value.trim(); if (!t) { toast("メモを入力してください"); return; }
          var cur = state.evaluations[rel.id] || {};
          var arr = (cur.notes || []).concat([{ date: today(), text: t, source: srcIn.value.trim() }]);
          var patch = { notes: arr };
          if (!cur.status || cur.status === "unverified") patch.status = "investigating";
          saveEv(patch);
        } })),
      h("div", { class: "row" },
        h("button", { class: "btn ghost", text: "研究ノート(Markdown)をコピー", onclick: function () { copyText(E.relationToMarkdown(ds, rel, state.evaluations[rel.id])); } }),
        h("button", { class: "btn ghost", text: "Markdownを保存", onclick: function () { download((rel.title || rel.id).replace(/[\\/:*?"<>|\s]+/g, "_") + ".md", E.relationToMarkdown(ds, rel, state.evaluations[rel.id]), "text/markdown;charset=utf-8"); } }),
        rel.origin === "ai" || rel.origin === "user" ? h("button", { class: "btn ghost danger", text: "この関連を削除", onclick: function () {
          if (!window.confirm("この関連を削除します。評価メモも削除されます。よろしいですか。")) return;
          state.relations = state.relations.filter(function (r) { return r.id !== rel.id; });
          delete state.evaluations[rel.id];
          ui.selected = ""; persist(); render();
        } }) : null));
  }

  /* ---------- 関心と既知概念 ---------- */
  function renderProfile(main) {
    var p = state.profile;
    var kw = h("textarea", { rows: "3", value: p.keywords, placeholder: "例:研修設計、評価、ビートメイク、制御工学" });
    kw.addEventListener("change", function () { p.keywords = kw.value; persist(); toast("保存しました"); });

    var known = h("div", { class: "known" }, ds.domains.map(function (d) {
      return h("fieldset", null, h("legend", { text: d.name }),
        ds.concepts.filter(function (c) { return c.domain === d.id; }).map(function (c) {
          return h("label", { class: "check", title: c.summary }, h("input", { type: "checkbox", checked: p.known.indexOf(c.id) >= 0, onchange: function (e) {
            if (e.target.checked) p.known.push(c.id); else p.known = p.known.filter(function (x) { return x !== c.id; });
            persist();
          } }), c.name);
        }));
    }));

    main.appendChild(h("div", { class: "cols" },
      h("section", { class: "panel" },
        h("h2", { text: "関心のある分野" }),
        h("p", { class: "hint", text: "AI連携の対象分野の初期値と、偶然の出会いの起点に使います。" }),
        domainChecks(p.interests, function (v) { p.interests = v; persist(); render(); }),
        h("h3", { text: "関心キーワード(自由記述)" }), kw,
        h("h2", { text: "既知の概念" }),
        h("p", { class: "hint", text: "すでに知っている概念に印を付けると、探索の起点として優先表示され、偶然の出会いの起点になります。" }),
        known),
      h("section", { class: "panel" }, conceptForm(), h("hr"), relationForm(), userConceptList())));
  }

  function conceptForm() {
    var name = h("input", { type: "text", placeholder: "概念名(例:状態遷移図)" });
    var en = h("input", { type: "text", placeholder: "英語名(任意。文献検索に使う)" });
    var dom = h("select", null, ds.domains.map(function (d) { return h("option", { value: d.id, text: d.name }); }));
    var sum = h("textarea", { rows: "3", placeholder: "要約(自分の言葉で)" });
    var formal = h("input", { type: "text", placeholder: "形式的記述(数式・アルゴリズム。任意)" });
    var picked = [];
    var prims = h("div", { class: "checks prim-checks" }, ds.primitives.map(function (p) {
      return h("label", { class: "check", title: p.desc }, h("input", { type: "checkbox", onchange: function (e) {
        if (e.target.checked) picked.push(p.id); else picked = picked.filter(function (x) { return x !== p.id; });
      } }), p.name);
    }));
    return h("div", null,
      h("h2", { text: "自分の概念を登録する" }),
      h("p", { class: "hint", text: "構造要素は「何の話か」ではなく「どんな関係構造をもつか」で選びます。2つ以上選ぶと異分野の候補が出やすくなります。" }),
      h("label", { class: "field" }, h("span", { text: "名称" }), name),
      h("label", { class: "field" }, h("span", { text: "英語名" }), en),
      h("label", { class: "field" }, h("span", { text: "分野" }), dom),
      h("label", { class: "field" }, h("span", { text: "要約" }), sum),
      h("label", { class: "field" }, h("span", { text: "形式的記述" }), formal),
      h("div", { class: "field" }, h("span", { text: "構造要素" }), prims),
      h("button", { class: "btn", text: "登録して探索する", onclick: function () {
        if (!name.value.trim()) { toast("名称を入力してください"); return; }
        if (picked.length < 1) { toast("構造要素を1つ以上選んでください"); return; }
        var id = "user_" + Date.now().toString(36);
        state.concepts.push({ id: id, domain: dom.value, name: name.value.trim(), en: en.value.trim(), summary: sum.value.trim(), formal: formal.value.trim(), primitives: picked.slice(), origin: "user" });
        state.profile.known.push(id);
        state.lastSource = id; ui.source = id; ui.selected = ""; ui.tab = "explore";
        persist(); render();
      } }));
  }

  function relationForm() {
    var a = "", b = "";
    var aSel = conceptSelect("", function (v) { a = v; }, { placeholder: "概念A", noKnown: true, label: "概念A" });
    var bSel = conceptSelect("", function (v) { b = v; }, { placeholder: "概念B", noKnown: true, label: "概念B" });
    var lv = h("select", null, ISE.LEVELS.map(function (l) { return h("option", { value: l.id, text: l.label }); }));
    var reason = h("textarea", { rows: "2", placeholder: "そのレベルと判断した理由" });
    var common = h("textarea", { rows: "2", placeholder: "共通構造" });
    var mapping = h("textarea", { rows: "3", placeholder: "対応表:1行に「A側 | B側 | 注記」" });
    var diff = h("textarea", { rows: "2", placeholder: "相違点(1行に1つ)" });
    var cond = h("textarea", { rows: "2", placeholder: "成立条件(1行に1つ)" });
    var qs = h("textarea", { rows: "2", placeholder: "新しい問い(1行に1つ)" });
    var lines = function (t) { return t.value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean); };
    return h("div", null,
      h("h2", { text: "関連を自分で記録する" }),
      h("div", { class: "row" }, aSel, h("span", { text: "×" }), bSel),
      h("label", { class: "field" }, h("span", { text: "対応レベル" }), lv), reason, common, mapping, diff, cond, qs,
      h("button", { class: "btn", text: "記録する", onclick: function () {
        if (!a || !b || a === b) { toast("異なる2つの概念を選んでください"); return; }
        var id = "user_rel_" + Date.now().toString(36);
        state.relations.push({
          id: id, a: a, b: b, origin: "user", level: lv.value, title: conceptName(a) + " × " + conceptName(b),
          levelReason: reason.value.trim(), common: common.value.trim(),
          mapping: lines(mapping).map(function (l) { var p = l.split("|").map(function (s) { return s.trim(); }); return [p[0] || "", p[1] || "", p[2] || ""]; }),
          differences: lines(diff), conditions: lines(cond), breaks: [], questions: lines(qs), themes: [], refs: [], artifacts: [], checks: []
        });
        ui.source = a; state.lastSource = a; ui.selected = id; ui.tab = "explore";
        persist(); render();
      } }));
  }

  function userConceptList() {
    var mine = state.concepts;
    if (!mine.length) return null;
    return h("div", null, h("h2", { text: "登録済みの概念(自作・AI)" }), h("table", { class: "grid" },
      h("thead", null, h("tr", null, h("th", { text: "名称" }), h("th", { text: "分野" }), h("th", { text: "出所" }), h("th", { text: "" }))),
      h("tbody", null, mine.map(function (c) {
        return h("tr", null, h("td", { text: c.name }), h("td", { text: domainShort(c.domain) }), h("td", null, originTag(c.origin || "user")),
          h("td", null, h("button", { class: "btn tiny ghost danger", text: "削除", onclick: function () {
            var used = state.relations.filter(function (r) { return r.a === c.id || r.b === c.id; });
            if (!window.confirm("「" + c.name + "」を削除します。" + (used.length ? "この概念を使う関連 " + used.length + " 件も削除されます。" : "") + "よろしいですか。")) return;
            state.concepts = state.concepts.filter(function (x) { return x.id !== c.id; });
            state.relations = state.relations.filter(function (r) { return r.a !== c.id && r.b !== c.id; });
            state.profile.known = state.profile.known.filter(function (x) { return x !== c.id; });
            persist(); render();
          } })));
      }))));
  }

  /* ---------- 評価ノート ---------- */
  function renderNotes(main) {
    var ids = Object.keys(state.evaluations);
    var rows = ids.map(function (id) { return { id: id, ev: state.evaluations[id], rel: findRelation(id) }; })
      .filter(function (x) { return x.rel && (!ui.noteFilter || (x.ev.status || "unverified") === ui.noteFilter); })
      .sort(function (x, y) { return String(y.ev.updated || "").localeCompare(String(x.ev.updated || "")); });
    var filter = h("select", { onchange: function () { ui.noteFilter = filter.value; render(); } },
      h("option", { value: "", text: "すべてのステータス" }), ISE.STATUSES.map(function (s) { return h("option", { value: s.id, text: s.name }); }));
    filter.value = ui.noteFilter;
    var fileIn = h("input", { type: "file", accept: "application/json,.json", class: "offscreen", onchange: function () {
      var f = fileIn.files[0]; if (!f) return;
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var d = ISE.store.normalize(JSON.parse(rd.result));
          if (!window.confirm("読み込んだデータで現在の記録を置き換えます。よろしいですか。")) return;
          state = d; persist(); render(); toast("読み込みました");
        } catch (e) { toast("読み込めませんでした:" + e.message); }
      };
      rd.readAsText(f);
    } });
    var counts = {};
    ids.forEach(function (id) { var s = state.evaluations[id].status || "unverified"; counts[s] = (counts[s] || 0) + 1; });

    main.appendChild(h("section", { class: "panel" },
      h("h2", { text: "評価ノート" }),
      h("p", { class: "hint", text: "評価・検証メモを付けた関連の一覧です。行を選ぶと探索画面で開きます。" }),
      h("p", null, ISE.STATUSES.map(function (s) { return h("span", { class: "count" }, h("span", { class: "tag st-" + s.id, text: s.name }), " " + (counts[s.id] || 0) + "件 "); })),
      h("div", { class: "row" }, filter,
        h("button", { class: "btn ghost", text: "全データをJSONで書き出し", onclick: function () { download("serendipity-engine-" + today() + ".json", JSON.stringify(state, null, 2), "application/json"); } }),
        h("button", { class: "btn ghost", text: "JSONを読み込む", onclick: function () { fileIn.click(); } }), fileIn,
        h("button", { class: "btn ghost", text: "表示中の研究ノートをMarkdownで保存", onclick: function () {
          if (!rows.length) { toast("対象がありません"); return; }
          download("research-notes-" + today() + ".md", rows.map(function (x) { return E.relationToMarkdown(ds, x.rel, x.ev); }).join("\n---\n\n"), "text/markdown;charset=utf-8");
        } })),
      rows.length ? h("table", { class: "grid clickable" },
        h("thead", null, h("tr", null, ["関連", "提示レベル", "自分の判定", "ステータス", "関心度", "メモ", "更新日"].map(function (t) { return h("th", { text: t }); }))),
        h("tbody", null, rows.map(function (x) {
          return h("tr", { tabindex: "0", onclick: function () { ui.tab = "explore"; ui.source = x.rel.a; ui.selected = x.id; render(); },
            onkeydown: function (e) { if (e.key === "Enter") { ui.tab = "explore"; ui.source = x.rel.a; ui.selected = x.id; render(); } } },
            h("td", { text: x.rel.title || x.ev.title || x.id }),
            h("td", null, levelTag(x.rel.level)),
            h("td", null, x.ev.userLevel ? levelTag(x.ev.userLevel) : "―"),
            h("td", null, statusTag(x.id)),
            h("td", { text: x.ev.interest ? "★".repeat(x.ev.interest) : "―" }),
            h("td", { class: "num", text: String((x.ev.notes || []).length) }),
            h("td", { text: String(x.ev.updated || "").slice(0, 10) }));
        }))) : h("p", { text: "まだ評価した関連はありません。探索画面で候補を開き、ステータスやメモを記録してください。" })));
  }

  /* ---------- AI連携 ---------- */
  function renderAI(main) {
    var srcId = ui.aiSource || ui.source || state.lastSource || "feedback_control";
    if (!ds.conceptById[srcId]) srcId = "feedback_control";
    var targets = ui.aiTargets || state.profile.interests.slice();
    var count = h("select", null, [3, 5, 8].map(function (n) { return h("option", { value: String(n), text: n + "件" }); }));
    var note = h("input", { type: "text", value: state.profile.keywords || "", placeholder: "関心・目的(任意。プロンプトに含めます)" });
    var promptBox = h("textarea", { rows: "14", readonly: true, class: "mono" });
    function gen() {
      promptBox.value = E.buildAIPrompt(ds, srcId, { targetDomains: targets, count: Number(count.value), note: note.value.trim() });
    }
    count.addEventListener("change", gen);
    note.addEventListener("input", gen);
    var resp = h("textarea", { rows: "10", class: "mono", placeholder: "生成AIの応答(JSON)をここに貼り付けます" });
    var result = h("div");
    gen();

    var aiRels = state.relations.filter(function (r) { return r.origin === "ai"; });

    main.appendChild(h("div", { class: "cols" },
      h("section", { class: "panel" },
        h("h2", { text: "1. 生成AIへの依頼文を作る" }),
        h("p", { class: "hint", text: "このアプリはAPIキーを保存せず、外部へ通信しません。依頼文をコピーして、普段使っている生成AI(Claudeなど)に貼り付けてください。依頼文には対応レベルの区別、相違点・成立条件の明記、架空文献の禁止を含めています。" }),
        h("label", { class: "field" }, h("span", { text: "起点概念" }), conceptSelect(srcId, function (v) { ui.aiSource = v; render(); }, { label: "起点概念" })),
        h("div", { class: "field" }, h("span", { text: "対象分野(未選択=起点以外すべて)" }), domainChecks(targets, function (v) { ui.aiTargets = v; render(); }, ds.conceptById[srcId].domain)),
        h("label", { class: "field" }, h("span", { text: "件数" }), count),
        h("label", { class: "field" }, h("span", { text: "関心・目的" }), note),
        promptBox,
        h("button", { class: "btn", text: "依頼文をコピー", onclick: function () { copyText(promptBox.value); } })),
      h("section", { class: "panel" },
        h("h2", { text: "2. 応答を取り込む(未検証として登録)" }),
        h("p", { class: "hint", text: "取り込んだ候補は出所「AI生成」、ステータス「未検証」で登録されます。AIが示した参考文献には「実在未確認」の印が付きます。" }),
        resp,
        h("button", { class: "btn", text: "取り込む", onclick: function () {
          clear(result);
          try {
            var r = E.parseAIResponse(ds, resp.value, { sourceId: srcId });
            state.concepts = state.concepts.concat(r.concepts);
            state.relations = state.relations.concat(r.relations);
            r.relations.forEach(function (rel) {
              state.evaluations[rel.id] = { status: "unverified", userLevel: "", interest: 0, notes: [], updated: new Date().toISOString(), title: rel.title };
            });
            persist();
            result.appendChild(h("p", { class: "note", text: r.relations.length + "件の関連、" + r.concepts.length + "件の新しい概念を取り込みました。" }));
            if (r.errors.length) result.appendChild(h("div", { class: "warn" }, h("p", { text: "取り込めなかった候補:" }), ul(r.errors)));
            if (r.relations.length) { resp.value = ""; setTimeout(render, 1200); }
          } catch (e) {
            result.appendChild(h("p", { class: "warn", text: "読み取れませんでした:" + e.message }));
          }
        } }),
        result,
        h("h2", { text: "取り込み済みのAI候補(" + aiRels.length + "件)" }),
        aiRels.length ? h("table", { class: "grid clickable" },
          h("thead", null, h("tr", null, ["関連", "提示レベル", "ステータス", "取り込み日"].map(function (t) { return h("th", { text: t }); }))),
          h("tbody", null, aiRels.map(function (r) {
            return h("tr", { tabindex: "0", onclick: function () { ui.tab = "explore"; ui.source = r.a; ui.selected = r.id; render(); } },
              h("td", { text: r.title }), h("td", null, levelTag(r.level)), h("td", null, statusTag(r.id)), h("td", { text: String(r.importedAt || "").slice(0, 10) }));
          }))) : h("p", { class: "hint", text: "まだありません。" }))));
  }

  /* ---------- 概念辞典 ---------- */
  function renderDict(main) {
    var q = h("input", { type: "search", value: ui.dictFilter, placeholder: "概念名・英語名・要約・構造要素で絞り込み" });
    var body = h("tbody");
    function fill() {
      clear(body);
      var f = q.value.trim().toLowerCase();
      ds.concepts.filter(function (c) {
        if (!f) return true;
        var hay = [c.name, c.en, c.summary, (c.primitives || []).map(primName).join(" "), domainName(c.domain)].join(" ").toLowerCase();
        return hay.indexOf(f) >= 0;
      }).forEach(function (c) {
        var nRel = ds.relations.filter(function (r) { return r.a === c.id || r.b === c.id; }).length;
        body.appendChild(h("tr", { tabindex: "0", onclick: function () { ui.tab = "explore"; ui.source = c.id; ui.selected = ""; state.lastSource = c.id; persist(); render(); } },
          h("td", null, h("strong", { text: c.name }), c.en ? h("div", { class: "en", text: c.en }) : null),
          h("td", { text: domainShort(c.domain) }),
          h("td", null, h("div", { text: c.summary || "" }), c.formal ? h("div", { class: "formal", text: c.formal }) : null),
          h("td", { text: (c.primitives || []).map(primName).join("、") }),
          h("td", { class: "num", text: String(nRel) })));
      });
    }
    q.addEventListener("input", function () { ui.dictFilter = q.value; fill(); });
    fill();
    var m = E.domainMatrix(ds);
    main.appendChild(h("section", { class: "panel" },
      h("h2", { text: "概念辞典(" + ds.concepts.length + "件)" }),
      h("p", { class: "hint", text: "行を選ぶと、その概念を起点に探索します。要約は入口としての説明で、厳密な定義は文献で確認してください。" }),
      q,
      h("table", { class: "grid clickable" },
        h("thead", null, h("tr", null, ["概念", "分野", "要約・形式的記述", "構造要素", "関連数"].map(function (t) { return h("th", { text: t }); }))),
        body)));
    main.appendChild(h("div", { class: "cols" },
      h("section", { class: "panel" }, h("h2", { text: "構造要素(" + ds.primitives.length + "種)" }),
        h("table", { class: "grid" }, h("tbody", null, ds.primitives.map(function (p) { return h("tr", null, h("th", { text: p.name }), h("td", { text: p.desc })); })))),
      h("section", { class: "panel" }, h("h2", { text: "分野間の関連数" }),
        h("p", { class: "hint", text: "収録・自作・AIの関連の数。0の組合せは未開拓の領域です。" }),
        h("table", { class: "grid matrix" },
          h("thead", null, h("tr", null, h("th"), ds.domains.map(function (d) { return h("th", { text: d.short }); }))),
          h("tbody", null, ds.domains.map(function (d1) {
            return h("tr", null, h("th", { text: d1.short }), ds.domains.map(function (d2) {
              var v = m[d1.id][d2.id];
              return h("td", { class: "num" + (d1.id === d2.id ? " diag" : v ? "" : " zero"), text: d1.id === d2.id ? "―" : String(v) });
            }));
          }))),
        levelLegend())));
  }

  /* ---------- 使い方 ---------- */
  function renderHelp(main) {
    var steps = [
      ["関心と既知概念", "関心のある分野と、すでに知っている概念に印を付けます。辞典にない概念は、構造要素を選んで登録します。"],
      ["探索", "起点の概念を選ぶと、構造要素が重なる別分野の概念が並びます。セレンディピティを上げると遠い分野が上位に来ます。「偶然の出会い」は既知概念から遠い分野の候補を1件選びます。"],
      ["読む", "候補を開くと、共通構造、対応表、相違点、成立条件、反例、新しい問い、調査テーマ、参考文献候補、小規模実験、制作物のアイデアが表示されます。"],
      ["確かめる", "参考文献と検索リンクで根拠を確認し、検証メモ(出典付き)を残します。ステータスと「自分の判定レベル」を更新します。"],
      ["広げる", "AI連携で依頼文を作り、生成AIの応答を取り込みます。取り込んだ候補は未検証として扱われます。"],
      ["残す", "評価ノートから研究ノート(Markdown)や全データ(JSON)を書き出します。"]
    ];
    main.appendChild(h("section", { class: "panel help" },
      h("h2", { text: "使い方" }),
      h("ol", { class: "steps" }, steps.map(function (s) { return h("li", null, h("strong", { text: s[0] }), h("span", { text: ":" + s[1] })); })),
      h("h2", { text: "類似と対応の区別" }),
      levelLegend(),
      h("p", { text: "判定の手がかり:語や印象が似ているだけならL1。要素の対応表を作り、要素どうしの関係(因果・順序・入れ子・循環)まで保たれるならL2。両者を同じ数式・アルゴリズムの具体例として書け、その写像で演算や関係が保存されるならL3。迷ったら低い方に判定し、上位に上げる根拠を探します。" }),
      h("h2", { text: "候補の扱い" }),
      ul([
        "機械生成候補(L0)は、構造要素のタグが一致したという理由だけで挙がります。主張ではなく、調べるための足場です。",
        "収録関連は編集者が整理した出発点です。確定した知見として扱わず、自分で根拠を確認してください。",
        "AI生成候補は、レベル判断・参考文献の実在・内容のいずれも未確認です。",
        "参考文献候補の書誌情報は、原典・出版社・データベースで確認してください。"
      ]),
      h("h2", { text: "データの保存" }),
      p("記録はこのブラウザの中(localStorage)だけに保存され、外部へは送信されません。別の端末で使う場合や、ブラウザのデータを消す前には、評価ノートからJSONを書き出してください。")));
    function p(t) { return h("p", { text: t }); }
  }

  /* ---------- 起動 ---------- */
  document.addEventListener("DOMContentLoaded", function () {
    rebuild();
    if (!state.profile.known.length && !state.lastSource) ui.tab = "explore";
    render();
  });

  ISE.app = { getState: function () { return state; }, render: render };
})();
