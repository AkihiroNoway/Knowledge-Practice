/* 次期以降に実装予定のシミュレーター(一覧・検索に表示し、解説の概要だけ提供する) */
(function (CSL) {
  'use strict';
  var planned = [
    { id: 'logic', no: 3, category: 'basic', title: '論理回路', summary: 'AND・OR・NOT・XOR ゲートを組み合わせた半加算器・全加算器の入出力と真理値表を確認します。', keywords: ['論理回路', 'ゲート', '真理値表', '加算器', 'フリップフロップ'],
      definition: '<p>論理回路は、0/1 の入力から論理演算で出力を決める電子回路です。基本ゲート(AND・OR・NOT)の組み合わせで任意の論理関数を実現できます。</p>' },
    { id: 'treegraph', no: 7, category: 'algo', title: '木構造・グラフ', summary: '二分探索木の挿入・削除、深さ優先探索・幅優先探索、最短経路(ダイクストラ法)を可視化します。', keywords: ['木', 'ツリー', '二分探索木', 'グラフ', 'DFS', 'BFS', 'ダイクストラ'],
      definition: '<p>グラフは頂点と辺からなる構造で、閉路のない連結グラフを木と呼びます。探索順序(DFS・BFS)はスタック・キューの使い分けで説明できます。</p>' },
    { id: 'automaton', no: 8, category: 'basic', title: '有限オートマトン', summary: '状態遷移図と入力記号列から、受理・不受理の判定過程を1文字ずつ追跡します。', keywords: ['オートマトン', 'DFA', 'NFA', '状態遷移', '正規表現'],
      definition: '<p>有限オートマトンは、有限個の状態と入力記号による遷移規則を持つ計算モデルです。入力を読み終えた時点で受理状態にあれば、その記号列を受理します。</p>' },
    { id: 'queueing', no: 9, category: 'os', title: '待ち行列理論', summary: 'M/M/1 モデルの利用率・平均待ち時間を公式で計算し、乱数シミュレーションの結果と比較します。', keywords: ['待ち行列', 'M/M/1', '利用率', 'ケンドール', 'リトルの法則'],
      definition: '<p>待ち行列理論は、到着と処理がランダムなシステムの待ち時間や行列の長さを確率的に分析する理論です。M/M/1 では利用率 ρ = λ/μ、平均待ち時間 Wq = ρ/(1−ρ) × 平均サービス時間です。</p>' },
    { id: 'normalize', no: 13, category: 'db', title: 'データベース正規化', summary: '関数従属性をもとに、非正規形から第1・第2・第3正規形へ表を分解する過程を確認します。', keywords: ['正規化', '正規形', '関数従属', '部分関数従属', '推移的関数従属'],
      definition: '<p>正規化は、データの重複と更新時の不整合(更新時異常)を防ぐため、関数従属性に基づいて表を分解する設計手法です。</p>' },
    { id: 'transaction', no: 14, category: 'db', title: 'トランザクション', summary: '並行実行のスケジュールで起こる異常(ロストアップデート等)と、ロック・コミット・ロールバックによる防止を確認します。', keywords: ['トランザクション', 'ACID', 'ロック', 'デッドロック', '分離レベル', 'コミット', 'ロールバック'],
      definition: '<p>トランザクションは、データベースに対する一連の処理を「すべて成功か、すべて取り消し」のまとまりとして扱う単位です。ACID 特性(原子性・一貫性・独立性・永続性)を満たす必要があります。</p>' }
  ];
  planned.forEach(function (p) {
    CSL.registerSim({ id: p.id, no: p.no, category: p.category, title: p.title, summary: p.summary, keywords: p.keywords, status: 'planned',
      content: { definition: p.definition, principle: '', example: '', quiz: [] } });
  });
}(CSL));
