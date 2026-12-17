/*
 * スタック・キュー・リングバッファ(循環キュー)
 * 操作列を1行ずつ実行し、アンダーフロー/オーバーフローもフレームとして記録する。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.stackqueue = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MODES = { stack: 'スタック(LIFO)', queue: 'キュー(FIFO)', ring: 'リングバッファによるキュー' };
  var CMD = {
    push: 'in', enqueue: 'in', 'in': 'in',
    pop: 'out', dequeue: 'out', out: 'out',
    peek: 'peek', top: 'peek', front: 'peek'
  };
  var MAX_OPS = 100;

  function parseOps(text) {
    var lines = String(text == null ? '' : text).split(/\r?\n/);
    var ops = [], errors = [];
    lines.forEach(function (raw, idx) {
      var line = raw.replace(/#.*/, '').trim();
      if (!line) return;
      var m = line.match(/^(\S+)(?:\s+(.+))?$/);
      var name = m[1].toLowerCase(), arg = m[2] != null ? m[2].trim() : null;
      var kind = CMD[name];
      if (!kind) { errors.push((idx + 1) + ' 行目: 「' + m[1] + '」は不明な操作です(push / pop / peek、enqueue / dequeue / front が使えます)。'); return; }
      if (kind === 'in' && (arg == null || arg === '')) { errors.push((idx + 1) + ' 行目: ' + name + ' には値が必要です(例: ' + name + ' 5)。'); return; }
      if (kind !== 'in' && arg != null) { errors.push((idx + 1) + ' 行目: ' + name + ' に値は不要です。'); return; }
      if (arg != null && arg.length > 12) { errors.push((idx + 1) + ' 行目: 値は12文字以内にしてください。'); return; }
      ops.push({ line: idx + 1, name: name, kind: kind, arg: arg });
    });
    if (ops.length > MAX_OPS) errors.push('操作は ' + MAX_OPS + ' 行以内にしてください。');
    return { ops: ops, errors: errors };
  }

  function validate(input) {
    var errors = [];
    if (!MODES[input.mode]) errors.push('データ構造の種類が不正です。');
    var cap = Number(input.capacity);
    if (!Number.isInteger(cap) || cap < 1 || cap > 16) errors.push('容量は 1 ～ 16 の整数にしてください。');
    var p = parseOps(input.ops);
    errors = errors.concat(p.errors);
    if (!p.errors.length && p.ops.length === 0) errors.push('操作を1行以上入力してください。');
    return { ok: errors.length === 0, errors: errors, ops: p.ops, cap: cap, mode: input.mode };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var mode = v.mode, cap = v.cap, frames = [], outputs = [];
    var items = [];                                  // stack / queue
    var buf = new Array(cap).fill(null), head = 0, tail = 0, count = 0; // ring
    function state() {
      if (mode === 'ring') return { buf: buf.slice(), head: head, tail: tail, count: count };
      return { items: items.slice() };
    }
    frames.push(Object.assign({ mode: mode, cap: cap, desc: MODES[mode] + '(容量 ' + cap + ')を空の状態から操作します。' }, state()));
    v.ops.forEach(function (op, i) {
      var desc, err = null, value = null;
      var size = mode === 'ring' ? count : items.length;
      if (op.kind === 'in') {
        if (size >= cap) { err = 'オーバーフロー'; desc = op.name + ' ' + op.arg + ': 容量 ' + cap + ' に達しているため追加できません(オーバーフロー)。'; }
        else if (mode === 'ring') { buf[tail] = op.arg; desc = op.name + ' ' + op.arg + ': buf[' + tail + '] に格納し、tail を ' + tail + ' → ' + ((tail + 1) % cap) + ' に進めます。'; tail = (tail + 1) % cap; count++; }
        else { items.push(op.arg); desc = op.name + ' ' + op.arg + ': ' + (mode === 'stack' ? '頂上(top)' : '末尾(rear)') + 'に追加します。'; }
      } else {
        if (size === 0) { err = 'アンダーフロー'; desc = op.name + ': 空のため取り出せません(アンダーフロー)。'; }
        else if (op.kind === 'peek') {
          value = mode === 'stack' ? items[items.length - 1] : mode === 'queue' ? items[0] : buf[head];
          desc = op.name + ': 先頭の値 ' + value + ' を参照します(取り出さない)。';
        } else if (mode === 'stack') { value = items.pop(); desc = op.name + ': 頂上の値 ' + value + ' を取り出します(後入れ先出し)。'; }
        else if (mode === 'queue') { value = items.shift(); desc = op.name + ': 先頭の値 ' + value + ' を取り出します(先入れ先出し)。'; }
        else { value = buf[head]; buf[head] = null; desc = op.name + ': buf[' + head + '] の値 ' + value + ' を取り出し、head を ' + head + ' → ' + ((head + 1) % cap) + ' に進めます。'; head = (head + 1) % cap; count--; }
        if (value != null) outputs.push({ op: op.name, value: value });
      }
      frames.push(Object.assign({ mode: mode, cap: cap, step: i + 1, op: op, value: value, error: err, outputs: outputs.slice(), desc: '[' + (i + 1) + '] ' + desc }, state()));
    });
    var final = mode === 'ring' ? ringContents(buf, head, count, cap) : items.slice();
    var errorsCount = frames.filter(function (f) { return f.error; }).length;
    frames.push(Object.assign({ mode: mode, cap: cap, done: true, outputs: outputs.slice(), desc: '全 ' + v.ops.length + ' 操作を実行しました。残り ' + final.length + ' 件、エラー ' + errorsCount + ' 件。' }, state()));
    return { ok: true, frames: frames, result: { outputs: outputs, final: final, errors: errorsCount } };
  }

  function ringContents(buf, head, count, cap) { var r = []; for (var i = 0; i < count; i++) r.push(buf[(head + i) % cap]); return r; }

  /** 参照実装: 配列の push / pop / shift だけで同じ操作列を処理する */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var a = [], outs = [], errs = 0, lifo = v.mode === 'stack';
    v.ops.forEach(function (op) {
      if (op.kind === 'in') { if (a.length >= v.cap) errs++; else a.push(op.arg); }
      else if (a.length === 0) errs++;
      else if (op.kind === 'peek') outs.push(lifo ? a[a.length - 1] : a[0]);
      else outs.push(lifo ? a.pop() : a.shift());
    });
    return { outputs: outs, final: a, errors: errs };
  }

  function verify(input, out) {
    var ref = reference(input), r = out.result;
    var got = r.outputs.map(function (o) { return o.value; });
    var checks = [
      { label: '取り出し・参照した値の列 = 参照実装', ok: got.join(',') === ref.outputs.join(','), expected: ref.outputs.join(', ') || '(なし)', actual: got.join(', ') || '(なし)' },
      { label: '最終的な格納内容(先頭→末尾)= 参照実装', ok: r.final.join(',') === ref.final.join(','), expected: ref.final.join(', ') || '(空)', actual: r.final.join(', ') || '(空)' },
      { label: 'エラー(オーバー/アンダーフロー)件数', ok: r.errors === ref.errors, expected: String(ref.errors), actual: String(r.errors) }
    ];
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { MODES: MODES, parseOps: parseOps, validate: validate, run: run, reference: reference, verify: verify };
}));
