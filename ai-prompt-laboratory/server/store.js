// JSON ファイルによるワークスペース永続化
// - 書き込みは一時ファイル + fsync + rename による原子的置換
// - 重要操作(削除・インポート・復元・初期化)の前と、日ごとの初回更新前に自動バックアップ
// - 読み込み失敗時は既存ファイルを上書きせず、読み取り専用の障害状態にする
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { SCHEMA_VERSION, DEFAULT_CRITERIA, DEFAULT_SETTINGS } from '../public/js/core/constants.js';

export const WORKSPACES = {
  main: { id: 'main', label: '実データ', kind: 'real' },
  sample: { id: 'sample', label: 'サンプル', kind: 'sample' },
};
const MAX_BACKUPS = 50;
const COLLECTION_PREFIX = { prompts: 'p', versions: 'v', experiments: 'x', runs: 'r', rubrics: 'rb', evaluations: 'ev', blindSessions: 'bs' };
export const DATA_COLLECTIONS = Object.keys(COLLECTION_PREFIX);

export class StoreError extends Error {
  constructor(message, status = 500, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

export function newId(collection) {
  const prefix = COLLECTION_PREFIX[collection] || 'id';
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
}

export function defaultRubric(now = new Date().toISOString()) {
  return {
    id: 'rb_default',
    name: '標準ルーブリック(7観点・5段階)',
    description: '正確性・指示遵守・網羅性・論理性・実用性・成果物完成度・再現性を1〜5で評価する。再現性は同条件の複数出力を見て判断し、判断できない場合は空欄にする。',
    scaleMin: 1,
    scaleMax: 5,
    criteria: structuredClone(DEFAULT_CRITERIA),
    createdAt: now,
    updatedAt: now,
  };
}

export function emptyWorkspace(ws) {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    workspace: ws,
    kind: WORKSPACES[ws]?.kind ?? 'real',
    createdAt: now,
    updatedAt: now,
    settings: DEFAULT_SETTINGS(),
    prompts: [], versions: [], experiments: [], runs: [],
    rubrics: [defaultRubric(now)], evaluations: [], blindSessions: [],
  };
}

/** 構造の補完とスキーマ移行(将来の版上げ用フック) */
export function migrate(data, ws) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new StoreError('データ形式が不正です', 400);
  if (data.schemaVersion && data.schemaVersion > SCHEMA_VERSION) {
    throw new StoreError(`このアプリより新しいデータ形式です(schemaVersion=${data.schemaVersion})`, 400);
  }
  const base = emptyWorkspace(ws);
  const out = { ...base, ...data, workspace: ws, kind: base.kind, schemaVersion: SCHEMA_VERSION };
  for (const c of DATA_COLLECTIONS) {
    if (!Array.isArray(out[c])) out[c] = [];
  }
  out.settings = { ...DEFAULT_SETTINGS(), ...(data.settings || {}) };
  if (!out.rubrics.length) out.rubrics = [defaultRubric()];
  return out;
}

