/*
 * ネットワーク上のパケット転送(ルーティングテーブルと最長一致検索)
 * 各ルーターでルーティングテーブルを上から順に照合し、最長プレフィックス一致で転送先を決める。
 * TTL はパケットを処理(転送・直接接続先への配送)するルーターごとに 1 減らし、0 になったら破棄する。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(require('./subnet.js')); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.routing = factory(root.CSL.logic.subnet); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (subnet) {
  'use strict';

  var NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;

  /**
   * 形式:
   *   [R1]
   *   192.168.1.0/24 direct
   *   10.0.0.0/8 R2
   *   0.0.0.0/0 R3
   */
  function parseTopology(text) {
    var routers = {}, order = [], errors = [], cur = null;
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (raw, idx) {
      var line = raw.replace(/#.*/, '').trim();
      if (!line) return;
      var no = (idx + 1) + ' 行目: ';
      var h = line.match(/^\[(.+)\]$/);
      if (h) {
        var name = h[1].trim();
        if (!NAME_RE.test(name)) { errors.push(no + 'ルーター名「' + name + '」は英字で始まる16文字以内の英数字にしてください。'); cur = null; return; }
        if (routers[name]) { errors.push(no + 'ルーター ' + name + ' が重複しています。'); cur = null; return; }
        cur = routers[name] = { name: name, routes: [] }; order.push(name);
        return;
      }
      if (!cur) { errors.push(no + '経路の前に [ルーター名] の行が必要です。'); return; }
      var parts = line.split(/\s+/);
      if (parts.length !== 2) { errors.push(no + '「宛先ネットワーク/プレフィックス 転送先」の2項目で記述してください(例: 10.0.0.0/8 R2)。'); return; }
      var dst = parts[0], hop = parts[1];
      var sl = dst.indexOf('/');
      if (sl < 0) { errors.push(no + '宛先「' + dst + '」にプレフィックス長(/24 など)がありません。'); return; }
      var ip = subnet.parseIp(dst.slice(0, sl)), pm = subnet.parseMask(dst.slice(sl + 1));
      if (!ip.ok) { errors.push(no + ip.error); return; }
      if (!pm.ok || !/^\d{1,2}$/.test(dst.slice(sl + 1))) { errors.push(no + 'プレフィックス長「' + dst.slice(sl + 1) + '」は 0 ～ 32 の整数です。'); return; }
      var mask = subnet.maskFromPrefix(pm.prefix);
      if (((ip.value & mask) >>> 0) !== ip.value) { errors.push(no + dst + ' はネットワークアドレスではありません(ホスト部が 0 でない。正しくは ' + subnet.ipToString((ip.value & mask) >>> 0) + '/' + pm.prefix + ')。'); return; }
      var isDirect = hop.toLowerCase() === 'direct';
      cur.routes.push({ line: idx + 1, network: ip.value, prefix: pm.prefix, mask: mask, text: dst, nextHop: isDirect ? null : hop, direct: isDirect });
    });
    order.forEach(function (n) {
      routers[n].routes.forEach(function (r) {
        if (!r.direct && !routers[r.nextHop]) errors.push('ルーター ' + n + ' の経路 ' + r.text + ': 転送先「' + r.nextHop + '」が定義されていません(ルーター名または direct)。');
        if (r.nextHop === n) errors.push('ルーター ' + n + ' の経路 ' + r.text + ': 自分自身を転送先にはできません。');
      });
    });
    if (!order.length && !errors.length) errors.push('ルーターを1台以上定義してください。');
    if (order.length > 12) errors.push('ルーターは12台以内にしてください。');
    return { routers: routers, order: order, errors: errors };
  }

  function validate(input) {
    var t = parseTopology(input.topology);
    var errors = t.errors.slice();
    var dst = subnet.parseIp(input.dest);
    if (!dst.ok) errors.push('宛先IP: ' + dst.error);
    var src = String(input.source == null ? '' : input.source).trim();
    if (!t.errors.length && !t.routers[src]) errors.push('送信元ルーター「' + src + '」が定義されていません(候補: ' + t.order.join(', ') + ')。');
    var ttl = Number(input.ttl);
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 64) errors.push('TTL は 1 ～ 64 の整数にしてください。');
    return { ok: errors.length === 0, errors: errors, topo: t, dest: dst.ok ? dst.value : null, source: src, ttl: ttl };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var routers = v.topo.routers, dest = v.dest, frames = [], path = [], ttl = v.ttl;
    var at = v.source, outcome = null, hops = 0;
    var D = subnet.ipToString(dest);
    frames.push({ router: at, ttl: ttl, path: [at], entry: -1, best: -1, desc: '送信元 ' + at + ' から宛先 ' + D + ' へのパケット(TTL=' + ttl + ')の転送を開始します。' });
    path.push(at);
    var guard = 0;
    while (!outcome && guard++ < 200) {
      var table = routers[at].routes, best = -1;
      for (var i = 0; i < table.length; i++) {
        var r = table[i];
        var masked = (dest & r.mask) >>> 0;
        var match = masked === r.network;
        var better = match && (best < 0 || r.prefix > table[best].prefix);
        if (better) best = i;
        frames.push({ router: at, ttl: ttl, path: path.slice(), entry: i, best: best, match: match, masked: masked,
          desc: at + ': 経路 ' + r.text + ' と照合 — ' + D + ' AND ' + subnet.ipToString(r.mask) + ' = ' + subnet.ipToString(masked) + (match ? ' → 一致(/' + r.prefix + ')' + (better ? '。現時点の最長一致に採用' : '。既に長い一致があるため不採用') : ' → 不一致') });
      }
      if (best < 0) {
        outcome = { status: 'unreachable', router: at };
        frames.push({ router: at, ttl: ttl, path: path.slice(), entry: -1, best: -1, outcome: outcome, desc: at + ': 一致する経路もデフォルトルートもないためパケットを破棄します(ICMP 宛先到達不能)。' });
        break;
      }
      var route = table[best];
      ttl--;
      if (ttl <= 0) {
        outcome = { status: 'ttl', router: at };
        frames.push({ router: at, ttl: 0, path: path.slice(), entry: best, best: best, outcome: outcome, desc: at + ': 転送の前に TTL を 1 減らすと 0 になったため破棄します(ICMP 時間超過を送信元へ通知)。経路のループや TTL 不足が考えられます。' });
        break;
      }
      if (route.direct) {
        outcome = { status: 'delivered', router: at };
        frames.push({ router: at, ttl: ttl, path: path.slice(), entry: best, best: best, outcome: outcome, desc: at + ': 最長一致 ' + route.text + ' は直接接続のネットワークです。TTL を ' + (ttl + 1) + ' → ' + ttl + ' に減らし、宛先ホストへ配送して完了します。' });
        break;
      }
      frames.push({ router: at, ttl: ttl, path: path.slice(), entry: best, best: best, forward: route.nextHop, desc: at + ': 最長一致 ' + route.text + ' に従い ' + route.nextHop + ' へ転送します(TTL ' + (ttl + 1) + ' → ' + ttl + ')。' });
      at = route.nextHop; hops++;
      path.push(at);
      frames.push({ router: at, ttl: ttl, path: path.slice(), entry: -1, best: -1, desc: at + ' にパケットが到着しました。ルーティングテーブルを検索します。' });
    }
    var labels = { delivered: '配送成功', unreachable: '宛先到達不能で破棄', ttl: 'TTL 切れで破棄' };
    frames.push({ router: outcome.router, ttl: outcome.status === 'ttl' ? 0 : ttl, path: path.slice(), entry: -1, best: -1, outcome: outcome, done: true, desc: '結果: ' + labels[outcome.status] + '(経路: ' + path.join(' → ') + '、ホップ数 ' + hops + ')' });
    return { ok: true, frames: frames, result: { status: outcome.status, label: labels[outcome.status], path: path, hops: hops, finalRouter: outcome.router, ttlLeft: outcome.status === 'ttl' ? 0 : ttl } };
  }

  /** 参照実装: プレフィックス長の降順に並べ、最初に一致した経路を採用する */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var at = v.source, ttl = v.ttl, path = [at];
    for (var guard = 0; guard < 200; guard++) {
      var sorted = v.topo.routers[at].routes.map(function (r, i) { return { r: r, i: i }; })
        .sort(function (x, y) { return y.r.prefix - x.r.prefix || x.i - y.i; });
      var hit = null;
      for (var k = 0; k < sorted.length; k++) {
        var r = sorted[k].r;
        var block = Math.pow(2, 32 - r.prefix);
        if (Math.floor(v.dest / block) * block === r.network) { hit = r; break; }
      }
      if (!hit) return { status: 'unreachable', path: path };
      ttl--;
      if (ttl <= 0) return { status: 'ttl', path: path };
      if (hit.direct) return { status: 'delivered', path: path };
      at = hit.nextHop; path.push(at);
    }
    return { status: 'ttl', path: path };
  }

  function verify(input, out) {
    var ref = reference(input), r = out.result;
    var checks = [
      { label: '転送結果 = 参照実装(プレフィックス長降順の検索)', ok: ref.status === r.status, expected: ref.status, actual: r.status },
      { label: '経由ルーター列 = 参照実装', ok: ref.path.join('>') === r.path.join('>'), expected: ref.path.join(' → '), actual: r.path.join(' → ') }
    ];
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { parseTopology: parseTopology, validate: validate, run: run, reference: reference, verify: verify };
}));
