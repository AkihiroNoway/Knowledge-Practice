/*
 * 探索アルゴリズム(線形探索・二分探索)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.searching = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ALGORITHMS = {
    linear: { label: '線形探索', complexity: 'O(n)' },
    binary: { label: '二分探索', complexity: 'O(log n)' }
  };
  var MAX_N = 64;

  function parseList(text) {
    var tokens = String(text == null ? '' : text).split(/[\s,、]+/).filter(function (t) { return t !== ''; });
    var values = [], bad = [];
    tokens.forEach(function (t) { if (/^-?\d+$/.test(t)) values.push(Number(t)); else bad.push(t); });
    return { values: values, bad: bad };
  }
  function isSortedAsc(a) { for (var i = 1; i < a.length; i++) if (a[i - 1] > a[i]) return false; return true; }

  function validate(input) {
    var errors = [];
    if (!ALGORITHMS[input.algorithm]) errors.push('アルゴリズムの指定が不正です。');
    var p = parseList(input.values);
    if (p.bad.length) errors.push('整数以外の値があります: ' + p.bad.slice(0, 5).join(', '));
    else if (p.values.length === 0) errors.push('データを1件以上入力してください。');
    else if (p.values.length > MAX_N) errors.push('データ件数は ' + MAX_N + ' 件以下にしてください。');
    var target = String(input.target == null ? '' : input.target).trim();
    if (!/^-?\d+$/.test(target)) errors.push('探索する値には整数を入力してください。');
    var values = p.values;
    var autoSorted = false;
    if (!errors.length && input.algorithm === 'binary' && !isSortedAsc(values)) {
      if (input.autoSort) { values = values.slice().sort(function (x, y) { return x - y; }); autoSorted = true; }
      else errors.push('二分探索には昇順に整列済みのデータが必要です。「探索前に昇順に整列する」を選ぶか、データを並べ替えてください。');
    }
    return { ok: errors.length === 0, errors: errors, values: values, target: Number(target), autoSorted: autoSorted };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var a = v.values, x = v.target, frames = [], comps = 0, found = -1;
    frames.push({ arr: a, lo: 0, hi: a.length - 1, comps: 0, desc: (v.autoSorted ? '二分探索のためデータを昇順に整列しました。' : '') + a.length + ' 件のデータから値 ' + x + ' を探します(' + ALGORITHMS[input.algorithm].label + ')。' });
    if (input.algorithm === 'linear') {
      for (var i = 0; i < a.length; i++) {
        comps++;
        var hit = a[i] === x;
        frames.push({ arr: a, cur: i, checked: i, comps: comps, hit: hit, desc: 'a[' + i + ']=' + a[i] + ' と ' + x + ' を比較 → ' + (hit ? '一致' : '不一致') });
        if (hit) { found = i; break; }
      }
    } else {
      var lo = 0, hi = a.length - 1;
      while (lo <= hi) {
        var mid = Math.floor((lo + hi) / 2);
        comps++;
        var dir = a[mid] === x ? 0 : (a[mid] < x ? 1 : -1);
        frames.push({ arr: a, lo: lo, hi: hi, mid: mid, cur: mid, comps: comps, hit: dir === 0,
          desc: '範囲 [' + lo + '..' + hi + '] の中央 a[' + mid + ']=' + a[mid] + ' と ' + x + ' を比較 → ' + (dir === 0 ? '一致' : dir > 0 ? a[mid] + ' < ' + x + ' なので右半分へ' : a[mid] + ' > ' + x + ' なので左半分へ') });
        if (dir === 0) { found = mid; break; }
        if (dir > 0) lo = mid + 1; else hi = mid - 1;
      }
      if (found < 0) frames.push({ arr: a, lo: lo, hi: hi, comps: comps, desc: '探索範囲が空(lo=' + lo + ' > hi=' + hi + ')になったため終了します。' });
    }
    frames.push({ arr: a, cur: found, comps: comps, done: true, hit: found >= 0,
      desc: found >= 0 ? '発見: 値 ' + x + ' は a[' + found + '] にあります(比較 ' + comps + ' 回)。' : '値 ' + x + ' は見つかりませんでした(比較 ' + comps + ' 回)。' });
    return { ok: true, frames: frames, result: { found: found >= 0, index: found, comparisons: comps, n: a.length, values: a, autoSorted: v.autoSorted } };
  }

  /** 参照実装: Array.prototype.indexOf / includes */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    return { found: v.values.indexOf(v.target) >= 0, firstIndex: v.values.indexOf(v.target) };
  }

  function verify(input, out) {
    var ref = reference(input), r = out.result;
    var checks = [
      { label: '発見の有無 = 参照実装(Array.includes)', ok: ref.found === r.found, expected: ref.found ? 'あり' : 'なし', actual: r.found ? 'あり' : 'なし' },
      { label: '返した位置の値 = 探索値', ok: !r.found || r.values[r.index] === Number(input.target), expected: String(input.target), actual: r.found ? String(r.values[r.index]) : '-' }
    ];
    if (input.algorithm === 'linear') checks.push({ label: '線形探索の位置 = 最初の出現位置(indexOf)', ok: r.index === ref.firstIndex, expected: String(ref.firstIndex), actual: String(r.index) });
    else {
      var bound = Math.floor(Math.log2(r.n)) + 1;
      checks.push({ label: '比較回数 ≤ ⌊log₂n⌋+1 = ' + bound, ok: r.comparisons <= bound, expected: '≤ ' + bound, actual: String(r.comparisons) });
    }
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { ALGORITHMS: ALGORITHMS, validate: validate, run: run, reference: reference, verify: verify, isSortedAsc: isSortedAsc };
}));
