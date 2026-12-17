// E2E テスト: 実ブラウザ(Playwright / Chromium)で画面操作・保存・再起動後の復元を検証する
// 実行: npm run test:e2e(Playwright が未導入の場合はスキップ)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createAppServer } from '../../server.mjs';

const require = createRequire(import.meta.url);
let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* 未導入ならスキップ */ }
const skip = chromium ? false : 'Playwright が見つからないためスキップ';

let server;
let base;
let browser;
const tmp = mkdtempSync(join(tmpdir(), 'ke-e2e-'));

before(async () => {
  if (skip) return;
  server = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  if (browser) await browser.close();
  if (server) server.close();
});

async function openApp({ viewport = { width: 1440, height: 900 }, clear = true } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base);
  if (clear) {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
  }
  await page.waitForFunction(() => window.__ke && window.__ke.data);
  return { page, context, errors };
}

const conceptCount = (page) => page.evaluate(() => window.__ke.data.concepts.length);

test('初回起動でサンプルを読み込み、3つの表示を切り替えられる(コンソールエラーなし)', { skip }, async () => {
  const { page, context, errors } = await openApp();
  assert.equal(await conceptCount(page), 66);
  assert.ok(await page.locator('.banner.warn').isVisible(), 'サンプルのみである旨の表示');
  assert.equal(await page.locator('.g-node').count(), 66);
  await page.keyboard.press('2');
  assert.ok(await page.locator('#view-tree.active').isVisible());
  assert.ok((await page.locator('.tree-row').count()) > 10);
  await page.keyboard.press('3');
  assert.equal(await page.locator('table.grid tbody tr').count(), 66);
  await page.keyboard.press('1');
  assert.ok(await page.locator('#view-graph.active svg').isVisible());
  assert.deepEqual(errors, []);
  await context.close();
});

test('検索・絞り込み・並べ替え・キーボードでの選択', { skip }, async () => {
  const { page, context } = await openApp();
  await page.keyboard.press('3');
  await page.keyboard.press('/');
  await page.keyboard.type('トランスポート');
  await page.waitForTimeout(300);
  const names = await page.locator('table.grid tbody tr td:first-child strong').allTextContents();
  assert.deepEqual(names.sort(), ['TCP', 'TCP/IPモデル', 'UDP', 'ポート番号'].sort());
  await page.keyboard.press('Escape');
  await page.click('#sidebar input[data-domain="math"]'); // 数学を除外
  assert.equal(await page.locator('table.grid tbody tr').count(), 66 - 14);
  await page.click('text=絞り込みをリセット');
  await page.click('th button:has-text("理解度")');
  await page.click('th button:has-text("理解度")'); // 降順
  const first = await page.locator('table.grid tbody tr').first().getAttribute('data-id');
  assert.equal(await page.evaluate((id) => window.__ke.byId(id).understanding, first), 3);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  const sel = await page.evaluate(() => window.__ke.ui.selectedId);
  assert.ok(sel);
  assert.equal(await page.locator('#detail h2.title').textContent(), await page.evaluate((id) => window.__ke.byId(id).name, sel));
  await context.close();
});

