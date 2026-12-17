/* 11. ネットワーク上のパケット転送 */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.routing, S = CSL.logic.subnet;

  function graphSvg(topo, f) {
    var names = topo.order, n = names.length, W = 520, H = 260, cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 - 40;
    var pos = {};
    names.forEach(function (name, i) {
      var a = -Math.PI / 2 + 2 * Math.PI * i / n;
      pos[name] = n === 1 ? { x: cx, y: cy } : { x: cx + R * 1.5 * Math.cos(a), y: cy + R * Math.sin(a) };
    });
    var edges = {}, svg = '';
    names.forEach(function (name) {
      topo.routers[name].routes.forEach(function (r) { if (!r.direct) { var k = [name, r.nextHop].sort().join('|'); edges[k] = true; } });
    });
    var pathEdges = {};
    for (var i = 1; i < f.path.length; i++) pathEdges[[f.path[i - 1], f.path[i]].sort().join('|')] = true;
    Object.keys(edges).forEach(function (k) {
      var ab = k.split('|'), a = pos[ab[0]], b = pos[ab[1]];
      svg += '<line x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" class="edge' + (pathEdges[k] ? ' on' : '') + '"/>';
    });
    names.forEach(function (name) {
      var p = pos[name], cls = 'node';
      if (f.path.indexOf(name) >= 0) cls += ' visited';
      if (name === f.router) cls += f.outcome ? (f.outcome.status === 'delivered' ? ' ok' : ' ng') : ' cur';
      svg += '<g class="' + cls + '"><rect x="' + (p.x - 34) + '" y="' + (p.y - 16) + '" width="68" height="32"/><text x="' + p.x + '" y="' + (p.y + 5) + '" text-anchor="middle">' + esc(name) + '</text></g>';
    });
    return '<svg class="topo" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="ルーターの接続図">' + svg + '</svg>';
  }

  CSL.registerSim({
    id: 'routing', no: 11, category: 'network', title: 'ネットワーク上のパケット転送',
    summary: '各ルーターがルーティングテーブルを最長一致で検索し、TTL を減らしながらパケットを転送する様子を追跡します。',
    keywords: ['ルーティング', 'ルーター', 'パケット', '転送', '最長一致', 'ロンゲストマッチ', 'TTL', 'デフォルトルート', 'ネクストホップ'],
    priority: true,
    logic: L,
    fields: [
      { key: 'topology', label: 'ルーターとルーティングテーブル', type: 'textarea', rows: 12, help: '[ルーター名] の行の下に「宛先ネットワーク/長さ 転送先」を記述。転送先はルーター名、直接接続は direct。' },
      { key: 'source', label: '送信元ルーター', type: 'text' },
      { key: 'dest', label: '宛先 IP アドレス', type: 'text' },
      { key: 'ttl', label: 'TTL(初期値)', type: 'number', min: 1, max: 64, number: true }
    ],
    samples: [
      { name: '最長一致で経路が分かれる', input: { topology: '[R1]\n192.168.1.0/24 direct\n10.0.0.0/8 R2\n10.20.0.0/16 R3\n0.0.0.0/0 R4\n\n[R2]\n10.0.0.0/8 direct\n0.0.0.0/0 R1\n\n[R3]\n10.20.0.0/16 direct\n0.0.0.0/0 R1\n\n[R4]\n0.0.0.0/0 direct  # インターネット側', source: 'R1', dest: '10.20.5.9', ttl: 8 } },
      { name: '複数ホップの転送', input: { topology: '[R1]\n192.168.1.0/24 direct\n0.0.0.0/0 R2\n\n[R2]\n172.16.0.0/16 R3\n192.168.1.0/24 R1\n\n[R3]\n172.16.8.0/22 R4\n172.16.0.0/16 direct\n192.168.0.0/16 R2\n\n[R4]\n172.16.8.0/22 direct\n0.0.0.0/0 R3', source: 'R1', dest: '172.16.9.20', ttl: 16 } },
      { name: '経路ループで TTL 切れ', input: { topology: '[R1]\n10.0.0.0/8 R2\n\n[R2]\n0.0.0.0/0 R3\n\n[R3]\n0.0.0.0/0 R1', source: 'R1', dest: '10.1.1.1', ttl: 6 } },
      { name: '経路なしで破棄', input: { topology: '[R1]\n192.168.1.0/24 direct\n10.0.0.0/8 R2\n\n[R2]\n10.0.0.0/8 direct', source: 'R1', dest: '8.8.8.8', ttl: 8 } }
    ],
    render: function (f, out, input) {
      var topo = L.parseTopology(input.topology);
      var dest = S.parseIp(input.dest).value;
      var table = topo.routers[f.router].routes;
      var rows = table.map(function (r, i) {
        var cls = [];
        if (i === f.entry) cls.push('cur');
        if (i === f.best) cls.push('best');
        var masked = (dest & r.mask) >>> 0;
        var checked = f.entry >= 0 && i <= f.entry;
        var res = checked || f.outcome || f.forward ? (masked === r.network ? '一致' : '不一致') : '';
        return '<tr class="' + cls.join(' ') + '"><td class="mono">' + esc(r.text) + '</td><td class="num">/' + r.prefix + '</td><td>' + (r.direct ? '直接接続' : esc(r.nextHop)) + '</td><td class="mono">' + (checked ? S.ipToString(masked) : '') + '</td><td>' + res + '</td></tr>';
      }).join('');
      var html = graphSvg(topo, f) +
        '<h4 class="viz-h">' + esc(f.router) + ' のルーティングテーブル</h4><table class="data-table"><thead><tr><th>宛先ネットワーク</th><th class="num">長さ</th><th>転送先</th><th>宛先 AND マスク</th><th>照合</th></tr></thead><tbody>' + rows + '</tbody></table>' +
        '<p class="legend"><span class="lg compare">照合中の経路</span><span class="lg found">採用(最長一致)</span></p>';
      return {
        viz: html,
        state: [['現在のルーター', f.router], ['宛先 IP', input.dest], ['TTL', f.ttl], ['経由したルーター', f.path.join(' → ')], ['現時点の最長一致', f.best >= 0 ? table[f.best].text : '(なし)']]
      };
    },
    resultRows: function (out) {
      var r = out.result;
      return [['結果', r.label], ['経路', r.path.join(' → ')], ['ホップ数(転送回数)', r.hops], ['到着時の TTL', r.ttlLeft], ['最終ルーター', r.finalRouter]];
    },
    content: {
      definition: '<p><b>ルーティング</b>とは、異なるネットワーク間でパケットを宛先まで届けるための経路選択です。各ルーターは<b>ルーティングテーブル</b>(宛先ネットワーク、プレフィックス長、ネクストホップ)を持ち、パケットごとに転送先を決めます。</p>',
      principle: '<ul><li><b>最長一致(ロンゲストマッチ)</b>: 宛先 IP とマスクの AND が宛先ネットワークに一致する経路のうち、プレフィックス長が最も長い(より具体的な)経路を採用します。</li><li><b>デフォルトルート</b> 0.0.0.0/0 はすべての宛先に一致する最も短い経路で、他に一致しない場合に使われます。</li><li><b>TTL</b>(Time To Live): ルーターはパケットを処理するたびに TTL を 1 減らし、0 になったパケットを破棄して ICMP 時間超過を返します。経路のループでパケットが永久に回り続けるのを防ぎます。</li><li>一致する経路がなければ破棄し、ICMP 宛先到達不能を返します。</li></ul>',
      example: '<p>R1 が 10.0.0.0/8 → R2 と 10.20.0.0/16 → R3 を持つとき、宛先 10.20.5.9 は両方に一致しますが、/16 の方が長いので R3 へ転送します。宛先 10.30.1.1 なら /8 のみ一致し R2 へ転送します。</p>',
      points: '<ul><li>テーブルの記述順は結果に影響しません(最長一致は順序に依存しない)。このシミュレーターでは上から順に全経路を照合し、その時点の最長一致を更新していく過程を表示します。</li><li>traceroute コマンドは TTL を 1 から順に増やして送り、時間超過を返したルーターを調べることで経路を表示します。</li></ul>',
      quiz: [
        { q: 'テーブルに 0.0.0.0/0、172.16.0.0/12、172.16.4.0/22 があるとき、宛先 172.16.6.1 に使われる経路は?', choices: ['0.0.0.0/0', '172.16.0.0/12', '172.16.4.0/22', 'どれにも一致しない'], answer: 2, explain: '3つとも一致しますが(172.16.6.1 AND /22 = 172.16.4.0)、最も長い /22 が採用されます。' },
        { q: '経路がループしているとき、TTL=3 のパケットは送信元ルーターを1台目として何台目のルーターで破棄される?', choices: ['2台目', '3台目', '4台目', '破棄されず回り続ける'], answer: 1, explain: '1台目で 3→2、2台目で 2→1、3台目で 1→0 となり破棄されます。TTL があるのでループしても永久には回りません(サンプル「経路ループで TTL 切れ」で確認)。' },
        { q: 'デフォルトルートの説明として正しいのは?', choices: ['最も優先される経路', 'プレフィックス長 32 の経路', '他に一致する経路がないときに使われる経路', 'ブロードキャスト専用の経路'], answer: 2, explain: '0.0.0.0/0 はプレフィックス長 0 で全宛先に一致するため、最長一致では最後の選択肢になります。' }
      ]
    }
  });
}(CSL));
