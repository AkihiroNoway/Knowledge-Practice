// サブネット・パケット転送・CPUスケジューリング・ページ置換の単体テスト
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = (n) => require('../../js/logic/' + n + '.js');
const subnet = L('subnet'), routing = L('routing'), cpu = L('cpusched'), paging = L('paging');

function runOk(mod, input) {
  const out = mod.run(input);
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  const v = mod.verify(input, out);
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter(c => !c.ok)));
  return out;
}

test('サブネット: 代表例 192.168.10.77/26', () => {
  const r = runOk(subnet, { address: '192.168.10.77/26' }).result;
  assert.equal(r.network, '192.168.10.64'); assert.equal(r.broadcast, '192.168.10.127');
  assert.equal(r.firstHost, '192.168.10.65'); assert.equal(r.lastHost, '192.168.10.126');
  assert.equal(r.hosts, 62); assert.equal(r.mask, '255.255.255.192'); assert.equal(r.wildcard, '0.0.0.63');
  assert.equal(r.kind, 'プライベートアドレス(RFC 1918)'); assert.equal(r.cls, 'C');
});
test('サブネット: マスク表記・分割・所属判定', () => {
  const r = runOk(subnet, { address: '172.16.5.4', mask: '255.255.240.0', splitPrefix: '22', checkIp: '172.16.20.1' }).result;
  assert.equal(r.prefix, 20); assert.equal(r.network, '172.16.0.0'); assert.equal(r.subnets.count, 4);
  assert.equal(r.subnets.list[1].network, '172.16.4.0'); assert.equal(r.subnets.list[1].contains, true);
  assert.equal(r.membership.inside, false);
});
test('サブネット: 境界値 /0 /1 /30 /31 /32', () => {
  assert.equal(runOk(subnet, { address: '8.8.8.8/0' }).result.hosts, 4294967294);
  assert.equal(runOk(subnet, { address: '200.1.1.1/1' }).result.network, '128.0.0.0');
  assert.equal(runOk(subnet, { address: '10.0.0.5/30' }).result.hosts, 2);
  const r31 = runOk(subnet, { address: '10.0.0.5/31' }).result;
  assert.equal(r31.hosts, 2); assert.equal(r31.broadcast, null); assert.equal(r31.firstHost, '10.0.0.4');
  const r32 = runOk(subnet, { address: '10.0.0.5/32' }).result;
  assert.equal(r32.hosts, 1); assert.equal(r32.firstHost, '10.0.0.5');
  assert.equal(runOk(subnet, { address: '255.255.255.255/32' }).result.kind, '限定ブロードキャストアドレス');
});
test('サブネット: 異常系', () => {
  for (const a of ['192.168.1/24', '192.168.1.256/24', '192.168.01.1/24', '1.2.3.4/33', 'abc', '1.2.3.4', '1.2.3.4/']) assert.equal(subnet.run({ address: a }).ok, false, a);
  assert.equal(subnet.run({ address: '1.2.3.4', mask: '255.0.255.0' }).ok, false);
  assert.equal(subnet.run({ address: '1.2.3.4/24', mask: '/16' }).ok, false);
  assert.equal(subnet.run({ address: '1.2.3.4/24', splitPrefix: '24' }).ok, false);
  assert.equal(subnet.run({ address: '1.2.3.4/24', checkIp: '1.2.3' }).ok, false);
});
test('サブネット: ランダム2000ケースで参照実装(整数除算)と一致', () => {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let i = 0; i < 2000; i++) {
    const ip = Math.floor(rnd() * 4294967296), p = Math.floor(rnd() * 33);
    runOk(subnet, { address: subnet.ipToString(ip) + '/' + p, checkIp: subnet.ipToString(Math.floor(rnd() * 4294967296)) });
  }
});

