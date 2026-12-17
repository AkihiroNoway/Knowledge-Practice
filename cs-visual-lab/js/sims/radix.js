/* 1. 2進数・10進数・16進数の変換 */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.radix;
  var baseOpts = [['2', '2進数'], ['8', '8進数'], ['10', '10進数'], ['16', '16進数']];

  CSL.registerSim({
    id: 'radix', no: 1, category: 'basic', title: '2進数・10進数・16進数の変換',
    summary: '位取り記数法の重みと、割り算の余りによる基数変換を1桁ずつ確認します。',
    keywords: ['基数', '進数', '2進', '16進', '8進', 'radix', 'binary', 'hex'],
    logic: L,
    fields: [
      { key: 'value', label: '変換する値', type: 'text', help: '0x・0b の接頭辞、区切りの _ や空白も使えます(64ビット以内の非負整数)。' },
      { key: 'fromBase', label: '変換元の基数', type: 'select', options: baseOpts, number: true },
      { key: 'toBase', label: '変換先の基数', type: 'select', options: baseOpts, number: true }
    ],
    samples: [
      { name: '10進数 200 → 2進数', input: { value: '200', fromBase: 10, toBase: 2 } },
      { name: '16進数 3F → 10進数', input: { value: '3F', fromBase: 16, toBase: 10 } },
      { name: '2進数 1101 0110 → 16進数', input: { value: '1101 0110', fromBase: 2, toBase: 16 } },
      { name: '10進数 255 → 16進数', input: { value: '255', fromBase: 10, toBase: 16 } }
    ],
    render: function (f) {
      var html = '';
      if (f.phase !== 'fromDec' && f.digits && f.from !== 10) {
        html += '<h4 class="viz-h">位取り(各桁 × 重み)</h4><table class="grid-table"><thead><tr><th>桁</th>' +
          f.digits.map(function (d, i) { return '<th class="' + (i === f.index ? 'hl' : '') + '">' + esc(d) + '</th>'; }).join('') +
          '</tr></thead><tbody><tr><th>重み</th>' + f.digits.map(function (d, i) { var p = f.digits.length - 1 - i; return '<td class="' + (i === f.index ? 'hl' : '') + '">' + f.from + '<sup>' + p + '</sup></td>'; }).join('') +
          '</tr><tr><th>積</th>' + f.digits.map(function (d, i) { var t = (f.terms || [])[i]; return '<td class="' + (i === f.index ? 'hl' : '') + '">' + (t ? esc(t.contrib) : '') + '</td>'; }).join('') + '</tr></tbody></table>';
      }
      if (f.rows && f.rows.length && f.to !== 10) {
        html += '<h4 class="viz-h">割り算の繰り返し(÷' + f.to + ')</h4><table class="grid-table narrow"><thead><tr><th>被除数</th><th>商</th><th>余り</th></tr></thead><tbody>' +
          f.rows.map(function (r, i) { var last = i === f.rows.length - 1 && f.phase === 'fromDec'; return '<tr class="' + (last ? 'hl' : '') + '"><td>' + esc(r.q) + '</td><td>' + esc(r.nq) + '</td><td class="mono strong">' + esc(r.rDigit) + '</td></tr>'; }).join('') +
          '</tbody></table>';
        if (f.phase === 'result') html += '<p class="note">余りを下から上へ読む: <span class="mono strong">' + esc(f.result) + '</span></p>';
      }
      if (f.phase === 'result') {
        var bin = f.binary;
        var g4 = bin.padStart(Math.ceil(bin.length / 4) * 4, '0').match(/.{4}/g);
        html += '<h4 class="viz-h">結果</h4><p class="big mono">' + esc(f.result) + '<sub>(' + f.to + ')</sub></p>' +
          '<p class="note">2進数を4桁ずつ区切ると16進数の各桁に対応します: ' + g4.map(function (g) { return '<span class="mono chip">' + g + '=' + parseInt(g, 2).toString(16).toUpperCase() + '</span>'; }).join(' ') + '</p>';
      }
      if (!html) html = '<p class="big mono">' + esc((f.digits || []).join('')) + '<sub>(' + f.from + ')</sub></p>';
      return {
        viz: html,
        state: [['段階', { start: '開始', toDec: '10進数へ変換中', fromDec: f.to + '進数へ変換中', result: '完了' }[f.phase]], ['累計(10進数)', f.acc || f.decimal || '-'], ['割り算の回数', f.rows ? f.rows.length : 0]]
      };
    },
    resultRows: function (out) {
      var r = out.result;
      return [['変換結果', r.value], ['10進数', r.decimal], ['2進数', r.binary], ['8進数', r.octal], ['16進数', r.hex]];
    },
    content: {
      definition: '<p><b>基数(radix)</b>とは、位取り記数法で1桁が表す数の種類です。n 進数では 0 ～ n-1 の数字を使い、右から k 桁目(0始まり)は n<sup>k</sup> の重みを持ちます。16進数では 10～15 を A～F で表します。</p>',
      principle: '<ul><li><b>n 進数 → 10進数</b>: 各桁の数字 × 重み n<sup>k</sup> の総和をとります。</li><li><b>10進数 → n 進数</b>: n で割り続け、商が 0 になるまで余りを記録します。余りを最後のものから順に並べたものが答えです(余りが下位桁から順に求まるため)。</li><li><b>2進数 ↔ 16進数</b>: 16 = 2<sup>4</sup> なので、2進数を下位から4桁ずつ区切ると16進数の1桁に対応します(8進数は3桁ずつ)。</li></ul>',
      example: '<p>10進数 200 を2進数へ: 200÷2=100 余り0、100÷2=50 余り0、50÷2=25 余り0、25÷2=12 余り1、12÷2=6 余り0、6÷2=3 余り0、3÷2=1 余り1、1÷2=0 余り1。下から読んで <span class="mono">11001000</span>。4桁ずつ区切ると 1100|1000 = C8<sub>(16)</sub>。</p>',
      points: '<ul><li>余りを「上から」読む誤りが多いので、最初の余りが最下位桁であることを確認しましょう。</li><li>2進数の桁数は、10進数 N に対して ⌊log₂N⌋+1 です。</li></ul>',
      quiz: [
        { q: '2進数 101101 を10進数で表すと?', choices: ['43', '45', '53', '91'], answer: 1, explain: '32+8+4+1 = 45。重みは右から 1, 2, 4, 8, 16, 32 です。' },
        { q: '16進数 2F を2進数で表すと?', choices: ['0010 1111', '0010 1110', '0011 1111', '1111 0010'], answer: 0, explain: '2→0010、F→1111 を連結します。16進数1桁が2進数4桁に対応します。' },
        { q: '10進数 100 を8進数に変換する手順で、最初に得られる余りは?', choices: ['1', '4', '2', '0'], answer: 1, explain: '100÷8 = 12 余り 4。続けて 12÷8 = 1 余り 4、1÷8 = 0 余り 1 なので 144<sub>(8)</sub>。最初の余り 4 が最下位桁です。' }
      ]
    }
  });
}(CSL));