test('概念の作成(入力検証あり)→ 再起動後もデータと表示状態が復元される', { skip }, async () => {
  const { page, context } = await openApp();
  await page.keyboard.press('3');
  await page.keyboard.press('n');
  await page.click('#editor-dialog button:has-text("保存")');
  assert.match(await page.locator('#editor-dialog .errors').textContent(), /名称は必須/);
  await page.fill('#ed-name', 'オブジェクト指向');
  await page.fill('#ed-tags', 'プログラミング, 設計');
  await page.fill('#ed-definition', 'データと手続きをオブジェクトとしてまとめる考え方。');
  await page.selectOption('#ed-understanding', '2');
  await page.click('#editor-dialog button:has-text("+ 確認問題を追加")');
  await page.fill('#editor-dialog textarea[placeholder="問題文(必須)"]', 'カプセル化とは何か。');
  await page.click('#editor-dialog button:has-text("+ 参考文献を追加")');
  await page.fill('#editor-dialog input[placeholder="タイトル(必須)"]', 'テスト用文献');
  await page.fill('#editor-dialog input[placeholder="URL(https://…)"]', 'ftp://bad');
  await page.keyboard.press('Control+Enter');
  assert.match(await page.locator('#editor-dialog .errors').textContent(), /http\(s\)/);
  await page.fill('#editor-dialog input[placeholder="URL(https://…)"]', 'https://example.com/');
  await page.keyboard.press('Control+Enter');
  await page.waitForSelector('#editor-dialog', { state: 'detached' });
  assert.equal(await conceptCount(page), 67);
  assert.equal(await page.locator('#detail h2.title').textContent(), 'オブジェクト指向');
  const c = await page.evaluate(() => window.__ke.data.concepts.find((x) => x.name === 'オブジェクト指向'));
  assert.equal(c.origin, 'user');
  assert.equal(c.understanding, 2);
  assert.deepEqual(c.tags, ['プログラミング', '設計']);
  // 同名の概念は登録できない
  await page.keyboard.press('n');
  await page.fill('#ed-name', 'オブジェクト指向');
  await page.keyboard.press('Control+Enter');
  assert.match(await page.locator('#editor-dialog .errors').textContent(), /同じ名称/);
  await page.click('#editor-dialog .modal-footer button:has-text("キャンセル")');
  await page.click('.modal button:has-text("破棄して閉じる")');
  await page.waitForTimeout(500); // UI 状態の保存(300ms 遅延)を待つ
  // 再起動(再読み込み)
  await page.reload();
  await page.waitForFunction(() => window.__ke && window.__ke.data);
  assert.equal(await conceptCount(page), 67);
  assert.ok(await page.locator('#view-list.active').isVisible(), '一覧表示が復元される');
  assert.equal(await page.locator('#detail h2.title').textContent(), 'オブジェクト指向', '選択状態が復元される');
  await context.close();
});

test('関係の追加・AI推定の登録・検証・却下が区別して表示される', { skip }, async () => {
  const { page, context } = await openApp();
  await page.evaluate(() => window.__ke.select('db-index'));
  await page.selectOption('.addrel select', 'prerequisite|in');
  await page.fill('.addrel input[list]', '二分探索');
  await page.click('.addrel button:has-text("追加")');
  const r = await page.evaluate(() => window.__ke.data.relations.find((x) => x.from === 'cs-binary-search' && x.to === 'db-index' && x.type === 'prerequisite'));
  assert.equal(r.provenance, 'human');
  assert.equal(r.status, 'verified');
  // 重複は拒否
  await page.selectOption('.addrel select', 'prerequisite|in');
  await page.fill('.addrel input[list]', '二分探索');
  await page.click('.addrel button:has-text("追加")');
  assert.match(await page.locator('.addrel [role="alert"]').textContent(), /既に登録/);

  const before = await page.evaluate(() => window.__ke.data.relations.length);
  await page.click('#btnInfer');
  await page.selectOption('#infer-scope', 'all');
  const cands = await page.locator('#infer-dialog tbody tr').count();
  assert.ok(cands > 0, '推定候補がある');
  await page.locator('#infer-dialog tbody input[type="checkbox"]').nth(0).check();
  await page.locator('#infer-dialog tbody input[type="checkbox"]').nth(1).check();
  await page.click('#infer-dialog button:has-text("未検証として登録")');
  await page.waitForFunction((n) => window.__ke.data.relations.length === n + 2, before);
  const added = await page.evaluate((n) => window.__ke.data.relations.slice(n), before);
  assert.equal(added.length, 2);
  assert.ok(added.every((x) => x.provenance === 'ai' && x.status === 'unverified' && x.confidence > 0));
  // 詳細パネルで検証済みにする
  await page.evaluate((id) => window.__ke.select(id), added[0].from);
  const item = page.locator(`.rel-item[data-rel="${added[0].id}"]`);
  assert.match(await item.locator('.badge').textContent(), /AI推定・未検証/);
  await item.locator('button:has-text("検証済みにする")').click();
  assert.match(await page.locator(`.rel-item[data-rel="${added[0].id}"] .badge`).textContent(), /AI推定・人間検証済み/);
  // グラフでは未検証の AI 推定が破線クラスで描画される
  await page.keyboard.press('1');
  assert.ok((await page.locator('line.g-edge.ai-unverified').count()) > 0);
  // 却下すると既定の表示から消える
  await page.evaluate((id) => window.__ke.setRelationStatus(id, 'rejected'), added[1].id);
  assert.equal(await page.evaluate((id) => window.__ke.data.relations.find((x) => x.id === id).status, added[1].id), 'rejected');
  await context.close();
});

