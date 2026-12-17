// インポート・エクスポート(JSON / Markdown)とデータ統合
import {
  FORMAT_ID, SCHEMA_VERSION, RELATION_TYPES, CONCEPT_TEXT_FIELDS, UNDERSTANDING_LEVELS,
  validateData, normalizeConcept, normalizeRelation, relationKey, nowIso, deepClone,
} from './model.js';

// ---------- JSON ----------
export function exportJSON(data, { conceptIds = null } = {}) {
  const d = subset(data, conceptIds);
  return JSON.stringify({ ...d, format: FORMAT_ID, schemaVersion: SCHEMA_VERSION, exportedAt: nowIso() }, null, 2);
}

export function parseJSON(text) {
  let obj;
  try {
    obj = JSON.parse(stripBom(text));
  } catch (e) {
    return { data: null, errors: [`JSON の構文エラー: ${e.message}`], warnings: [] };
  }
  // 概念配列だけの JSON も受け付ける
  if (Array.isArray(obj)) obj = { concepts: obj, relations: [] };
  return validateData(obj);
}

function subset(data, conceptIds) {
  if (!conceptIds) return deepClone(data);
  const ids = new Set(conceptIds);
  return {
    ...deepClone(data),
    concepts: data.concepts.filter((c) => ids.has(c.id)).map(deepClone),
    relations: data.relations.filter((r) => ids.has(r.from) && ids.has(r.to)).map(deepClone),
  };
}

function stripBom(s) {
  return String(s).replace(/^\uFEFF/, '');
}

// ---------- Markdown ----------
// 形式(人が読み書きでき、かつ機械的に往復変換できること):
//   ---  (フロントマター: format / schemaVersion / title / domains)
//   # 概念名
//   - ID: xxx / - 分野: xxx / - 別名: a, b / - タグ: a, b / - 理解度: 0-5 / - 区分: サンプル|実データ
//   ## 定義 … ## 誤解しやすい点(本文はそのまま)
//   ## 参考文献   - タイトル | 著者 | 年 | URL | メモ
//   ## 確認問題   ### Q1 本文 / #### 解答 / #### 解説
//   ## 関係       - 種別 → 相手ID | 出典=human|ai | 状態=verified|unverified|rejected | 確信度=0.8 | ID=r1 | メモ=...
const META_KEYS = { ID: 'id', 分野: 'domain', 別名: 'aliases', タグ: 'tags', 理解度: 'understanding', 区分: 'origin', 作成: 'createdAt', 更新: 'updatedAt' };
const SECTION_BY_LABEL = Object.fromEntries(CONCEPT_TEXT_FIELDS.map((f) => [f.label, f.key]));
const TYPE_BY_LABEL = Object.fromEntries(Object.values(RELATION_TYPES).flatMap((d) => [[d.label, d.key], [d.key, d.key]]));