const TOPO = `[R1]
192.168.1.0/24 direct
10.0.0.0/8 R2
10.1.0.0/16 R3
0.0.0.0/0 R2
[R2]
10.0.0.0/8 direct
192.168.1.0/24 R1
[R3]
10.1.0.0/16 direct
0.0.0.0/0 R1`;
test('パケット転送: 最長一致で R3 へ(10.1.2.3)', () => {
  const r = runOk(routing, { topology: TOPO, source: 'R1', dest: '10.1.2.3', ttl: 8 }).result;
  assert.deepEqual(r.path, ['R1', 'R3']); assert.equal(r.status, 'delivered'); assert.equal(r.ttlLeft, 6);
});
test('パケット転送: /8 に一致(10.2.0.1)・到達不能・TTL 切れ', () => {
  assert.deepEqual(runOk(routing, { topology: TOPO, source: 'R1', dest: '10.2.0.1', ttl: 8 }).result.path, ['R1', 'R2']);
  assert.equal(runOk(routing, { topology: TOPO, source: 'R2', dest: '8.8.8.8', ttl: 8 }).result.status, 'unreachable');
  const loop = '[A]\n0.0.0.0/0 B\n[B]\n0.0.0.0/0 A';
  const r = runOk(routing, { topology: loop, source: 'A', dest: '1.1.1.1', ttl: 5 }).result;
  assert.equal(r.status, 'ttl'); assert.equal(r.path.length, 5);
  assert.equal(runOk(routing, { topology: loop, source: 'A', dest: '1.1.1.1', ttl: 1 }).result.status, 'ttl');
  // 2台のルーターを通る配送には TTL 3 以上が必要(各ルーターで1減らし、0 になると破棄)
  assert.equal(runOk(routing, { topology: TOPO, source: 'R1', dest: '10.1.2.3', ttl: 3 }).result.status, 'delivered');
  assert.equal(runOk(routing, { topology: TOPO, source: 'R1', dest: '10.1.2.3', ttl: 2 }).result.status, 'ttl');
});
test('パケット転送: 異常系', () => {
  assert.equal(routing.run({ topology: '[R1]\n10.0.0.1/8 direct', source: 'R1', dest: '10.0.0.1', ttl: 8 }).ok, false); // ホスト部が0でない
  assert.equal(routing.run({ topology: '[R1]\n10.0.0.0/8 R9', source: 'R1', dest: '10.0.0.1', ttl: 8 }).ok, false);
  assert.equal(routing.run({ topology: '10.0.0.0/8 direct', source: 'R1', dest: '10.0.0.1', ttl: 8 }).ok, false);
  assert.equal(routing.run({ topology: TOPO, source: 'R7', dest: '10.0.0.1', ttl: 8 }).ok, false);
  assert.equal(routing.run({ topology: TOPO, source: 'R1', dest: '10.0.0.1', ttl: 0 }).ok, false);
  assert.equal(routing.run({ topology: TOPO, source: 'R1', dest: '10.0.0', ttl: 8 }).ok, false);
});

