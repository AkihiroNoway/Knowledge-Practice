// 画面の自動検査(Playwright + node:test)。index.html を file:// で直接開いて検査する。
// 実行: node --test tests/e2e/   (Playwright と Chromium が必要)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { chromium } = require('playwright');

const URL = 'file://' + path.resolve(__dirname, '../../index.html');
const SIMS = ['radix', 'bitops', 'sort', 'search', 'stackqueue', 'subnet', 'routing', 'sqljoin', 'cpusched', 'paging'];
const SHOTS = process.env.SHOTS_DIR || null;
let browser, ctx, page, errors;

test.before(async () => {
  browser = await chromium.launch();
  ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  page = await ctx.newPage();
  errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL);
});
test.after(async () => { await browser.close(); });

async function open(hash) { await page.goto(URL + hash); await page.waitForSelector('#main > *'); }
const frameNo = () => page.textContent('#frame-no');

test('全シミュレーター: 表示・全フレーム描画・検証が一致・エラーなし', async () => {
  for (const id of SIMS) {
    await open('#/sim/' + id + '/sim');
    await page.waitForSelector('#verify .verify-sum');
    // すべてのサンプルについて、全フレームを描画して例外がないこと
    const nSamples = await page.$$eval('#preset optgroup:first-of-type option', o => o.length);
    for (let s = 0; s < nSamples; s++) {
      await page.selectOption('#preset', 's' + s);
      await page.waitForTimeout(30);
      assert.match(await page.textContent('#verify .verify-sum'), /^一致/, id + ' サンプル' + s);
      const total = await page.evaluate(() => CSL.app.player.frames.length);
      await page.evaluate(n => { for (let i = 0; i < n; i++) CSL.app.player.seek(i); }, total);
      assert.equal(await page.$('.viz .alert'), null, id + ' 描画エラー');
    }
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, id + '.png'), fullPage: true });
  }
  assert.deepEqual(errors, []);
});

