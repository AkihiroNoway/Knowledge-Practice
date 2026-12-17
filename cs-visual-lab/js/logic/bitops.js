/*
 * ビット演算ロジック(AND / OR / XOR / NOT / 左シフト / 論理右シフト / 算術右シフト)
 * 値は指定ビット幅の2の補数表現で扱う。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.bitops = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WIDTHS = [4, 8, 16, 32];
  var OPS = {
    AND: { label: 'AND(論理積)', binary: true, sym: '&' },
    OR: { label: 'OR(論理和)', binary: true, sym: '|' },
    XOR: { label: 'XOR(排他的論理和)', binary: true, sym: '^' },
    NOT: { label: 'NOT(否定)', binary: false, sym: '~' },
    SHL: { label: '左シフト', shift: true, sym: '<<' },
    SHR: { label: '論理右シフト', shift: true, sym: '>>>' },
    SAR: { label: '算術右シフト', shift: true, sym: '>>' }
  };

  function parseInt2(str) {
    var s = String(str == null ? '' : str).trim().replace(/_/g, '');
    if (s === '') return { ok: false, error: '値が空です' };
    var neg = false;
    if (s.charAt(0) === '-') { neg = true; s = s.slice(1); }
    var v;
    if (/^0[xX][0-9a-fA-F]+$/.test(s)) v = BigInt('0x' + s.slice(2));
    else if (/^0[bB][01]+$/.test(s)) v = BigInt('0b' + s.slice(2));
    else if (/^\d+$/.test(s)) v = BigInt(s);
    else return { ok: false, error: '「' + str + '」は整数として解釈できません(10進数、0x…、0b… で入力)' };
    return { ok: true, value: neg ? -v : v };
  }

  function toBits(u, w) { var b = []; for (var i = 0; i < w; i++) b.push(Number((u >> BigInt(i)) & 1n)); return b; } // b[0] = LSB
  function fromBits(b) { var v = 0n; for (var i = b.length - 1; i >= 0; i--) v = (v << 1n) | BigInt(b[i]); return v; }
  function toSigned(u, w) { return (u >> BigInt(w - 1)) & 1n ? u - (1n << BigInt(w)) : u; }

  function validate(input) {
    var errors = [];
    var w = Number(input.width);
    var op = String(input.op || '');
    if (WIDTHS.indexOf(w) < 0) errors.push('ビット幅は 4・8・16・32 のいずれかです。');
    if (!OPS[op]) errors.push('演算の種類が不正です。');
    var res = { ok: false, errors: errors, w: w, op: op };
    if (errors.length) return res;
    var min = -(1n << BigInt(w - 1)), max = (1n << BigInt(w)) - 1n;
    function check(name, raw) {
      var p = parseInt2(raw);
      if (!p.ok) { errors.push(name + ': ' + p.error); return null; }
      if (p.value < min || p.value > max) { errors.push(name + ': ' + w + 'ビットで表せる範囲(' + min + ' ～ ' + max + ')を超えています。'); return null; }
      return p.value < 0n ? p.value + (1n << BigInt(w)) : p.value; // 符号なしパターンへ
    }
    res.a = check('値A', input.a);
    if (OPS[op].binary) res.b = check('値B', input.b);
    if (OPS[op].shift) {
      var n = Number(input.shift);
      if (!Number.isInteger(n) || n < 0 || n > w) errors.push('シフト量は 0 ～ ' + w + ' の整数にしてください。');
      res.n = n;
    }
    res.ok = errors.length === 0;
    return res;
  }

  function describe(u, w) {
    return { unsigned: u.toString(), signed: toSigned(u, w).toString(), hex: '0x' + u.toString(16).toUpperCase().padStart(Math.ceil(w / 4), '0'), bin: u.toString(2).padStart(w, '0') };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var w = v.w, op = v.op, frames = [];
    var A = toBits(v.a, w), B = OPS[op].binary ? toBits(v.b, w) : null;
    var R = new Array(w).fill(null);
    frames.push({ w: w, op: op, A: A, B: B, R: R.slice(), cur: -1, desc: 'A = ' + describe(v.a, w).bin + (B ? '、B = ' + describe(v.b, w).bin : '') + ' に対して ' + OPS[op].label + ' を実行します。' });
    if (OPS[op].shift) {
      var cur = A.slice();
      var msb = A[w - 1];
      for (var k = 1; k <= v.n; k++) {
        var dropped, filled;
        if (op === 'SHL') { dropped = cur[w - 1]; cur = [0].concat(cur.slice(0, w - 1)); filled = 0; }
        else { dropped = cur[0]; filled = op === 'SAR' ? msb : 0; cur = cur.slice(1).concat([filled]); }
        frames.push({ w: w, op: op, A: A, B: null, R: cur.slice(), shiftStep: k, dropped: dropped, filled: filled, cur: -1,
          desc: k + ' 回目のシフト: ' + (op === 'SHL' ? '最上位' : '最下位') + 'ビット ' + dropped + ' があふれて消え、' + (op === 'SHL' ? '最下位' : '最上位') + 'に ' + filled + ' が入ります' + (op === 'SAR' ? '(符号ビットを複製)' : '') + '。' });
      }
      R = cur;
    } else {
      for (var i = 0; i < w; i++) {
        var a = A[i], b = B ? B[i] : null, r;
        if (op === 'AND') r = a & b; else if (op === 'OR') r = a | b; else if (op === 'XOR') r = a ^ b; else r = a ? 0 : 1;
        R[i] = r;
        frames.push({ w: w, op: op, A: A, B: B, R: R.slice(), cur: i,
          desc: 'ビット' + i + ': ' + (B ? a + ' ' + op + ' ' + b : 'NOT ' + a) + ' = ' + r });
      }
    }
    var ru = fromBits(R);
    var d = describe(ru, w);
    frames.push({ w: w, op: op, A: A, B: B, R: R.slice(), cur: -1, done: true, result: d,
      desc: '結果: ' + d.bin + '(符号なし ' + d.unsigned + ' / 符号付き ' + d.signed + ' / ' + d.hex + ')' });
    return { ok: true, frames: frames, result: d, a: describe(v.a, w), b: v.b != null ? describe(v.b, w) : null };
  }

  /** 参照実装: BigInt のビット演算子を直接用いる */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var w = BigInt(v.w), mask = (1n << w) - 1n, a = v.a, r;
    switch (v.op) {
      case 'AND': r = a & v.b; break;
      case 'OR': r = a | v.b; break;
      case 'XOR': r = a ^ v.b; break;
      case 'NOT': r = ~a & mask; break;
      case 'SHL': r = (a << BigInt(v.n)) & mask; break;
      case 'SHR': r = a >> BigInt(v.n); break;
      case 'SAR': r = (toSigned(a, v.w) >> BigInt(v.n)) & mask; break;
    }
    return describe(r, v.w);
  }

  function verify(input, out) {
    var ref = reference(input);
    var last = out.frames[out.frames.length - 1];
    return {
      ok: ref.bin === out.result.bin && last.result.bin === ref.bin,
      checks: [
        { label: '最終フレームのビット列 = 計算結果', ok: last.result.bin === out.result.bin, expected: out.result.bin, actual: last.result.bin },
        { label: '計算結果 = 参照実装(BigInt 演算子)', ok: ref.bin === out.result.bin, expected: ref.bin, actual: out.result.bin },
        { label: '符号付き解釈(2の補数)', ok: ref.signed === out.result.signed, expected: ref.signed, actual: out.result.signed }
      ]
    };
  }

  return { OPS: OPS, WIDTHS: WIDTHS, parseInt2: parseInt2, validate: validate, run: run, reference: reference, verify: verify, toSigned: toSigned };
}));
