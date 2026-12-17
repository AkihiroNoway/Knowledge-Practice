import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, MemoryStorage, KEYS } from '../../app/js/store.js';
import { validateData } from '../../app/js/model.js';
import { concept, dataset } from './helpers.mjs';

const sample = (n = 2) => validateData(dataset(Array.from({ length: n }, (_, i) => concept(`c${i}`, `C${i}`)))).data;

test('保存→再読み込み(再起動相当)で同じデータが復元される', () => {
  const storage = new MemoryStorage();
  const s1 = createStore(storage);
  assert.equal(s1.load().status, 'empty');
  const d = sample(3);
  assert.deepEqual(s1.save(d), { ok: true });
  const s2 = createStore(storage); // 新しいインスタンス = 再起動
  const r = s2.load();
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.data.concepts.map((c) => c.id), ['c0', 'c1', 'c2']);
});

test('UI 状態の保存と復元', () => {
  const storage = new MemoryStorage();
  createStore(storage).saveUi({ view: 'tree', selectedId: 'c1' });
  assert.deepEqual(createStore(storage).loadUi(), { view: 'tree', selectedId: 'c1' });
  storage.setItem(KEYS.ui, '{broken');
  assert.deepEqual(createStore(storage).loadUi(), {});
});

test('破損データは削除せずに退避し、corrupt を返す', () => {
  const storage = new MemoryStorage();
  storage.setItem(KEYS.data, '{"concepts": [');
  const s = createStore(storage);
  const r = s.load();
  assert.equal(r.status, 'corrupt');
  assert.equal(s.getQuarantine().raw, '{"concepts": [');
  assert.equal(storage.getItem(KEYS.data), '{"concepts": [', '元データは上書きしない');
  storage.setItem(KEYS.data, JSON.stringify({ concepts: [{ id: 'x' }] }));
  assert.equal(createStore(storage).load().status, 'corrupt', '検証エラーも corrupt');
});

test('バックアップは新しい順に最大件数まで保持', () => {
  const s = createStore(new MemoryStorage(), { maxBackups: 3 });
  for (let i = 1; i <= 5; i++) assert.ok(s.createBackup(sample(i), `b${i}`).ok);
  const list = s.backupSummaries();
  assert.deepEqual(list.map((b) => b.reason), ['b5', 'b4', 'b3']);
  assert.equal(list[0].counts.concepts, 5);
  assert.equal(list[0].data, undefined, '一覧には本体を含めない');
});

test('復元: 現在のデータを自動バックアップしてから置き換える', () => {
  const s = createStore(new MemoryStorage());
  const old = sample(1);
  const b = s.createBackup(old, '旧').entry;
  const cur = sample(4);
  s.save(cur);
  const r = s.restoreBackup(b.id, cur);
  assert.ok(r.ok);
  assert.equal(r.data.concepts.length, 1);
  assert.equal(s.load().data.concepts.length, 1);
  assert.match(s.backupSummaries()[0].reason, /復元前の自動バックアップ/);
  assert.equal(s.backupSummaries()[0].counts.concepts, 4);
  assert.equal(s.restoreBackup('nope', cur).ok, false);
});

test('容量超過: 保存失敗をエラーとして返し、既存データを壊さない', () => {
  const storage = new MemoryStorage(3000);
  const s = createStore(storage);
  assert.ok(s.save(sample(1)).ok);
  const before = storage.getItem(KEYS.data);
  const big = sample(1);
  big.concepts[0].definition = 'x'.repeat(5000);
  const r = s.save(big);
  assert.equal(r.ok, false);
  assert.match(r.error, /容量/);
  assert.equal(storage.getItem(KEYS.data), before);
});

test('容量超過: バックアップは古いものから削って保存を試みる', () => {
  const storage = new MemoryStorage(9000);
  const s = createStore(storage, { maxBackups: 10 });
  let ok = 0;
  for (let i = 0; i < 10; i++) if (s.createBackup(sample(3), `b${i}`).ok) ok++;
  assert.equal(ok, 10, '古いバックアップを削ることで新しいバックアップは保存できる');
  const list = s.backupSummaries();
  assert.ok(list.length < 10);
  assert.equal(list[0].reason, 'b9');
});

test('ストレージがない場合は例外', () => {
  assert.throws(() => createStore(null), /ストレージ/);
});
