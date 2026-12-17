/* 2. ビット演算 */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.bitops;

  function bitRow(label, bits, cur, extraCls) {
    if (!bits) return '';
    var w = bits.length, cells = '';
    for (var i = w - 1; i >= 0; i--) {
      var b = bits[i];
      cells += '<td class="bit ' + (b === 1 ? 'one' : b === 0 ? 'zero' : 'empty') + (i === cur ? ' hl' : '') + ((i % 4 === 0 && i) ? ' sep' : '') + '">' + (b == null ? '' : b) + '</td>';
    }
    return '<tr class="' + (extraCls || '') + '"><th>' + esc(label) + '</th>' + cells + '</tr>';
  }

  CSL.registerSim({
    id: 'bitops', no: 2, category: 'basic', title: 'ビット演算',
    summary: 'AND・OR・XOR・NOT・シフトをビットごとに実行し、2の補数による符号付き解釈も確認します。',
    keywords: ['ビット', 'AND', 'OR', 'XOR', 'NOT', 'シフト', 'マスク', '2の補数'],
    logic: L,
    fields: [
      { key: 'op', label: '演算', type: 'select', options: Object.keys(L.OPS).map(function (k) { return [k, L.OPS[k].label]; }) },
      { key: 'width', label: 'ビット幅', type: 'select', options: [['4', '4ビット'], ['8', '8ビット'], ['16', '16ビット'], ['32', '32ビット']], number: true },
      { key: 'a', label: '値A', type: 'text', help: '10進数(負数可)、0x…(16進)、0b…(2進)。' },
      { key: 'b', label: '値B', type: 'text', showIf: function (i) { return L.OPS[i.op] && L.OPS[i.op].binary; } },
      { key: 'shift', label: 'シフト量', type: 'number', min: 0, max: 32, number: true, showIf: function (i) { return L.OPS[i.op] && L.OPS[i.op].shift; } }
    ],
    samples: [
      { name: 'マスクで下位4ビットを取り出す(AND)', input: { op: 'AND', width: 8, a: '0b10110110', b: '0x0F', shift: 1 } },
      { name: '特定ビットを立てる(OR)', input: { op: 'OR', width: 8, a: '0b10000001', b: '0b00011000', shift: 1 } },
      { name: 'ビット反転(XOR)', input: { op: 'XOR', width: 8, a: '0b11001010', b: '0xFF', shift: 1 } },
      { name: '-8 の算術右シフト', input: { op: 'SAR', width: 8, a: '-8', b: '0', shift: 2 } },
      { name: '左シフトは ×2', input: { op: 'SHL', width: 8, a: '13', b: '0', shift: 3 } }
    ],
    render: function (f, out) {
      var t = '<table class="bit-table"><thead><tr><th></th>';
      for (var i = f.w - 1; i >= 0; i--) t += '<th class="' + ((i % 4 === 0 && i) ? 'sep' : '') + '">' + i + '</th>';
      t += '</tr></thead><tbody>' + bitRow('A', f.A, f.cur) + bitRow('B', f.B, f.cur) + '<tr class="rule"><td colspan="' + (f.w + 1) + '"></td></tr>' + bitRow('結果', f.R, f.cur, 'res') + '</tbody></table>';
      var note = '';
      if (f.shiftStep) note = '<p class="note">あふれたビット: <span class="mono strong">' + f.dropped + '</span> / 補充したビット: <span class="mono strong">' + f.filled + '</span>(' + f.shiftStep + ' 回目)</p>';
      if (f.done) note += '<p class="big mono">' + esc(f.result.bin) + '</p>';
      return {
        viz: '<div class="scroll-x">' + t + '</div>' + note,
        state: [['演算', L.OPS[f.op].label + '(' + L.OPS[f.op].sym + ')'], ['A', out.a.bin + ' = ' + out.a.unsigned + '(符号付き ' + out.a.signed + ')'], ['B', out.b ? out.b.bin + ' = ' + out.b.unsigned : '-'], ['処理中のビット', f.cur >= 0 ? 'ビット' + f.cur : (f.shiftStep ? 'シフト ' + f.shiftStep + ' 回目' : '-')]]
      };
    },
    resultRows: function (out) {
      var r = out.result;
      return [['2進数', r.bin], ['16進数', r.hex], ['符号なし10進数', r.unsigned], ['符号付き10進数(2の補数)', r.signed]];
    },
    content: {
      definition: '<p><b>ビット演算</b>は、整数を2進数のビット列とみなし、各ビットに論理演算を行う操作です。AND(両方1なら1)、OR(どちらか1なら1)、XOR(異なれば1)、NOT(反転)と、ビット列を左右にずらす<b>シフト</b>があります。</p>',
      principle: '<ul><li><b>マスク</b>: AND で 0 のビットを消し(取り出し)、OR で 1 のビットを立て(設定)、XOR で 1 のビットを反転します。</li><li><b>左シフト</b> n ビットは 2<sup>n</sup> 倍(あふれたビットは消える)。<b>論理右シフト</b>は上位に 0 を、<b>算術右シフト</b>は符号ビットを補充し、負数でも ÷2<sup>n</sup>(切り捨て方向は −∞)になります。</li><li><b>2の補数</b>: w ビットの最上位ビットを −2<sup>w−1</sup> の重みとみなす表現。−x は「NOT x + 1」で得られます。</li></ul>',
      example: '<p>8ビットで 1011 0110 AND 0000 1111 = 0000 0110。上位4ビットが 0 のマスクにより、下位4ビット(0110 = 6)だけが残ります。−8 = 1111 1000 を算術右シフト2回すると 1111 1110 = −2。</p>',
      points: '<ul><li>同じビット列でも「符号なし」と「符号付き」で値が変わります(例: 8ビットの 1111 1111 は 255 または −1)。</li><li>IP アドレスとサブネットマスクの AND は、ネットワークアドレスの計算そのものです(「IPアドレス・サブネット」参照)。</li></ul>',
      quiz: [
        { q: '8ビットの 1100 1010 XOR 1111 1111 の結果は?', choices: ['0011 0101', '1100 1010', '1111 1111', '0000 0000'], answer: 0, explain: 'すべて 1 との XOR は全ビットの反転(NOT と同じ)になります。' },
        { q: '8ビットの2の補数で 1111 1100 が表す値は?', choices: ['252', '−4', '−3', '−124'], answer: 1, explain: '−128+64+32+16+8+4 = −4。または NOT して 1 を足すと 0000 0100 = 4 なので −4。' },
        { q: '符号付き整数 −16 を2ビット算術右シフトした結果は?', choices: ['−4', '4', '60', '−64'], answer: 0, explain: '算術右シフトは符号ビットを補充するので、−16 ÷ 2² = −4 になります。論理右シフトだと 8ビットでは 60 になります。' }
      ]
    }
  });
}(CSL));
