/*
 * ソートアルゴリズム(バブル・選択・挿入・マージ・クイック・ヒープ)
 * 各操作(比較・交換・書き込み)ごとに配列のスナップショットをフレームとして記録する。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.sorting = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ALGORITHMS = {
    bubble: { label: 'バブルソート', stable: true, complexity: 'O(n²)' },
    selection: { label: '選択ソート', stable: false, complexity: 'O(n²)' },
    insertion: { label: '挿入ソート', stable: true, complexity: 'O(n²)(整列済みに近いと O(n))' },
    merge: { label: 'マージソート', stable: true, complexity: 'O(n log n)' },
    quick: { label: 'クイックソート(Lomuto法)', stable: false, complexity: '平均 O(n log n)、最悪 O(n²)' },
    heap: { label: 'ヒープソート', stable: false, complexity: 'O(n log n)' }
  };
  var MAX_N = 50, MIN_V = -999, MAX_V = 999;

  function parseList(text) {
    var tokens = String(text == null ? '' : text).split(/[\s,、]+/).filter(function (t) { return t !== ''; });
    var values = [], bad = [];
    tokens.forEach(function (t) { if (/^-?\d+$/.test(t)) values.push(Number(t)); else bad.push(t); });
    return { values: values, bad: bad };
  }

  function validate(input) {
    var errors = [];
    if (!ALGORITHMS[input.algorithm]) errors.push('アルゴリズムの指定が不正です。');
    if (input.order !== 'asc' && input.order !== 'desc') errors.push('並び順は昇順または降順を指定してください。');
    var p = parseList(input.values);
    if (p.bad.length) errors.push('整数以外の値があります: ' + p.bad.slice(0, 5).join(', '));
    else if (p.values.length === 0) errors.push('データを1件以上入力してください。');
    else if (p.values.length > MAX_N) errors.push('データ件数は ' + MAX_N + ' 件以下にしてください(現在 ' + p.values.length + ' 件)。');
    else if (p.values.some(function (x) { return x < MIN_V || x > MAX_V; })) errors.push('値は ' + MIN_V + ' ～ ' + MAX_V + ' の範囲にしてください。');
    return { ok: errors.length === 0, errors: errors, values: p.values };
  }

  function Tracer(arr, order) {
    this.a = arr.slice();
    this.frames = [];
    this.comps = 0; this.swaps = 0; this.writes = 0;
    this.sorted = new Array(arr.length).fill(false);
    this.sign = order === 'desc' ? -1 : 1;
    this.held = []; // 配列の外に一時的に取り出している値(挿入ソートのキー、マージの作業領域)
  }
  Tracer.prototype.snap = function (desc, hl) {
    var sorted = [];
    for (var i = 0; i < this.sorted.length; i++) if (this.sorted[i]) sorted.push(i);
    this.frames.push({ arr: this.a.slice(), held: this.held.slice(), hl: hl || {}, comps: this.comps, swaps: this.swaps, writes: this.writes, sorted: sorted, desc: desc });
  };
  /** x を y より後ろに置くべきなら正 */
  Tracer.prototype.order = function (x, y) { return this.sign * (x - y); };
  Tracer.prototype.cmpIdx = function (i, j, extra) {
    this.comps++;
    var r = this.order(this.a[i], this.a[j]);
    var hl = Object.assign({ compare: [i, j] }, extra || {});
    this.snap('比較: a[' + i + ']=' + this.a[i] + ' と a[' + j + ']=' + this.a[j] + (r > 0 ? ' → 順序が逆' : ' → 順序どおり'), hl);
    return r;
  };
  Tracer.prototype.swap = function (i, j, extra) {
    var t = this.a[i]; this.a[i] = this.a[j]; this.a[j] = t;
    this.swaps++;
    this.snap('交換: a[' + i + '] と a[' + j + '] を入れ替え', Object.assign({ swap: [i, j] }, extra || {}));
  };
  Tracer.prototype.mark = function (i) { this.sorted[i] = true; };
  Tracer.prototype.markAll = function () { this.sorted.fill(true); };

  var impl = {
    bubble: function (t) {
      var n = t.a.length;
      for (var i = 0; i < n - 1; i++) {
        var swapped = false;
        for (var j = 0; j < n - 1 - i; j++) {
          if (t.cmpIdx(j, j + 1) > 0) { t.swap(j, j + 1); swapped = true; }
        }
        t.mark(n - 1 - i);
        if (!swapped) { t.markAll(); t.snap('交換が1回も起きなかったため、整列済みと判断して終了します。'); return; }
        t.snap((i + 1) + ' 巡目終了: a[' + (n - 1 - i) + '] が確定しました。');
      }
      t.markAll();
    },
    selection: function (t) {
      var n = t.a.length;
      for (var i = 0; i < n - 1; i++) {
        var m = i;
        for (var j = i + 1; j < n; j++) {
          if (t.cmpIdx(m, j, { min: m, range: [i, n - 1] }) > 0) { m = j; t.snap('暫定の' + (t.sign > 0 ? '最小' : '最大') + '値を a[' + m + ']=' + t.a[m] + ' に更新', { min: m, range: [i, n - 1] }); }
        }
        if (m !== i) t.swap(i, m, { min: m }); else t.snap('a[' + i + '] は既に正しい位置です。', { min: m });
        t.mark(i);
      }
      t.markAll();
    },
    insertion: function (t) {
      var n = t.a.length;
      t.mark(0);
      for (var i = 1; i < n; i++) {
        var key = t.a[i], j = i - 1;
        t.a[i] = null; t.held = [key];
        t.snap('キー a[' + i + ']=' + key + ' を取り出し、整列済み部分 a[0..' + (i - 1) + '] の適切な位置に挿入します(空欄は空いた位置)。', { key: i, keyValue: key, hole: i });
        while (j >= 0) {
          t.comps++;
          var r = t.order(t.a[j], key);
          t.snap('比較: a[' + j + ']=' + t.a[j] + ' と キー ' + key + (r > 0 ? ' → 右へずらす' : ' → 挿入位置が決定'), { compare: [j], keyValue: key, hole: j + 1 });
          if (r <= 0) break;
          t.a[j + 1] = t.a[j]; t.a[j] = null; t.writes++;
          t.snap('a[' + j + '](' + t.a[j + 1] + ')を a[' + (j + 1) + '] へずらす', { write: j + 1, keyValue: key, hole: j });
          j--;
        }
        t.a[j + 1] = key; t.held = []; t.writes++;
        for (var s = 0; s <= i; s++) t.mark(s);
        t.snap('a[' + (j + 1) + '] にキー ' + key + ' を書き込み', { write: j + 1 });
      }
    },
    merge: function (t) {
      var n = t.a.length;
      function rec(lo, hi) {
        if (hi - lo < 1) return;
        var mid = Math.floor((lo + hi) / 2);
        rec(lo, mid); rec(mid + 1, hi);
        var left = t.a.slice(lo, mid + 1), right = t.a.slice(mid + 1, hi + 1);
        for (var x = lo; x <= hi; x++) t.a[x] = null;
        var i = 0, j = 0, k = lo;
        function buffers() { t.held = left.slice(i).concat(right.slice(j)); return { range: [lo, hi], mid: mid, left: left.slice(i), right: right.slice(j) }; }
        t.snap('a[' + lo + '..' + mid + '] と a[' + (mid + 1) + '..' + hi + '] を作業領域(左列・右列)に移し、小さい順に書き戻してマージします。', buffers());
        while (i < left.length && j < right.length) {
          t.comps++;
          var lv = left[i], rv = right[j];
          var takeLeft = t.order(lv, rv) <= 0; // 等しい場合は左を優先(安定)
          t.a[k] = takeLeft ? left[i++] : right[j++]; t.writes++;
          t.snap('比較: 左列の先頭 ' + lv + ' と 右列の先頭 ' + rv + ' → ' + t.a[k] + ' を a[' + k + '] へ', Object.assign(buffers(), { write: k }));
          k++;
        }
        while (i < left.length) { t.a[k] = left[i++]; t.writes++; t.snap('左列の残り ' + t.a[k] + ' を a[' + k + '] へ', Object.assign(buffers(), { write: k })); k++; }
        while (j < right.length) { t.a[k] = right[j++]; t.writes++; t.snap('右列の残り ' + t.a[k] + ' を a[' + k + '] へ', Object.assign(buffers(), { write: k })); k++; }
        t.held = [];
        if (lo === 0 && hi === n - 1) t.markAll();
      }
      rec(0, n - 1);
      t.markAll();
    },
    quick: function (t) {
      function rec(lo, hi) {
        if (lo > hi) return;
        if (lo === hi) { t.mark(lo); t.snap('要素が1つの区間 a[' + lo + '] は確定です。', { range: [lo, hi] }); return; }
        var pivot = t.a[hi], i = lo;
        t.snap('区間 a[' + lo + '..' + hi + '] のピボットを末尾の ' + pivot + ' とします。', { range: [lo, hi], pivot: hi });
        for (var j = lo; j < hi; j++) {
          t.comps++;
          var r = t.order(t.a[j], pivot);
          t.snap('比較: a[' + j + ']=' + t.a[j] + ' と ピボット ' + pivot + (r <= 0 ? ' → 左側へ' : ' → そのまま'), { range: [lo, hi], pivot: hi, compare: [j], boundary: i });
          if (r <= 0) { if (i !== j) t.swap(i, j, { range: [lo, hi], pivot: hi, boundary: i }); i++; }
        }
        if (i !== hi) t.swap(i, hi, { range: [lo, hi], pivot: i });
        t.mark(i);
        t.snap('ピボット ' + pivot + ' の位置 a[' + i + '] が確定しました。', { range: [lo, hi], pivot: i });
        rec(lo, i - 1); rec(i + 1, hi);
      }
      rec(0, t.a.length - 1);
      t.markAll();
    },
    heap: function (t) {
      var n = t.a.length;
      function sift(i, size) {
        while (true) {
          var l = 2 * i + 1, r = l + 1, top = i;
          if (l < size && t.cmpIdx(l, top, { heapSize: size }) > 0) top = l;
          if (r < size && t.cmpIdx(r, top, { heapSize: size }) > 0) top = r;
          if (top === i) return;
          t.swap(i, top, { heapSize: size });
          i = top;
        }
      }
      t.snap('ヒープを構築します(親 ≥ 子 となるよう下から整えます)。', { heapSize: n });
      for (var i = Math.floor(n / 2) - 1; i >= 0; i--) sift(i, n);
      t.snap('ヒープ構築完了: 先頭 a[0] が' + (t.sign > 0 ? '最大' : '最小') + '値です。', { heapSize: n });
      for (var end = n - 1; end > 0; end--) {
        t.swap(0, end, { heapSize: end + 1 });
        t.mark(end);
        sift(0, end);
      }
      t.markAll();
    }
  };

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var t = new Tracer(v.values, input.order);
    t.snap('初期状態: ' + v.values.length + ' 件のデータを' + (input.order === 'desc' ? '降順' : '昇順') + 'に並べ替えます(' + ALGORITHMS[input.algorithm].label + ')。');
    impl[input.algorithm](t);
    t.snap('整列完了: 比較 ' + t.comps + ' 回、交換 ' + t.swaps + ' 回、書き込み ' + t.writes + ' 回。', { done: true });
    return { ok: true, frames: t.frames, result: { sorted: t.a.slice(), comparisons: t.comps, swaps: t.swaps, writes: t.writes, n: v.values.length } };
  }

  /** 参照実装: Array.prototype.sort(数値比較) */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    return v.values.slice().sort(function (x, y) { return input.order === 'desc' ? y - x : x - y; });
  }

  function multisetKey(arr) { return arr.slice().sort(function (x, y) { return x - y; }).join(','); }

  function verify(input, out) {
    var ref = reference(input);
    var key = multisetKey(ref);
    var permOk = out.frames.every(function (f) { return multisetKey(f.arr.filter(function (x) { return x !== null; }).concat(f.held)) === key; });
    var last = out.frames[out.frames.length - 1].arr;
    return {
      ok: permOk && ref.join(',') === out.result.sorted.join(',') && last.join(',') === ref.join(','),
      checks: [
        { label: '最終フレームの配列 = 参照実装(Array.sort)', ok: last.join(',') === ref.join(','), expected: ref.join(', '), actual: last.join(', ') },
        { label: '全フレームで「配列内+作業領域」の値の集合が保存されている(欠落・重複なし)', ok: permOk, expected: '全 ' + out.frames.length + ' フレーム', actual: permOk ? '保存' : '不一致あり' }
      ]
    };
  }

  return { ALGORITHMS: ALGORITHMS, MAX_N: MAX_N, parseList: parseList, validate: validate, run: run, reference: reference, verify: verify };
}));
