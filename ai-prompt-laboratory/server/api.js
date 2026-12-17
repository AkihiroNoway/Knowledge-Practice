// REST API ルーティング
import crypto from 'node:crypto';
import fs from 'node:fs';
import { validate, validateSettings, ValidationError, COLLECTIONS } from './validate.js';
import { Store, StoreError, WORKSPACES, DATA_COLLECTIONS, newId, migrate } from './store.js';
import { complete, providerStatus, ProviderError } from './providers.js';
import { estimateCost } from '../public/js/core/analysis.js';

export const APP_VERSION = '1.0.0';
const ID_RE = /^[A-Za-z0-9_\-]+$/;

class HttpError extends Error { constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); } }

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const find = (data, col, id) => data[col].find((x) => x.id === id);
const need = (data, col, id, label) => {
  const rec = find(data, col, id);
  if (!rec) throw new HttpError(400, `${label}が見つかりません(${id})`);
  return rec;
};

/** 参照整合性と派生値の付与(作成・更新共通) */
function applyRules(data, col, value, existing) {
  switch (col) {
    case 'versions': {
      need(data, 'prompts', value.promptId, 'プロンプト');
      if (value.parentVersionId) need(data, 'versions', value.parentVersionId, '派生元バージョン');
      if (existing) {
        const immut = ['promptId', 'systemText', 'body'];
        for (const k of immut) if ((existing[k] || '') !== (value[k] || '')) throw new HttpError(409, '作成済みの版の本文・システムプロンプトは変更できません。新しい版を作成してください。');
        if (JSON.stringify(existing.variables || []) !== JSON.stringify(value.variables || [])) {
          // 変数の説明・既定値の更新は許可するが、変数名の構成は変更不可
          const a = (existing.variables || []).map((v) => v.name).join(','), b = (value.variables || []).map((v) => v.name).join(',');
          if (a !== b) throw new HttpError(409, '作成済みの版の変数構成は変更できません。新しい版を作成してください。');
        }
        value.versionNo = existing.versionNo;
      } else {
        const nos = data.versions.filter((v) => v.promptId === value.promptId).map((v) => v.versionNo);
        value.versionNo = (nos.length ? Math.max(...nos) : 0) + 1;
      }
      break;
    }
    case 'experiments': {
      value.promptVersionIds.forEach((v) => need(data, 'versions', v, 'プロンプト版'));
      if (value.rubricId) need(data, 'rubrics', value.rubricId, 'ルーブリック');
      break;
    }
    case 'runs': {
      if (value.promptVersionId) {
        const v = need(data, 'versions', value.promptVersionId, 'プロンプト版');
        value.promptId = v.promptId;
      } else if (value.promptId) need(data, 'prompts', value.promptId, 'プロンプト');
      if (value.experimentId) {
        const exp = need(data, 'experiments', value.experimentId, '実験');
        if (value.targetId && !exp.targets.some((t) => t.id === value.targetId)) throw new HttpError(400, '実験の対象モデルが見つかりません');
      }
      if ((value.cost === null || value.cost === undefined) && (value.inputTokens || value.outputTokens)) {
        const est = estimateCost(data.settings.prices, value.provider, value.model, value.inputTokens, value.outputTokens);
        if (est !== null) { value.cost = Math.round(est * 10000) / 10000; value.costSource = 'estimated'; }
      } else if (value.cost !== null && value.cost !== undefined && !value.costSource) value.costSource = 'manual';
      break;
    }
    case 'rubrics': {
      if (existing) {
        const used = data.evaluations.some((e) => e.rubricId === existing.id);
        if (used) {
          if (existing.scaleMin !== value.scaleMin || existing.scaleMax !== value.scaleMax) throw new HttpError(409, '評価済みのルーブリックは尺度を変更できません。複製して新しいルーブリックを作成してください。');
          const removed = existing.criteria.filter((c) => !value.criteria.some((n) => n.key === c.key));
          if (removed.length) throw new HttpError(409, `評価済みのルーブリックから観点(${removed.map((c) => c.label).join('、')})は削除できません。`);
        }
      }
      break;
    }
    case 'evaluations': {
      need(data, 'runs', value.runId, '評価対象の実行');
      const rubric = need(data, 'rubrics', value.rubricId, 'ルーブリック');
      for (const [k, v] of Object.entries(value.scores)) {
        if (!rubric.criteria.some((c) => c.key === k)) throw new HttpError(400, `ルーブリックにない観点です: ${k}`);
        if (v !== null && (v < rubric.scaleMin || v > rubric.scaleMax)) throw new HttpError(400, `評価値は${rubric.scaleMin}〜${rubric.scaleMax}で指定してください`);
      }
      if (!Object.values(value.scores).some((v) => v !== null)) throw new HttpError(400, '少なくとも1つの観点を評価してください');
      if (value.sessionId) {
        const s = need(data, 'blindSessions', value.sessionId, 'ブラインド評価セッション');
        if (!s.runIds.includes(value.runId)) throw new HttpError(400, 'セッション対象外の実行です');
        value.blind = !s.revealed;
      }
      if (!existing) {
        const dup = data.evaluations.find((e) => e.runId === value.runId && (e.sessionId || '') === (value.sessionId || '') && (e.evaluator || '') === (value.evaluator || '') && (value.sessionId));
        if (dup) throw new HttpError(409, 'このセッションでは同じ評価者による評価が登録済みです。既存の評価を更新してください。', { existingId: dup.id });
      }
      break;
    }
    case 'blindSessions': {
      need(data, 'rubrics', value.rubricId, 'ルーブリック');
      value.runIds.forEach((r) => need(data, 'runs', r, '実行'));
      if (value.experimentId) need(data, 'experiments', value.experimentId, '実験');
      if (existing) {
        value.runIds = existing.runIds; // 提示順は作成時に固定
        if (existing.revealed && !value.revealed) value.revealed = true; // 開示の取り消しは不可
      } else value.runIds = shuffle(value.runIds);
      break;
    }
    default: break;
  }
  return value;
}

