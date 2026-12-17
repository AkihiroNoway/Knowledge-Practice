// データモデル定義・正規化・検証(ブラウザ/Node 共通の純粋関数モジュール)

export const FORMAT_ID = 'knowledge-explorer';
export const SCHEMA_VERSION = 1;

export const LIMITS = Object.freeze({
  idMax: 80,
  nameMax: 100,
  shortTextMax: 200,
  textMax: 20000,
  listMax: 200,
  conceptsMax: 5000,
  relationsMax: 20000,
});

// 関係種別。from → to の向きで意味を定義する。
// outLabel: from 側から見た to の呼び名 / inLabel: to 側から見た from の呼び名
export const RELATION_TYPES = Object.freeze({
  prerequisite: { key: 'prerequisite', label: '前提知識', outLabel: '発展先(この概念を前提とする)', inLabel: '前提知識', symmetric: false, dependency: true, sentence: '{from} は {to} の前提知識' },
  hypernym: { key: 'hypernym', label: '上位・下位', outLabel: '下位概念', inLabel: '上位概念', symmetric: false, dependency: false, sentence: '{from} は {to} の上位概念' },
  cause: { key: 'cause', label: '原因・結果', outLabel: '結果', inLabel: '原因', symmetric: false, dependency: false, sentence: '{from} は {to} の原因' },
  similar: { key: 'similar', label: '類似', outLabel: '類似概念', inLabel: '類似概念', symmetric: true, dependency: false, sentence: '{from} と {to} は類似' },
  opposite: { key: 'opposite', label: '対立', outLabel: '対立概念', inLabel: '対立概念', symmetric: true, dependency: false, sentence: '{from} と {to} は対立' },
  application: { key: 'application', label: '応用', outLabel: '応用先', inLabel: '応用元', symmetric: false, dependency: false, sentence: '{to} は {from} の応用先' },
  component: { key: 'component', label: '構成要素', outLabel: '構成する全体', inLabel: '構成要素', symmetric: false, dependency: false, sentence: '{from} は {to} の構成要素' },
});
export const RELATION_TYPE_KEYS = Object.freeze(Object.keys(RELATION_TYPES));

export const PROVENANCE = Object.freeze({ human: '人間', ai: 'AI推定' });
export const STATUS = Object.freeze({ verified: '検証済み', unverified: '未検証', rejected: '却下' });
export const ORIGIN = Object.freeze({ sample: 'サンプル', user: '実データ' });

export const UNDERSTANDING_LEVELS = Object.freeze([
  { value: 0, label: '未学習' },
  { value: 1, label: '聞いたことがある' },
  { value: 2, label: '学習中' },
  { value: 3, label: '説明できる' },
  { value: 4, label: '使いこなせる' },
  { value: 5, label: '教えられる' },
]);
export const UNDERSTOOD_THRESHOLD = 3;

export const DEFAULT_DOMAINS = Object.freeze([
  { id: 'cs', label: 'コンピュータサイエンス' },
  { id: 'network', label: 'ネットワーク' },
  { id: 'database', label: 'データベース' },
  { id: 'math', label: '数学' },
]);

// 概念のテキスト項目(表示順)
export const CONCEPT_TEXT_FIELDS = Object.freeze([
  { key: 'definition', label: '定義' },
  { key: 'principle', label: '原理' },
  { key: 'examples', label: '具体例' },
  { key: 'conditions', label: '使用条件' },
  { key: 'formulas', label: '関連数式' },
  { key: 'misconceptions', label: '誤解しやすい点' },
]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

export function isValidId(id) {
  return typeof id === 'string' && id.length >= 1 && id.length <= LIMITS.idMax && ID_RE.test(id);
}

export function nowIso() {
  return new Date().toISOString();
}

export function generateId(prefix = 'c', exists = () => false) {
  for (let i = 0; i < 1000; i++) {
    const rand = Math.random().toString(36).slice(2, 10);
    const id = `${prefix}-${Date.now().toString(36)}${rand}`.slice(0, LIMITS.idMax);
    if (!exists(id)) return id;
  }
  throw new Error('ID を生成できませんでした');
}

function str(v) {
  if (v === undefined || v === null) return '';
  return String(v).replace(/\r\n?/g, '\n');
}

function strList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return v.split(/[,、，]/);
  return [];
}