test('再生制御: 1ステップ・1つ戻る・最後へ・リセット・再生/一時停止', async () => {
  await open('#/sim/sort/sim');
  await page.selectOption('#preset', 's0');
  await page.click('[data-act=reset]');
  assert.match(await frameNo(), /^ステップ 1 \//);
  assert.equal(await page.isDisabled('[data-act=back]'), true, '先頭では「1つ戻る」は無効');
  await page.click('[data-act=step]'); await page.click('[data-act=step]');
  assert.match(await frameNo(), /^ステップ 3 \//);
  await page.click('[data-act=back]');
  assert.match(await frameNo(), /^ステップ 2 \//);
  await page.click('[data-act=end]');
  const total = await page.evaluate(() => CSL.app.player.frames.length);
  assert.equal(await frameNo(), 'ステップ ' + total + ' / ' + total);
  assert.equal(await page.isDisabled('[data-act=step]'), true, '最後では「1ステップ」は無効');
  await page.click('[data-act=reset]');
  await page.evaluate(() => CSL.app.player.setSpeed(10));
  await page.click('[data-act=play]');
  assert.equal(await page.textContent('[data-act=play]'), '一時停止');
  await page.waitForTimeout(300);
  await page.click('[data-act=play]');
  assert.equal(await page.textContent('[data-act=play]'), '再生');
  const idx = await page.evaluate(() => CSL.app.player.index);
  assert.ok(idx > 0, '再生で進む');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => CSL.app.player.index), idx, '一時停止中は進まない');
});

test('キーボード操作: Space・→・←・Home・End・数字キーでタブ切替・/ で検索', async () => {
  await open('#/sim/search/sim');
  await page.click('h1');
  await page.keyboard.press('Home');
  assert.match(await frameNo(), /^ステップ 1 /);
  await page.keyboard.press('ArrowRight');
  assert.match(await frameNo(), /^ステップ 2 /);
  await page.keyboard.press('ArrowLeft');
  assert.match(await frameNo(), /^ステップ 1 /);
  await page.keyboard.press('End');
  const total = await page.evaluate(() => CSL.app.player.frames.length);
  assert.match(await frameNo(), new RegExp('^ステップ ' + total));
  await page.keyboard.press('2');
  await page.waitForSelector('.learn');
  await page.keyboard.press('1');
  await page.waitForSelector('#viz');
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
  await page.keyboard.press('Escape');
});

test('入力変更で処理過程・内部状態・結果が変わる / 異常値はエラー表示', async () => {
  await open('#/sim/subnet/sim');
  await page.selectOption('#preset', 's0');
  const before = await page.textContent('#result');
  await page.fill('#in-address', '10.1.2.3/8');
  await page.waitForTimeout(500);
  const after = await page.textContent('#result');
  assert.notEqual(before, after);
  assert.match(after, /10\.0\.0\.0\/8/);
  assert.match(await page.textContent('#src-badge'), /ユーザー入力/);
  await page.fill('#in-address', '10.1.2.300/8');
  await page.waitForTimeout(500);
  assert.equal(await page.isHidden('#errors'), false);
  assert.match(await page.textContent('#errors'), /255 を超えています/);
  assert.equal(await page.isDisabled('[data-act=play]'), true);
  await page.fill('#in-address', '10.1.2.30/8');
  await page.waitForTimeout(500);
  assert.equal(await page.isHidden('#errors'), true);
  // SQL の構文エラー
  await open('#/sim/sqljoin/sim');
  await page.fill('#in-query', 'SELECT * FROM emp JOIN dept');
  await page.waitForTimeout(500);
  assert.match(await page.textContent('#errors'), /ON 条件が必要/);
  await page.selectOption('#preset', 's1');
  await page.waitForTimeout(100);
  assert.equal(await page.isHidden('#errors'), true);
});

test('境界値: ソート1件・上限50件、上限超過はエラー', async () => {
  await open('#/sim/sort/sim');
  await page.fill('#in-values', '7');
  await page.waitForTimeout(500);
  assert.match(await page.textContent('#verify .verify-sum'), /^一致/);
  await page.fill('#in-values', Array.from({ length: 50 }, (_, i) => 50 - i).join(','));
  await page.waitForTimeout(500);
  assert.match(await page.textContent('#verify .verify-sum'), /^一致/);
  await page.fill('#in-values', Array.from({ length: 51 }, (_, i) => i).join(','));
  await page.waitForTimeout(500);
  assert.match(await page.textContent('#errors'), /50 件以下/);
  await page.selectOption('#preset', 's0');
});

test('マイデータの保存・選択・削除(削除前に自動バックアップ)', async () => {
  await open('#/sim/radix/sim');
  await page.fill('#in-value', '12345');
  await page.waitForTimeout(500);
  await page.fill('#preset-name', '検査用データ');
  await page.click('text=マイデータとして保存');
  assert.match(await page.textContent('#src-badge'), /マイデータ「検査用データ」/);
  assert.ok(await page.$('#preset option:has-text("[マイデータ] 検査用データ")'));
  await page.selectOption('#preset', 's0');
  await page.selectOption('#preset', 'u0');
  assert.equal(await page.inputValue('#in-value'), '12345');
  const nb = await page.evaluate(() => CSL.app.store.backups().length);
  await page.click('#del-preset');
  await page.click('#del-preset');
  assert.equal(await page.$('#preset option:has-text("[マイデータ] 検査用データ")'), null);
  assert.equal(await page.evaluate(() => CSL.app.store.backups().length), Math.min(nb + 1, 5));
});

test('再起動後の状態復元: 最後の画面・入力・ステップ位置・テーマ・解答記録', async () => {
  await open('#/sim/paging/sim');
  await page.selectOption('#in-algorithm', 'FIFO');
  await page.waitForTimeout(100);
  await page.click('[data-act=step]'); await page.click('[data-act=step]'); await page.click('[data-act=step]');
  await page.selectOption('#theme', 'dark');
  await page.waitForTimeout(600); // 位置の保存(遅延 400ms)を待つ
  await open('#/sim/paging/quiz');
  await page.check('#q-paging-0-2');
  await page.click('.question >> nth=0 >> text=解答する');
  assert.match(await page.textContent('.feedback >> nth=0'), /正解/);
  await open('#/sim/paging/sim');
  // 新しいページ(再起動相当)で開き直す
  const p2 = await ctx.newPage();
  await p2.goto(URL);
  await p2.waitForSelector('#viz');
  assert.equal(await p2.evaluate(() => location.hash), '#/sim/paging/sim');
  assert.equal(await p2.inputValue('#in-algorithm'), 'FIFO');
  assert.match(await p2.textContent('#frame-no'), /^ステップ 4 \//);
  assert.equal(await p2.getAttribute('html', 'data-theme'), 'dark');
  assert.match(await p2.textContent('.nav-item.active'), /1\/3/);
  if (SHOTS) await p2.screenshot({ path: path.join(SHOTS, 'dark-paging.png'), fullPage: true });
  await p2.selectOption('#theme', 'light');
  await p2.close();
});

test('エクスポート → 全初期化 → インポートで復元、不正ファイルは拒否、バックアップから復元', async () => {
  await open('#/data');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  const file = path.join(os.tmpdir(), 'csl-export.json');
  await dl.saveAs(file);
  const json = JSON.parse(fs.readFileSync(file, 'utf-8'));
  assert.equal(json.app, 'cs-visual-lab'); assert.equal(json.kind, 'user-data'); assert.equal(json.isSample, false);
  assert.ok(json.data.quiz.paging);
  await page.click('#clear'); await page.click('#clear');
  assert.equal(await page.evaluate(() => Object.keys(CSL.app.store.get().quiz).length), 0);
  // 不正ファイル
  const bad = path.join(os.tmpdir(), 'csl-bad.json');
  fs.writeFileSync(bad, JSON.stringify({ app: 'other', kind: 'user-data', schemaVersion: 1, data: {} }));
  await page.setInputFiles('#import-file', bad);
  await page.waitForTimeout(200);
  assert.match(await page.textContent('#toast'), /インポートできませんでした/);
  fs.writeFileSync(bad, '{ broken');
  await page.setInputFiles('#import-file', bad);
  await page.waitForTimeout(200);
  assert.match(await page.textContent('#toast'), /JSON として読み込めません/);
  // 正しいファイル
  await page.setInputFiles('#import-file', file);
  await page.waitForTimeout(300);
  assert.match(await page.textContent('#toast'), /インポートしました/);
  assert.ok(await page.evaluate(() => CSL.app.store.get().quiz.paging[0].correct));
  // バックアップから「初期化直後」の状態に復元できる
  const reasons = await page.$$eval('#backups tbody tr td:nth-child(2)', t => t.map(x => x.textContent));
  assert.ok(reasons.some(r => /インポート前/.test(r)));
  const idx = reasons.findIndex(r => /インポート前/.test(r));
  await page.click('#backups button[data-restore="' + idx + '"]');
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => Object.keys(CSL.app.store.get().quiz).length), 0);
  // 再度インポートして元に戻す
  await page.setInputFiles('#import-file', file);
  await page.waitForTimeout(300);
});

