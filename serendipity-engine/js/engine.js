/*
 * 探索エンジン(DOMに依存しない純粋関数群)。
 * ブラウザでは window.ISE.engine、Node.js ではテストから globalThis.ISE.engine として使う。
 */
(function (root) {
  "use strict";
  var ISE = (root.ISE = root.ISE || {});

  /* ---------- 基本ユーティリティ ---------- */

  function indexBy(list, key) {
    var m = {};
    (list || []).forEach(function (x) { m[x[key]] = x; });
    return m;
  }

  function pairKey(a, b) {
    return a < b ? a + "__" + b : b + "__" + a;
  }

  function uniq(arr) {
    var seen = {}, out = [];
    arr.forEach(function (x) { if (!seen[x]) { seen[x] = true; out.push(x); } });
    return out;
  }

  /* 再現性のある乱数(偶然の出会いをシードで再現できるようにする) */
  function mulberry32(seed) {
    var t = seed >>> 0;
    return function () {
      t += 0x6d2b79f5;
      var r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  /*
   * 探索に使うデータ一式を組み立てる。
   * 収録データ + 利用者が登録した概念・関連(AI取り込み分を含む)を統合する。
   */
  function buildDataset(base, user) {
    user = user || {};
    var concepts = (base.concepts || []).concat(user.concepts || []);
    var relations = (base.relations || []).map(function (r) {
      return Object.assign({ origin: "curated" }, r);
    }).concat(user.relations || []);
    var ds = {
      domains: base.domains,
      primitives: base.primitives,
      levels: base.levels,
      concepts: concepts,
      relations: relations,
      distance: Object.assign({}, base.distance || {}, user.distance || {})
    };
    ds.conceptById = indexBy(concepts, "id");
    ds.primitiveById = indexBy(base.primitives, "id");
    ds.domainById = indexBy(base.domains, "id");
    ds.relationByPair = {};
    ds.relationById = {};
    relations.forEach(function (r) {
      ds.relationById[r.id] = r;
      var k = pairKey(r.a, r.b);
      (ds.relationByPair[k] = ds.relationByPair[k] || []).push(r);
    });
    ds.idf = computeIdf(concepts, base.primitives);
    return ds;
  }

  /* 構造要素の希少度(IDF)。ありふれた要素の一致より、珍しい要素の一致を重く見る。 */
  function computeIdf(concepts, primitives) {
    var n = concepts.length || 1, df = {}, idf = {};
    concepts.forEach(function (c) {
      uniq(c.primitives || []).forEach(function (p) { df[p] = (df[p] || 0) + 1; });
    });
    primitives.forEach(function (p) {
      idf[p.id] = Math.log((n + 1) / ((df[p.id] || 0) + 1)) + 1;
    });
    return idf;
  }

  function domainDistance(ds, d1, d2) {
    if (d1 === d2) return 0;
    var k = d1 < d2 ? d1 + "|" + d2 : d2 + "|" + d1;
    var v = ds.distance[k];
    return typeof v === "number" ? v : 0.5;
  }

  function sharedPrimitives(c1, c2) {
    var set = {};
    (c2.primitives || []).forEach(function (p) { set[p] = true; });
    return uniq((c1.primitives || []).filter(function (p) { return set[p]; }));
  }

  /* IDF加重ジャカード係数(0〜1) */
  function structuralSimilarity(ds, c1, c2) {
    var a = uniq(c1.primitives || []), b = uniq(c2.primitives || []);
    var union = uniq(a.concat(b));
    if (!union.length) return 0;
    var shared = sharedPrimitives(c1, c2);
    var w = function (p) { return ds.idf[p] || 1; };
    var num = shared.reduce(function (s, p) { return s + w(p); }, 0);
    var den = union.reduce(function (s, p) { return s + w(p); }, 0);
    return num / den;
  }

  var LEVEL_RANK = { L0: 0, L1: 1, L2: 2, L3: 3 };

  /*
   * 候補の得点。
   *   serendipity = 0:構造が似ている概念を優先(分野の遠さは無視)
   *   serendipity = 1:構造の重なりを保ちつつ、遠い分野を強く優先
   * 収録・登録済みの関連がある組には小さな加点(調べる材料が多いため)。
   */
  function scorePair(ds, src, tgt, opts) {
    var s = clamp(opts && typeof opts.serendipity === "number" ? opts.serendipity : 0.5, 0, 1);
    var sim = structuralSimilarity(ds, src, tgt);
    var dist = domainDistance(ds, src.domain, tgt.domain);
    var score = sim * (1 - s) + s * dist * Math.sqrt(sim);
    var rels = ds.relationByPair[pairKey(src.id, tgt.id)] || [];
    if (rels.length) score += 0.08;
    return { score: score, similarity: sim, distance: dist };
  }

  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }

  /*
   * ある概念を起点に、異分野の候補を列挙する。
   * 既存の関連(収録・利用者・AI)があればそれを、なければ機械生成候補を返す。
   */
  function findCandidates(ds, srcId, opts) {
    opts = opts || {};
    var src = ds.conceptById[srcId];
    if (!src) return [];
    var excludeSame = opts.excludeSameDomain !== false;
    var domains = opts.targetDomains && opts.targetDomains.length ? opts.targetDomains : null;
    var minLevel = LEVEL_RANK[opts.minLevel || "L0"] || 0;
    var out = [];
    ds.concepts.forEach(function (tgt) {
      if (tgt.id === src.id) return;
      if (excludeSame && tgt.domain === src.domain) return;
      if (domains && domains.indexOf(tgt.domain) < 0) return;
      var rels = ds.relationByPair[pairKey(src.id, tgt.id)] || [];
      var shared = sharedPrimitives(src, tgt);
      if (!rels.length && !shared.length) return;
      var sc = scorePair(ds, src, tgt, opts);
      var relation = rels.length ? bestRelation(rels) : buildAutoRelation(ds, src, tgt);
      if ((LEVEL_RANK[relation.level] || 0) < minLevel) return;
      out.push({
        target: tgt,
        relation: relation,
        shared: shared,
        score: sc.score,
        similarity: sc.similarity,
        distance: sc.distance
      });
    });
    out.sort(function (x, y) { return y.score - x.score || (x.target.id < y.target.id ? -1 : 1); });
    return typeof opts.limit === "number" ? out.slice(0, opts.limit) : out;
  }

  function bestRelation(rels) {
    var order = { curated: 0, user: 1, ai: 2, auto: 3 };
    return rels.slice().sort(function (a, b) {
      return (order[a.origin] || 9) - (order[b.origin] || 9);
    })[0];
  }

  /*
   * 機械生成候補。構造要素の一致しか根拠がないため、レベルは必ず L0(未判定)。
   * 内容は「調べるための足場」であり、主張ではないことを明記する。
   */
  function buildAutoRelation(ds, src, tgt) {
    var a = src.id < tgt.id ? src : tgt;
    var b = a === src ? tgt : src;
    var shared = sharedPrimitives(a, b);
    var pname = function (p) { return (ds.primitiveById[p] || { name: p }).name; };
    var onlyA = (a.primitives || []).filter(function (p) { return shared.indexOf(p) < 0; });
    var onlyB = (b.primitives || []).filter(function (p) { return shared.indexOf(p) < 0; });
    var fill = function (t) { return t.replace(/\{A\}/g, a.name).replace(/\{B\}/g, b.name); };
    var questions = shared.map(function (p) {
      var prim = ds.primitiveById[p];
      return prim && prim.question ? fill(prim.question) : a.name + "の" + pname(p) + "は、" + b.name + "では何に当たるか。";
    });
    questions.push("この2つが「似ていない」ことを示す反例を1つ挙げられるか。");
    return {
      id: "auto_" + pairKey(a.id, b.id),
      a: a.id, b: b.id, origin: "auto", level: "L0",
      title: a.name + " × " + b.name,
      levelReason: "構造要素(" + shared.map(pname).join("、") + ")のタグが一致したという機械的な理由のみで挙がった候補。要素や関係の対応はまだ確かめられていない。",
      common: shared.length
        ? "共通する構造要素:" + shared.map(function (p) {
            var prim = ds.primitiveById[p];
            return pname(p) + "(" + (prim ? prim.desc : "") + ")";
          }).join(" / ")
        : "共通する構造要素なし",
      mapping: shared.map(function (p) {
        return [a.name + "における「" + pname(p) + "」", b.name + "における「" + pname(p) + "」", "具体的な要素は未対応づけ"];
      }),
      differences: [
        onlyA.length ? a.name + "にのみある構造要素:" + onlyA.map(pname).join("、") : a.name + "に固有の構造要素はタグ上なし",
        onlyB.length ? b.name + "にのみある構造要素:" + onlyB.map(pname).join("、") : b.name + "に固有の構造要素はタグ上なし"
      ],
      conditions: ["共通の構造要素が、両方の概念で同じ意味・同じ役割で使われていること(未確認)"],
      breaks: ["タグが同じでも、一方では比喩、他方では定量的な意味で使われている場合"],
      questions: questions,
      themes: shared.slice(0, 3).map(function (p) { return a.name + "と" + b.name + "における「" + pname(p) + "」の比較"; }),
      refs: [],
      searchQueries: [
        (a.en || a.name) + " " + (b.en || b.name),
        (a.en || a.name) + " " + (b.en || b.name) + " analogy",
        a.name + " " + b.name
      ],
      experiment: "15分で、両概念の構成要素をそれぞれ5つ書き出し、1対1の対応表を作ってみる。対応できない要素の数と、要素どうしの関係が保たれるかを記録する。",
      artifacts: ["対応表ワークシート(要素・関係・対応しない点)", "この組合せをテーマにした1枚の概念図"],
      checks: [
        "両概念の定義を、それぞれの分野の教科書や事典で確認する",
        "既存研究で両者が結びつけられているかを、下の検索リンクで調べる",
        "要素の対応表が作れたらL1/L2、共通の数式やアルゴリズムで書けたらL3として自分で判定する"
      ]
    };
  }

  /* 偶然の出会い:遠い分野ほど選ばれやすい重み付き抽選 */
  function randomEncounter(ds, srcIds, seed) {
    var rng = mulberry32(typeof seed === "number" ? seed : Date.now());
    var pool = [];
    (srcIds || []).forEach(function (id) {
      findCandidates(ds, id, { serendipity: 0.9 }).forEach(function (c) {
        pool.push({ source: ds.conceptById[id], cand: c, w: 0.05 + c.distance * c.similarity });
      });
    });
    if (!pool.length) return null;
    var total = pool.reduce(function (s, x) { return s + x.w; }, 0);
    var r = rng() * total;
    for (var i = 0; i < pool.length; i++) {
      r -= pool[i].w;
      if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  /* 分野×分野の関連数(収録・利用者・AI) */
  function domainMatrix(ds) {
    var m = {};
    ds.domains.forEach(function (d1) {
      m[d1.id] = {};
      ds.domains.forEach(function (d2) { m[d1.id][d2.id] = 0; });
    });
    ds.relations.forEach(function (r) {
      var a = ds.conceptById[r.a], b = ds.conceptById[r.b];
      if (!a || !b) return;
      m[a.domain][b.domain] += 1;
      if (a.domain !== b.domain) m[b.domain][a.domain] += 1;
    });
    return m;
  }

  /* ---------- 検証の補助 ---------- */

  function searchLinks(query) {
    var q = encodeURIComponent(query);
    return [
      { name: "Google Scholar", url: "https://scholar.google.com/scholar?q=" + q },
      { name: "Semantic Scholar", url: "https://www.semanticscholar.org/search?q=" + q },
      { name: "CiNii Research", url: "https://cir.nii.ac.jp/all?q=" + q },
      { name: "Google Books", url: "https://www.google.com/search?tbm=bks&q=" + q }
    ];
  }

  /* 参考文献の文字列から、検索に使う語(著者名+年+表題の冒頭)を取り出す */
  function refQuery(cite) {
    var m = cite.match(/^(.*?)\((\d{4})\)\.?\s*(.*)$/);
    if (!m) return cite.slice(0, 120);
    var author = m[1].split(",")[0].trim();
    var title = m[3].split(/[.?!]/)[0].trim();
    return (author + " " + m[2] + " " + title).slice(0, 160);
  }

  /*
   * ユークリッド・リズム(Bjorklundのアルゴリズム)。
   * 「互除法 × リズム」の形式的対応を、利用者が自分で検算するための関数。
   */
  function euclideanRhythm(k, n) {
    k = Math.floor(k); n = Math.floor(n);
    if (!(n > 0) || k < 0 || k > n) throw new Error("0 ≤ k ≤ n かつ n ≥ 1 を満たす整数を指定してください");
    if (k === 0) return new Array(n).fill(0);
    var a = [], b = [], i;
    for (i = 0; i < k; i++) a.push([1]);
    for (i = 0; i < n - k; i++) b.push([0]);
    while (b.length > 1) {
      var m = Math.min(a.length, b.length), na = [];
      for (i = 0; i < m; i++) na.push(a[i].concat(b[i]));
      var rest = a.length > m ? a.slice(m) : b.slice(m);
      a = na; b = rest;
    }
    return [].concat.apply([], a.concat(b));
  }

  /* 互除法の途中経過(余りの列)。リズム生成の段数と対応する */
  function gcdSteps(a, b) {
    var steps = [];
    while (b !== 0) {
      steps.push({ a: a, b: b, q: Math.floor(a / b), r: a % b });
      var t = a % b; a = b; b = t;
    }
    return { gcd: a, steps: steps };
  }

  function sameUpToRotation(p, q) {
    if (p.length !== q.length) return false;
    var s = p.join(""), t = q.join("");
    return (s + s).indexOf(t) >= 0;
  }

  /* ---------- 生成AIとの連携 ---------- */

  var AI_SCHEMA_EXAMPLE = {
    candidates: [
      {
        source: "起点概念のID(例: feedback_control)",
        target: { id: "既存概念のID。新しい概念なら省略", name: "対象概念名", domain: "math|cs|edu|mgmt|hum|arts", summary: "概念の要約", primitives: ["構造要素ID"] },
        level: "L1|L2|L3",
        levelReason: "なぜそのレベルか。上位レベルに届かない理由",
        title: "A × B",
        common: "共通構造",
        formalModel: "共通の数式・アルゴリズム(L3の場合のみ)",
        mapping: [["A側の要素", "B側の要素", "注記"]],
        differences: ["相違点"],
        conditions: ["成立条件"],
        breaks: ["成り立たない条件・反例"],
        questions: ["新しい問い"],
        themes: ["調査テーマ"],
        refs: [{ cite: "著者 (年). 表題. 掲載誌/出版社.", why: "なぜ参照するか" }],
        experiment: "小規模実験",
        artifacts: ["制作物のアイデア"],
        checks: ["根拠を確かめる手順"]
      }
    ]
  };

  function buildAIPrompt(ds, srcId, opts) {
    opts = opts || {};
    var src = ds.conceptById[srcId];
    if (!src) throw new Error("起点概念が見つかりません: " + srcId);
    var count = opts.count || 3;
    var targets = (opts.targetDomains && opts.targetDomains.length ? opts.targetDomains : ds.domains.map(function (d) { return d.id; }))
      .filter(function (d) { return d !== src.domain || opts.includeSameDomain; })
      .map(function (d) { return d + "(" + ds.domainById[d].name + ")"; });
    var existing = ds.concepts.filter(function (c) { return c.domain !== src.domain; })
      .map(function (c) { return c.id + ":" + c.name; });
    var prims = ds.primitives.map(function (p) { return p.id + ":" + p.name; });
    var lines = [
      "あなたは異分野間の共通原理を探す研究アシスタントです。以下の起点概念と構造的に対応する、別分野の概念を" + count + "件提案してください。",
      "",
      "# 起点概念",
      "- ID: " + src.id,
      "- 名称: " + src.name + (src.en ? "(" + src.en + ")" : ""),
      "- 分野: " + (ds.domainById[src.domain] || { name: src.domain }).name,
      "- 要約: " + (src.summary || ""),
      "- 構造要素: " + (src.primitives || []).join(", "),
      src.formal ? "- 形式的記述: " + src.formal : "",
      opts.note ? "- 利用者の関心: " + opts.note : "",
      "",
      "# 対象分野",
      targets.join(" / "),
      "",
      "# 守ること",
      "1. 対応レベルを区別する。L1=表面的類似(語・印象が似るだけ)、L2=構造的対応(要素と要素間の関係が体系的に対応)、L3=形式的対応(同じ数式・アルゴリズム・公理系の具体例として記述でき、写像が関係を保存)。迷ったら低い方を選ぶ。",
      "2. levelReason に、なぜ上位レベルに届かないかを必ず書く。",
      "3. 相違点・成立条件・成り立たない条件を必ず書く。",
      "4. 参考文献は実在を確信できるものだけを書き、不確かなら refs を空にして checks に調べ方を書く。架空の文献を作らない。",
      "5. 出力は下のJSONのみ。説明文やコードフェンスは付けない。",
      "",
      "# 使える構造要素ID",
      prims.join(", "),
      "",
      "# 既存の概念ID(該当すれば target.id に使う)",
      existing.join(", "),
      "",
      "# 出力形式(JSON)",
      JSON.stringify(AI_SCHEMA_EXAMPLE, null, 2)
    ];
    return lines.filter(function (l, i, arr) { return !(l === "" && arr[i - 1] === ""); }).join("\n");
  }

  function extractJson(text) {
    var t = String(text || "").trim();
    var fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) t = fence[1].trim();
    var start = t.search(/[\[{]/);
    if (start < 0) throw new Error("JSONが見つかりません");
    var open = t[start], close = open === "{" ? "}" : "]";
    var end = t.lastIndexOf(close);
    if (end <= start) throw new Error("JSONの終わりが見つかりません");
    return JSON.parse(t.slice(start, end + 1));
  }

  function asStrList(x) {
    if (!x) return [];
    if (!Array.isArray(x)) x = [x];
    return x.map(function (s) { return String(s).trim(); }).filter(Boolean);
  }

  function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "c";
  }

  /*
   * AIの応答(JSON)を取り込む。
   * 取り込んだ候補は origin=ai、評価は必ず「未検証」から始まる。文献は「AI提示・実在未確認」として扱う。
   */
  function parseAIResponse(ds, text, opts) {
    opts = opts || {};
    var now = opts.now || new Date().toISOString();
    var data = extractJson(text);
    var list = Array.isArray(data) ? data : data.candidates;
    if (!Array.isArray(list)) throw new Error("candidates 配列がありません");
    var domainIds = ds.domains.map(function (d) { return d.id; });
    var primIds = ds.primitives.map(function (p) { return p.id; });
    var result = { concepts: [], relations: [], errors: [] };
    var stamp = now.replace(/[^0-9]/g, "").slice(0, 14);
    list.forEach(function (c, i) {
      var label = "候補" + (i + 1) + ": ";
      var srcId = c.source || opts.sourceId;
      if (!ds.conceptById[srcId]) { result.errors.push(label + "起点概念IDが不明です(" + srcId + ")"); return; }
      var t = c.target || {};
      var tgtId = t.id && ds.conceptById[t.id] ? t.id : null;
      if (!tgtId) {
        if (!t.name) { result.errors.push(label + "対象概念の名称がありません"); return; }
        if (domainIds.indexOf(t.domain) < 0) { result.errors.push(label + "分野IDが不正です(" + t.domain + ")"); return; }
        var existing = ds.concepts.filter(function (x) { return x.name === t.name; })[0];
        if (existing) {
          tgtId = existing.id;
        } else {
          tgtId = "ai_" + slug(t.id || t.en || t.name) + "_" + stamp + "_" + i;
          result.concepts.push({
            id: tgtId, domain: t.domain, name: String(t.name), en: t.en ? String(t.en) : "",
            summary: String(t.summary || ""), origin: "ai",
            primitives: asStrList(t.primitives).filter(function (p) { return primIds.indexOf(p) >= 0; })
          });
        }
      }
      if (tgtId === srcId) { result.errors.push(label + "起点と対象が同じです"); return; }
      var level = ["L1", "L2", "L3"].indexOf(c.level) >= 0 ? c.level : "L0";
      var tgtName = tgtId && ds.conceptById[tgtId] ? ds.conceptById[tgtId].name : t.name;
      result.relations.push({
        id: "ai_" + stamp + "_" + i,
        a: srcId, b: tgtId, origin: "ai", level: level,
        title: c.title ? String(c.title) : ds.conceptById[srcId].name + " × " + tgtName,
        levelReason: String(c.levelReason || "(AIは理由を示していません)"),
        common: String(c.common || ""),
        formalModel: c.formalModel ? String(c.formalModel) : "",
        mapping: (Array.isArray(c.mapping) ? c.mapping : []).filter(Array.isArray).map(function (row) {
          return [String(row[0] || ""), String(row[1] || ""), String(row[2] || "")];
        }),
        differences: asStrList(c.differences),
        conditions: asStrList(c.conditions),
        breaks: asStrList(c.breaks),
        questions: asStrList(c.questions),
        themes: asStrList(c.themes),
        refs: (Array.isArray(c.refs) ? c.refs : []).map(function (r) {
          return typeof r === "string" ? { cite: r, why: "", unconfirmed: true }
            : { cite: String(r.cite || ""), why: String(r.why || ""), unconfirmed: true };
        }).filter(function (r) { return r.cite; }),
        experiment: String(c.experiment || ""),
        artifacts: asStrList(c.artifacts),
        checks: asStrList(c.checks).concat(["AIが提示した参考文献は実在・内容とも未確認。原典で確認すること"]),
        importedAt: now
      });
    });
    return result;
  }

  /* ---------- 出力 ---------- */

  function relationToMarkdown(ds, rel, ev) {
    var a = ds.conceptById[rel.a] || { name: rel.a }, b = ds.conceptById[rel.b] || { name: rel.b };
    var lv = indexBy(ds.levels, "id")[rel.level] || { label: rel.level };
    var st = ev && ev.status ? (indexBy(ISE.STATUSES || [], "id")[ev.status] || { name: ev.status }).name : "未検証";
    var origin = (ISE.ORIGINS && ISE.ORIGINS[rel.origin || "curated"]) || { name: rel.origin };
    var L = [];
    var list = function (title, arr) {
      if (!arr || !arr.length) return;
      L.push("", "## " + title);
      arr.forEach(function (x) { L.push("- " + x); });
    };
    L.push("# " + (rel.title || a.name + " × " + b.name));
    L.push("");
    L.push("- 概念A:" + a.name + "(" + ((ds.domainById[a.domain] || {}).name || "") + ")");
    L.push("- 概念B:" + b.name + "(" + ((ds.domainById[b.domain] || {}).name || "") + ")");
    L.push("- 対応レベル(提示):" + lv.label);
    if (ev && ev.userLevel) L.push("- 対応レベル(自分の判定):" + (indexBy(ds.levels, "id")[ev.userLevel] || {}).label);
    L.push("- 出所:" + origin.name);
    L.push("- 検証ステータス:" + st);
    L.push("", "## レベル判断の理由", rel.levelReason || "");
    L.push("", "## 共通構造", rel.common || "");
    if (rel.formalModel) L.push("", "## 共通の形式モデル", rel.formalModel);
    if (rel.mapping && rel.mapping.length) {
      L.push("", "## 対応表", "", "| " + a.name + " | " + b.name + " | 注記 |", "|---|---|---|");
      rel.mapping.forEach(function (m) { L.push("| " + m.map(function (x) { return String(x || "").replace(/\|/g, "/"); }).join(" | ") + " |"); });
    }
    list("相違点", rel.differences);
    list("成立条件", rel.conditions);
    list("成り立たない条件・反例", rel.breaks);
    list("新しい問い", rel.questions);
    list("調査テーマ", rel.themes);
    if (rel.refs && rel.refs.length) {
      L.push("", "## 参考文献候補(書誌・内容は要確認)");
      rel.refs.forEach(function (r) { L.push("- " + r.cite + (r.why ? " ― " + r.why : "") + (r.unconfirmed ? "【AI提示・実在未確認】" : "")); });
    }
    if (rel.experiment) L.push("", "## 小規模実験", rel.experiment);
    list("制作物のアイデア", rel.artifacts);
    list("根拠の確かめ方", rel.checks);
    if (ev && ev.notes && ev.notes.length) {
      L.push("", "## 検証メモ");
      ev.notes.forEach(function (n) {
        L.push("- " + (n.date || "") + " " + n.text + (n.source ? "(出典:" + n.source + ")" : ""));
      });
    }
    return L.join("\n") + "\n";
  }

  ISE.engine = {
    indexBy: indexBy,
    pairKey: pairKey,
    mulberry32: mulberry32,
    buildDataset: buildDataset,
    domainDistance: domainDistance,
    sharedPrimitives: sharedPrimitives,
    structuralSimilarity: structuralSimilarity,
    scorePair: scorePair,
    findCandidates: findCandidates,
    buildAutoRelation: buildAutoRelation,
    randomEncounter: randomEncounter,
    domainMatrix: domainMatrix,
    searchLinks: searchLinks,
    refQuery: refQuery,
    euclideanRhythm: euclideanRhythm,
    gcdSteps: gcdSteps,
    sameUpToRotation: sameUpToRotation,
    buildAIPrompt: buildAIPrompt,
    extractJson: extractJson,
    parseAIResponse: parseAIResponse,
    relationToMarkdown: relationToMarkdown,
    LEVEL_RANK: LEVEL_RANK
  };
})(typeof window !== "undefined" ? window : globalThis);
