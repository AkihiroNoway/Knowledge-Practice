// 実行: node --test serendipity-engine/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
for (const f of ["../js/data/taxonomy.js", "../js/data/concepts.js", "../js/data/relations.js", "../js/engine.js"]) {
  require(path.join(here, f));
}
const ISE = globalThis.ISE;
const E = ISE.engine;
const base = {
  domains: ISE.DOMAINS, primitives: ISE.PRIMITIVES, levels: ISE.LEVELS,
  concepts: ISE.CONCEPTS, relations: ISE.RELATIONS, distance: ISE.DEFAULT_DOMAIN_DISTANCE
};
const ds = E.buildDataset(base, {});

test("データ整合性:ID重複なし・参照先が存在する", () => {
  const ids = new Set();
  for (const c of ISE.CONCEPTS) {
    assert.ok(!ids.has(c.id), "概念ID重複: " + c.id);
    ids.add(c.id);
    assert.ok(ds.domainById[c.domain], "分野不明: " + c.id);
    assert.ok(c.primitives.length >= 2, "構造要素が少ない: " + c.id);
    for (const p of c.primitives) assert.ok(ds.primitiveById[p], `構造要素不明: ${c.id}/${p}`);
  }
  const rids = new Set();
  for (const r of ISE.RELATIONS) {
    assert.ok(!rids.has(r.id), "関連ID重複: " + r.id);
    rids.add(r.id);
    assert.ok(ds.conceptById[r.a] && ds.conceptById[r.b], "概念不明: " + r.id);
    assert.notEqual(ds.conceptById[r.a].domain, ds.conceptById[r.b].domain, "同一分野の関連: " + r.id);
    assert.ok(["L1", "L2", "L3"].includes(r.level), "レベル不正: " + r.id);
  }
});

test("各分野に概念があり、6分野すべてが関連でつながっている", () => {
  for (const d of ISE.DOMAINS) {
    assert.ok(ISE.CONCEPTS.filter((c) => c.domain === d.id).length >= 8, d.id);
    const linked = ISE.RELATIONS.some((r) => ds.conceptById[r.a].domain === d.id || ds.conceptById[r.b].domain === d.id);
    assert.ok(linked, "関連のない分野: " + d.id);
  }
});

test("収録関連は必須項目(相違点・成立条件・問い・テーマ・文献・実験・制作物・確認手順)をすべて持つ", () => {
  for (const r of ISE.RELATIONS) {
    for (const k of ["differences", "conditions", "breaks", "questions", "themes", "refs", "artifacts", "checks", "mapping"]) {
      assert.ok(Array.isArray(r[k]) && r[k].length > 0, `${r.id}.${k}`);
    }
    for (const k of ["levelReason", "common", "experiment"]) assert.ok(r[k] && r[k].length > 10, `${r.id}.${k}`);
    assert.ok(r.title && r.title.includes("×"), `${r.id}.title`);
    if (r.level === "L3") assert.ok(r.formalModel, "L3には形式モデルが必要: " + r.id);
  }
});

test("依頼にある3つの例(制御×評価、情報理論×コミュニケーション、リズム×数学)が収録されている", () => {
  assert.ok(ds.relationByPair[E.pairKey("feedback_control", "formative_assessment")]);
  assert.ok(ds.relationByPair[E.pairKey("shannon_info", "rhetoric_communication")]);
  assert.ok(ds.relationByPair[E.pairKey("euclid_algorithm", "euclidean_rhythm")]);
});

test("類似(L1)と形式的対応(L3)の両方の例が含まれる", () => {
  const levels = new Set(ISE.RELATIONS.map((r) => r.level));
  assert.ok(levels.has("L1") && levels.has("L2") && levels.has("L3"));
});

test("構造的類似度は0〜1で対称", () => {
  const a = ds.conceptById.feedback_control, b = ds.conceptById.formative_assessment;
  const s1 = E.structuralSimilarity(ds, a, b), s2 = E.structuralSimilarity(ds, b, a);
  assert.ok(s1 > 0 && s1 <= 1);
  assert.equal(s1, s2);
  assert.equal(E.structuralSimilarity(ds, a, a), 1);
});

test("候補探索:同一分野を除外し、収録関連を優先的に返す", () => {
  const list = E.findCandidates(ds, "feedback_control", { serendipity: 0.5 });
  assert.ok(list.length > 3);
  assert.ok(list.every((c) => c.target.domain !== "math"));
  const top = list.slice(0, 5).map((c) => c.target.id);
  assert.ok(top.includes("formative_assessment"), "形成的評価が上位にない: " + top);
  const auto = list.find((c) => c.relation.origin === "auto");
  assert.equal(auto.relation.level, "L0", "機械生成候補は未判定であるべき");
});

test("セレンディピティを上げると、上位候補の平均分野距離が大きくなる", () => {
  const avg = (s) => {
    const l = E.findCandidates(ds, "shannon_info", { serendipity: s, limit: 8 });
    return l.reduce((x, c) => x + c.distance, 0) / l.length;
  };
  assert.ok(avg(1) > avg(0), `${avg(1)} > ${avg(0)}`);
});