test('検索・絞り込み・並べ替え', async () => {
  await open('#/');
  await page.fill('#search', 'サブネット');
  let items = await page.$$eval('#nav-list .nav-title', e => e.map(x => x.textContent));
  assert.deepEqual(items, ['IPアドレス・サブネット']);
  await page.fill('#search', 'join');
  items = await page.$$eval('#nav-list .nav-title', e => e.map(x => x.textContent));
  assert.deepEqual(items, ['SQL・テーブル結合']);
  await page.press('#search', 'Enter');
  await page.waitForSelector('#viz');
  assert.equal(await page.evaluate(() => location.hash), '#/sim/sqljoin');
  await page.fill('#search', '');
  await page.selectOption('#f-status', 'planned');
  assert.equal((await page.$$('#nav-list .nav-item')).length, 6);
  await page.selectOption('#f-status', '');
  await page.selectOption('#f-category', 'db');
  assert.equal((await page.$$('#nav-list .nav-item')).length, 3);
  await page.selectOption('#f-category', '');
  await page.selectOption('#f-sort', 'title');
  items = await page.$$eval('#nav-list .nav-title', e => e.map(x => x.textContent));
  assert.deepEqual(items, items.slice().sort((a, b) => a.localeCompare(b, 'ja')));
  await page.selectOption('#f-sort', 'no');
  await page.fill('#search', 'zzzz存在しない');
  assert.match(await page.textContent('#nav-list'), /該当するシミュレーターはありません/);
  await page.fill('#search', '');
});

test('解説・確認問題: 全実装済みシミュレーターに定義・原理・具体例・3問以上', async () => {
  for (const id of SIMS) {
    await open('#/sim/' + id + '/learn');
    const hs = await page.$$eval('.learn h2', e => e.map(x => x.textContent));
    for (const k of ['定義', '原理・仕組み', '具体例']) assert.ok(hs.includes(k), id + ' ' + k);
    await open('#/sim/' + id + '/quiz');
    assert.ok((await page.$$('.question')).length >= 3, id);
  }
  // 未選択で解答 → 警告(未解答の分野で確認)
  await open('#/sim/radix/quiz');
  await page.click('.question >> nth=0 >> text=解答する');
  assert.match(await page.textContent('.feedback >> nth=0'), /選択肢を選んで/);
});

test('タブレット表示(768×1024): 横はみ出しなし・メニュー開閉', async () => {
  const t = await ctx.newPage();
  await t.setViewportSize({ width: 768, height: 1024 });
  for (const id of SIMS) {
    await t.goto(URL + '#/sim/' + id + '/sim');
    await t.waitForSelector('#viz');
    const over = await t.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 0, id + ' はみ出し ' + over + 'px');
  }
  assert.equal(await t.isVisible('#sidebar'), false);
  await t.click('#nav-toggle');
  assert.equal(await t.isVisible('#sidebar'), true);
  if (SHOTS) await t.screenshot({ path: path.join(SHOTS, 'tablet-menu.png') });
  await t.close();
});

test('外部通信を行わない(ネットワーク要求が file:// 以外に出ない)', async () => {
  const p = await ctx.newPage();
  const reqs = [];
  p.on('request', r => { if (!r.url().startsWith('file://') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) reqs.push(r.url()); });
  for (const id of SIMS) { await p.goto(URL + '#/sim/' + id + '/sim'); await p.waitForSelector('#viz'); }
  assert.deepEqual(reqs, []);
  await p.close();
});