function avgW(input) { return runOk(cpu, input).result.avgWaiting; }
test('CPU: 教科書の例と一致(FCFS・SJF・SRTF・RR・優先度)', () => {
  assert.equal(avgW({ algorithm: 'FCFS', processes: 'P1,0,24\nP2,0,3\nP3,0,3' }), 17);
  assert.equal(avgW({ algorithm: 'SJF', processes: 'P1,0,6\nP2,0,8\nP3,0,7\nP4,0,3' }), 7);
  assert.equal(avgW({ algorithm: 'SRTF', processes: 'P1,0,8\nP2,1,4\nP3,2,9\nP4,3,5' }), 6.5);
  assert.ok(Math.abs(avgW({ algorithm: 'RR', quantum: 4, processes: 'P1,0,24\nP2,0,3\nP3,0,3' }) - 17 / 3) < 1e-9);
  assert.equal(avgW({ algorithm: 'PRIO', processes: 'P1,0,10,3\nP2,0,1,1\nP3,0,2,4\nP4,0,1,5\nP5,0,5,2' }), 8.2);
});
test('CPU: RR のキュー順(新規到着が先)とガントチャート', () => {
  const r = runOk(cpu, { algorithm: 'RR', quantum: 2, processes: 'A,0,3\nB,2,2' }).result;
  assert.equal(r.gantt.join(''), 'AABBA');
});
test('CPU: アイドル時間と横取り優先度', () => {
  const r = runOk(cpu, { algorithm: 'FCFS', processes: 'A,2,2\nB,6,1' }).result;
  assert.deepEqual(r.gantt, [null, null, 'A', 'A', null, null, 'B']);
  const p = runOk(cpu, { algorithm: 'PPRIO', processes: 'A,0,4,3\nB,1,2,1' }).result;
  assert.equal(p.gantt.join(''), 'ABBAAA');
});
test('CPU: ランダム入力で全方式の不変条件と参照実装を確認', () => {
  let seed = 99; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 150; k++) {
    const n = 1 + Math.floor(rnd() * 6);
    const lines = Array.from({ length: n }, (_, i) => `P${i},${Math.floor(rnd() * 8)},${1 + Math.floor(rnd() * 6)},${Math.floor(rnd() * 4)}`).join('\n');
    for (const a of Object.keys(cpu.ALGORITHMS)) runOk(cpu, { algorithm: a, quantum: 1 + Math.floor(rnd() * 3), processes: lines });
  }
});
test('CPU: 異常系', () => {
  assert.equal(cpu.run({ algorithm: 'FCFS', processes: '' }).ok, false);
  assert.equal(cpu.run({ algorithm: 'FCFS', processes: 'P1,0,0' }).ok, false);
  assert.equal(cpu.run({ algorithm: 'FCFS', processes: 'P1,0,3\nP1,1,2' }).ok, false);
  assert.equal(cpu.run({ algorithm: 'FCFS', processes: 'P1,-1,3' }).ok, false);
  assert.equal(cpu.run({ algorithm: 'RR', quantum: 0, processes: 'P1,0,3' }).ok, false);
});

test('ページ置換: 教科書の参照列(3枠)FIFO=15, LRU=12, OPT=9', () => {
  const refs = '7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1';
  assert.equal(runOk(paging, { algorithm: 'FIFO', frames: 3, refs }).result.faults, 15);
  assert.equal(runOk(paging, { algorithm: 'LRU', frames: 3, refs }).result.faults, 12);
  assert.equal(runOk(paging, { algorithm: 'OPT', frames: 3, refs }).result.faults, 9);
});
test('ページ置換: Belady の異常(FIFO 3枠=9回、4枠=10回)', () => {
  const refs = '1 2 3 4 1 2 5 1 2 3 4 5';
  assert.equal(runOk(paging, { algorithm: 'FIFO', frames: 3, refs }).result.faults, 9);
  assert.equal(runOk(paging, { algorithm: 'FIFO', frames: 4, refs }).result.faults, 10);
});
test('ページ置換: ランダム入力で参照実装と一致', () => {
  let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let k = 0; k < 300; k++) {
    const refs = Array.from({ length: 1 + Math.floor(rnd() * 30) }, () => Math.floor(rnd() * 7)).join(' ');
    for (const a of ['FIFO', 'LRU', 'OPT']) runOk(paging, { algorithm: a, frames: 1 + Math.floor(rnd() * 5), refs });
  }
});
test('ページ置換: 異常系', () => {
  assert.equal(paging.run({ algorithm: 'FIFO', frames: 0, refs: '1 2' }).ok, false);
  assert.equal(paging.run({ algorithm: 'FIFO', frames: 3, refs: '' }).ok, false);
  assert.equal(paging.run({ algorithm: 'FIFO', frames: 3, refs: '1 a' }).ok, false);
  assert.equal(paging.run({ algorithm: 'FIFO', frames: 3, refs: '100' }).ok, false);
});
