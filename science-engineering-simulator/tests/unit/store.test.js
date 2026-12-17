'use strict';
// データ保存・エクスポート・インポート・バックアップ・復元
const test = require('node:test');
const assert = require('node:assert/strict');
const { SES } = require('./load.js');
const S = SES.store, R = SES.registry;
const fs = require('fs'); const path = require('path');

function fresh(storage) { const st = storage || S.memoryStorage(); const s = S.createStore(st, R); s.load(); return { s, st }; }

test('保存して別インスタンスで読み込むと状態が復元される(再起動相当)', () => {
  const { s, st } = fresh();
  s.update((x) => { x.params.sho = { m: 2, k: 8, x0: 0.1, v0: 0, method: 'heun', dt: 0.02, tEnd: 10 }; x.notes.sho = 'メモ'; x.settings.theme = 'dark'; x.lastExperiment = 'damped'; });
  s.addPreset('sho', '条件A', R.defaults(R.get('sho')));
  const s2 = S.createStore(st, R); s2.load();
  assert.equal(s2.state.params.sho.m, 2); assert.equal(s2.state.notes.sho, 'メモ'); assert.equal(s2.state.settings.theme, 'dark');
  assert.equal(s2.state.lastExperiment, 'damped'); assert.equal(s2.state.presets.length, 1); assert.equal(s2.state.presets[0].origin, 'user');
});

test('破損データ:退避して初期状態で起動し、元データは消さない', () => {
  const st = S.memoryStorage(); st.setItem(S.KEY, '{壊れたJSON');
  const { s } = fresh(st);
  assert.deepEqual(s.state.presets, []);
  assert.ok(s.notices.some((n) => n.includes('退避')));
  assert.equal(st.getItem(S.KEY), '{壊れたJSON', '元データを上書きしていない');
});

test('エクスポート → インポート(置換)で同一内容に戻る', () => {
  const { s } = fresh(); s.update((x) => { x.notes.heat = 'abc'; }); s.addPreset('heat', 'P1', R.defaults(R.get('heat')));
  const json = s.exportJSON(); const obj = JSON.parse(json); assert.equal(obj.dataKind, 'user'); assert.equal(obj.schema, S.SCHEMA);
  const { s: s2 } = fresh(); s2.importJSON(json, 'replace');
  assert.equal(s2.state.notes.heat, 'abc'); assert.equal(s2.state.presets[0].name, 'P1');
});

test('インポート(追加)は既存を残し、ID 衝突を回避し、メモを連結する', () => {
  const { s } = fresh(); const pr = s.addPreset('sho', '既存', R.defaults(R.get('sho'))); s.update((x) => { x.notes.sho = '既存メモ'; });
  const other = JSON.parse(s.exportJSON()); other.notes.sho = '別メモ';
  const r = s.importJSON(JSON.stringify(other), 'merge');
  assert.equal(r.added, 1); assert.equal(s.state.presets.length, 2);
  assert.notEqual(s.state.presets[0].id, s.state.presets[1].id); assert.ok(s.state.notes.sho.includes('既存メモ') && s.state.notes.sho.includes('別メモ'));
  assert.ok(pr.id);
});

test('不正なインポートは例外となり、現在のデータを変更しない(異常系)', () => {
  const { s } = fresh(); s.addPreset('sho', '守るべき条件', R.defaults(R.get('sho'))); const before = JSON.stringify(s.state);
  for (const bad of ['not json', '[]', '{"schema":"other"}', JSON.stringify({ schema: S.SCHEMA, version: 99 }), 'x'.repeat(6 * 1024 * 1024)]) {
    assert.throws(() => s.importJSON(bad, 'replace'));
    assert.equal(JSON.stringify(s.state), before);
  }
});

test('インポート時の検証:不正な値・未知の実験・長すぎる文字列を除去', () => {
  const { s } = fresh();
  const data = { schema: S.SCHEMA, version: 1, settings: { theme: 'neon' }, params: { sho: { m: -5, k: 10 }, unknown: { a: 1 } },
    presets: [{ expId: 'sho', name: 'OK', params: { m: 1 } }, { expId: 'sho', name: '不正', params: { m: -1 } }, { expId: 'zzz', name: 'x', params: {} }, 'junk'],
    notes: { sho: 'n'.repeat(30000), nope: 'x' } };
  const r = s.importJSON(JSON.stringify(data), 'replace');
  assert.equal(s.state.settings.theme, 'auto'); assert.equal(s.state.params.sho.m, undefined, '不正値は既定値へ'); assert.ok(!s.state.params.unknown);
  assert.equal(s.state.presets.length, 1); assert.equal(s.state.notes.sho.length, 20000); assert.ok(!s.state.notes.nope);
  assert.ok(r.issues.length >= 3);
});

test('バックアップ:インポート前に自動作成、復元で元に戻る、上限 10 件', () => {
  const { s } = fresh(); s.addPreset('sho', '元の条件', R.defaults(R.get('sho')));
  s.importJSON(JSON.stringify({ schema: S.SCHEMA, version: 1 }), 'replace');
  assert.equal(s.state.presets.length, 0);
  const b = s.listBackups(); assert.ok(b.length >= 1 && b[0].reason.includes('インポート'));
  s.restoreBackup(b[0].id); assert.equal(s.state.presets[0].name, '元の条件');
  for (let i = 0; i < 15; i++) s.backup('test ' + i);
  assert.equal(s.listBackups().length, S.MAX_BACKUPS);
  assert.throws(() => s.restoreBackup('nope'), /見つかりません/);
});

test('初期化・条件削除の前にバックアップを作成する', () => {
  const { s } = fresh(); const pr = s.addPreset('sho', 'A', R.defaults(R.get('sho')));
  s.deletePreset(pr.id); assert.equal(s.state.presets.length, 0); assert.ok(s.listBackups()[0].reason.includes('削除'));
  s.restoreBackup(s.listBackups()[0].id); assert.equal(s.state.presets.length, 1);
  s.resetAll(); assert.equal(s.state.presets.length, 0); assert.ok(s.listBackups()[0].reason.includes('初期化'));
});

test('サンプルデータは origin = sample として取り込まれ、利用者データと区別される', () => {
  const { s } = fresh(); s.addPreset('sho', '自分の条件', R.defaults(R.get('sho')));
  const sample = fs.readFileSync(path.join(__dirname, '..', '..', 'samples', 'sample-userdata.json'), 'utf8');
  const r = s.importJSON(sample, 'merge'); assert.ok(r.isSampleFile);
  assert.equal(s.state.presets.filter((p) => p.origin === 'sample').length, 3);
  assert.equal(s.state.presets.filter((p) => p.origin === 'user').length, 1);
  assert.deepEqual(JSON.parse(sample), SES.sampleUserData, 'sample-userdata.js と .json が同一');
});

test('ストレージが使えない環境ではメモリ保存に切り替える', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  const s = S.createStore(broken, R); s.load(); assert.equal(s.persistent, false); assert.ok(s.save());
});

test('容量超過で保存失敗した場合は通知する', () => {
  const st = S.memoryStorage(); const s = S.createStore(st, R); s.load();
  st.setItem = () => { throw new Error('QuotaExceededError'); };
  assert.equal(s.save(), false); assert.ok(s.notices.some((n) => n.includes('保存に失敗')));
});

test('条件名の検証(空欄・長すぎる名前)', () => {
  const { s } = fresh(); assert.throws(() => s.addPreset('sho', '   ', {}), /名前/);
  const p = s.addPreset('sho', 'あ'.repeat(300), {}); assert.equal(p.name.length, 100);
});