export class Store {
  constructor(dataDir, { seedFile } = {}) {
    this.dataDir = dataDir;
    this.seedFile = seedFile;
    this.cache = new Map();   // ws -> data
    this.errors = new Map();  // ws -> {message, file}
    this.queue = new Map();   // ws -> Promise(直列化)
    this.lastDailyBackup = new Map();
    fs.mkdirSync(path.join(dataDir, 'workspaces'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  }

  assertWs(ws) {
    if (!Object.hasOwn(WORKSPACES, ws)) throw new StoreError('不明なワークスペースです', 404);
  }

  file(ws) { this.assertWs(ws); return path.join(this.dataDir, 'workspaces', `${ws}.json`); }
  backupDir(ws) { this.assertWs(ws); return path.join(this.dataDir, 'backups', ws); }

  /** ワークスペースを読み込む(キャッシュ)。存在しなければ初期化(サンプルはシードから生成) */
  load(ws) {
    this.assertWs(ws);
    if (this.cache.has(ws)) return this.cache.get(ws);
    const file = this.file(ws);
    if (!fs.existsSync(file)) {
      const init = ws === 'sample' ? this.seedData() : emptyWorkspace(ws);
      this.writeFileAtomic(file, init);
      this.cache.set(ws, init);
      return init;
    }
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const data = migrate(JSON.parse(raw), ws);
      this.cache.set(ws, data);
      this.errors.delete(ws);
      return data;
    } catch (e) {
      // 既存ファイルは保持し、書き込みを止める
      this.errors.set(ws, { message: `データファイルを読み込めません: ${e.message}`, file });
      throw new StoreError(this.errors.get(ws).message, 503, { code: 'DATA_CORRUPT' });
    }
  }

  status(ws) {
    this.assertWs(ws);
    if (!this.cache.has(ws) && !this.errors.has(ws)) { try { this.load(ws); } catch { /* 状態に反映済み */ } }
    return this.errors.get(ws) || null;
  }

  seedData() {
    let data = emptyWorkspace('sample');
    if (this.seedFile && fs.existsSync(this.seedFile)) {
      data = migrate(JSON.parse(fs.readFileSync(this.seedFile, 'utf8')), 'sample');
    }
    data.kind = 'sample';
    data.updatedAt = new Date().toISOString();
    return data;
  }

  writeFileAtomic(file, data) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    const json = JSON.stringify(data, null, 2);
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, json);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  }

  /** 直列化された変更。fn(data) は data を直接変更し、戻り値を返す */
  async mutate(ws, fn, { backupReason } = {}) {
    this.assertWs(ws);
    const prev = this.queue.get(ws) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    this.queue.set(ws, prev.then(() => next));
    await prev;
    try {
      if (this.errors.has(ws)) throw new StoreError(this.errors.get(ws).message + '(バックアップから復元してください)', 503, { code: 'DATA_CORRUPT' });
      const data = this.load(ws);
      const today = new Date().toISOString().slice(0, 10);
      if (backupReason) await this.createBackup(ws, backupReason);
      else if (this.lastDailyBackup.get(ws) !== today && fs.existsSync(this.file(ws))) {
        const existing = await this.listBackups(ws);
        if (!existing.some((b) => b.reason === 'daily' && b.createdAt.slice(0, 10) === today)) await this.createBackup(ws, 'daily');
        this.lastDailyBackup.set(ws, today);
      }
      const work = structuredClone(data);
      const result = await fn(work);
      work.updatedAt = new Date().toISOString();
      this.writeFileAtomic(this.file(ws), work);
      this.cache.set(ws, work);
      return result;
    } finally {
      release();
    }
  }

  async createBackup(ws, reason = 'manual') {
    const dir = this.backupDir(ws);
    await fsp.mkdir(dir, { recursive: true });
    const src = this.file(ws);
    if (!fs.existsSync(src)) return null;
    const safeReason = String(reason).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30) || 'manual';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${stamp}_${safeReason}_${crypto.randomBytes(2).toString('hex')}.json`;
    await fsp.copyFile(src, path.join(dir, name));
    await this.pruneBackups(ws);
    return name;
  }

  async listBackups(ws) {
    const dir = this.backupDir(ws);
    if (!fs.existsSync(dir)) return [];
    const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      const st = await fsp.stat(path.join(dir, f));
      const m = f.match(/^(.+?)_([A-Za-z0-9-]+?)_[0-9a-f]{4}\.json$/);
      out.push({ name: f, size: st.size, createdAt: st.mtime.toISOString(), reason: m ? m[2] : 'unknown' });
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  async pruneBackups(ws) {
    const list = await this.listBackups(ws);
    // 障害時退避(corrupt)は自動削除しない
    const removable = list.filter((b) => b.reason !== 'corrupt');
    for (const b of removable.slice(MAX_BACKUPS)) await fsp.unlink(path.join(this.backupDir(ws), b.name));
  }

  backupPath(ws, name) {
    if (!/^[A-Za-z0-9_\-]+\.json$/.test(name)) throw new StoreError('バックアップ名が不正です', 400);
    const p = path.join(this.backupDir(ws), name);
    if (!fs.existsSync(p)) throw new StoreError('バックアップが見つかりません', 404);
    return p;
  }

  /** データ全体を置き換える(インポート・復元・初期化)。置換前に必ずバックアップを作成 */
  async replaceAll(ws, newData, reason) {
    const data = migrate(newData, ws);
    this.assertWs(ws);
    const prev = this.queue.get(ws) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    this.queue.set(ws, prev.then(() => next));
    await prev;
    try {
      if (this.errors.has(ws)) await this.createBackup(ws, 'corrupt');
      else await this.createBackup(ws, reason);
      data.updatedAt = new Date().toISOString();
      this.writeFileAtomic(this.file(ws), data);
      this.cache.set(ws, data);
      this.errors.delete(ws);
      return data;
    } finally { release(); }
  }

  async restoreBackup(ws, name) {
    const p = this.backupPath(ws, name);
    let parsed;
    try { parsed = JSON.parse(await fsp.readFile(p, 'utf8')); }
    catch (e) { throw new StoreError(`バックアップを読み込めません: ${e.message}`, 400); }
    return this.replaceAll(ws, parsed, 'before-restore');
  }
}
