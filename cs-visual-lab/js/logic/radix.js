/*
 * 基数変換ロジック(2・8・10・16進数)
 * ブラウザでは CSL.logic.radix、Node.js では module.exports として公開する。
 * 内部では BigInt を用い、64ビット(符号なし)以内の非負整数を扱う。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.radix = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DIGITS = '0123456789ABCDEF';
  var BASES = [2, 8, 10, 16];
  var LIMIT = 1n << 64n; // 2^64(これ未満を許可)
  var PREFIX = { 2: /^0B/, 8: /^0O/, 16: /^0X/ };

  function normalize(value, base) {
    var s = String(value == null ? '' : value).trim().toUpperCase().replace(/[\s_]/g, '');
    if (PREFIX[base] && PREFIX[base].test(s)) s = s.slice(2);
    return s;
  }

  function validate(input) {
    var errors = [];
    var from = Number(input.fromBase), to = Number(input.toBase);
    if (BASES.indexOf(from) < 0) errors.push('変換元の基数は 2・8・10・16 のいずれかを指定してください。');
    if (BASES.indexOf(to) < 0) errors.push('変換先の基数は 2・8・10・16 のいずれかを指定してください。');
    var s = normalize(input.value, from);
    var value = null;
    if (!errors.length) {
      if (!s) errors.push('変換する値を入力してください。');
      else if (s.charAt(0) === '-') errors.push('負の数は対象外です(負数の表現は「ビット演算」の2の補数で確認できます)。');
      else {
        var bad = [];
        for (var i = 0; i < s.length; i++) {
          var d = DIGITS.indexOf(s.charAt(i));
          if (d < 0 || d >= from) { if (bad.indexOf(s.charAt(i)) < 0) bad.push(s.charAt(i)); }
        }
        if (bad.length) errors.push('「' + bad.join('」「') + '」は ' + from + ' 進数で使用できない文字です(使用可能: ' + DIGITS.slice(0, from) + ')。');
      }
      if (!errors.length) {
        value = 0n;
        for (var k = 0; k < s.length; k++) value = value * BigInt(from) + BigInt(DIGITS.indexOf(s.charAt(k)));
        if (value >= LIMIT) errors.push('値が大きすぎます。64ビット以内(10進数で 18446744073709551615 以下)にしてください。');
      }
    }
    return { ok: errors.length === 0, errors: errors, digits: s, value: value, from: from, to: to };
  }

  function toBaseString(v, base) {
    if (v === 0n) return '0';
    var out = '';
    var b = BigInt(base);
    while (v > 0n) { out = DIGITS.charAt(Number(v % b)) + out; v = v / b; }
    return out;
  }

  /** 処理過程(フレーム列)と結果を生成する */
  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var from = v.from, to = v.to, s = v.digits, frames = [];
    var digits = s.split('');
    frames.push({
      phase: 'start', digits: digits, from: from, to: to,
      desc: from + ' 進数「' + s + '」を ' + to + ' 進数に変換します。' +
        (from === 10 ? '' : 'まず各桁の重み(' + from + ' のべき乗)を用いて10進数に直します。')
    });

    var acc = 0n;
    var terms = [];
    if (from !== 10) {
      for (var i = 0; i < digits.length; i++) {
        var pos = digits.length - 1 - i;
        var d = BigInt(DIGITS.indexOf(digits[i]));
        var w = BigInt(from) ** BigInt(pos);
        acc += d * w;
        terms.push({ digit: digits[i], d: d.toString(), pos: pos, weight: w.toString(), contrib: (d * w).toString() });
        frames.push({
          phase: 'toDec', digits: digits, index: i, from: from, to: to, terms: terms.slice(), acc: acc.toString(),
          desc: '桁 ' + (i + 1) + '(重み ' + from + '^' + pos + ' = ' + w + '): ' + digits[i] + '(=' + d + ') × ' + w + ' = ' + (d * w) + '、累計 ' + acc
        });
      }
    } else {
      acc = v.value;
    }
    var decimal = acc;

    var rows = [];
    if (to !== 10) {
      var q = decimal;
      if (q === 0n) {
        rows.push({ q: '0', r: '0', rDigit: '0', nq: '0' });
        frames.push({ phase: 'fromDec', rows: rows.slice(), from: from, to: to, decimal: decimal.toString(), desc: '0 はどの基数でも 0 です。' });
      }
      while (q > 0n) {
        var r = q % BigInt(to), nq = q / BigInt(to);
        rows.push({ q: q.toString(), r: r.toString(), rDigit: DIGITS.charAt(Number(r)), nq: nq.toString() });
        frames.push({
          phase: 'fromDec', rows: rows.slice(), from: from, to: to, decimal: decimal.toString(),
          desc: q + ' ÷ ' + to + ' = 商 ' + nq + ' 余り ' + r + (to === 16 && r >= 10n ? '(16進数の ' + DIGITS.charAt(Number(r)) + ')' : '') + (nq === 0n ? '。商が 0 になったので終了します。' : '')
        });
        q = nq;
      }
    }

    var result = to === 10 ? decimal.toString() : rows.map(function (x) { return x.rDigit; }).reverse().join('');
    var bin = toBaseString(decimal, 2);
    frames.push({
      phase: 'result', from: from, to: to, digits: digits, rows: rows, terms: terms, decimal: decimal.toString(), result: result,
      binary: bin,
      desc: (to === 10 ? '累計が10進数の値です: ' : '余りを下(最後)から上へ読むと結果になります: ') + result + '(' + to + '進数)'
    });
    return { ok: true, frames: frames, result: { value: result, decimal: decimal.toString(), binary: bin, hex: toBaseString(decimal, 16), octal: toBaseString(decimal, 8) } };
  }

  /** 参照実装: JavaScript 標準の BigInt リテラル解析と toString(基数) を使う(独立した経路) */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var lit = { 2: '0b', 8: '0o', 10: '', 16: '0x' }[v.from] + v.digits;
    return BigInt(lit).toString(v.to).toUpperCase();
  }

  function verify(input, out) {
    var expected = reference(input);
    var last = out.frames[out.frames.length - 1];
    return {
      ok: expected === out.result.value && last.result === expected,
      checks: [
        { label: '最終フレームの結果 = 計算結果', ok: last.result === out.result.value, expected: out.result.value, actual: last.result },
        { label: '計算結果 = 参照実装(BigInt.toString)', ok: expected === out.result.value, expected: expected, actual: out.result.value }
      ]
    };
  }

  return { BASES: BASES, normalize: normalize, validate: validate, run: run, reference: reference, verify: verify, toBaseString: toBaseString };
}));
