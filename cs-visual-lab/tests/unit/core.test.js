// 再生制御(Player)と保存処理(Store)の単体テスト
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Player = require('../../js/core/player.js');
const storage = require('../../js/core/storage.js');

function memory() { return { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } }; }
function fakeTimers() {
  const q = []; return { q, setTimer: (fn) => { q.push(fn); return q.length; }, clearTimer: () => { q.length = 0; }, flush() { while (q.length) q.shift()(); } };
}

test('Player: step / back / reset / end / seek の境界', () => {
  const p = new Player({ setTimer: () => 0, clearTimer: () => {} });
  p.load([1, 2, 3, 4]);
  assert.equal(p.index, 0);
  p.back(); assert.equal(p.index, 0, '先頭より前には戻らない');
  p.step(); p.step(); assert.equal(p.index, 2);
  p.end(); assert.equal(p.index, 3);
  assert.equal(p.step(), false, '末尾より先には進まない'); assert.equal(p.index, 3);
  p.seek(99); assert.equal(p.index, 3); p.seek(-5); assert.equal(p.index, 0);
  p.reset(); assert.equal(p.index, 0);
  p.load([]); p.step(); assert.equal(p.index, 0);
});
test('Player: 再生は末尾で自動停止、一時停止で止まる、末尾から再生すると先頭から', () => {
  const t = fakeTimers(), events = [];
  const p = new Player({ setTimer: t.setTimer, clearTimer: t.clearTimer, onChange: e => events.push(e.reason) });
  p.load([1, 2, 3]);
  p.play(); assert.equal(p.playing, true);
  t.flush(); assert.equal(p.index, 2); assert.equal(p.playing, false);
  p.play(); assert.equal(p.index, 0, '末尾から再生すると先頭へ');
  t.q.shift()(); assert.equal(p.index, 1);
  p.pause(); assert.equal(p.playing, false); assert.equal(t.q.length, 0);
  assert.ok(events.includes('pause'));
  p.setSpeed(99); assert.equal(p.speed, 10); p.setSpeed(0); assert.equal(p.speed, 5);
});

test('Store: 保存と再読み込み(再起動相当)', () => {
  const mem = memory();
  const s = new storage.Store(mem);
  s.get().inputs.sort = { algorithm: 'bubble', values: '3 2 1' };
  s.get().settings.theme = 'dark';
  s.save();
  const s2 = new storage.Store(mem);
  assert.equal(s2.get().settings.theme, 'dark');
  assert.equal(s2.get().inputs.sort.values, '3 2 1');
});
test('Store: 破損データは初期状態で起動し、エラーを通知', () => {
  const mem = memory(); mem.setItem(storage.KEY, '{broken');
  const s = new storage.Store(mem);
  assert.equal(s.get().settings.theme, 'system');
  assert.ok(s.loadError);
});
test('Store: sanitize は不正な型・過大な値を除去', () => {
  const r = storage.sanitize({ schemaVersion: 1, settings: { theme: 'neon', speed: 50 }, inputs: { a: { x: 'ok', y: { evil: 1 }, z: 'x'.repeat(30000) } },
    presets: { a: [{ name: 'p', input: { v: 1 } }, { name: 5 }, 'bad'] }, quiz: { a: { 0: { choice: 1, correct: true }, x: {}, 1: { choice: 'a', correct: 1 } } } });
  assert.deepEqual(r.errors, []);
  assert.equal(r.data.settings.theme, 'system'); assert.equal(r.data.settings.speed, 5);
  assert.deepEqual(r.data.inputs.a, { x: 'ok' });
  assert.equal(r.data.presets.a.length, 1);
  assert.deepEqual(Object.keys(r.data.quiz.a), ['0']);
});
test('Store: エクスポート → インポート(置き換え・統合)、事前バックアップ、不正ファイル拒否', () => {
  const mem = memory();
  const s = new storage.Store(mem);
  s.get().presets.sort = [{ name: 'A', input: { values: '1' }, createdAt: null }];
  s.save();
  const json = s.exportJson();
  s.get().presets.sort.push({ name: 'B', input: { values: '2' }, createdAt: null }); s.save();
  assert.equal(s.importJson(json, 'merge').ok, true);
  assert.deepEqual(s.get().presets.sort.map(p => p.name), ['A', 'B']);
  assert.equal(s.importJson(json, 'replace').ok, true);
  assert.deepEqual(s.get().presets.sort.map(p => p.name), ['A']);
  assert.ok(s.backups().length >= 2);
  assert.equal(s.importJson('{', 'replace').ok, false);
  assert.equal(s.importJson(JSON.stringify({ app: 'x' }), 'replace').ok, false);
  assert.equal(s.importJson(JSON.stringify({ app: 'cs-visual-lab', kind: 'user-data', schemaVersion: 2, data: {} }), 'replace').ok, false);
  assert.deepEqual(s.get().presets.sort.map(p => p.name), ['A'], '拒否時はデータを変更しない');
});
test('Store: バックアップは最大5世代、復元前にもバックアップ', () => {
  const s = new storage.Store(memory());
  for (let i = 0; i < 8; i++) { s.get().settings.speed = 1 + (i % 9); s.backup('b' + i); }
  assert.equal(s.backups().length, 5);
  assert.equal(s.backups()[0].reason, 'b7');
  s.get().settings.speed = 10;
  assert.equal(s.restoreBackup(0).ok, true);
  assert.equal(s.get().settings.speed, 8);
  assert.equal(s.backups()[0].reason, '復元前の自動バックアップ');
  assert.equal(s.restoreBackup(99).ok, false);
  s.clearAll(); assert.equal(s.get().settings.speed, 5);
});
test('Store: 保存先が使えない場合(容量超過等)は false を返す', () => {
  const s = new storage.Store({ getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); } });
  assert.equal(s.save(), false); assert.equal(s.available, false);
});
