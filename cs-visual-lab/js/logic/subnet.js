/*
 * IPv4 アドレス・サブネット計算
 * 32ビット値は Number(0 ～ 2^32-1)で扱い、ビット演算後は >>> 0 で符号なしに戻す。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.subnet = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_LIST = 64;

  function parseIp(str) {
    var s = String(str == null ? '' : str).trim();
    var parts = s.split('.');
    if (parts.length !== 4) return { ok: false, error: '「' + s + '」は IPv4 アドレスの形式(例: 192.168.1.10)ではありません。' };
    var v = 0;
    for (var i = 0; i < 4; i++) {
      var p = parts[i];
      if (!/^\d{1,3}$/.test(p)) return { ok: false, error: '第' + (i + 1) + 'オクテット「' + p + '」は 0 ～ 255 の数字で入力してください。' };
      if (p.length > 1 && p.charAt(0) === '0') return { ok: false, error: '第' + (i + 1) + 'オクテット「' + p + '」の先頭に 0 は付けません(8進数と誤解されるおそれがあるため)。' };
      var n = Number(p);
      if (n > 255) return { ok: false, error: '第' + (i + 1) + 'オクテット ' + n + ' は 255 を超えています。' };
      v = v * 256 + n;
    }
    return { ok: true, value: v };
  }

  function ipToString(v) { return [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.'); }
  function maskFromPrefix(p) { return p === 0 ? 0 : (0xFFFFFFFF << (32 - p)) >>> 0; }
  function toBin32(v) { return (v >>> 0).toString(2).padStart(32, '0'); }
  function binDotted(v) { var b = toBin32(v); return [b.slice(0, 8), b.slice(8, 16), b.slice(16, 24), b.slice(24)].join('.'); }

  /** "24" "/24" "255.255.255.0" のいずれかからプレフィックス長を得る */
  function parseMask(str) {
    var s = String(str == null ? '' : str).trim().replace(/^\//, '');
    if (/^\d{1,2}$/.test(s)) {
      var p = Number(s);
      if (p > 32) return { ok: false, error: 'プレフィックス長は 0 ～ 32 です。' };
      return { ok: true, prefix: p };
    }
    var ip = parseIp(s);
    if (!ip.ok) return { ok: false, error: 'サブネットマスク「' + s + '」を解釈できません(/24 または 255.255.255.0 の形式)。' };
    var b = toBin32(ip.value);
    if (!/^1*0*$/.test(b)) return { ok: false, error: 'サブネットマスク ' + s + ' は 1 が連続していません(' + binDotted(ip.value) + ')。' };
    return { ok: true, prefix: b.indexOf('0') < 0 ? 32 : b.indexOf('0') };
  }

  function classify(v) {
    var o1 = v >>> 24;
    var cls = o1 < 128 ? 'A' : o1 < 192 ? 'B' : o1 < 224 ? 'C' : o1 < 240 ? 'D(マルチキャスト)' : 'E(予約)';
    function inNet(net, p) { var m = maskFromPrefix(p); return ((v & m) >>> 0) === ((parseIp(net).value & m) >>> 0); }
    var kind = 'グローバル(パブリック)アドレス';
    if (inNet('0.0.0.0', 8)) kind = '「このネットワーク」(0.0.0.0/8、特殊用途)';
    else if (inNet('10.0.0.0', 8) || inNet('172.16.0.0', 12) || inNet('192.168.0.0', 16)) kind = 'プライベートアドレス(RFC 1918)';
    else if (inNet('100.64.0.0', 10)) kind = '共有アドレス空間(CGN 用、RFC 6598)';
    else if (inNet('127.0.0.0', 8)) kind = 'ループバックアドレス';
    else if (inNet('169.254.0.0', 16)) kind = 'リンクローカルアドレス';
    else if (v === 0xFFFFFFFF) kind = '限定ブロードキャストアドレス';
    else if (inNet('224.0.0.0', 4)) kind = 'マルチキャストアドレス';
    else if (inNet('240.0.0.0', 4)) kind = '予約済み(将来用)';
    return { cls: cls, kind: kind };
  }

  function parseAddress(input) {
    var errors = [];
    var raw = String(input.address == null ? '' : input.address).trim();
    var ipPart = raw, prefix = null;
    if (raw.indexOf('/') >= 0) {
      ipPart = raw.slice(0, raw.indexOf('/'));
      var pm = parseMask(raw.slice(raw.indexOf('/') + 1));
      if (!pm.ok) errors.push(pm.error); else prefix = pm.prefix;
    }
    var ip = parseIp(ipPart);
    if (!ip.ok) errors.push(ip.error);
    var maskInput = String(input.mask == null ? '' : input.mask).trim();
    if (maskInput) {
      var m2 = parseMask(maskInput);
      if (!m2.ok) errors.push(m2.error);
      else if (prefix != null && prefix !== m2.prefix) errors.push('アドレス欄の /' + prefix + ' とマスク欄の /' + m2.prefix + ' が矛盾しています。どちらか一方にしてください。');
      else prefix = m2.prefix;
    }
    if (prefix == null && !errors.length) errors.push('プレフィックス長(例: /24)またはサブネットマスクを指定してください。');
    return { errors: errors, ip: ip.ok ? ip.value : null, prefix: prefix };
  }

  function validate(input) {
    var a = parseAddress(input);
    var errors = a.errors.slice();
    var split = String(input.splitPrefix == null ? '' : input.splitPrefix).trim().replace(/^\//, '');
    var newPrefix = null;
    if (split !== '') {
      if (!/^\d{1,2}$/.test(split) || Number(split) > 32) errors.push('分割後のプレフィックス長は 0 ～ 32 の整数です。');
      else if (a.prefix != null && Number(split) <= a.prefix) errors.push('分割後のプレフィックス長(/' + split + ')は元の /' + a.prefix + ' より大きくしてください。');
      else newPrefix = Number(split);
    }
    var check = String(input.checkIp == null ? '' : input.checkIp).trim();
    var checkIp = null;
    if (check !== '') { var c = parseIp(check); if (!c.ok) errors.push('所属判定: ' + c.error); else checkIp = c.value; }
    return { ok: errors.length === 0, errors: errors, ip: a.ip, prefix: a.prefix, newPrefix: newPrefix, checkIp: checkIp };
  }

  function hostInfo(net, p) {
    var size = Math.pow(2, 32 - p);
    var bc = (net + size - 1) >>> 0;
    if (p === 32) return { size: 1, hosts: 1, first: net, last: net, broadcast: null, note: '/32 は単一ホストを表します。' };
    if (p === 31) return { size: 2, hosts: 2, first: net, last: bc, broadcast: null, note: '/31 はポイントツーポイント用に2アドレスとも使用できます(RFC 3021)。' };
    return { size: size, hosts: size - 2, first: net + 1, last: bc - 1, broadcast: bc, note: '' };
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var ip = v.ip, p = v.prefix, frames = [];
    var mask = maskFromPrefix(p), wildcard = (~mask) >>> 0;
    var net = (ip & mask) >>> 0;
    var bc = (net | wildcard) >>> 0;
    var hi = hostInfo(net, p);
    var cl = classify(ip);
    var base = { ip: ip, prefix: p, mask: mask };
    var octs = ipToString(ip).split('.');
    frames.push(Object.assign({ stage: 'ip', desc: 'IP アドレス ' + ipToString(ip) + ' の各オクテットを8ビットの2進数に変換します: ' + octs.map(function (o) { return o + '→' + Number(o).toString(2).padStart(8, '0'); }).join('、') }, base));
    frames.push(Object.assign({ stage: 'mask', desc: 'プレフィックス長 /' + p + ' は先頭から ' + p + ' ビットが 1 のマスクです: ' + ipToString(mask) + '(ネットワーク部 ' + p + ' ビット、ホスト部 ' + (32 - p) + ' ビット)' }, base));
    frames.push(Object.assign({ stage: 'and', net: net, desc: 'IP アドレスとマスクのビットごとの AND をとるとホスト部が 0 になり、ネットワークアドレス ' + ipToString(net) + ' が得られます。' }, base));
    frames.push(Object.assign({ stage: 'bc', net: net, bc: bc, wildcard: wildcard, desc: 'ネットワークアドレスとワイルドカード(マスクの反転 ' + ipToString(wildcard) + ')の OR をとると、ホスト部がすべて 1 のブロードキャストアドレス ' + ipToString(bc) + ' が得られます。' }, base));
    frames.push(Object.assign({ stage: 'hosts', net: net, bc: bc, wildcard: wildcard, info: hi,
      desc: 'アドレス数は 2^' + (32 - p) + ' = ' + hi.size + '。' + (p <= 30 ? 'ネットワークアドレスとブロードキャストアドレスを除いた ' + hi.hosts + ' 個がホストに割り当て可能です(' + ipToString(hi.first) + ' ～ ' + ipToString(hi.last) + ')。' : hi.note) }, base));

    var subnets = null;
    if (v.newPrefix != null) {
      var q = v.newPrefix, count = Math.pow(2, q - p), size = Math.pow(2, 32 - q);
      subnets = { prefix: q, count: count, size: size, list: [], truncated: count > MAX_LIST };
      for (var i = 0; i < Math.min(count, MAX_LIST); i++) {
        var sn = net + i * size;
        var h = hostInfo(sn, q);
        subnets.list.push({ index: i, network: ipToString(sn), broadcast: ipToString(sn + size - 1), first: ipToString(h.first), last: ipToString(h.last), hosts: h.hosts, contains: ip >= sn && ip <= sn + size - 1 });
      }
      frames.push(Object.assign({ stage: 'split', net: net, bc: bc, info: hi, subnets: subnets,
        desc: '/' + p + ' を /' + q + ' に分割します。サブネット部として ' + (q - p) + ' ビット借りるので 2^' + (q - p) + ' = ' + count + ' 個、各 ' + size + ' アドレス(ホスト ' + hostInfo(0, q).hosts + ' 台)です。' }, base));
    }
    var membership = null;
    if (v.checkIp != null) {
      var cnet = (v.checkIp & mask) >>> 0;
      membership = { ip: ipToString(v.checkIp), net: ipToString(cnet), inside: cnet === net };
      frames.push(Object.assign({ stage: 'check', net: net, bc: bc, info: hi, subnets: subnets, check: v.checkIp, checkNet: cnet,
        desc: '所属判定: ' + membership.ip + ' AND ' + ipToString(mask) + ' = ' + membership.net + (membership.inside ? '。ネットワークアドレスと一致するので同じネットワークに属します。' : '。' + ipToString(net) + ' と異なるので別のネットワークです(ルーターを経由して通信)。') }, base));
    }
    var result = {
      address: ipToString(ip), prefix: p, mask: ipToString(mask), wildcard: ipToString(wildcard),
      network: ipToString(net), broadcast: hi.broadcast == null ? null : ipToString(hi.broadcast),
      firstHost: ipToString(hi.first), lastHost: ipToString(hi.last), addresses: hi.size, hosts: hi.hosts,
      cls: cl.cls, kind: cl.kind, note: hi.note, subnets: subnets, membership: membership,
      isNetworkAddress: ip === net && p < 31, isBroadcastAddress: ip === bc && p < 31
    };
    frames.push(Object.assign({ stage: 'result', net: net, bc: bc, info: hi, subnets: subnets, check: v.checkIp, result: result,
      desc: '計算完了: ' + result.network + '/' + p + '(' + result.firstHost + ' ～ ' + result.lastHost + '、ホスト ' + result.hosts + ' 台)' + (result.isNetworkAddress ? '。※入力した IP はネットワークアドレスそのものです。' : result.isBroadcastAddress ? '。※入力した IP はブロードキャストアドレスです。' : '') }, base));
    return { ok: true, frames: frames, result: result };
  }

  /** 参照実装: ビット演算を使わず、ブロックサイズによる整数除算で求める */
  function reference(input) {
    var v = validate(input);
    if (!v.ok) return null;
    var block = Math.pow(2, 32 - v.prefix);
    var net = Math.floor(v.ip / block) * block;
    var last = net + block - 1;
    var hosts = v.prefix === 32 ? 1 : v.prefix === 31 ? 2 : block - 2;
    var maskVal = Math.pow(2, 32) - block;
    var r = { network: ipToString(net), broadcast: v.prefix >= 31 ? null : ipToString(last), mask: ipToString(maskVal), hosts: hosts,
      firstHost: ipToString(v.prefix >= 31 ? net : net + 1), lastHost: ipToString(v.prefix >= 31 ? last : last - 1) };
    if (v.newPrefix != null) r.subnetCount = Math.pow(2, v.newPrefix - v.prefix);
    if (v.checkIp != null) r.inside = Math.floor(v.checkIp / block) * block === net;
    return r;
  }

  function verify(input, out) {
    var ref = reference(input), r = out.result;
    var checks = ['network', 'broadcast', 'mask', 'firstHost', 'lastHost', 'hosts'].map(function (k) {
      var names = { network: 'ネットワークアドレス', broadcast: 'ブロードキャストアドレス', mask: 'サブネットマスク', firstHost: '先頭ホスト', lastHost: '末尾ホスト', hosts: 'ホスト数' };
      function show(x) { return x == null ? '(なし)' : String(x); }
      return { label: names[k] + ' = 参照実装(整数除算)', ok: show(ref[k]) === show(r[k]), expected: show(ref[k]), actual: show(r[k]) };
    });
    if (ref.subnetCount != null) checks.push({ label: 'サブネット数', ok: ref.subnetCount === r.subnets.count, expected: String(ref.subnetCount), actual: String(r.subnets.count) });
    if (ref.inside != null) checks.push({ label: '所属判定', ok: ref.inside === r.membership.inside, expected: ref.inside ? '同一' : '別', actual: r.membership.inside ? '同一' : '別' });
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { parseIp: parseIp, parseMask: parseMask, ipToString: ipToString, maskFromPrefix: maskFromPrefix, toBin32: toBin32, binDotted: binDotted, classify: classify, validate: validate, run: run, reference: reference, verify: verify };
}));
