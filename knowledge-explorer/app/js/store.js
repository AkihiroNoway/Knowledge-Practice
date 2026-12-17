// 永続化(localStorage 互換の Storage を注入可能)・自動バックアップ・復元
import { validateData, countData, nowIso, deepClone } from './model.js';

export const KEYS = Object.freeze({
  data: 'knowledge-explorer:v1:data',
  backups: 'knowledge-explorer:v1:backups',
  ui: 'knowledge-explorer:v1:ui',
  quarantine: 'knowledge-explorer:v1:quarantine',
});

export class StoreError extends Error {}

export function createStore(storage, { maxBackups = 10, keys = KEYS } = {}) {
  if (!storage) throw new StoreError('ストレージが利用できません');

  function readJson(key) {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined) return { raw: null, value: null };
    try {
      return { raw, value: JSON.parse(raw) };
    } catch (e) {
      return { raw, value: undefined, error: e };
    }
  }

  function write(key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: isQuota(e) ? '保存容量の上限に達しました。古いバックアップを削除するか、データをエクスポートしてください。' : `保存に失敗しました: ${e.message}` };
    }
  }

  function isQuota(e) {
    return e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);
  }

  // 読み込み:壊れたデータは削除せず隔離キーへ退避してから空状態を返す
  function load() {
    const { raw, value, error } = readJson(keys.data);
    if (raw === null) return { status: 'empty', data: null };
    if (error) {
      quarantine(raw, `JSON 解析エラー: ${error.message}`);
      return { status: 'corrupt', data: null, errors: [`保存データが破損していました(退避済み): ${error.message}`] };
    }
    const res = validateData(value);
    if (!res.data) {
      quarantine(raw, res.errors.join(' / '));
      return { status: 'corrupt', data: null, errors: res.errors };
    }
    return { status: 'ok', data: res.data, warnings: res.warnings };
  }

  function quarantine(raw, reason) {
    try {
      storage.setItem(keys.quarantine, JSON.stringify({ savedAt: nowIso(), reason, raw }));
    } catch {
      /* 退避自体が容量不足の場合は元データを残したまま何もしない */
    }
  }

  function getQuarantine() {
    return readJson(keys.quarantine).value || null;
  }

  function save(data) {
    const d = { ...data, meta: { ...data.meta, updatedAt: nowIso() } };
    const res = write(keys.data, d);
    if (res.ok) data.meta.updatedAt = d.meta.updatedAt;
    return res;
  }

  function listBackups() {
    const { value } = readJson(keys.backups);
    return Array.isArray(value) ? value : [];
  }

  function backupSummaries() {
    return listBackups().map(({ data, ...rest }) => rest);
  }

  // 重要な変更の直前に呼ぶ。容量不足時は古いものから削って再試行する
  function createBackup(data, reason = '手動バックアップ') {
    const entry = {
      id: `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: nowIso(),
      reason,
      counts: countData(data),
      data: deepClone(data),
    };
    const existing = listBackups();
    let list = [entry, ...existing].slice(0, maxBackups);
    while (list.length) {
      const res = write(keys.backups, list);
      if (res.ok) return { ok: true, entry, dropped: existing.length + 1 - list.length };
      if (list.length === 1) return { ok: false, error: res.error };
      list = list.slice(0, -1);
    }
    return { ok: false, error: 'バックアップを保存できません' };
  }

  function getBackup(id) {
    return listBackups().find((b) => b.id === id) || null;
  }

  function deleteBackup(id) {
    const list = listBackups().filter((b) => b.id !== id);
    return write(keys.backups, list);
  }

  // 復元:現在のデータを自動バックアップしてから置き換える
  function restoreBackup(id, currentData) {
    const b = getBackup(id);
    if (!b) return { ok: false, error: '指定のバックアップが見つかりません' };
    const res = validateData(b.data);
    if (!res.data) return { ok: false, error: `バックアップが破損しています: ${res.errors.join(' / ')}` };
    if (currentData) {
      const bk = createBackup(currentData, `復元前の自動バックアップ(${b.createdAt} の復元)`);
      if (!bk.ok) return { ok: false, error: `復元前のバックアップに失敗したため中止しました: ${bk.error}` };
    }
    const sv = save(res.data);
    if (!sv.ok) return sv;
    return { ok: true, data: res.data };
  }

  function loadUi() {
    const { value } = readJson(keys.ui);
    return value && typeof value === 'object' ? value : {};
  }

  function saveUi(ui) {
    return write(keys.ui, ui);
  }

  function usageBytes() {
    let n = 0;
    for (const k of Object.values(keys)) {
      const v = storage.getItem(k);
      if (v) n += v.length * 2;
    }
    return n;
  }

  return { maxBackups, load, save, createBackup, listBackups, backupSummaries, getBackup, deleteBackup, restoreBackup, loadUi, saveUi, getQuarantine, usageBytes, keys };
}

// テスト・非ブラウザ環境用の Storage 互換実装
export class MemoryStorage {
  constructor(quotaChars = Infinity) { this.map = new Map(); this.quotaChars = quotaChars; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    const s = String(v);
    let total = s.length;
    for (const [kk, vv] of this.map) if (kk !== k) total += vv.length;
    if (total > this.quotaChars) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
    this.map.set(k, s);
  }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
  get length() { return this.map.size; }
}