/** 削除時の参照チェック。cascade の場合は従属データも削除 */
function applyDelete(data, col, id, cascade) {
  const rec = find(data, col, id);
  if (!rec) throw new HttpError(404, '対象が見つかりません');
  const blockers = [];
  switch (col) {
    case 'prompts': {
      const vids = data.versions.filter((v) => v.promptId === id).map((v) => v.id);
      const runs = data.runs.filter((r) => r.promptId === id || vids.includes(r.promptVersionId)).length;
      const exps = data.experiments.filter((e) => e.promptVersionIds.some((v) => vids.includes(v))).length;
      if (runs) blockers.push(`実行記録 ${runs}件`);
      if (exps) blockers.push(`実験 ${exps}件`);
      if (blockers.length) throw new HttpError(409, `参照されているため削除できません(${blockers.join('、')})。状態を「アーカイブ」にしてください。`);
      data.versions = data.versions.filter((v) => v.promptId !== id);
      break;
    }
    case 'versions': {
      const runs = data.runs.filter((r) => r.promptVersionId === id).length;
      const exps = data.experiments.filter((e) => e.promptVersionIds.includes(id)).length;
      const children = data.versions.filter((v) => v.parentVersionId === id).length;
      if (runs) blockers.push(`実行記録 ${runs}件`);
      if (exps) blockers.push(`実験 ${exps}件`);
      if (children) blockers.push(`派生版 ${children}件`);
      if (blockers.length) throw new HttpError(409, `参照されているため削除できません(${blockers.join('、')})。`);
      break;
    }
    case 'experiments': {
      const runIds = data.runs.filter((r) => r.experimentId === id).map((r) => r.id);
      if (runIds.length && !cascade) throw new HttpError(409, `実行記録が${runIds.length}件あります。実行記録・評価もまとめて削除する場合は確認のうえ再実行してください。`, { code: 'NEEDS_CASCADE', count: runIds.length });
      data.runs = data.runs.filter((r) => r.experimentId !== id);
      data.evaluations = data.evaluations.filter((e) => !runIds.includes(e.runId));
      data.blindSessions = data.blindSessions.filter((s) => s.experimentId !== id).map((s) => ({ ...s, runIds: s.runIds.filter((r) => !runIds.includes(r)) }));
      break;
    }
    case 'runs': {
      data.evaluations = data.evaluations.filter((e) => e.runId !== id);
      data.blindSessions = data.blindSessions.map((s) => ({ ...s, runIds: s.runIds.filter((r) => r !== id) }));
      break;
    }
    case 'rubrics': {
      const evals = data.evaluations.filter((e) => e.rubricId === id).length;
      const exps = data.experiments.filter((e) => e.rubricId === id).length;
      const sess = data.blindSessions.filter((s) => s.rubricId === id).length;
      if (evals) blockers.push(`評価 ${evals}件`);
      if (exps) blockers.push(`実験 ${exps}件`);
      if (sess) blockers.push(`ブラインド評価 ${sess}件`);
      if (blockers.length) throw new HttpError(409, `参照されているため削除できません(${blockers.join('、')})。`);
      if (data.rubrics.length <= 1) throw new HttpError(409, 'ルーブリックは最低1つ必要です。');
      break;
    }
    case 'blindSessions': {
      // セッションの評価結果は残し、セッション参照のみ外す
      data.evaluations = data.evaluations.map((e) => (e.sessionId === id ? { ...e, sessionId: '' } : e));
      break;
    }
    default: break;
  }
  data[col] = data[col].filter((x) => x.id !== id);
  return rec;
}