function escapeHeadingText(s) {
  // 本文中の行頭 # は見出しと誤認されるため、ゼロ幅でなく全角記号で退避せず \# で退避する
  return s.split('\n').map((line) => (/^\s{0,3}#/.test(line) ? `\\${line}` : line)).join('\n');
}
function unescapeHeadingText(s) {
  return s.split('\n').map((line) => (/^\s{0,3}\\#/.test(line) ? line.replace('\\#', '#') : line)).join('\n');
}
function cell(s) {
  return String(s || '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
function splitCells(line) {
  const out = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') { cur += '|'; i++; continue; }
    if (line[i] === '|') { out.push(cur.trim()); cur = ''; continue; }
    cur += line[i];
  }
  out.push(cur.trim());
  return out;
}

export function exportMarkdown(data, { conceptIds = null } = {}) {
  const d = subset(data, conceptIds);
  const L = [];
  L.push('---');
  L.push(`format: ${FORMAT_ID}-markdown`);
  L.push(`schemaVersion: ${SCHEMA_VERSION}`);
  L.push(`title: ${d.meta.title}`);
  L.push(`exportedAt: ${nowIso()}`);
  L.push(`domains: ${d.domains.map((x) => `${x.id}=${x.label}`).join(', ')}`);
  L.push('---');
  L.push('');
  for (const c of d.concepts) {
    L.push(`# ${c.name}`);
    L.push('');
    L.push(`- ID: ${c.id}`);
    if (c.domain) L.push(`- 分野: ${c.domain}`);
    if (c.aliases.length) L.push(`- 別名: ${c.aliases.join(', ')}`);
    if (c.tags.length) L.push(`- タグ: ${c.tags.join(', ')}`);
    L.push(`- 理解度: ${c.understanding}(${UNDERSTANDING_LEVELS[c.understanding]?.label || ''})`);
    L.push(`- 区分: ${c.origin === 'sample' ? 'サンプル' : '実データ'}`);
    L.push(`- 作成: ${c.createdAt}`);
    L.push(`- 更新: ${c.updatedAt}`);
    L.push('');
    for (const f of CONCEPT_TEXT_FIELDS) {
      if (!c[f.key]) continue;
      L.push(`## ${f.label}`);
      L.push('');
      L.push(escapeHeadingText(c[f.key]));
      L.push('');
    }
    if (c.references.length) {
      L.push('## 参考文献');
      L.push('');
      for (const r of c.references) {
        const cells = [r.title, r.author, r.year, r.url, r.note].map(cell);
        while (cells.length > 1 && !cells[cells.length - 1]) cells.pop();
        L.push(`- ${cells.join(' | ')}`);
      }
      L.push('');
    }
    if (c.quiz.length) {
      L.push('## 確認問題');
      L.push('');
      c.quiz.forEach((q, i) => {
        L.push(`### Q${i + 1}`);
        L.push('');
        L.push(escapeHeadingText(q.question));
        L.push('');
        if (q.answer) { L.push('#### 解答'); L.push(''); L.push(escapeHeadingText(q.answer)); L.push(''); }
        if (q.explanation) { L.push('#### 解説'); L.push(''); L.push(escapeHeadingText(q.explanation)); L.push(''); }
      });
    }
    const rels = d.relations.filter((r) => r.from === c.id);
    if (rels.length) {
      L.push('## 関係');
      L.push('');
      for (const r of rels) {
        const parts = [`${RELATION_TYPES[r.type].label} → ${r.to}`, `出典=${r.provenance}`, `状態=${r.status}`];
        if (r.confidence !== null) parts.push(`確信度=${r.confidence}`);
        parts.push(`ID=${r.id}`);
        if (r.origin === 'sample') parts.push('区分=サンプル');
        parts.push(`作成=${r.createdAt}`, `更新=${r.updatedAt}`);
        if (r.verifiedAt) parts.push(`検証=${r.verifiedAt}`);
        if (r.note) parts.push(`メモ=${cell(r.note)}`);
        L.push(`- ${parts.join(' | ')}`);
      }
      L.push('');
    }
  }
  return L.join('\n');
}

export function parseMarkdown(text) {
  const lines = stripBom(text).replace(/\r\n?/g, '\n').split('\n');
  const warnings = [];
  const errors = [];
  let i = 0;
  const front = {};
  if (lines[0] && lines[0].trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') {
      const m = lines[i].match(/^([A-Za-z]+):\s*(.*)$/);
      if (m) front[m[1]] = m[2];
      i++;
    }
    if (i >= lines.length) return { data: null, errors: ['フロントマターが閉じられていません(--- が不足)'], warnings };
    i++;
  }
  if (front.format && !front.format.startsWith(FORMAT_ID)) errors.push(`形式「${front.format}」は対応していません`);
  let domains;
  if (front.domains) {
    domains = front.domains.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [id, ...rest] = s.split('=');
      return { id: id.trim(), label: rest.join('=').trim() || id.trim() };
    });
  }

  const concepts = [];
  const relations = [];
  let cur = null;
  let section = null; // {kind:'text', key} | {kind:'refs'} | {kind:'quiz'} | {kind:'rels'} | {kind:'meta'}
  let buf = [];
  let quizItem = null;
  let quizPart = null;

  const flushText = () => {
    const t = unescapeHeadingText(buf.join('\n')).trim();
    buf = [];
    if (!cur || !section) return;
    if (section.kind === 'text') cur[section.key] = t;
    else if (section.kind === 'quiz' && quizItem && quizPart) quizItem[quizPart] = t;
  };

  for (; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = line.match(/^# (.+)$/))) {
      flushText();
      cur = { name: m[1].trim(), references: [], quiz: [], _line: i + 1 };
      concepts.push(cur);
      section = { kind: 'meta' };
      quizItem = null;
      continue;
    }
    if (!cur) {
      if (line.trim()) warnings.push(`${i + 1}行目: 概念見出し(# )より前の行は無視しました`);
      continue;
    }
    if ((m = line.match(/^## (.+)$/))) {
      flushText();
      const label = m[1].trim();
      quizItem = null; quizPart = null;
      if (SECTION_BY_LABEL[label]) section = { kind: 'text', key: SECTION_BY_LABEL[label] };
      else if (label === '参考文献') section = { kind: 'refs' };
      else if (label === '確認問題') section = { kind: 'quiz' };
      else if (label === '関係') section = { kind: 'rels' };
      else { section = null; warnings.push(`${i + 1}行目: 未知の見出し「${label}」は無視しました`); }
      continue;
    }
    if (section && section.kind === 'quiz') {
      if ((m = line.match(/^### (.+)$/))) {
        flushText();
        quizItem = { question: '', answer: '', explanation: '' };
        cur.quiz.push(quizItem);
        quizPart = 'question';
        continue;
      }
      if ((m = line.match(/^#### (解答|解説)\s*$/))) {
        flushText();
        quizPart = m[1] === '解答' ? 'answer' : 'explanation';
        continue;
      }
      buf.push(line);
      continue;
    }
    if (!section) continue;
    if (section.kind === 'text') { buf.push(line); continue; }
    if (section.kind === 'meta') {
      if ((m = line.match(/^- ([^:]+):\s*(.*)$/))) {
        const key = META_KEYS[m[1].trim()];
        let val = m[2].trim();
        if (!key) { warnings.push(`${i + 1}行目: 未知の項目「${m[1]}」は無視しました`); continue; }
        if (key === 'understanding') val = val.replace(/[((].*$/, '').trim();
        if (key === 'origin') val = val === 'サンプル' || val === 'sample' ? 'sample' : 'user';
        cur[key] = val;
      }
      continue;
    }
    if (section.kind === 'refs') {
      if ((m = line.match(/^- (.+)$/))) {
        const [title, author, year, url, note] = splitCells(m[1]);
        cur.references.push({ title, author, year, url, note });
      }
      continue;
    }
    if (section.kind === 'rels') {
      if ((m = line.match(/^- (.+)$/))) {
        const cells = splitCells(m[1]);
        const head = cells.shift().match(/^(.+?)\s*(?:→|->)\s*(\S+)$/);
        if (!head) { errors.push(`${i + 1}行目: 関係の書式が不正です(例: - 前提知識 → math-set)`); continue; }
        const type = TYPE_BY_LABEL[head[1].trim()];
        if (!type) { errors.push(`${i + 1}行目: 関係種別「${head[1]}」は未定義です`); continue; }
        const rel = { type, from: cur.id, to: head[2].trim(), _line: i + 1 };
        for (const c of cells) {
          const kv = c.match(/^([^=]+)=(.*)$/);
          if (!kv) continue;
          const k = kv[1].trim();
          const v = kv[2].trim();
          if (k === '出典') rel.provenance = v;
          else if (k === '状態') rel.status = v;
          else if (k === '確信度') rel.confidence = v;
          else if (k === 'ID') rel.id = v;
          else if (k === 'メモ') rel.note = v;
          else if (k === '作成') rel.createdAt = v;
          else if (k === '更新') rel.updatedAt = v;
          else if (k === '検証') rel.verifiedAt = v;
          else if (k === '区分') rel.origin = v === 'サンプル' || v === 'sample' ? 'sample' : 'user';
        }
        rel._owner = cur;
        relations.push(rel);
      }
    }
  }
  flushText();

  if (!concepts.length && !errors.length) errors.push('概念(# 見出し)が1件も見つかりません');
  // ID 未指定の概念には名称から決定的に ID を振る
  const used = new Set(concepts.map((c) => c.id).filter(Boolean));
  for (const c of concepts) {
    if (!c.id) {
      c.id = uniqueSlug(c.name, used);
      used.add(c.id);
      warnings.push(`${c._line}行目: 概念「${c.name}」に ID「${c.id}」を割り当てました`);
    }
    delete c._line;
  }
  for (const r of relations) {
    r.from = r._owner.id;
    delete r._owner;
    delete r._line;
  }
  if (errors.length) return { data: null, errors, warnings };
  const res = validateData({ format: FORMAT_ID, schemaVersion: Number(front.schemaVersion || SCHEMA_VERSION), meta: { title: front.title }, domains, concepts, relations });
  res.warnings.unshift(...warnings);
  return res;
}

function uniqueSlug(name, used) {
  let base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!base) base = 'c';
  base = `md-${base}`.slice(0, 60);
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}

// ---------- 統合 ----------
// mode: 'merge'(ID が同じものは conflict に従う)| 'replace'(全置換)
// conflict: 'overwrite' | 'skip'
export function mergeData(current, incoming, { mode = 'merge', conflict = 'skip' } = {}) {
  if (mode === 'replace') {
    return { data: deepClone(incoming), report: { mode, added: incoming.concepts.length, updated: 0, skipped: 0, relationsAdded: incoming.relations.length, relationsUpdated: 0, relationsSkipped: 0 } };
  }
  const data = deepClone(current);
  const report = { mode, added: 0, updated: 0, skipped: 0, relationsAdded: 0, relationsUpdated: 0, relationsSkipped: 0 };
  for (const d of incoming.domains) if (!data.domains.some((x) => x.id === d.id)) data.domains.push({ ...d });
  const pos = new Map(data.concepts.map((c, i) => [c.id, i]));
  for (const c of incoming.concepts) {
    if (pos.has(c.id)) {
      if (conflict === 'overwrite') { data.concepts[pos.get(c.id)] = normalizeConcept({ ...c, updatedAt: nowIso() }); report.updated++; }
      else report.skipped++;
    } else {
      pos.set(c.id, data.concepts.length);
      data.concepts.push(normalizeConcept(c));
      report.added++;
    }
  }
  const relPos = new Map(data.relations.map((r, i) => [relationKey(r), i]));
  const relIds = new Set(data.relations.map((r) => r.id));
  for (const r of incoming.relations) {
    const k = relationKey(r);
    if (relPos.has(k)) {
      if (conflict === 'overwrite') {
        const i = relPos.get(k);
        data.relations[i] = normalizeRelation({ ...r, id: data.relations[i].id, updatedAt: nowIso() });
        report.relationsUpdated++;
      } else report.relationsSkipped++;
      continue;
    }
    let id = r.id;
    let n = 2;
    while (relIds.has(id)) id = `${r.id}-${n++}`;
    relIds.add(id);
    relPos.set(k, data.relations.length);
    data.relations.push(normalizeRelation({ ...r, id }));
    report.relationsAdded++;
  }
  // 統合後の整合性を最終検証(失敗時は呼び出し側で適用しない)
  const check = validateData(data);
  return { data: check.data, report, errors: check.errors, warnings: check.warnings };
}

export function learningPathToMarkdown(data, path, options = {}) {
  const byId = new Map(data.concepts.map((c) => [c.id, c]));
  const target = byId.get(path.targetId);
  const L = [`# 学習順序: ${target.name}`, ''];
  L.push(`- 前提知識の数: ${path.totalPrerequisites}`);
  L.push(`- 対象の関係: ${(options.types || ['prerequisite']).map((t) => RELATION_TYPES[t].label).join('、')}`);
  L.push(`- 未検証の関係を含む: ${options.includeUnverified === false ? 'いいえ' : 'はい'}(未検証 ${path.unverifiedEdgeCount} 件)`);
  if (path.cycles.length) L.push(`- 注意: 循環する前提関係 ${path.cycles.length} 組(${path.cycles.map((c) => c.map((id) => byId.get(id).name).join('⇄')).join(' / ')})`);
  L.push('');
  path.steps.forEach((s, i) => {
    const flags = [];
    if (s.understood) flags.push('理解済み');
    if (s.inCycle) flags.push('循環');
    if (s.unverifiedEdges) flags.push('未検証の関係あり');
    L.push(`${i + 1}. ${s.isTarget ? '【目標】' : ''}${s.name}(段階 ${s.level + 1}・理解度 ${s.understanding}${flags.length ? '・' + flags.join('・') : ''})`);
  });
  return L.join('\n') + '\n';
}
