/*
 * 保存・エクスポート・インポート・バックアップ
 * 保存先はブラウザの localStorage(外部送信なし)。
 *
 * データ構造(schemaVersion 1):
 * {
 *   schemaVersion: 1,
 *   settings: { theme: 'system'|'light'|'dark', speed: 1-10, lastSim: id, lastTab: 'sim'|'learn'|'quiz' },
 *   inputs:   { [simId]: 入力条件 },          // 最後に使用した入力
 *   positions:{ [simId]: フレーム番号 },
 *   presets:  { [simId]: [{ name, input, createdAt }] },   // ユーザーが保存した「マイデータ」
 *   quiz:     { [simId]: { [問題番号]: { choice, correct, at } } },
 *   updatedAt: ISO 文字列
 * }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.storage = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KEY = 'cs-visual-lab:v1';
  var BACKUP_KEY = 'cs-visual-lab:v1:backups';
  var SCHEMA = 1;
  var MAX_BACKUPS = 5;
  var APP = 'cs-visual-lab';

  function empty() {
    return { schemaVersion: SCHEMA, settings: { theme: 'system', speed: 5, lastSim: null, lastTab: 'sim' }, inputs: {}, positions: {}, presets: {}, quiz: {}, updatedAt: null };
  }

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }

  /** 構造を検証し、不正な部分を取り除いた安全なデータを返す */
  function sanitize(d) {
    var e = empty(), errors = [];
    if (!isObj(d)) return { data: e, errors: ['データがオブジェクトではありません。'] };
    if (d.schemaVersion !== SCHEMA) errors.push('対応していないデータ形式のバージョンです(' + d.schemaVersion + ')。');
    if (isObj(d.settings)) {
      if (['system', 'light', 'dark'].indexOf(d.settings.theme) >= 0) e.settings.theme = d.settings.theme;
      if (Number.isInteger(d.settings.speed) && d.settings.speed >= 1 && d.settings.speed <= 10) e.settings.speed = d.settings.speed;
      if (typeof d.settings.lastSim === 'string' && d.settings.lastSim.length < 40) e.settings.lastSim = d.settings.lastSim;
      if (['sim', 'learn', 'quiz'].indexOf(d.settings.lastTab) >= 0) e.settings.lastTab = d.settings.lastTab;
    }
    function cleanInput(x) {
      if (!isObj(x)) return null;
      var o = {};
      Object.keys(x).forEach(function (k) {
        var v = x[k];
        if (k.length > 40) return;
        if (typeof v === 'string' && v.length <= 20000) o[k] = v;
        else if (typeof v === 'number' && isFinite(v)) o[k] = v;
        else if (typeof v === 'boolean') o[k] = v;
      });
      return o;
    }
    if (isObj(d.inputs)) Object.keys(d.inputs).forEach(function (k) { var c = cleanInput(d.inputs[k]); if (c) e.inputs[k] = c; });
    if (isObj(d.positions)) Object.keys(d.positions).forEach(function (k) { if (Number.isInteger(d.positions[k]) && d.positions[k] >= 0) e.positions[k] = d.positions[k]; });
    if (isObj(d.presets)) Object.keys(d.presets).forEach(function (k) {
      if (!Array.isArray(d.presets[k])) return;
      e.presets[k] = d.presets[k].filter(function (p) { return isObj(p) && typeof p.name === 'string' && p.name.length <= 60 && isObj(p.input); })
        .slice(0, 50).map(function (p) { return { name: p.name, input: cleanInput(p.input), createdAt: typeof p.createdAt === 'string' ? p.createdAt : null }; });
    });
    if (isObj(d.quiz)) Object.keys(d.quiz).forEach(function (k) {
      if (!isObj(d.quiz[k])) return;
      var q = {};
      Object.keys(d.quiz[k]).forEach(function (i) {
        var a = d.quiz[k][i];
        if (/^\d+$/.test(i) && isObj(a) && Number.isInteger(a.choice) && typeof a.correct === 'boolean') q[i] = { choice: a.choice, correct: a.correct, at: typeof a.at === 'string' ? a.at : null };
      });
      e.quiz[k] = q;
    });
    e.updatedAt = typeof d.updatedAt === 'string' ? d.updatedAt : null;
    return { data: e, errors: errors };
  }

  function Store(backend) {
    this.backend = backend || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.available = true;
    this.data = this._read();
  }
  Store.prototype._read = function () {
    try {
      var raw = this.backend.getItem(KEY);
      if (!raw) return empty();
      var s = sanitize(JSON.parse(raw));
      return s.errors.length ? empty() : s.data;
    } catch (e) {
      this.available = !!this.backend;
      this.loadError = '保存データを読み込めませんでした(破損の可能性)。初期状態で起動しました。';
      return empty();
    }
  };
  Store.prototype.save = function () {
    this.data.updatedAt = new Date().toISOString();
    try { this.backend.setItem(KEY, JSON.stringify(this.data)); return true; }
    catch (e) { this.available = false; return false; }
  };
  Store.prototype.get = function () { return this.data; };

  /* --- バックアップ(最大5世代) --- */
  Store.prototype.backups = function () {
    try { var b = JSON.parse(this.backend.getItem(BACKUP_KEY) || '[]'); return Array.isArray(b) ? b : []; } catch (e) { return []; }
  };
  Store.prototype.backup = function (reason) {
    var list = this.backups();
    list.unshift({ at: new Date().toISOString(), reason: reason, data: JSON.parse(JSON.stringify(this.data)) });
    list = list.slice(0, MAX_BACKUPS);
    try { this.backend.setItem(BACKUP_KEY, JSON.stringify(list)); return true; } catch (e) { return false; }
  };
  Store.prototype.restoreBackup = function (i) {
    var list = this.backups();
    if (!list[i]) return { ok: false, error: '指定したバックアップがありません。' };
    var s = sanitize(list[i].data);
    if (s.errors.length) return { ok: false, error: s.errors.join(' ') };
    this.backup('復元前の自動バックアップ');
    this.data = s.data;
    this.save();
    return { ok: true };
  };

  /* --- エクスポート / インポート --- */
  Store.prototype.exportJson = function () {
    return JSON.stringify({ app: APP, kind: 'user-data', isSample: false, schemaVersion: SCHEMA, exportedAt: new Date().toISOString(), data: this.data }, null, 2);
  };
  /** 戻り値 { ok, error?, warnings?, isSample? }。成功時は直前の状態をバックアップしてから置き換える */
  Store.prototype.importJson = function (text, mode) {
    var obj;
    try { obj = JSON.parse(text); } catch (e) { return { ok: false, error: 'JSON として読み込めません: ' + e.message }; }
    if (!isObj(obj) || obj.app !== APP) return { ok: false, error: 'CS Visual Laboratory のエクスポートファイルではありません(app 項目が一致しません)。' };
    if (obj.kind !== 'user-data') return { ok: false, error: 'ファイルの種類(kind)が user-data ではありません。' };
    if (obj.schemaVersion !== SCHEMA) return { ok: false, error: 'データ形式のバージョン ' + obj.schemaVersion + ' には対応していません(対応: ' + SCHEMA + ')。' };
    var s = sanitize(obj.data);
    if (s.errors.length) return { ok: false, error: s.errors.join(' ') };
    this.backup('インポート前の自動バックアップ');
    if (mode === 'merge') {
      var cur = this.data, inc = s.data;
      Object.keys(inc.presets).forEach(function (k) {
        cur.presets[k] = (cur.presets[k] || []).concat(inc.presets[k].filter(function (p) {
          return !(cur.presets[k] || []).some(function (q) { return q.name === p.name; });
        })).slice(0, 50);
      });
      Object.keys(inc.quiz).forEach(function (k) { cur.quiz[k] = Object.assign({}, cur.quiz[k] || {}, inc.quiz[k]); });
      Object.keys(inc.inputs).forEach(function (k) { cur.inputs[k] = inc.inputs[k]; });
    } else {
      this.data = s.data;
    }
    this.save();
    return { ok: true, isSample: obj.isSample === true };
  };
  Store.prototype.clearAll = function () {
    this.backup('全データ初期化前の自動バックアップ');
    this.data = empty();
    this.save();
  };

  return { Store: Store, sanitize: sanitize, empty: empty, KEY: KEY, BACKUP_KEY: BACKUP_KEY, SCHEMA: SCHEMA, APP: APP };
}));
