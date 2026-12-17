/* 5. 探索アルゴリズム */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.searching;

  CSL.registerSim({
    id: 'search', no: 5, category: 'algo', title: '探索アルゴリズム',
    summary: '線形探索と二分探索で、比較のたびに探索範囲がどう変わるかを確認します。',
    keywords: ['探索', 'サーチ', '線形', '二分', 'バイナリサーチ', 'search', 'log'],
    priority: true,
    logic: L,
    fields: [
      { key: 'algorithm', label: 'アルゴリズム', type: 'select', options: [['linear', '線形探索'], ['binary', '二分探索']] },
      { key: 'values', label: 'データ(整数、カンマ・空白区切り)', type: 'textarea', rows: 2, help: '1 ～ 64 件。二分探索は昇順に整列済みであることが前提です。' },
      { key: 'target', label: '探索する値', type: 'text' },
      { key: 'autoSort', label: '探索前に昇順に整列する(二分探索のみ)', type: 'checkbox', showIf: function (i) { return i.algorithm === 'binary'; } }
    ],
    samples: [
      { name: '二分探索(16件から 23 を探す)', input: { algorithm: 'binary', values: '2, 5, 8, 12, 16, 23, 38, 41, 45, 56, 61, 72, 77, 85, 91, 99', target: '23', autoSort: false } },
      { name: '線形探索(同じデータ)', input: { algorithm: 'linear', values: '2, 5, 8, 12, 16, 23, 38, 41, 45, 56, 61, 72, 77, 85, 91, 99', target: '23', autoSort: false } },
      { name: '二分探索(存在しない値)', input: { algorithm: 'binary', values: '3, 7, 11, 15, 19, 23, 27', target: '20', autoSort: false } },
      { name: '二分探索(未整列データ → 自動整列)', input: { algorithm: 'binary', values: '42, 7, 19, 3, 88, 51, 26', target: '51', autoSort: true } }
    ],
    render: function (f, out, input) {
      var cells = f.arr.map(function (v, i) {
        var cls = ['cell'];
        if (input.algorithm === 'binary' && f.lo != null && f.hi != null && (i < f.lo || i > f.hi)) cls.push('out');
        if (input.algorithm === 'linear' && f.checked != null && i < f.checked) cls.push('out');
        if (i === f.cur) cls.push(f.hit ? 'found' : 'compare');
        var marks = [];
        if (input.algorithm === 'binary' && !f.done) { if (i === f.lo) marks.push('lo'); if (i === f.mid) marks.push('mid'); if (i === f.hi) marks.push('hi'); }
        return '<div class="' + cls.join(' ') + '"><span class="cell-idx">' + i + '</span><span class="cell-val">' + esc(v) + '</span><span class="cell-mark">' + marks.join(' ') + '</span></div>';
      }).join('');
      return {
        viz: '<div class="cells">' + cells + '</div><p class="legend"><span class="lg compare">比較中</span><span class="lg found">発見</span><span class="lg out">探索範囲外</span></p>',
        state: [['探索値', input.target], ['比較回数', f.comps], ['lo(下端)', f.lo != null && input.algorithm === 'binary' ? f.lo : '-'], ['hi(上端)', f.hi != null && input.algorithm === 'binary' ? f.hi : '-'], ['mid(中央)', f.mid != null ? f.mid : '-'],
          ['残りの探索範囲', input.algorithm === 'binary' && f.lo != null && f.hi != null ? Math.max(0, f.hi - f.lo + 1) + ' 件' : '-']]
      };
    },
    resultRows: function (out, input) {
      var r = out.result;
      return [['結果', r.found ? '発見(位置 ' + r.index + ')' : '見つからない'], ['比較回数', r.comparisons], ['データ件数 n', r.n],
        ['参考: 二分探索の最大比較回数 ⌊log₂n⌋+1', Math.floor(Math.log2(r.n)) + 1], ['参考: 線形探索の最大比較回数 n', r.n]];
    },
    content: {
      definition: '<p><b>探索</b>とは、データの集まりから目的の値(キー)を持つ要素を見つける処理です。<b>線形探索</b>は先頭から順に調べ、<b>二分探索</b>は整列済みデータの中央と比較して探索範囲を半分ずつに絞ります。</p>',
      principle: '<ul><li><b>線形探索</b>: 最大 n 回の比較、計算量 O(n)。整列していなくても使えます。</li><li><b>二分探索</b>: 中央 mid = ⌊(lo+hi)/2⌋ と比較し、キーが大きければ lo = mid+1、小さければ hi = mid−1。範囲が空(lo &gt; hi)になれば「なし」。比較は最大 ⌊log₂n⌋+1 回、計算量 O(log n)。<b>昇順に整列済み</b>であることが前提です。</li></ul>',
      example: '<p>16件のデータで二分探索すると最大 5 回の比較で決着します(⌊log₂16⌋+1 = 5)。1,000,000 件でも最大 20 回です。一方、線形探索は最大 1,000,000 回かかります。</p>',
      points: '<ul><li>二分探索のために毎回整列すると整列の O(n log n) がかかります。探索を何度も行う場合に整列の費用を回収できます。</li><li>境界条件(lo ≤ hi、mid±1)の誤りは無限ループや見落としの原因になります。ステップ実行で lo・hi の変化を確認しましょう。</li></ul>',
      quiz: [
        { q: '整列済みの 1,000 件に対する二分探索の最大比較回数は?', choices: ['10', '11', '500', '1000'], answer: 0, explain: '⌊log₂1000⌋+1 = 9+1 = 10 回。2¹⁰ = 1024 ≥ 1000 と覚えると便利です。' },
        { q: '二分探索を使うための前提条件は?', choices: ['データが整列済みである', 'データに重複がない', 'データ件数が2のべき乗である', 'データが正の数である'], answer: 0, explain: '中央値との大小比較で片側を捨てられるのは、データが整列済みだからです。' },
        { q: 'lo=0, hi=9 で中央の値がキーより小さかったとき、次の探索範囲は?', choices: ['lo=0, hi=3', 'lo=5, hi=9', 'lo=4, hi=9', 'lo=0, hi=4'], answer: 1, explain: 'mid = ⌊(0+9)/2⌋ = 4。a[4] < キー なので lo = mid+1 = 5、hi は 9 のままです。' }
      ]
    }
  });
}(CSL));
