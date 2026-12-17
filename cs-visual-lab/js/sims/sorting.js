/* 4. ソートアルゴリズム */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.sorting;

  function randomList(n) {
    var r = CSL.util.rng(Date.now()), a = [];
    for (var i = 0; i < n; i++) a.push(Math.floor(r() * 99) + 1);
    return a.join(', ');
  }

  CSL.registerSim({
    id: 'sort', no: 4, category: 'algo', title: 'ソートアルゴリズム',
    summary: '6種類の整列アルゴリズムの比較・交換・書き込みを1操作ずつ再生し、計算量の違いを体感します。',
    keywords: ['ソート', '整列', 'バブル', '選択', '挿入', 'マージ', 'クイック', 'ヒープ', 'sort', '計算量'],
    priority: true,
    logic: L,
    fields: [
      { key: 'algorithm', label: 'アルゴリズム', type: 'select', options: Object.keys(L.ALGORITHMS).map(function (k) { return [k, L.ALGORITHMS[k].label]; }) },
      { key: 'order', label: '並び順', type: 'select', options: [['asc', '昇順(小さい順)'], ['desc', '降順(大きい順)']] },
      { key: 'values', label: 'データ(整数、カンマ・空白区切り)', type: 'textarea', rows: 2, help: '1 ～ 50 件、各値 −999 ～ 999。',
        actions: [
          { label: 'ランダム10件', apply: function (i) { return Object.assign({}, i, { values: randomList(10) }); } },
          { label: 'ランダム30件', apply: function (i) { return Object.assign({}, i, { values: randomList(30) }); } },
          { label: '逆順にする', apply: function (i) { var p = L.parseList(i.values); return p.bad.length ? i : Object.assign({}, i, { values: p.values.slice().sort(function (x, y) { return y - x; }).join(', ') }); } }
        ] }
    ],
    samples: [
      { name: 'バブルソート(8件)', input: { algorithm: 'bubble', order: 'asc', values: '5, 3, 8, 1, 9, 2, 7, 4' } },
      { name: '挿入ソート(ほぼ整列済み)', input: { algorithm: 'insertion', order: 'asc', values: '1, 2, 4, 3, 5, 6, 8, 7' } },
      { name: 'マージソート(重複あり)', input: { algorithm: 'merge', order: 'asc', values: '38, 27, 43, 3, 9, 82, 10, 27' } },
      { name: 'クイックソート(整列済み=最悪ケース)', input: { algorithm: 'quick', order: 'asc', values: '1, 2, 3, 4, 5, 6, 7, 8' } },
      { name: 'ヒープソート(降順)', input: { algorithm: 'heap', order: 'desc', values: '4, 10, 3, 5, 1, 8, 6' } },
      { name: '選択ソート(10件)', input: { algorithm: 'selection', order: 'asc', values: '64, 25, 12, 22, 11, 90, 3, 47, 51, 30' } }
    ],
    render: function (f, out, input) {
      var a = f.arr, hl = f.hl || {};
      var vals = a.concat(f.held || []).filter(function (x) { return x !== null; });
      var max = Math.max.apply(null, vals.map(Math.abs).concat([1]));
      var hasNeg = vals.some(function (x) { return x < 0; });
      var sorted = {}; f.sorted.forEach(function (i) { sorted[i] = true; });
      function inArr(list, i) { return list && list.indexOf(i) >= 0; }
      var bars = a.map(function (v, i) {
        var cls = ['bar'];
        if (v === null) cls.push('hole');
        if (sorted[i]) cls.push('sorted');
        if (inArr(hl.compare, i)) cls.push('compare');
        if (inArr(hl.swap, i)) cls.push('swap');
        if (hl.write === i) cls.push('write');
        if (hl.pivot === i) cls.push('pivot');
        if (hl.min === i) cls.push('min');
        if (hl.range && (i < hl.range[0] || i > hl.range[1])) cls.push('out');
        if (hl.heapSize != null && i >= hl.heapSize) cls.push('out');
        var hgt = v === null ? 0 : Math.max(2, Math.round(Math.abs(v) / max * (hasNeg ? 48 : 96)));
        var style = hasNeg ? (v >= 0 ? 'height:' + hgt + '%;margin-bottom:0;bottom:50%' : 'height:' + hgt + '%;top:50%') : 'height:' + hgt + '%';
        return '<div class="' + cls.join(' ') + '" title="a[' + i + ']=' + (v === null ? '空き' : v) + '"><div class="bar-fill" style="' + style + '"></div><span class="bar-val">' + (v === null ? '' : v) + '</span><span class="bar-idx">' + i + '</span></div>';
      }).join('');
      var extra = '';
      if (hl.keyValue != null) extra += '<p class="note">取り出したキー: <span class="mono strong">' + hl.keyValue + '</span></p>';
      if (hl.left || hl.right) extra += '<p class="note">作業領域 左列: <span class="mono">[' + (hl.left || []).join(', ') + ']</span> 右列: <span class="mono">[' + (hl.right || []).join(', ') + ']</span></p>';
      var legend = '<p class="legend"><span class="lg compare">比較中</span><span class="lg swap">交換</span><span class="lg write">書き込み</span><span class="lg pivot">ピボット/最小</span><span class="lg sorted">確定</span><span class="lg out">対象範囲外</span></p>';
      return {
        viz: '<div class="bars' + (hasNeg ? ' neg' : '') + '">' + bars + '</div>' + extra + legend,
        state: [['アルゴリズム', L.ALGORITHMS[input.algorithm].label], ['比較回数', f.comps], ['交換回数', f.swaps], ['書き込み回数', f.writes], ['確定した要素数', f.sorted.length + ' / ' + a.length],
          ['対象範囲', hl.range ? 'a[' + hl.range[0] + '..' + hl.range[1] + ']' : hl.heapSize != null ? 'ヒープ a[0..' + (hl.heapSize - 1) + ']' : '-']]
      };
    },
    resultRows: function (out, input) {
      var r = out.result, info = L.ALGORITHMS[input.algorithm], n = r.n;
      return [['整列結果', r.sorted.join(', ')], ['比較回数', r.comparisons], ['交換回数', r.swaps], ['書き込み回数', r.writes],
        ['参考: n(n−1)/2', n * (n - 1) / 2], ['参考: n log₂ n', Math.round(n * Math.log2(Math.max(n, 1)))], ['計算量(時間)', info.complexity], ['安定性', info.stable ? '安定(同じ値の順序を保つ)' : '不安定']];
    },
    content: {
      definition: '<p><b>ソート(整列)</b>とは、データを決められた順序(昇順・降順)に並べ替える処理です。性能は<b>比較回数・交換(移動)回数</b>で評価し、データ量 n に対する増え方を<b>計算量</b>(O記法)で表します。</p>',
      principle: '<table class="plain"><thead><tr><th>方式</th><th>考え方</th><th>計算量</th><th>安定</th></tr></thead><tbody>' +
        '<tr><td>バブル</td><td>隣同士を比較・交換し、最大値を末尾へ「浮かせる」</td><td>O(n²)</td><td>○</td></tr>' +
        '<tr><td>選択</td><td>未整列部分の最小値を探し先頭と交換</td><td>O(n²)</td><td>×</td></tr>' +
        '<tr><td>挿入</td><td>整列済み部分の正しい位置へ1つずつ挿入</td><td>O(n²)、ほぼ整列済みなら O(n)</td><td>○</td></tr>' +
        '<tr><td>マージ</td><td>半分に分割して整列し、2列を小さい順に併合(分割統治)</td><td>O(n log n)</td><td>○</td></tr>' +
        '<tr><td>クイック</td><td>ピボットより小さい/大きいで分割し再帰(分割統治)</td><td>平均 O(n log n)、最悪 O(n²)</td><td>×</td></tr>' +
        '<tr><td>ヒープ</td><td>最大ヒープを作り、根(最大値)を末尾と交換して縮める</td><td>O(n log n)</td><td>×</td></tr></tbody></table>',
      example: '<p>[5, 3, 8, 1] をバブルソート: 1巡目で 5↔3、8↔1 を交換し [3, 5, 1, 8](8 が確定)。2巡目で 5↔1 → [3, 1, 5, 8]。3巡目で 3↔1 → [1, 3, 5, 8]。比較は 3+2+1 = 6 回 = n(n−1)/2。</p><p>このシミュレーターのクイックソートは末尾をピボットにする Lomuto 法のため、整列済みデータで分割が偏り最悪の O(n²) になります(サンプル「整列済み=最悪ケース」で比較回数を確認)。</p>',
      points: '<ul><li>同じ n でもデータの並び方で比較回数が変わります(最良・平均・最悪)。</li><li><b>安定</b>なソートは、同じ値の要素の元の順序を保ちます。複数キーで順に並べ替える場合に重要です。</li><li>実務の標準ライブラリは、挿入ソートとマージソートを組み合わせた方式(Timsort など)を採用する例が多いです。</li></ul>',
      quiz: [
        { q: 'n 件のデータを逆順から昇順にバブルソートしたときの比較回数は?', choices: ['n − 1', 'n(n−1)/2', 'n log₂ n', 'n²'], answer: 1, explain: '各巡で比較が1回ずつ減り (n−1)+(n−2)+…+1 = n(n−1)/2 回です。逆順では毎回交換も起こります。' },
        { q: '次のうち安定なソートはどれ?', choices: ['選択ソート', 'クイックソート', 'マージソート', 'ヒープソート'], answer: 2, explain: 'マージソートは等しい値のとき左側を先に取り出すため安定です。選択・クイック・ヒープは離れた位置との交換があり不安定です。' },
        { q: 'ほぼ整列済みのデータで特に高速になるのは?', choices: ['挿入ソート', '選択ソート', 'ヒープソート', 'Lomuto 法のクイックソート'], answer: 0, explain: '挿入ソートは各キーの移動量が小さいほど比較が減り、整列済みなら n−1 回の比較で終わります。選択ソートは常に n(n−1)/2 回比較します。' }
      ]
    }
  });
}(CSL));
