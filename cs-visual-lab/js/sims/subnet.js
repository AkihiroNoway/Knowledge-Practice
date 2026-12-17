/* 10. IPアドレス・サブネット */
(function (CSL) {
  'use strict';
  var esc = CSL.util.esc, L = CSL.logic.subnet;

  /** 32ビットを8ビットずつ表示。p ビット目までをネットワーク部として色分け */
  function bits32(label, v, p, cls) {
    var b = L.toBin32(v), cells = '';
    for (var i = 0; i < 32; i++) {
      cells += '<td class="bit ' + (b.charAt(i) === '1' ? 'one' : 'zero') + (i < p ? ' netpart' : ' hostpart') + ((i % 8 === 0 && i) ? ' sep' : '') + '">' + b.charAt(i) + '</td>';
    }
    return '<tr class="' + (cls || '') + '"><th>' + esc(label) + '</th>' + cells + '<td class="dotted mono">' + L.ipToString(v) + '</td></tr>';
  }

  CSL.registerSim({
    id: 'subnet', no: 10, category: 'network', title: 'IPアドレス・サブネット',
    summary: 'IP アドレスとサブネットマスクの AND からネットワークアドレス・ブロードキャスト・ホスト数を求め、サブネット分割と所属判定を行います。',
    keywords: ['IP', 'IPv4', 'サブネット', 'マスク', 'CIDR', 'プレフィックス', 'ネットワークアドレス', 'ブロードキャスト', 'ホスト数'],
    priority: true,
    logic: L,
    fields: [
      { key: 'address', label: 'IP アドレス(/プレフィックス長 可)', type: 'text', help: '例: 192.168.10.77/26' },
      { key: 'mask', label: 'サブネットマスク(任意)', type: 'text', help: 'アドレス欄に /n がない場合に指定。255.255.255.0 または /24。' },
      { key: 'splitPrefix', label: '分割後のプレフィックス長(任意)', type: 'text', help: '例: 元が /24 で 26 を指定すると4分割。' },
      { key: 'checkIp', label: '所属判定する IP(任意)', type: 'text', help: '同じネットワークに属するかを判定します。' }
    ],
    samples: [
      { name: '基本: 192.168.10.77/26', input: { address: '192.168.10.77/26', mask: '', splitPrefix: '', checkIp: '192.168.10.130' } },
      { name: 'マスク表記: 172.16.5.4 / 255.255.240.0', input: { address: '172.16.5.4', mask: '255.255.240.0', splitPrefix: '', checkIp: '172.16.15.200' } },
      { name: 'サブネット分割: 10.0.0.0/24 を /27 に', input: { address: '10.0.0.0/24', mask: '', splitPrefix: '27', checkIp: '' } },
      { name: '境界: /30(ルーター間リンク)', input: { address: '203.0.113.9/30', mask: '', splitPrefix: '', checkIp: '' } },
      { name: '境界: /31 と /32', input: { address: '198.51.100.7/31', mask: '', splitPrefix: '32', checkIp: '' } }
    ],
    render: function (f) {
      var stages = ['ip', 'mask', 'and', 'bc', 'hosts', 'split', 'check', 'result'];
      var at = stages.indexOf(f.stage);
      var rows = bits32('IP アドレス', f.ip, f.prefix);
      if (at >= 1) rows += bits32('マスク /' + f.prefix, f.mask, f.prefix, 'mask');
      if (at >= 2) rows += '<tr class="rule"><td colspan="34"></td></tr>' + bits32('ネットワーク(AND)', f.net, f.prefix, at === 2 ? 'res' : '');
      if (at >= 3) rows += bits32(f.prefix >= 31 ? '末尾アドレス(OR)' : 'ブロードキャスト', f.bc, f.prefix, at === 3 ? 'res' : '');
      if (f.check != null && at >= 6) rows += '<tr class="rule"><td colspan="34"></td></tr>' + bits32('判定対象 IP', f.check, f.prefix) + bits32('判定対象 AND マスク', f.checkNet, f.prefix, 'res');
      var html = '<div class="scroll-x"><table class="bit-table bit32"><tbody>' + rows + '</tbody></table></div>' +
        '<p class="legend"><span class="lg netpart">ネットワーク部(' + f.prefix + ' ビット)</span><span class="lg hostpart">ホスト部(' + (32 - f.prefix) + ' ビット)</span></p>';
      if (f.info && at >= 4) {
        html += '<p class="note">アドレス範囲: <span class="mono">' + L.ipToString(f.net) + ' ～ ' + L.ipToString(f.bc) + '</span>(' + f.info.size + ' 個)、割り当て可能: <span class="mono">' + L.ipToString(f.info.first) + ' ～ ' + L.ipToString(f.info.last) + '</span>(' + f.info.hosts + ' 台)</p>';
      }
      if (f.subnets && at >= 5) {
        var s = f.subnets;
        html += '<h4 class="viz-h">/' + s.prefix + ' への分割(' + s.count + ' 個' + (s.truncated ? '、先頭 ' + s.list.length + ' 個を表示' : '') + ')</h4><div class="scroll-y"><table class="data-table"><thead><tr><th>#</th><th>ネットワーク</th><th>ホスト範囲</th><th>ブロードキャスト</th><th class="num">ホスト数</th></tr></thead><tbody>' +
          s.list.map(function (x) { return '<tr class="' + (x.contains ? 'hl' : '') + '"><td class="num">' + x.index + '</td><td class="mono">' + x.network + '/' + s.prefix + '</td><td class="mono">' + x.first + ' ～ ' + x.last + '</td><td class="mono">' + (s.prefix >= 31 ? '(なし)' : x.broadcast) + '</td><td class="num">' + x.hosts + '</td></tr>'; }).join('') +
          '</tbody></table></div><p class="note">強調表示の行は入力した IP アドレスを含むサブネットです。</p>';
      }
      var names = { ip: '① 2進数化', mask: '② マスク', and: '③ AND', bc: '④ ブロードキャスト', hosts: '⑤ ホスト範囲', split: '⑥ 分割', check: '⑦ 所属判定', result: '完了' };
      return {
        viz: html,
        state: [['段階', names[f.stage]], ['プレフィックス長', '/' + f.prefix], ['サブネットマスク', L.ipToString(f.mask)], ['ネットワークアドレス', f.net != null ? L.ipToString(f.net) : '(未計算)'], ['ブロードキャスト', f.bc != null ? L.ipToString(f.bc) : '(未計算)']]
      };
    },
    resultRows: function (out) {
      var r = out.result;
      var rows = [['ネットワークアドレス', r.network + '/' + r.prefix], ['サブネットマスク', r.mask], ['ワイルドカードマスク', r.wildcard], ['ブロードキャストアドレス', r.broadcast || '(なし: /' + r.prefix + ')'],
        ['ホスト範囲', r.firstHost + ' ～ ' + r.lastHost], ['アドレス数 / ホスト数', r.addresses + ' / ' + r.hosts], ['種別', r.kind], ['旧クラス(参考)', r.cls]];
      if (r.note) rows.push(['補足', r.note]);
      if (r.subnets) rows.push(['分割', '/' + r.subnets.prefix + ' × ' + r.subnets.count + ' 個(各 ' + r.subnets.size + ' アドレス)']);
      if (r.membership) rows.push(['所属判定', r.membership.ip + ' は ' + (r.membership.inside ? '同じネットワーク' : '別のネットワーク(' + r.membership.net + ')')]);
      return rows;
    },
    content: {
      definition: '<p><b>IPv4 アドレス</b>は32ビットの識別子で、8ビットずつ10進数で表します(ドット付き10進表記)。先頭側の<b>ネットワーク部</b>と後ろ側の<b>ホスト部</b>に分かれ、その境界を<b>サブネットマスク</b>(1が連続するビット列)または<b>プレフィックス長</b>(/24 など、1の個数)で示します(CIDR 表記)。</p>',
      principle: '<ul><li><b>ネットワークアドレス</b> = IP アドレス AND マスク(ホスト部をすべて 0)。</li><li><b>ブロードキャストアドレス</b> = ネットワークアドレス OR マスクの反転(ホスト部をすべて 1)。</li><li><b>ホスト数</b> = 2<sup>ホスト部のビット数</sup> − 2(ネットワークアドレスとブロードキャストを除く)。ただし /31 は2台(RFC 3021)、/32 は1台。</li><li><b>サブネット分割</b>: ホスト部から k ビット借りると 2<sup>k</sup> 個のサブネットになり、各サブネットのアドレス数は 1/2<sup>k</sup> になります。</li><li><b>所属判定</b>: 相手の IP に自分のマスクを AND し、自分のネットワークアドレスと一致すれば同一ネットワーク(直接通信)、異なればルーター(デフォルトゲートウェイ)経由です。</li></ul>',
      example: '<p>192.168.10.77/26: 第4オクテット 77 = 0100 1101、マスク 255.255.255.192 = 1100 0000。AND で 0100 0000 = 64 → ネットワーク 192.168.10.64。ホスト部(下位6ビット)を全部 1 にすると 0111 1111 = 127 → ブロードキャスト 192.168.10.127。ホストは 2⁶ − 2 = 62 台(.65 ～ .126)。</p>',
      points: '<ul><li>マスクの「区切りのよいオクテット」に注目すると暗算できます: 256 − 192 = 64 がブロックサイズで、ネットワークアドレスは 64 の倍数になります。</li><li>10.0.0.0/8、172.16.0.0/12、192.168.0.0/16 はプライベートアドレスです。</li></ul>',
      quiz: [
        { q: '172.16.37.200/20 のネットワークアドレスは?', choices: ['172.16.32.0', '172.16.37.0', '172.16.0.0', '172.16.36.0'], answer: 0, explain: '/20 の第3オクテットのマスクは 240(ブロック 16)。37 を 16 の倍数に切り捨てると 32 なので 172.16.32.0 です。' },
        { q: '/27 のサブネットで割り当て可能なホスト数は?', choices: ['30', '32', '62', '14'], answer: 0, explain: 'ホスト部は 32−27 = 5 ビット。2⁵ − 2 = 30 台です。' },
        { q: '192.168.1.0/24 を /26 に分割したときのサブネット数と、各サブネットのホスト数は?', choices: ['2個・126台', '4個・62台', '4個・64台', '8個・30台'], answer: 1, explain: '借りるビットは 26−24 = 2 で 2² = 4 個。各サブネットのホスト部は 6 ビットで 2⁶ − 2 = 62 台です。' }
      ]
    }
  });
}(CSL));
