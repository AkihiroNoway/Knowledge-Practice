/* 6. スタック・キュー */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.stackqueue;

  CSL.registerSim({
    id: 'stackqueue', no: 6, category: 'algo', title: 'スタック・キュー',
    summary: '後入れ先出し(LIFO)と先入れ先出し(FIFO)、リングバッファの head・tail の動きを確認します。',
    keywords: ['スタック', 'キュー', 'LIFO', 'FIFO', 'push', 'pop', 'enqueue', 'dequeue', 'リングバッファ', '循環'],
    logic: L,
    fields: [
      { key: 'mode', label: 'データ構造', type: 'select', options: Object.keys(L.MODES).map(function (k) { return [k, L.MODES[k]]; }) },
      { key: 'capacity', label: '容量', type: 'number', min: 1, max: 16, number: true },
      { key: 'ops', label: '操作列(1行に1操作)', type: 'textarea', rows: 8, help: 'push 値 / pop / peek(スタック)、enqueue 値 / dequeue / front(キュー)。# 以降はコメント。' }
    ],
    samples: [
      { name: 'スタック(括弧の対応のイメージ)', input: { mode: 'stack', capacity: 5, ops: 'push A\npush B\npush C\npop\npush D\npeek\npop\npop\npop\npop  # 空なのでアンダーフロー' } },
      { name: 'キュー(窓口の順番待ち)', input: { mode: 'queue', capacity: 4, ops: 'enqueue 客1\nenqueue 客2\nenqueue 客3\ndequeue\nenqueue 客4\nenqueue 客5\nenqueue 客6  # 満杯でオーバーフロー\ndequeue\nfront' } },
      { name: 'リングバッファ(折り返し)', input: { mode: 'ring', capacity: 4, ops: 'enqueue 1\nenqueue 2\nenqueue 3\ndequeue\ndequeue\nenqueue 4\nenqueue 5\nenqueue 6\ndequeue\nenqueue 7' } }
    ],
    render: function (f) {
      var html = '';
      if (f.mode === 'stack') {
        var cells = '';
        for (var i = f.cap - 1; i >= 0; i--) {
          var v = f.items[i];
          cells += '<div class="slot' + (v == null ? ' empty' : '') + (i === f.items.length - 1 ? ' top' : '') + '"><span class="slot-idx">' + i + '</span><span class="slot-val">' + (v == null ? '' : esc(v)) + '</span>' + (i === f.items.length - 1 ? '<span class="slot-tag">top</span>' : '') + '</div>';
        }
        html = '<div class="stack">' + cells + '</div>';
      } else if (f.mode === 'queue') {
        var q = '';
        for (var k = 0; k < f.cap; k++) {
          var w = f.items[k];
          q += '<div class="slot h' + (w == null ? ' empty' : '') + '"><span class="slot-val">' + (w == null ? '' : esc(w)) + '</span><span class="slot-tag">' + (k === 0 && w != null ? 'front' : '') + (k === f.items.length - 1 && w != null ? (k === 0 ? '/' : '') + 'rear' : '') + '</span></div>';
        }
        html = '<p class="note">取り出し側(先頭) ←</p><div class="queue">' + q + '</div><p class="note right">← 追加側(末尾)</p>';
      } else {
        var r = '';
        for (var j = 0; j < f.cap; j++) {
          var x = f.buf[j];
          var tags = [];
          if (j === f.head) tags.push('head');
          if (j === f.tail) tags.push('tail');
          r += '<div class="slot h' + (x == null ? ' empty' : '') + (j === f.head && f.count ? ' top' : '') + '"><span class="slot-idx">buf[' + j + ']</span><span class="slot-val">' + (x == null ? '' : esc(x)) + '</span><span class="slot-tag">' + tags.join(' / ') + '</span></div>';
        }
        html = '<div class="queue">' + r + '</div><p class="note">次の追加位置 tail = (tail + 1) mod ' + f.cap + '、次の取り出し位置 head = (head + 1) mod ' + f.cap + '。末尾まで進むと先頭に折り返します。</p>';
      }
      if (f.error) html += '<p class="alert">' + esc(f.error) + '</p>';
      var outs = (f.outputs || []).map(function (o) { return esc(o.value); }).join(', ');
      html += '<p class="note">取り出し・参照した値の列: <span class="mono">' + (outs || '(なし)') + '</span></p>';
      var size = f.mode === 'ring' ? f.count : f.items.length;
      return {
        viz: html,
        state: [['操作', f.op ? f.op.name + (f.op.arg != null ? ' ' + f.op.arg : '') : '-'], ['要素数 / 容量', size + ' / ' + f.cap], ['結果', f.error ? f.error : (f.value != null ? f.value : '-')]]
          .concat(f.mode === 'ring' ? [['head', f.head], ['tail', f.tail]] : [])
      };
    },
    resultRows: function (out) {
      var r = out.result;
      return [['取り出し・参照した値', r.outputs.map(function (o) { return o.value; }).join(', ') || '(なし)'], ['最終内容(先頭→末尾)', r.final.join(', ') || '(空)'], ['エラー件数', r.errors]];
    },
    content: {
      definition: '<p><b>スタック</b>は最後に入れたものを最初に取り出す(<b>LIFO</b>: Last In First Out)構造で、操作は push(積む)・pop(取り出す)です。<b>キュー</b>は最初に入れたものを最初に取り出す(<b>FIFO</b>: First In First Out)構造で、操作は enqueue(追加)・dequeue(取り出し)です。</p>',
      principle: '<ul><li>スタックは配列と「頂上の位置(top)」だけで実装でき、push・pop とも O(1) です。</li><li>キューを配列で素朴に実装すると、取り出しのたびに要素をずらす必要があり O(n) になります。<b>リングバッファ</b>は head(取り出し位置)と tail(追加位置)を剰余演算で循環させ、どちらも O(1) にします。</li><li>容量を超える追加は<b>オーバーフロー</b>、空からの取り出しは<b>アンダーフロー</b>というエラーです。</li></ul>',
      example: '<p>スタックの用途: 関数呼び出し(コールスタック)、括弧の対応チェック、元に戻す(Undo)。キューの用途: プリンターの印刷待ち、CPU のレディキュー、ネットワーク機器の送信バッファ。</p>',
      points: '<ul><li>リングバッファでは head = tail が「空」と「満杯」の両方で起こり得るため、要素数(count)を別に持つか、1つ空けて区別します。このシミュレーターは count 方式です。</li></ul>',
      quiz: [
        { q: '空のスタックに push 1, push 2, pop, push 3, pop, pop を行ったとき、取り出される順は?', choices: ['1, 2, 3', '2, 3, 1', '2, 1, 3', '3, 2, 1'], answer: 1, explain: 'pop で 2、push 3 の後の pop で 3、最後の pop で 1 が取り出されます。' },
        { q: '容量 4 のリングバッファで head=3, count=2 のとき、tail(次の追加位置)は?', choices: ['0', '1', '4', '5'], answer: 1, explain: 'tail = (head + count) mod 4 = 5 mod 4 = 1。buf[3] と buf[0] に値が入っています。' },
        { q: 'キューが適している処理は?', choices: ['Web ブラウザの「戻る」履歴', '到着順に処理する印刷待ち', '数式の括弧の対応チェック', '関数の呼び出しと戻り'], answer: 1, explain: '先に来たものから処理する場面は FIFO のキューです。他の3つはスタック(LIFO)の典型例です。' }
      ]
    }
  });
}(CSL));
