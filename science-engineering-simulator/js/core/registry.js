/*
 * registry.js  実験定義の登録・取得と、実験定義で共通に使う補助関数
 */
(function (global) {
  'use strict';
  const SES = global.SES || (global.SES = {});

  const CATEGORIES = [
    { id: 'vibration', label: '振動・力学' },
    { id: 'vehicle', label: '車両工学' },
    { id: 'wave', label: '信号・波動' },
    { id: 'thermal', label: '熱・エネルギー' },
    { id: 'em', label: '電磁気' },
    { id: 'stat', label: '確率・統計' },
    { id: 'numerical', label: '数値解析・最適化' },
  ];

  const REQUIRED = ['id', 'title', 'category', 'summary', 'params', 'theory', 'assumptions', 'conditions', 'verification', 'limits', 'applications', 'exercises', 'compute'];

  const list = [];
  const byId = {};

  function define(exp) {
    for (const k of REQUIRED) if (!(k in exp)) throw new Error('実験定義 ' + (exp.id || '?') + ' に ' + k + ' がありません');
    if (byId[exp.id]) throw new Error('実験IDが重複しています: ' + exp.id);
    if (!CATEGORIES.some((c) => c.id === exp.category)) throw new Error('未知のカテゴリ: ' + exp.category);
    exp.presets = exp.presets || [];
    exp.tags = exp.tags || [];
    exp.order = exp.order || list.length + 1;
    list.push(exp); byId[exp.id] = exp;
    list.sort((a, b) => a.order - b.order);
    return exp;
  }

  function defaults(exp) { const p = {}; for (const d of exp.params) p[d.key] = d.default; return p; }

  /** パラメータ値の検証。{errors:{key:msg}, warnings:[msg], values} を返す */
  function validateParams(exp, raw) {
    const errors = {}; const values = {};
    for (const d of exp.params) {
      let v = raw && Object.prototype.hasOwnProperty.call(raw, d.key) ? raw[d.key] : d.default;
      if (d.type === 'select') {
        if (!d.options.some((o) => o.value === v)) { errors[d.key] = '選択肢にない値です'; v = d.default; }
      } else if (d.type === 'bool') {
        v = v === true || v === 'true';
      } else {
        if (typeof v === 'string') v = v.trim() === '' ? NaN : Number(v);
        if (typeof v !== 'number' || !Number.isFinite(v)) errors[d.key] = '数値を入力してください';
        else if (d.integer && !Number.isInteger(v)) errors[d.key] = '整数を入力してください';
        else if (v < d.min || v > d.max) errors[d.key] = d.min + ' 以上 ' + d.max + ' 以下で入力してください';
      }
      values[d.key] = v;
    }
    let warnings = [];
    if (!Object.keys(errors).length && exp.validate) {
      const r = exp.validate(values) || {};
      Object.assign(errors, r.errors || {});
      warnings = r.warnings || [];
    }
    return { errors, warnings, values, ok: Object.keys(errors).length === 0 };
  }

  /** 実行時の可視判定(showIf) */
  function isVisible(d, p) { return !d.showIf || d.showIf(p); }

  // ---- 共通補助 ----
  /** 解析解と数値解の比較チェック項目を作る。kind='abs'|'rel' */
  function check(label, analytic, numeric, tol, opts = {}) {
    const kind = opts.kind || 'rel';
    let err;
    if (kind === 'rel') err = Math.abs(numeric - analytic) / Math.max(Math.abs(analytic), opts.floor || 1e-300);
    else err = Math.abs(numeric - analytic);
    if (!Number.isFinite(err)) err = Infinity;
    return { label, analytic, numeric, error: err, kind, tol, unit: opts.unit || '', pass: err <= tol, note: opts.note || '' };
  }
  /** 誤差列だけのチェック(解析値・数値を持たない) */
  function checkValue(label, value, tol, opts = {}) {
    const err = Number.isFinite(value) ? Math.abs(value) : Infinity;
    return { label, analytic: null, numeric: null, error: err, kind: opts.kind || 'abs', tol, unit: opts.unit || '', pass: err <= tol, note: opts.note || '' };
  }
  function fmt(v, digits = 4) {
    if (v === null || v === undefined) return '—';
    if (typeof v === 'string') return v;
    if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : (v > 0 ? '∞' : '−∞');
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e5 || a < 1e-3) { const s = v.toExponential(digits - 1); return s.replace(/e\+?(-?)(\d+)/, (m, sg, e) => '×10^' + (sg === '-' ? '−' : '') + e); }
    return Number(v.toPrecision(digits)).toString();
  }
  /** 時系列を間引く(描画・CSV用) */
  function decimate(arr, maxN) { if (arr.length <= maxN) return arr; const s = Math.ceil(arr.length / maxN); const o = []; for (let i = 0; i < arr.length; i += s) o.push(arr[i]); if ((arr.length - 1) % s) o.push(arr[arr.length - 1]); return o; }
  /** 解法選択肢 */
  function methodOptions(keys) { const M = SES.num.ODE_METHODS; return keys.map((k) => ({ value: k, label: M[k].label })); }

  SES.registry = { CATEGORIES, list, byId, define, get: (id) => byId[id], defaults, validateParams, isVisible };
  SES.util = { check, checkValue, fmt, decimate, methodOptions };
  if (typeof module === 'object' && module.exports) module.exports = { registry: SES.registry, util: SES.util };
})(typeof globalThis !== 'undefined' ? globalThis : this);