test('学習順序: 前提知識をトポロジカル順に提示し、Markdown で保存できる', { skip }, async () => {
  const { page, context } = await openApp();
  await page.evaluate(() => window.__ke.select('db-normalization'));
  await page.keyboard.press('p');
  await page.waitForSelector('#path-dialog .path-list li');
  const steps = await page.locator('#path-dialog .path-list .pname').allTextContents();
  const idx = (name) => steps.findIndex((s) => s.endsWith(name));
  assert.ok(steps.at(-1).includes('【目標】正規化'));
  for (const [a, b] of [['集合', '関係モデル'], ['関係モデル', '主キー'], ['主キー', '関数従属'], ['関数従属', '正規化'], ['写像(関数)', '関数従属']]) {
    assert.ok(idx(a) >= 0 && idx(a) < idx(b), `${a} は ${b} より前`);
  }
  // 理解済みを省く
  const total = steps.length;
  await page.check('#path-dialog label:has-text("理解済み") input');
  assert.ok((await page.locator('#path-dialog .path-list li').count()) < total);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#path-dialog button:has-text("Markdown で保存")')]);
  const file = join(tmp, 'path.md');
  await download.saveAs(file);
  assert.match(readFileSync(file, 'utf8'), /# 学習順序: 正規化/);
  await context.close();
});

test('エクスポート(JSON / Markdown)→ 別環境へインポートで同じ内容になる', { skip }, async () => {
  const { page, context } = await openApp();
  await page.keyboard.press('d');
  const [dj] = await Promise.all([page.waitForEvent('download'), page.click('#data-dialog button:has-text("JSON で保存")')]);
  const jsonFile = join(tmp, 'all.json');
  await dj.saveAs(jsonFile);
  const [dm] = await Promise.all([page.waitForEvent('download'), page.click('#data-dialog button:has-text("Markdown で保存")')]);
  const mdFile = join(tmp, 'all.md');
  await dm.saveAs(mdFile);
  const exported = JSON.parse(readFileSync(jsonFile, 'utf8'));
  assert.equal(exported.concepts.length, 66);

  // 空の状態から Markdown を全置換で取り込む
  await page.evaluate(() => { const d = window.__ke.data; window.__ke.replaceData({ ...d, concepts: [], relations: [] }, 'テスト用', 'テスト'); });
  assert.equal(await conceptCount(page), 0);
  await page.setInputFiles('#imp-file', mdFile);
  await page.waitForSelector('#imp-run');
  await page.selectOption('#imp-mode', 'replace');
  await page.click('#imp-run');
  await page.click('.modal button:has-text("置き換える")');
  await page.waitForFunction(() => window.__ke.data.concepts.length === 66);
  assert.equal(await page.evaluate(() => window.__ke.data.relations.length), exported.relations.length);
  await context.close();
});

test('インポート: 不正なファイルは取り込まず、統合では既存を優先する', { skip }, async () => {
  const { page, context } = await openApp();
  const bad = join(tmp, 'bad.json');
  writeFileSync(bad, JSON.stringify({ format: 'knowledge-explorer', concepts: [{ id: 'x1', name: '' }], relations: [{ type: 'prerequisite', from: 'x1', to: 'nope' }] }));
  await page.keyboard.press('d');
  await page.setInputFiles('#imp-file', bad);
  await page.waitForFunction(() => document.querySelector('#imp-preview').textContent.includes('bad.json'));
  assert.match(await page.locator('#imp-preview .errors').textContent(), /取り込めません/);
  assert.equal(await page.locator('#imp-run').count(), 0, '実行ボタンが出ない');
  const good = join(tmp, 'good.json');
  writeFileSync(good, JSON.stringify({ format: 'knowledge-explorer', schemaVersion: 1, concepts: [{ id: 'm-set', name: '上書きされない集合' }, { id: 'u-new', name: '新しい概念', domain: 'math' }], relations: [{ type: 'prerequisite', from: 'm-set', to: 'u-new' }] }));
  await page.setInputFiles('#imp-file', good);
  await page.waitForFunction(() => document.querySelector('#imp-preview').textContent.includes('good.json'));
  assert.match(await page.locator('#imp-preview').textContent(), /既存と同じ ID の概念: 1 件/);
  await page.click('#imp-run');
  await page.waitForFunction(() => window.__ke.data.concepts.length === 67);
  assert.equal(await page.evaluate(() => window.__ke.byId('m-set').name), '集合');
  const backups = await page.evaluate(() => window.__ke.store.backupSummaries());
  assert.match(backups[0].reason, /インポート前の自動バックアップ/);
  await context.close();
});

test('サンプル削除 → バックアップから復元、概念削除 → 元に戻す', { skip }, async () => {
  const { page, context } = await openApp();
  await page.evaluate(() => window.__ke.mutate('テスト追加', (d) => d.concepts.push({ id: 'u-1', name: '実データ1', domain: 'cs', origin: 'user' })));
  await page.keyboard.press('d');
  await page.click('#data-dialog button:has-text("サンプルデータを削除")');
  await page.click('.modal button:has-text("削除する")');
  await page.waitForFunction(() => window.__ke.data.concepts.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__ke.data.concepts.map((c) => c.id)), ['u-1']);
  await page.locator('#backup-table tbody tr').first().locator('button:has-text("復元")').click();
  await page.click('.modal button:has-text("復元する")');
  await page.waitForFunction(() => window.__ke.data.concepts.length === 67);
  await page.click('#data-dialog .modal-footer button:has-text("閉じる")');

  await page.evaluate(() => window.__ke.select('cs-stack'));
  const relsBefore = await page.evaluate(() => window.__ke.data.relations.length);
  await page.keyboard.press('Delete');
  await page.click('.modal button:has-text("削除する")');
  await page.waitForFunction(() => !window.__ke.byId('cs-stack'));
  assert.ok(await page.evaluate(() => window.__ke.data.relations.length) < relsBefore);
  await page.keyboard.press('Control+z');
  assert.ok(await page.evaluate(() => window.__ke.byId('cs-stack')));
  assert.equal(await page.evaluate(() => window.__ke.data.relations.length), relsBefore);
  // 元に戻した結果も保存されている
  await page.reload();
  await page.waitForFunction(() => window.__ke && window.__ke.data);
  assert.ok(await page.evaluate(() => window.__ke.byId('cs-stack')));
  await context.close();
});

