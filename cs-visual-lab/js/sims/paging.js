/* 16. メモリ管理(ページ置換) */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.paging;

  CSL.registerSim({
    id: 'paging', no: 16, category: 'os', title: 'メモリ管理(ページ置換)',
    summary: '仮想記憶のページフォールト時に、FIFO・LRU・OPT がどのページを追い出すかを比較します。',
    keywords: ['メモリ', '仮想記憶', 'ページング', 'ページ置換', 'FIFO', 'LRU', 'OPT', 'ページフォールト', 'Belady', 'OS'],
    logic: L,
    fields: [
      { key: 'algorithm', label: 'アルゴリズム', type: 'select', options: Object.keys(L.ALGORITHMS).map(function (k) { return [k, L.ALGORITHMS[k].label]; }) },
      { key: 'frames', label: 'ページ枠数(実メモリに置けるページ数)', type: 'number', min: 1, max: 8, number: true },
      { key: 'refs', label: 'ページ参照列', type: 'textarea', rows: 2, mono: true, help: '0 ～ 99 のページ番号を空白・カンマ区切りで最大60個。' }
    ],
    samples: [
      { name: 'LRU(教科書の参照列・3枠)', input: { algorithm: 'LRU', frames: 3, refs: '7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1' } },
      { name: 'FIFO(同じ参照列)', input: { algorithm: 'FIFO', frames: 3, refs: '7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1' } },
      { name: 'OPT(同じ参照列)', input: { algorithm: 'OPT', frames: 3, refs: '7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1' } },
      { name: 'Belady の異常(FIFO・4枠)', input: { algorithm: 'FIFO', frames: 4, refs: '1 2 3 4 1 2 5 1 2 3 4 5' } }
    ],
    render: function (f, out, input) {
      var refs = L.validate(input).refs, n = Number(input.frames);
      var head = '<tr><th>参照</th>' + refs.map(function (p, i) { return '<th class="' + (i === f.i ? 'now' : '') + '">' + p + '</th>'; }).join('') + '</tr>';
      var rows = '';
      for (var s = 0; s < n; s++) {
        rows += '<tr><th>枠 ' + s + '</th>' + refs.map(function (p, i) {
          var h = f.history[i];
          if (!h) return '<td></td>';
          var v = h.slots[s];
          var cls = (h.slot === s ? (h.hit ? 'hit' : 'load') : '') + (i === f.i ? ' now' : '');
          return '<td class="' + cls + '">' + (v == null ? '' : v) + '</td>';
        }).join('') + '</tr>';
      }
      var mark = '<tr><th>結果</th>' + refs.map(function (p, i) { var h = f.history[i]; return '<td class="' + (i === f.i ? 'now' : '') + '">' + (h ? (h.hit ? '○' : '×') : '') + '</td>'; }).join('') + '</tr>';
      var html = '<div class="scroll-x"><table class="paging">' + head + rows + mark + '</table></div><p class="legend"><span class="lg found">ヒットしたページ</span><span class="lg write">読み込んだページ</span>(結果: ○ ヒット、× ページフォールト)</p>';
      if (f.victim != null) html += '<p class="note">追い出したページ: <span class="mono strong">' + f.victim + '</span></p>';
      return {
        viz: html,
        state: [['参照位置', f.i >= 0 && f.i < refs.length ? (f.i + 1) + ' / ' + refs.length : '-'], ['参照ページ', f.page != null ? f.page : '-'], ['判定', f.page != null ? (f.hit ? 'ヒット' : 'ページフォールト') : '-'], ['ページフォールト回数', f.faults], ['ヒット回数', f.hits], ['実メモリの内容', f.slots.map(function (x) { return x == null ? '空' : x; }).join(' | ')]]
      };
    },
    resultRows: function (out, input) {
      var r = out.result, others = {};
      ['FIFO', 'LRU', 'OPT'].forEach(function (a) { var o = L.run(Object.assign({}, input, { algorithm: a })); others[a] = o.ok ? o.result.faults : '-'; });
      return [['ページフォールト回数', r.faults], ['ヒット回数', r.hits], ['ヒット率', Math.round(r.hitRate * 1000) / 10 + '%'], ['比較: FIFO / LRU / OPT のフォールト回数', others.FIFO + ' / ' + others.LRU + ' / ' + others.OPT]];
    },
    content: {
      definition: '<p><b>仮想記憶</b>では、プログラムのアドレス空間を固定長の<b>ページ</b>に分け、必要なページだけを実メモリの<b>ページ枠</b>に置きます。参照したページが実メモリにない状態を<b>ページフォールト</b>といい、補助記憶から読み込みます。枠が満杯なら、どれかのページを追い出す(<b>ページ置換</b>)必要があります。</p>',
      principle: '<ul><li><b>FIFO</b>: 最も早く読み込んだページを追い出す。実装は簡単だが、よく使うページも追い出し得る。</li><li><b>LRU</b>(Least Recently Used): 最後に参照されてから最も時間がたったページを追い出す。参照の局所性を利用し、実用上よく近似される。</li><li><b>OPT</b>(最適): 今後最も長く参照されないページを追い出す。フォールト回数が理論上最小だが、将来の参照を知る必要があるため実現不能で、評価の基準として使う。</li></ul>',
      example: '<p>参照列 7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1、枠 3 のときのページフォールト回数は FIFO 15 回、LRU 12 回、OPT 9 回です。</p>',
      points: '<ul><li><b>Belady の異常</b>: FIFO では枠を増やしてもフォールトが増えることがあります(1 2 3 4 1 2 5 1 2 3 4 5 で 3 枠 9 回 → 4 枠 10 回)。LRU と OPT ではこの異常は起こりません。</li><li>ページフォールトが頻発して処理が進まなくなる状態を<b>スラッシング</b>といいます。</li></ul>',
      quiz: [
        { q: '将来の参照列が分かっている場合に最小のページフォールト回数を与える方式は?', choices: ['FIFO', 'LRU', 'OPT', 'ランダム'], answer: 2, explain: 'OPT は最も遠い将来まで使わないページを追い出すため、理論上の最小値になります。' },
        { q: 'Belady の異常が起こり得る方式は?', choices: ['FIFO', 'LRU', 'OPT', 'どれも起こらない'], answer: 0, explain: 'FIFO は枠を増やしたときに実メモリの内容が「部分集合」の関係を保たないため、フォールトが増えることがあります。' },
        { q: '枠 3、FIFO で参照列 1 2 3 1 4 を処理したとき、4 を読み込む際に追い出されるページは?', choices: ['1', '2', '3', '4'], answer: 0, explain: '読み込み順は 1, 2, 3(1 の2回目はヒットで順序は変わらない)。最も古い 1 が追い出されます。LRU なら最近参照された 1 は残り、2 が追い出されます。' }
      ]
    }
  });
}(CSL));