/** インポート用: 1レコードの検証(ID・日時を保持) */
function sanitizeRecord(col, rec, errors, idx) {
  if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string' || !ID_RE.test(rec.id)) {
    errors.push(`${col}[${idx}]: IDが不正です`);
    return null;
  }
  try {
    const value = validate(col, rec, { importing: true });
    const out = { id: rec.id, ...value, createdAt: validDate(rec.createdAt), updatedAt: validDate(rec.updatedAt || rec.createdAt) };
    if (col === 'versions') {
      if (!Number.isInteger(rec.versionNo) || rec.versionNo < 1) { errors.push(`versions[${idx}]: versionNo が不正です`); return null; }
      out.versionNo = rec.versionNo;
    }
    if (col === 'runs' && rec.promptId && !out.promptId) out.promptId = rec.promptId;
    return out;
  } catch (e) {
    errors.push(`${col}[${idx}] (${rec.id}): ${e.errors ? e.errors.slice(0, 3).join(' / ') : e.message}`);
    return null;
  }
}
const validDate = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());

export function sanitizeWorkspace(raw, ws) {
  const src = raw?.app === 'ai-prompt-laboratory' && raw.data ? raw.data : raw;
  if (!src || typeof src !== 'object' || Array.isArray(src)) throw new HttpError(400, 'インポートデータの形式が不正です');
  const errors = [];
  const out = migrate({ schemaVersion: src.schemaVersion, createdAt: src.createdAt }, ws);
  for (const col of DATA_COLLECTIONS) {
    const arr = Array.isArray(src[col]) ? src[col] : [];
    out[col] = arr.map((r, i) => sanitizeRecord(col, r, errors, i)).filter(Boolean);
    const ids = new Set();
    for (const r of out[col]) { if (ids.has(r.id)) errors.push(`${col}: ID ${r.id} が重複しています`); ids.add(r.id); }
  }
  if (src.settings) {
    try { out.settings = { ...out.settings, ...validateSettings({ ...out.settings, ...src.settings }) }; }
    catch (e) { errors.push(`settings: ${e.message}`); }
  }
  if (!out.rubrics.length) out.rubrics = migrate({}, ws).rubrics;
  if (errors.length) throw new HttpError(400, `インポートデータに不備があります(${errors.length}件)`, { details: errors.slice(0, 30) });
  return { data: out, sourceKind: raw?.kind || src.kind || 'unknown' };
}