test('保存データが破損していても起動し、退避データを保持する', { skip }, async () => {
  const { page, context } = await openApp();
  await page.evaluate(() => localStorage.setItem('knowledge-explorer:v1:data', '{"concepts":[{"broken'));
  await page.reload();
  await page.waitForFunction(() => window.__ke && window.__ke.loadStatus);
  assert.ok(await page.locator('.banner.error').isVisible());
  assert.equal(await conceptCount(page), 0);
  const q = await page.evaluate(() => JSON.parse(localStorage.getItem('knowledge-explorer:v1:quarantine')).raw);
  assert.equal(q, '{"concepts":[{"broken');
  await context.close();
});

test('ダーク表示の切り替えが再起動後も維持される', { skip }, async () => {
  const { page, context } = await openApp();
  const startTheme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.keyboard.press('t');
  const next = startTheme === 'dark' ? 'light' : 'dark';
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), next);
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForFunction(() => window.__ke && window.__ke.data);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), next);
  await context.close();
});

for (const vp of [{ width: 1024, height: 768 }, { width: 820, height: 1180 }]) {
  test(`タブレット幅 ${vp.width}×${vp.height} で横方向にはみ出さず操作できる`, { skip }, async () => {
    const { page, context, errors } = await openApp({ viewport: vp });
    for (const key of ['1', '2', '3']) {
      await page.keyboard.press(key);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `view ${key}: ${overflow}px はみ出し`);
    }
    await page.locator('table.grid tbody tr').first().click();
    assert.ok(await page.locator('#detail h2.title').isVisible(), '詳細が表示される');
    await page.screenshot({ path: join(tmp, `tablet-${vp.width}.png`) });
    assert.deepEqual(errors, []);
    await context.close();
  });
}