test("対象分野・最低レベルで絞り込める", () => {
  const l = E.findCandidates(ds, "feedback_control", { targetDomains: ["edu"], minLevel: "L2" });
  assert.ok(l.length >= 1);
  assert.ok(l.every((c) => c.target.domain === "edu" && E.LEVEL_RANK[c.relation.level] >= 2));
});

test("偶然の出会いはシードで再現でき、起点と異なる分野を返す", () => {
  const r1 = E.randomEncounter(ds, ["pdca", "zpd"], 42);
  const r2 = E.randomEncounter(ds, ["pdca", "zpd"], 42);
  assert.equal(r1.cand.target.id, r2.cand.target.id);
  assert.notEqual(r1.cand.target.domain, r1.source.domain);
});

test("ユークリッド・リズム:E(3,8) はトレシージョ、E(5,8) はシンキージョ(回転同値)", () => {
  assert.deepEqual(E.euclideanRhythm(3, 8), [1, 0, 0, 1, 0, 0, 1, 0]);
  assert.ok(E.sameUpToRotation(E.euclideanRhythm(5, 8), [1, 0, 1, 1, 0, 1, 1, 0]));
  assert.ok(E.sameUpToRotation(E.euclideanRhythm(7, 12), [1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0]));
  for (let n = 1; n <= 16; n++) for (let k = 0; k <= n; k++) {
    const p = E.euclideanRhythm(k, n);
    assert.equal(p.length, n);
    assert.equal(p.reduce((s, x) => s + x, 0), k);
  }
  assert.throws(() => E.euclideanRhythm(5, 3));
  assert.equal(E.gcdSteps(8, 3).gcd, 1);
  assert.equal(E.gcdSteps(12, 4).gcd, 4);
});

test("AIプロンプトに対応レベルの区別と文献捏造禁止が含まれる", () => {
  const p = E.buildAIPrompt(ds, "feedback_control", { targetDomains: ["edu", "arts"], count: 2 });
  assert.match(p, /L1=表面的類似/);
  assert.match(p, /架空の文献を作らない/);
  assert.match(p, /feedback_control/);
  assert.doesNotMatch(p, /^math\(/m);
});

test("AI応答の取り込み:コードフェンス付きJSONを読み、未確認文献の印を付ける", () => {
  const text = "以下です\n```json\n" + JSON.stringify({
    candidates: [
      { source: "feedback_control", target: { id: "pdca" }, level: "L2", levelReason: "r", common: "c",
        refs: [{ cite: "Deming (1986). Out of the Crisis.", why: "w" }], questions: ["q"] },
      { source: "feedback_control", target: { name: "ホメオスタシス的な教室運営", domain: "edu", primitives: ["feedback", "xxx"] }, level: "L9" },
      { source: "nope", target: { id: "pdca" } },
      { source: "feedback_control", target: { name: "x", domain: "bad" } }
    ]
  }) + "\n```";
  const r = E.parseAIResponse(ds, text, { now: "2026-12-21T00:00:00.000Z" });
  assert.equal(r.relations.length, 2);
  assert.equal(r.errors.length, 2);
  assert.equal(r.relations[0].origin, "ai");
  assert.ok(r.relations[0].refs[0].unconfirmed);
  assert.equal(r.relations[1].level, "L0", "不正なレベルは未判定に落とす");
  assert.equal(r.concepts.length, 1);
  assert.deepEqual(r.concepts[0].primitives, ["feedback"], "未知の構造要素は捨てる");
  assert.ok(r.relations[0].checks.some((c) => c.includes("未確認")));
});

test("取り込んだAI概念・関連はデータセットに統合され、探索対象になる", () => {
  const r = E.parseAIResponse(ds, JSON.stringify([{ source: "pdca", target: { name: "テスト概念", domain: "arts", primitives: ["feedback", "periodicity"] }, level: "L1" }]));
  const ds2 = E.buildDataset(base, { concepts: r.concepts, relations: r.relations });
  const l = E.findCandidates(ds2, "pdca", { targetDomains: ["arts"] });
  assert.ok(l.some((c) => c.relation.origin === "ai"));
});

test("Markdown出力に対応表・文献・検証メモが含まれる", () => {
  const rel = ds.relationById.r_feedback_formative;
  const md = E.relationToMarkdown(ds, rel, { status: "investigating", userLevel: "L2", notes: [{ date: "2026-12-21", text: "Sadler 1989 を確認", source: "doi" }] });
  assert.match(md, /^# フィードバック制御 × 形成的評価/);
  assert.match(md, /\| 目標値 r\(t\) \|/);
  assert.match(md, /調査中/);
  assert.match(md, /Sadler 1989 を確認/);
});

test("文献検索語の抽出", () => {
  assert.equal(E.refQuery("Shannon, C. E. (1948). A mathematical theory of communication. Bell System Technical Journal, 27."), "Shannon 1948 A mathematical theory of communication");
  assert.equal(E.searchLinks("a b")[0].url, "https://scholar.google.com/scholar?q=a%20b");
});
