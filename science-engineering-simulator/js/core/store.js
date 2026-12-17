/*
 * store.js  利用者データの保存・エクスポート・インポート・バックアップ・復元
 *   - 保存先はブラウザの localStorage(サーバ送信なし)。利用不可時はメモリ保存に切替。
 *   - 破壊的操作(インポート・復元・全消去)の前に必ず自動バックアップを作成する。
 *   - サンプルデータ(origin: 'sample')と利用者データ(origin: 'user')を区別して保持する。
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  const SCHEMA = 'ses-userdata';
  const VERSION = 1;
  const KEY = 'ses.state.v1';
  const BACKUP_KEY = 'ses.backups.v1';
  const MAX_BACKUPS = 10;
  const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
  const MAX_NOTE = 20000;
  const MAX_NAME = 100;

  function emptyState() {
    return { schema: SCHEMA, version: VERSION, savedAt: null,
      settings: { theme: 'auto', autoRun: true, animSpeed: 1 },
      lastExperiment: null, tab: 'theory', recent: [], params: {}, presets: [], notes: {} };
  }

  function memoryStorage() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }

  function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /**
   * データ構造を検証・正規化する(インポートと読込の共通処理)。
   * 不正な項目は捨て、捨てた理由を issues に記録する。致命的な場合は例外。
   */
  function sanitize(obj, registry) {
    const issues = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('JSON の最上位がオブジェクトではありません');
    if (obj.schema !== SCHEMA) throw new Error('このアプリのデータ形式ではありません(schema が "' + SCHEMA + '" ではない)');
    if (typeof obj.version !== 'number' || obj.version > VERSION) throw new Error('対応していないバージョンです(version=' + obj.version + '、対応: ' + VERSION + ' 以下)');
    const out = emptyState();
    const isSampleFile = obj.dataKind === 'sample';
    const s = obj.settings || {};
    if (['auto', 'light', 'dark'].includes(s.theme)) out.settings.theme = s.theme;
    if (typeof s.autoRun === 'boolean') out.settings.autoRun = s.autoRun;
    if ([0.25, 0.5, 1, 2, 4].includes(s.animSpeed)) out.settings.animSpeed = s.animSpeed;
    const known = (id) => registry && registry.get(id);
    if (typeof obj.lastExperiment === 'string' && known(obj.lastExperiment)) out.lastExperiment = obj.lastExperiment;
    if (typeof obj.tab === 'string') out.tab = obj.tab;
    if (Array.isArray(obj.recent)) out.recent = obj.recent.filter((id) => typeof id === 'string' && known(id)).slice(0, 20);
    if (obj.params && typeof obj.params === 'object') {
      for (const [id, p] of Object.entries(obj.params)) {
        const exp = known(id); if (!exp) { issues.push('未知の実験 "' + id + '" のパラメータを無視しました'); continue; }
        const v = SES.registry.validateParams(exp, p);
        const clean = {}; for (const d of exp.params) if (!v.errors[d.key]) clean[d.key] = v.values[d.key];
        if (Object.keys(v.errors).length) issues.push(exp.title + ':不正なパラメータ ' + Object.keys(v.errors).join(', ') + ' を既定値に戻しました');
        out.params[id] = clean;
      }
    }
    if (Array.isArray(obj.presets)) {
      for (const pr of obj.presets) {
        if (!pr || typeof pr !== 'object' || typeof pr.name !== 'string' || !known(pr.expId)) { issues.push('不正な保存条件を1件無視しました'); continue; }
        const exp = known(pr.expId); const v = SES.registry.validateParams(exp, pr.params || {});
        if (!v.ok) { issues.push('保存条件「' + pr.name.slice(0, 30) + '」は不正な値を含むため無視しました'); continue; }
        out.presets.push({ id: typeof pr.id === 'string' ? pr.id : uid(), expId: pr.expId, name: pr.name.slice(0, MAX_NAME),
          params: v.values, createdAt: typeof pr.createdAt === 'string' ? pr.createdAt : new Date().toISOString(),
          origin: isSampleFile || pr.origin === 'sample' ? 'sample' : 'user', note: typeof pr.note === 'string' ? pr.note.slice(0, 500) : '' });
      }
    }
    if (obj.notes && typeof obj.notes === 'object') {
      for (const [id, n] of Object.entries(obj.notes)) { if (known(id) && typeof n === 'string') out.notes[id] = n.slice(0, MAX_NOTE); }
    }
    return { state: out, issues, isSampleFile };
  }

  function createStore(storage, registry) {
    let backend = storage; let persistent = true;
    try { const k = '__ses_test__'; backend.setItem(k, '1'); backend.removeItem(k); } catch (e) { backend = memoryStorage(); persistent = false; }
    let state = emptyState(); const notices = [];

    function readBackups() { try { const a = JSON.parse(backend.getItem(BACKUP_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
    function writeBackups(a) { backend.setItem(BACKUP_KEY, JSON.stringify(a)); }

    const api = {
      get state() { return state; },
      get persistent() { return persistent; },
      notices,
      load() {
        const raw = backend.getItem(KEY);
        if (!raw) { state = emptyState(); return state; }
        try { const r = sanitize(JSON.parse(raw), registry); state = r.state; if (r.issues.length) notices.push(...r.issues); }
        catch (e) {
          // 破損データは消さずに退避してから初期状態で起動する
          const k = 'ses.corrupt.' + Date.now(); try { backend.setItem(k, raw); } catch (e2) { /* 容量不足時は退避できない */ }
          notices.push('保存データを読み込めませんでした(' + e.message + ')。元データは ' + k + ' に退避し、初期状態で起動しました。');
          state = emptyState();
        }
        return state;
      },
      save() {
        state.savedAt = new Date().toISOString();
        try { backend.setItem(KEY, JSON.stringify(state)); return true; }
        catch (e) { notices.push('保存に失敗しました(' + e.message + ')。データをエクスポートしてください。'); return false; }
      },
      update(fn) { fn(state); return api.save(); },
      /** エクスポート用 JSON 文字列(利用者データ) */
      exportJSON() {
        const data = JSON.parse(JSON.stringify(state));
        data.exportedAt = new Date().toISOString(); data.dataKind = 'user'; data.app = 'Science & Engineering Simulator';
        return JSON.stringify(data, null, 2);
      },
      /** バックアップ作成。reason は日本語の説明 */
      backup(reason) {
        const list = readBackups();
        const entry = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(), reason, data: JSON.parse(JSON.stringify(state)) };
        list.unshift(entry); while (list.length > MAX_BACKUPS) list.pop();
        try { writeBackups(list); } catch (e) { notices.push('バックアップの保存に失敗しました: ' + e.message); return null; }
        return entry;
      },
      listBackups() { return readBackups().map((b) => ({ id: b.id, createdAt: b.createdAt, reason: b.reason, presets: (b.data.presets || []).length, notes: Object.keys(b.data.notes || {}).length })); },
      restoreBackup(id) {
        const b = readBackups().find((x) => x.id === id); if (!b) throw new Error('バックアップが見つかりません');
        api.backup('復元前の自動バックアップ');
        const r = sanitize(b.data, registry); state = r.state; api.save(); return r;
      },
      deleteBackup(id) { writeBackups(readBackups().filter((b) => b.id !== id)); },
      /**
       * インポート。mode='merge'(保存条件・メモを追加)/ 'replace'(置換)。
       * いずれも実行前に自動バックアップを作る。
       */
      importJSON(text, mode = 'merge') {
        if (typeof text !== 'string') throw new Error('入力が文字列ではありません');
        if (text.length > MAX_IMPORT_BYTES) throw new Error('ファイルが大きすぎます(上限 5 MB)');
        let obj; try { obj = JSON.parse(text); } catch (e) { throw new Error('JSON として解析できません: ' + e.message); }
        const r = sanitize(obj, registry);
        const bk = api.backup(mode === 'replace' ? 'インポート(置換)前の自動バックアップ' : 'インポート(追加)前の自動バックアップ');
        if (mode === 'replace') { state = r.state; }
        else {
          const ids = new Set(state.presets.map((p) => p.id));
          let added = 0;
          for (const pr of r.state.presets) { if (ids.has(pr.id)) pr.id = uid(); state.presets.push(pr); added++; }
          for (const [id, n] of Object.entries(r.state.notes)) {
            if (!state.notes[id]) state.notes[id] = n;
            else if (state.notes[id] !== n) state.notes[id] = state.notes[id] + '\n\n--- インポートしたメモ ---\n' + n;
          }
          r.added = added;
        }
        api.save();
        return Object.assign(r, { backupId: bk && bk.id });
      },
      /** 全データ初期化(バックアップ後) */
      resetAll() { const bk = api.backup('初期化前の自動バックアップ'); state = emptyState(); api.save(); return bk; },
      addPreset(expId, name, params) {
        const nm = String(name || '').trim().slice(0, MAX_NAME); if (!nm) throw new Error('名前を入力してください');
        const pr = { id: uid(), expId, name: nm, params: JSON.parse(JSON.stringify(params)), createdAt: new Date().toISOString(), origin: 'user', note: '' };
        state.presets.push(pr); api.save(); return pr;
      },
      deletePreset(id) { const before = state.presets.length; api.backup('保存条件の削除前の自動バックアップ'); state.presets = state.presets.filter((p) => p.id !== id); api.save(); return before !== state.presets.length; },
    };
    return api;
  }

  SES.store = { createStore, sanitize, emptyState, memoryStorage, SCHEMA, VERSION, KEY, BACKUP_KEY, MAX_BACKUPS };
  if (typeof module === 'object' && module.exports) module.exports = SES.store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
