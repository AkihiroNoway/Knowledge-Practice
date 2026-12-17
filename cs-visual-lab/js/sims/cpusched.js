/* 15. CPU スケジューリング */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.cpusched, round = CSL.util.round;

  function gantt(g, names, upto) {
    var len = g.length;
    var head = '<tr><th></th>' + g.map(function (_, t) { return '<th class="t">' + t + '</th>'; }).join('') + '</tr>';
    var rows = names.map(function (n, pi) {
      return '<tr><th>' + esc(n) + '</th>' + g.map(function (x, t) { return '<td class="' + (x === n ? 'run p' + (pi % 6) : '') + (t === upto ? ' now' : '') + '"></td>'; }).join('') + '</tr>';
    }).join('');
    var idle = '<tr><th>アイドル</th>' + g.map(function (x, t) { return '<td class="' + (x === null ? 'idle' : '') + (t === upto ? ' now' : '') + '"></td>'; }).join('') + '</tr>';
    return '<div class="scroll-x"><table class="gantt"><thead>' + head + '</thead><tbody>' + rows + idle + '</tbody></table></div>';
  }

  CSL.registerSim({
    id: 'cpusched', no: 15, category: 'os', title: 'CPUスケジューリング',
    summary: 'FCFS・SJF・SRTF・ラウンドロビン・優先度方式でプロセスに CPU を割り当て、ガントチャートと待ち時間を比較します。',
    keywords: ['CPU', 'スケジューリング', 'FCFS', 'SJF', 'SRTF', 'ラウンドロビン', 'RR', '優先度', 'ターンアラウンド', '待ち時間', 'ガントチャート', 'OS'],
    logic: L,
    fields: [
      { key: 'algorithm', label: 'アルゴリズム', type: 'select', options: Object.keys(L.ALGORITHMS).map(function (k) { return [k, L.ALGORITHMS[k].label]; }) },
      { key: 'quantum', label: 'タイムクォンタム', type: 'number', min: 1, max: 10, number: true, showIf: function (i) { return i.algorithm === 'RR'; } },
      { key: 'processes', label: 'プロセス(1行に「名前, 到着時刻, 実行時間, 優先度」)', type: 'textarea', rows: 6, mono: true, help: '優先度は小さいほど優先(省略時 0)。最大10プロセス、実行時間 1～30。' }
    ],
    samples: [
      { name: 'SRTF(教科書の例)', input: { algorithm: 'SRTF', quantum: 2, processes: 'P1, 0, 8\nP2, 1, 4\nP3, 2, 9\nP4, 3, 5' } },
      { name: 'FCFS(コンボイ効果)', input: { algorithm: 'FCFS', quantum: 2, processes: 'P1, 0, 24\nP2, 0, 3\nP3, 0, 3' } },
      { name: 'ラウンドロビン q=4', input: { algorithm: 'RR', quantum: 4, processes: 'P1, 0, 24\nP2, 0, 3\nP3, 0, 3' } },
      { name: 'SJF(同時到着)', input: { algorithm: 'SJF', quantum: 2, processes: 'P1, 0, 6\nP2, 0, 8\nP3, 0, 7\nP4, 0, 3' } },
      { name: '優先度(横取りあり)', input: { algorithm: 'PPRIO', quantum: 2, processes: 'P1, 0, 5, 3\nP2, 1, 3, 1\nP3, 2, 4, 4\nP4, 4, 2, 2' } }
    ],
    render: function (f, out, input) {
      var names = out.result.metrics.map(function (m) { return m.name; });
      var procs = L.parseProcesses(input.processes).list;
      var g = f.gantt.concat(f.final ? [] : [f.running]);
      while (g.length < out.result.gantt.length) g.push(undefined); // 将来の時刻は空欄で表示し、表の幅を固定する
      var html = '<h4 class="viz-h">ガントチャート(列 = 時刻、塗り = 実行中)</h4>' + gantt(g, names, f.final ? -1 : f.t);
      html += '<div class="two-col"><div><h4 class="viz-h">レディキュー(先頭 → 末尾)</h4><div class="queue small">' + (f.ready.length ? f.ready.map(function (n) { return '<div class="slot h"><span class="slot-val">' + esc(n) + '</span></div>'; }).join('') : '<span class="muted">(空)</span>') + '</div></div>' +
        '<div><h4 class="viz-h">プロセスの状態</h4><table class="data-table"><thead><tr><th>名前</th><th class="num">到着</th><th class="num">実行</th><th class="num">優先度</th><th class="num">残り</th><th>状態</th></tr></thead><tbody>' +
        procs.map(function (p) {
          var st = f.done[p.name] != null && f.done[p.name] <= f.t ? '完了(t=' + f.done[p.name] + ')' : p.name === f.running ? '実行中' : f.ready.indexOf(p.name) >= 0 ? '待機' : p.arrival > f.t ? '未到着' : '-';
          return '<tr class="' + (p.name === f.running ? 'hl' : '') + '"><td>' + esc(p.name) + '</td><td class="num">' + p.arrival + '</td><td class="num">' + p.burst + '</td><td class="num">' + p.priority + '</td><td class="num">' + f.rem[p.name] + '</td><td>' + st + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
      return {
        viz: html,
        state: [['時刻 t', f.t], ['実行中', f.running || (f.final ? '-' : 'なし(アイドル)')], ['レディキュー', f.ready.join(', ') || '(空)']].concat(input.algorithm === 'RR' && !f.final ? [['クォンタム使用量', f.used + ' / ' + input.quantum]] : [])
      };
    },
    resultRows: function (out) {
      var r = out.result;
      var table = '<table class="data-table"><thead><tr><th>名前</th><th class="num">到着</th><th class="num">実行</th><th class="num">開始</th><th class="num">完了</th><th class="num">ターンアラウンド</th><th class="num">待ち</th><th class="num">応答</th></tr></thead><tbody>' +
        r.metrics.map(function (m) { return '<tr><td>' + esc(m.name) + '</td><td class="num">' + m.arrival + '</td><td class="num">' + m.burst + '</td><td class="num">' + m.start + '</td><td class="num">' + m.completion + '</td><td class="num">' + m.turnaround + '</td><td class="num">' + m.waiting + '</td><td class="num">' + m.response + '</td></tr>'; }).join('') + '</tbody></table>';
      return [['平均ターンアラウンド時間', round(r.avgTurnaround)], ['平均待ち時間', round(r.avgWaiting)], ['平均応答時間', round(r.avgResponse)], ['全体の完了時刻', r.makespan], ['CPU 使用率', round(r.utilization * 100, 1) + '%'], ['プロセス切り替え回数', r.contextSwitches], ['プロセス別', table, true]];
    },
    content: {
      definition: '<p><b>CPU スケジューリング</b>とは、実行可能な(レディ状態の)プロセスのうち、どれにいつ CPU を割り当てるかを OS が決めることです。実行中のプロセスを途中で止めて切り替える方式を<b>横取り(プリエンプティブ)</b>方式といいます。</p>',
      principle: '<table class="plain"><thead><tr><th>方式</th><th>選び方</th><th>横取り</th></tr></thead><tbody>' +
        '<tr><td>FCFS</td><td>到着順</td><td>なし</td></tr><tr><td>SJF</td><td>実行時間が最短のもの</td><td>なし</td></tr><tr><td>SRTF</td><td>残り時間が最短のもの(より短いものが到着したら横取り)</td><td>あり</td></tr>' +
        '<tr><td>ラウンドロビン</td><td>到着順に一定時間(タイムクォンタム)ずつ交代</td><td>あり(時間切れ)</td></tr><tr><td>優先度</td><td>優先度が最も高いもの(この教材では値が小さいほど高い)</td><td>両方式</td></tr></tbody></table>' +
        '<ul><li><b>ターンアラウンド時間</b> = 完了時刻 − 到着時刻、<b>待ち時間</b> = ターンアラウンド時間 − 実行時間、<b>応答時間</b> = 初めて実行された時刻 − 到着時刻。</li><li>同順位の場合は「到着が早い順、さらに入力順」とし、RR では同時刻の新規到着をクォンタム切れのプロセスより先にキューへ入れます(教科書で一般的な約束)。</li></ul>',
      example: '<p>P1(実行24)、P2(3)、P3(3) が時刻 0 に到着: FCFS では待ち時間 0, 24, 27 で平均 17。短い P2・P3 が長い P1 の後ろで待たされる現象を<b>コンボイ効果</b>といいます。SJF なら P2, P3, P1 の順で平均 3。RR(q=4)では平均約 5.67 ですが、応答時間が短くなります。</p>',
      points: '<ul><li>SJF/SRTF は平均待ち時間を最小にしますが、実行時間を事前に知る必要があり、長いプロセスが後回しにされ続ける<b>飢餓状態</b>が起こり得ます。対策はエージング(待つほど優先度を上げる)です。</li><li>RR はクォンタムが大きすぎると FCFS に近づき、小さすぎると切り替えのオーバーヘッドが増えます。</li></ul>',
      quiz: [
        { q: '到着 0 で実行時間 P1=6, P2=8, P3=7, P4=3 を SJF で処理したときの平均待ち時間は?', choices: ['7', '10.25', '6', '8'], answer: 0, explain: '実行順は P4(0-3), P1(3-9), P3(9-16), P2(16-24)。待ちは 3, 16, 9, 0 で平均 (3+16+9+0)/4 = 7 です。' },
        { q: '平均待ち時間を最小にすることが知られている非横取り方式は?', choices: ['FCFS', 'SJF', 'ラウンドロビン', '優先度方式'], answer: 1, explain: '短いジョブを先に実行すると、後ろで待つプロセスの待ち時間の合計が最小になります。' },
        { q: 'ラウンドロビンでタイムクォンタムを非常に大きくすると、どの方式に近づく?', choices: ['SJF', 'SRTF', 'FCFS', '優先度方式'], answer: 2, explain: '時間切れが起こらなくなるので、到着順に最後まで実行する FCFS と同じになります。' }
      ]
    }
  });
}(CSL));