/** 参照整合性の検査(インポート後の警告用) */
export function integrityReport(data) {
  const issues = [];
  const ids = (c) => new Set(data[c].map((x) => x.id));
  const P = ids('prompts'), V = ids('versions'), X = ids('experiments'), R = ids('runs'), RB = ids('rubrics');
  data.versions.forEach((v) => { if (!P.has(v.promptId)) issues.push(`版 ${v.id} のプロンプトがありません`); });
  data.runs.forEach((r) => {
    if (r.promptVersionId && !V.has(r.promptVersionId)) issues.push(`実行 ${r.id} のプロンプト版がありません`);
    if (r.experimentId && !X.has(r.experimentId)) issues.push(`実行 ${r.id} の実験がありません`);
  });
  data.evaluations.forEach((e) => {
    if (!R.has(e.runId)) issues.push(`評価 ${e.id} の実行がありません`);
    if (!RB.has(e.rubricId)) issues.push(`評価 ${e.id} のルーブリックがありません`);
  });
  data.experiments.forEach((x) => x.promptVersionIds.forEach((v) => { if (!V.has(v)) issues.push(`実験 ${x.id} の版 ${v} がありません`); }));
  return issues;
}

export function createApi({ store, env = process.env }) {
  const getWs = (ws) => {
    if (!Object.hasOwn(WORKSPACES, ws)) throw new HttpError(404, '不明なワークスペースです');
    return ws;
  };

  return async function handle(req, url, body) {
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); // ['api', ...]
    const method = req.method;
    const [, a, b, c, d, e] = parts;

    if (a === 'health' && method === 'GET') {
      return { body: { ok: true, version: APP_VERSION, time: new Date().toISOString(), providers: providerStatus(env), workspaces: Object.values(WORKSPACES).map((w) => ({ ...w, error: store.status(w.id)?.message || null })) } };
    }
    if (a === 'workspaces' && method === 'GET') {
      return { body: Object.values(WORKSPACES).map((w) => ({ ...w, error: store.status(w.id)?.message || null })) };
    }
    if (a !== 'ws') throw new HttpError(404, 'APIが見つかりません');
    const ws = getWs(b);

    // 全データ取得
    if (!c && method === 'GET') {
      const err = store.status(ws);
      if (err) throw new HttpError(503, err.message, { code: 'DATA_CORRUPT' });
      return { body: store.load(ws) };
    }

    if (c === 'settings' && method === 'PUT') {
      const value = validateSettings(body);
      const out = await store.mutate(ws, (data) => { data.settings = { ...data.settings, ...value }; return data.settings; });
      return { body: out };
    }

    if (c === 'export' && method === 'GET') {
      const data = store.load(ws);
      const payload = { app: 'ai-prompt-laboratory', appVersion: APP_VERSION, exportedAt: new Date().toISOString(), workspace: ws, kind: data.kind, data };
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      return { body: payload, download: `prompt-lab_${ws}_${stamp}.json` };
    }

    if (c === 'import' && method === 'POST') {
      const mode = body?.mode === 'merge' ? 'merge' : 'replace';
      const { data: incoming, sourceKind } = sanitizeWorkspace(body?.data, ws);
      if (ws === 'main' && sourceKind === 'sample' && body?.allowSample !== true) {
        throw new HttpError(409, 'サンプルデータのファイルを実データへ取り込もうとしています。意図した操作であれば確認のうえ再実行してください。', { code: 'SAMPLE_TO_REAL' });
      }
      let result;
      if (mode === 'replace') {
        const saved = await store.replaceAll(ws, incoming, 'before-import');
        result = { mode, counts: countAll(saved), integrity: integrityReport(saved) };
      } else {
        result = await store.mutate(ws, (data) => {
          const added = {}, skipped = {};
          for (const col of DATA_COLLECTIONS) {
            const existing = new Set(data[col].map((x) => x.id));
            added[col] = 0; skipped[col] = 0;
            for (const r of incoming[col]) {
              if (existing.has(r.id)) { skipped[col]++; continue; }
              data[col].push(r); added[col]++;
            }
          }
          return { mode, added, skipped, integrity: integrityReport(data) };
        }, { backupReason: 'before-merge' });
      }
      return { body: result };
    }

    if (c === 'backups') {
      if (!d && method === 'GET') return { body: await store.listBackups(ws) };
      if (!d && method === 'POST') {
        const name = await store.createBackup(ws, 'manual');
        if (!name) throw new HttpError(404, 'バックアップ対象のデータがありません');
        return { status: 201, body: { name } };
      }
      if (d && e === 'restore' && method === 'POST') {
        const data = await store.restoreBackup(ws, d);
        return { body: { restored: d, counts: countAll(data), integrity: integrityReport(data) } };
      }
      if (d && e === 'download' && method === 'GET') {
        const p = store.backupPath(ws, d);
        return { body: JSON.parse(fs.readFileSync(p, 'utf8')), download: d };
      }
    }

    if (c === 'reset' && method === 'POST') {
      if (ws !== 'sample') throw new HttpError(403, '実データの初期化はできません(バックアップからの復元を利用してください)');
      const data = await store.replaceAll(ws, store.seedData(), 'before-reset');
      return { body: { counts: countAll(data) } };
    }

    if (c === 'llm' && d === 'complete' && method === 'POST') {
      const v = validate('runs', { ...body, inputText: body?.prompt, output: 'x', executedAt: new Date().toISOString() });
      if (body?.promptId) {
        const prompt = store.load(ws).prompts.find((p) => p.id === body.promptId);
        if (prompt?.sensitivity === 'confidential') throw new HttpError(403, '機密区分のプロンプトは外部APIへ送信できません');
      }
      const r = await complete({ provider: v.provider, model: v.model, system: v.systemText, prompt: v.inputText, settings: v.settings }, env);
      return { body: r };
    }

    if (COLLECTIONS.includes(c)) {
      if (!d && method === 'POST') {
        const value = validate(c, body);
        const rec = await store.mutate(ws, (data) => {
          applyRules(data, c, value, null);
          const now = new Date().toISOString();
          const created = { id: newId(c), ...value, createdAt: now, updatedAt: now };
          data[c].push(created);
          if (c === 'versions') { const p = find(data, 'prompts', value.promptId); if (p) p.updatedAt = now; }
          return created;
        });
        return { status: 201, body: rec };
      }
      if (d && !ID_RE.test(d)) throw new HttpError(400, 'IDが不正です');
      if (d && method === 'PUT') {
        const value = validate(c, body);
        const rec = await store.mutate(ws, (data) => {
          const existing = find(data, c, d);
          if (!existing) throw new HttpError(404, '対象が見つかりません');
          applyRules(data, c, value, existing);
          Object.assign(existing, value, { updatedAt: new Date().toISOString() });
          return existing;
        });
        return { body: rec };
      }
      if (d && method === 'DELETE') {
        const cascade = url.searchParams.get('cascade') === '1';
        const rec = await store.mutate(ws, (data) => applyDelete(data, c, d, cascade), { backupReason: `before-delete-${c}` });
        return { body: { deleted: rec.id } };
      }
    }
    throw new HttpError(404, 'APIが見つかりません');
  };
}

function countAll(data) {
  return Object.fromEntries(DATA_COLLECTIONS.map((c) => [c, data[c].length]));
}

export { HttpError, ValidationError, StoreError, ProviderError, Store };