function uniqTrimmed(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const s = str(raw).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function emptyData() {
  return {
    format: FORMAT_ID,
    schemaVersion: SCHEMA_VERSION,
    meta: { title: 'マイ知識ベース', updatedAt: nowIso() },
    domains: DEFAULT_DOMAINS.map((d) => ({ ...d })),
    concepts: [],
    relations: [],
  };
}

export function normalizeConcept(c = {}) {
  const ts = nowIso();
  const understanding = Number.isFinite(Number(c.understanding)) ? Math.trunc(Number(c.understanding)) : 0;
  return {
    id: str(c.id).trim(),
    name: str(c.name).trim(),
    aliases: uniqTrimmed(strList(c.aliases)),
    domain: str(c.domain).trim(),
    tags: uniqTrimmed(strList(c.tags)),
    definition: str(c.definition).trim(),
    principle: str(c.principle).trim(),
    examples: str(c.examples).trim(),
    conditions: str(c.conditions).trim(),
    formulas: str(c.formulas).trim(),
    misconceptions: str(c.misconceptions).trim(),
    references: (Array.isArray(c.references) ? c.references : []).map((r) => (typeof r === 'string' ? { title: r } : r || {})).map((r) => ({
      title: str(r.title).trim(),
      author: str(r.author).trim(),
      year: str(r.year).trim(),
      url: str(r.url).trim(),
      note: str(r.note).trim(),
    })),
    understanding,
    quiz: (Array.isArray(c.quiz) ? c.quiz : []).map((q) => ({
      question: str(q && q.question).trim(),
      answer: str(q && q.answer).trim(),
      explanation: str(q && q.explanation).trim(),
    })),
    origin: c.origin === 'sample' ? 'sample' : 'user',
    createdAt: str(c.createdAt) || ts,
    updatedAt: str(c.updatedAt) || ts,
  };
}

export function normalizeRelation(r = {}) {
  const ts = nowIso();
  const provenance = r.provenance === 'ai' ? 'ai' : 'human';
  let status = STATUS[r.status] ? r.status : provenance === 'ai' ? 'unverified' : 'verified';
  let confidence = r.confidence === undefined || r.confidence === null || r.confidence === '' ? null : Number(r.confidence);
  if (confidence !== null && !Number.isFinite(confidence)) confidence = NaN;
  return {
    id: str(r.id).trim(),
    type: str(r.type).trim(),
    from: str(r.from).trim(),
    to: str(r.to).trim(),
    provenance,
    status,
    confidence,
    note: str(r.note).trim(),
    origin: r.origin === 'sample' ? 'sample' : 'user',
    createdAt: str(r.createdAt) || ts,
    updatedAt: str(r.updatedAt) || ts,
    verifiedAt: str(r.verifiedAt),
  };
}

export function validateConcept(c, { domains } = {}) {
  const errors = [];
  if (!isValidId(c.id)) errors.push(`ID「${c.id}」が不正です(英数字で始まり、英数字と _ . : - のみ、${LIMITS.idMax}文字以内)`);
  if (!c.name) errors.push('名称は必須です');
  if (c.name.length > LIMITS.nameMax) errors.push(`名称は${LIMITS.nameMax}文字以内にしてください`);
  if (domains && c.domain && !domains.some((d) => d.id === c.domain)) errors.push(`分野「${c.domain}」は未定義です`);
  if (!Number.isInteger(c.understanding) || c.understanding < 0 || c.understanding > 5) errors.push('理解度は0〜5の整数で指定してください');
  for (const f of CONCEPT_TEXT_FIELDS) {
    if (c[f.key].length > LIMITS.textMax) errors.push(`${f.label}は${LIMITS.textMax}文字以内にしてください`);
  }
  for (const listKey of ['aliases', 'tags', 'references', 'quiz']) {
    if (c[listKey].length > LIMITS.listMax) errors.push(`${listKey} の件数が上限(${LIMITS.listMax})を超えています`);
  }
  for (const t of [...c.aliases, ...c.tags]) {
    if (t.length > LIMITS.shortTextMax) errors.push(`別名・タグは${LIMITS.shortTextMax}文字以内にしてください`);
  }
  c.references.forEach((r, i) => {
    if (!r.title) errors.push(`参考文献${i + 1}: タイトルは必須です`);
    if (r.url && !/^https?:\/\//i.test(r.url)) errors.push(`参考文献${i + 1}: URL は http(s):// で始まる必要があります`);
  });
  c.quiz.forEach((q, i) => {
    if (!q.question) errors.push(`確認問題${i + 1}: 問題文は必須です`);
  });
  return errors;
}

export function relationKey(r) {
  const def = RELATION_TYPES[r.type];
  if (def && def.symmetric) {
    const [a, b] = [r.from, r.to].sort();
    return `${r.type}|${a}|${b}`;
  }
  return `${r.type}|${r.from}|${r.to}`;
}

export function validateRelation(r, conceptIds) {
  const errors = [];
  if (!isValidId(r.id)) errors.push(`関係ID「${r.id}」が不正です`);
  if (!RELATION_TYPES[r.type]) errors.push(`関係種別「${r.type}」は未定義です`);
  if (conceptIds && !conceptIds.has(r.from)) errors.push(`関係 ${r.id}: 起点概念「${r.from}」が存在しません`);
  if (conceptIds && !conceptIds.has(r.to)) errors.push(`関係 ${r.id}: 終点概念「${r.to}」が存在しません`);
  if (r.from && r.from === r.to) errors.push(`関係 ${r.id}: 自己参照の関係は登録できません`);
  if (r.confidence !== null && (!Number.isFinite(r.confidence) || r.confidence < 0 || r.confidence > 1)) errors.push(`関係 ${r.id}: 確信度は0〜1の数値で指定してください`);
  return errors;
}

// データ全体を正規化・検証する。errors が空なら data は安全に利用できる。
export function validateData(input) {
  const errors = [];
  const warnings = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { data: null, errors: ['データがオブジェクトではありません'], warnings };
  }
  if (input.format && input.format !== FORMAT_ID) errors.push(`形式「${input.format}」は対応していません`);
  const ver = input.schemaVersion === undefined ? SCHEMA_VERSION : Number(input.schemaVersion);
  if (!Number.isInteger(ver) || ver < 1) errors.push('schemaVersion が不正です');
  else if (ver > SCHEMA_VERSION) errors.push(`schemaVersion ${ver} はこのバージョンより新しいため読み込めません`);
  if (!Array.isArray(input.concepts)) errors.push('concepts 配列がありません');
  if (input.relations !== undefined && !Array.isArray(input.relations)) errors.push('relations が配列ではありません');
  if (errors.length) return { data: null, errors, warnings };

  const domains = [];
  const domainIds = new Set();
  for (const d of Array.isArray(input.domains) && input.domains.length ? input.domains : DEFAULT_DOMAINS) {
    const id = str(d && d.id).trim();
    if (!isValidId(id)) { errors.push(`分野ID「${id}」が不正です`); continue; }
    if (domainIds.has(id)) { warnings.push(`分野ID「${id}」が重複しているため1件にまとめました`); continue; }
    domainIds.add(id);
    domains.push({ id, label: str(d.label).trim() || id });
  }

  if (input.concepts.length > LIMITS.conceptsMax) errors.push(`概念数が上限(${LIMITS.conceptsMax})を超えています`);
  const relationsIn = input.relations || [];
  if (relationsIn.length > LIMITS.relationsMax) errors.push(`関係数が上限(${LIMITS.relationsMax})を超えています`);
  if (errors.length) return { data: null, errors, warnings };

  const concepts = [];
  const ids = new Set();
  input.concepts.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { errors.push(`概念${i + 1}: オブジェクトではありません`); return; }
    const c = normalizeConcept(raw);
    if (c.domain && !domainIds.has(c.domain)) {
      warnings.push(`概念「${c.name || c.id}」の分野「${c.domain}」を自動追加しました`);
      domainIds.add(c.domain);
      domains.push({ id: c.domain, label: c.domain });
    }
    const errs = validateConcept(c, { domains });
    if (ids.has(c.id)) errs.push(`概念ID「${c.id}」が重複しています`);
    if (errs.length) { errors.push(...errs.map((e) => `概念${i + 1}(${c.name || c.id || '名称なし'}): ${e}`)); return; }
    ids.add(c.id);
    concepts.push(c);
  });

  const relations = [];
  const relIds = new Set();
  const keys = new Set();
  relationsIn.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { errors.push(`関係${i + 1}: オブジェクトではありません`); return; }
    const r = normalizeRelation(raw);
    if (!r.id) r.id = `r-${i + 1}-${r.type}-${r.from}-${r.to}`.slice(0, LIMITS.idMax).replace(/[^A-Za-z0-9_.:-]/g, '_');
    const errs = validateRelation(r, ids);
    if (relIds.has(r.id)) errs.push(`関係ID「${r.id}」が重複しています`);
    if (errs.length) { errors.push(...errs.map((e) => `関係${i + 1}: ${e}`)); return; }
    const k = relationKey(r);
    if (keys.has(k)) { warnings.push(`関係${i + 1}(${r.type}: ${r.from} → ${r.to})は重複のため除外しました`); return; }
    keys.add(k);
    relIds.add(r.id);
    relations.push(r);
  });

  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {};
  const data = {
    format: FORMAT_ID,
    schemaVersion: SCHEMA_VERSION,
    meta: { title: str(meta.title).trim() || 'マイ知識ベース', updatedAt: str(meta.updatedAt) || nowIso() },
    domains,
    concepts,
    relations,
  };
  return { data: errors.length ? null : data, errors, warnings };
}

export function countData(data) {
  const sample = data.concepts.filter((c) => c.origin === 'sample').length;
  return {
    concepts: data.concepts.length,
    relations: data.relations.length,
    sampleConcepts: sample,
    userConcepts: data.concepts.length - sample,
    aiUnverified: data.relations.filter((r) => r.provenance === 'ai' && r.status === 'unverified').length,
  };
}

export function relationTrust(r) {
  if (r.status === 'rejected') return 'rejected';
  if (r.status === 'verified') return r.provenance === 'ai' ? 'ai-verified' : 'human-verified';
  return r.provenance === 'ai' ? 'ai-unverified' : 'human-unverified';
}

export const TRUST_LABELS = Object.freeze({
  'human-verified': '人間登録・検証済み',
  'ai-verified': 'AI推定・人間検証済み',
  'ai-unverified': 'AI推定・未検証',
  'human-unverified': '人間登録・未検証',
  rejected: '却下',
});

export function deepClone(o) {
  return JSON.parse(JSON.stringify(o));
}
