/*
 * メモリ管理: ページ置換アルゴリズム(FIFO / LRU / OPT)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.paging = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ALGORITHMS = {
    FIFO: { label: 'FIFO(最も古く読み込んだページを追い出す)' },
    LRU: { label: 'LRU(最も長く参照されていないページを追い出す)' },
    OPT: { label: 'OPT(最も遠い将来まで参照されないページを追い出す)' }
  };

  function validate(input) {
    var errors = [];
    if (!ALGORITHMS[input.algorithm]) errors.push('アルゴリズムの指定が不正です。');
    var n = Number(input.frames);
    if (!Number.isInteger(n) || n < 1 || n > 8) errors.push('ページ枠数は 1 ～ 8 の整数にしてください。');
    var toks = String(input.refs == null ? '' : input.refs).split(/[\s,、]+/).filter(function (x) { return x !== ''; });
    var bad = toks.filter(function (x) { return !/^\d{1,2}$/.test(x); });
    if (bad.length) errors.push('参照列には 0 ～ 99 の整数を並べてください(不正: ' + bad.slice(0, 5).join(', ') + ')。');
    else if (!toks.length) errors.push('参照列を入力してください。');
    else if (toks.length > 60) errors.push('参照列は 60 個以内にしてください。');
    return { ok: errors.length === 0, errors: errors, refs: toks.map(Number), n: n };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var algo = input.algorithm, refs = v.refs, n = v.n, frames = [];
    var slots = new Array(n).fill(null), loadedAt = new Array(n).fill(-1), lastUse = new Array(n).fill(-1);
    var faults = 0, hits = 0, history = [];
    frames.push({ i: -1, slots: slots.slice(), faults: 0, hits: 0, history: [], desc: 'ページ枠 ' + n + ' 個、参照 ' + refs.length + ' 回を ' + algo + ' で処理します。' });
    refs.forEach(function (page, i) {
      var at = slots.indexOf(page), hit = at >= 0, victim = null, slot = at, info = null, desc;
      if (hit) {
        hits++; lastUse[at] = i;
        desc = 'ページ ' + page + ' は枠 ' + at + ' にあります(ヒット)。';
      } else {
        faults++;
        var empty = slots.indexOf(null);
        if (empty >= 0) { slot = empty; desc = 'ページフォールト: 空き枠 ' + empty + ' にページ ' + page + ' を読み込みます。'; }
        else {
          if (algo === 'FIFO') { slot = argMin(loadedAt); info = '読み込み時刻 ' + slots.map(function (p, k) { return p + ':' + loadedAt[k]; }).join(' '); }
          else if (algo === 'LRU') { slot = argMin(lastUse); info = '最終参照時刻 ' + slots.map(function (p, k) { return p + ':' + lastUse[k]; }).join(' '); }
          else {
            var next = slots.map(function (p) { var j = refs.indexOf(p, i + 1); return j < 0 ? Infinity : j; });
            slot = 0; for (var k = 1; k < n; k++) if (next[k] > next[slot]) slot = k;
            info = '次の参照位置 ' + slots.map(function (p, k) { return p + ':' + (next[k] === Infinity ? 'なし' : next[k]); }).join(' ');
          }
          victim = slots[slot];
          desc = 'ページフォールト: ' + info + ' より、枠 ' + slot + ' のページ ' + victim + ' を追い出してページ ' + page + ' を読み込みます。';
        }
        slots[slot] = page; loadedAt[slot] = i; lastUse[slot] = i;
      }
      history.push({ page: page, hit: hit, slots: slots.slice(), victim: victim, slot: slot });
      frames.push({ i: i, page: page, hit: hit, slot: slot, victim: victim, slots: slots.slice(), faults: faults, hits: hits, history: history.slice(), desc: '参照 ' + (i + 1) + ': ' + desc });
    });
    var result = { faults: faults, hits: hits, total: refs.length, hitRate: hits / refs.length, history: history };
    frames.push({ i: refs.length, slots: slots.slice(), faults: faults, hits: hits, history: history.slice(), done: true, desc: '完了: ページフォールト ' + faults + ' 回、ヒット ' + hits + ' 回(ヒット率 ' + Math.round(result.hitRate * 1000) / 10 + '%)。' });
    return { ok: true, frames: frames, result: result };
  }
  function argMin(a) { var m = 0; for (var i = 1; i < a.length; i++) if (a[i] < a[m]) m = i; return m; }

  /** 参照実装: フォールト回数を別の方法で数える */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var refs = v.refs, n = v.n, f = 0;
    if (input.algorithm === 'FIFO') {
      var q = [];
      refs.forEach(function (p) { if (q.indexOf(p) < 0) { f++; if (q.length === n) q.shift(); q.push(p); } });
    } else if (input.algorithm === 'LRU') {
      // スタック距離: 前回参照から今回までに参照された異なるページ数が n 以上ならフォールト
      refs.forEach(function (p, i) {
        var last = refs.lastIndexOf(p, i - 1);
        if (i === 0 || last < 0) { f++; return; }
        var distinct = {}; refs.slice(last + 1, i).forEach(function (x) { distinct[x] = true; });
        if (Object.keys(distinct).length >= n) f++;
      });
    } else {
      var mem = [];
      refs.forEach(function (p, i) {
        if (mem.indexOf(p) >= 0) return;
        f++;
        if (mem.length < n) { mem.push(p); return; }
        var far = -1, victim = 0;
        mem.forEach(function (m, k) { var j = refs.indexOf(m, i + 1); var d = j < 0 ? Infinity : j; if (d > far) { far = d; victim = k; } });
        mem[victim] = p;
      });
    }
    return { faults: f };
  }

  function verify(input, out) {
    var ref = reference(input), r = out.result;
    var checks = [
      { label: 'ページフォールト回数 = 参照実装' + (input.algorithm === 'LRU' ? '(スタック距離による判定)' : input.algorithm === 'FIFO' ? '(キューによる計算)' : '(集合による計算)'), ok: ref.faults === r.faults, expected: String(ref.faults), actual: String(r.faults) },
      { label: 'フォールト + ヒット = 参照回数', ok: r.faults + r.hits === r.total, expected: String(r.total), actual: String(r.faults + r.hits) }
    ];
    if (input.algorithm !== 'OPT') {
      var opt = reference(Object.assign({}, input, { algorithm: 'OPT' }));
      checks.push({ label: 'OPT のフォールト回数(理論上の最小値 ' + opt.faults + ')以上である', ok: r.faults >= opt.faults, expected: '≥ ' + opt.faults, actual: String(r.faults) });
    }
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { ALGORITHMS: ALGORITHMS, validate: validate, run: run, reference: reference, verify: verify };
}));
