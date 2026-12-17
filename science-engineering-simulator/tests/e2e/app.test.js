'use strict';
// ブラウザ E2E テスト(Playwright が必要:npm i -D playwright もしくは環境に導入済みのもの)
// 実行: npm run test:e2e   スクリーンショットは tests/e2e/screenshots/ に保存
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path'); const fs = require('fs');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { chromium = null; }
const SHOTS = path.join(__dirname, 'screenshots'); fs.mkdirSync(SHOTS, { recursive: true });
const PORT = 18765 + Math.floor(Math.random() * 1000);
const URL0 = 'http://127.0.0.1:' + PORT + '/index.html';

let server, browser;
const skip = !chromium && 'Playwright が見つからないため E2E テストを省略';

test.before(async () => { if (skip) return; process.argv[2] = String(PORT); server = require('../../scripts/serve.js'); await new Promise((r) => (server.listening ? r() : server.once('listening', r))); browser = await chromium.launch(); });
test.after(async () => { if (browser) await browser.close(); if (server) server.close(); });

async function open(ctx, hash = '') {
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', (e) => errors.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL0 + hash); await waitResult(page); return { page, errors };
}
async function waitResult(page, id) {
  await page.waitForFunction((id) => { const a = window.__SES_APP__; return a && a.result && (!id || a.exp.id === id) && /計算完了/.test(document.querySelector('#run-status').textContent); }, id, { timeout: 30000 });
}
async function canvasInk(page, sel) { // キャンバスに背景以外の画素があるか
  return page.$eval(sel, (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const r0 = d[0], g0 = d[1], b0 = d[2]; let n = 0; for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - r0) + Math.abs(d[i + 1] - g0) + Math.abs(d[i + 2] - b0) > 30) n++; return n; });
}

test('全実験:表示・計算・グラフ・アニメーション・解説タブがエラーなく動作', { skip }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const { page, errors } = await open(ctx);
  const ids = await page.evaluate(() => window.SES.registry.list.map((e) => e.id));
  assert.ok(ids.length >= 16);
  for (const id of ids) {
    await page.evaluate((id) => { location.hash = 'exp=' + id; }, id); await waitResult(page, id);
    const summary = await page.textContent('#check-summary');
    assert.match(summary, /(\d+) \/ \1 項目が許容値以内/, id + ' の既定条件の検証が全合格でない: ' + summary);
    const nPlots = await page.$$eval('#plots .plot', (a) => a.length); assert.ok(nPlots >= 2, id + ' グラフ数');
    assert.ok(await canvasInk(page, '#plots .plot canvas') > 50, id + ' グラフが空');
    assert.ok(await canvasInk(page, '#anim') > 50, id + ' アニメーションが空');
    for (let k = 1; k <= 6; k++) { await page.keyboard.press(String(k)); const txt = await page.textContent('#doc-body'); assert.ok(txt.trim().length > 30, id + ' タブ' + k); }
    if (['sho', 'damped', 'quartercar'].includes(id)) await page.screenshot({ path: path.join(SHOTS, 'exp-' + id + '.png'), fullPage: true });
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('検索・分野フィルタ・並べ替え', { skip }, async () => {
  const ctx = await browser.newContext(); const { page } = await open(ctx);
  await page.fill('#search', '車両'); assert.equal(await page.$$eval('#exp-list button', (a) => a.length), 1);
  await page.fill('#search', 'ｆｆｔ'); assert.ok(await page.$$eval('#exp-list button', (a) => a.map((b) => b.dataset.id).includes('fourier')), '全角でも検索できる');
  await page.fill('#search', '存在しない語句xyz'); assert.match(await page.textContent('#exp-list'), /該当する実験がありません/);
  await page.fill('#search', '');
  await page.selectOption('#filter-cat', 'thermal'); assert.deepEqual(await page.$$eval('#exp-list button', (a) => a.map((b) => b.dataset.id)), ['thermo', 'heat']);
  await page.selectOption('#filter-cat', ''); await page.selectOption('#sort', 'title');
  const titles = await page.$$eval('#exp-list button', (a) => a.map((b) => b.firstChild.textContent));
  assert.deepEqual(titles, titles.slice().sort((a, b) => a.localeCompare(b, 'ja')));
  await ctx.close();
});

test('キーボード操作(/、↓、Enter、]、R、T、?、Esc)', { skip }, async () => {
  const ctx = await browser.newContext(); const { page } = await open(ctx, '#exp=sho');
  await page.keyboard.press('/'); assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
  await page.keyboard.type('熱伝導'); await page.keyboard.press('Enter'); await waitResult(page, 'heat');
  await page.focus('#search'); await page.keyboard.type('x'); await page.keyboard.press('Escape'); assert.equal(await page.inputValue('#search'), '', 'Esc で検索語をクリア');
  await page.keyboard.press(']'); await waitResult(page); const id2 = await page.evaluate(() => window.__SES_APP__.exp.id); assert.notEqual(id2, 'heat');
  await page.keyboard.press('T'); assert.equal(await page.evaluate(() => window.__SES_APP__ && document.documentElement.dataset.theme), 'light');
  await page.keyboard.press('T'); assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.keyboard.press('?'); assert.ok(await page.$eval('#dlg-help', (d) => d.open)); await page.keyboard.press('Escape'); assert.ok(!(await page.$eval('#dlg-help', (d) => d.open)));
  await page.focus('#exp-list button'); await page.keyboard.press('ArrowDown'); assert.equal(await page.evaluate(() => document.activeElement.dataset.id), await page.$$eval('#exp-list button', (a) => a[1].dataset.id));
  await ctx.close();
});

test('入力検証:範囲外・空欄はエラー表示し計算しない、修正すると再計算', { skip }, async () => {
  const ctx = await browser.newContext(); const { page } = await open(ctx, '#exp=sho');
  await page.fill('#p-m', '-3'); await page.waitForTimeout(400);
  assert.match(await page.textContent('#p-m-err'), /以上/); assert.ok(await page.$eval('#btn-run', (b) => b.disabled));
  assert.equal(await page.getAttribute('#p-m', 'aria-invalid'), 'true');
  await page.fill('#p-m', ''); await page.waitForTimeout(100); assert.match(await page.textContent('#p-m-err'), /数値/);
  await page.fill('#p-m', '4'); await waitResult(page); await page.waitForTimeout(500);
  assert.equal(await page.textContent('#p-m-err'), ''); const T = await page.evaluate(() => window.__SES_APP__.result.raw.T);
  assert.ok(Math.abs(T - 2 * Math.PI / Math.sqrt(10 / 4)) < 1e-9, '周期が m に応じて更新');
  await page.selectOption('#p-method', 'euler'); await page.waitForTimeout(600);
  assert.match(await page.textContent('#warnings'), /前進Euler/);
  await ctx.close();
});

test('保存と再起動後の状態復元(パラメータ・条件セット・メモ・テーマ・タブ・最後の実験)', { skip }, async () => {
  const ctx = await browser.newContext(); let { page } = await open(ctx, '#exp=damped');
  await page.fill('#p-c', '2.5'); await page.waitForTimeout(500);
  page.once('dialog', (d) => d.accept('私の条件 c=2.5')); await page.click('#btn-preset-save');
  await page.keyboard.press('6'); await page.fill('#notes', '臨界減衰に近づくと振動しなくなる'); await page.waitForTimeout(800);
  await page.click('#btn-theme'); // auto → light
  await page.click('#btn-theme'); // → dark
  await page.close();
  ({ page } = await open(ctx)); // ハッシュなしで再起動
  assert.equal(await page.evaluate(() => window.__SES_APP__.exp.id), 'damped');
  assert.equal(await page.inputValue('#p-c'), '2.5');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.$eval('#doc-tabs [aria-selected="true"]', (b) => b.id), 'tab-exercises');
  assert.equal(await page.inputValue('#notes'), '臨界減衰に近づくと振動しなくなる');
  assert.ok((await page.$$eval('#preset option', (a) => a.map((o) => o.textContent))).includes('[ユーザー] 私の条件 c=2.5'));
  await page.screenshot({ path: path.join(SHOTS, 'dark-damped.png'), fullPage: false });
  await ctx.close();
});

test('エクスポート → 別環境でインポート(置換)→ 復元・バックアップ・サンプル区別', { skip }, async () => {
  const ctx = await browser.newContext({ acceptDownloads: true }); let { page } = await open(ctx, '#exp=heat');
  page.once('dialog', (d) => d.accept('エクスポート確認用')); await page.click('#btn-preset-save');
  await page.click('#btn-data'); const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
  const file = path.join(SHOTS, 'export.json'); await dl.saveAs(file);
  const data = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(data.dataKind, 'user'); assert.equal(data.presets[0].name, 'エクスポート確認用');
  await ctx.close();

  const ctx2 = await browser.newContext(); ({ page } = await open(ctx2, '#exp=heat'));
  await page.click('#btn-data');
  // 不正ファイルは拒否し、データを変更しない
  const bad = path.join(SHOTS, 'bad.json'); fs.writeFileSync(bad, '{"schema":"other"}');
  await page.setInputFiles('#file-import', bad); await page.click('#btn-import'); await page.waitForTimeout(300);
  assert.match(await page.textContent('#data-msg'), /インポートできませんでした/);
  await page.setInputFiles('#file-import', file); await page.selectOption('#import-mode', 'replace');
  page.once('dialog', (d) => d.accept()); await page.click('#btn-import'); await page.waitForTimeout(500);
  assert.match(await page.textContent('#data-msg'), /置換で読み込みました/);
  assert.ok((await page.$$eval('#backup-table tbody tr', (a) => a.length)) >= 1, 'インポート前の自動バックアップ');
  await page.click('#btn-load-sample'); await page.waitForTimeout(500);
  await page.click('#dlg-data [data-close]');
  await page.evaluate(() => { location.hash = 'exp=sho'; }); await waitResult(page, 'sho');
  const opts = await page.$$eval('#preset option', (a) => a.map((o) => o.textContent));
  assert.ok(opts.some((o) => o.startsWith('[サンプル] 長周期')), 'サンプル由来の条件はサンプルと表示');
  await page.evaluate(() => { location.hash = 'exp=heat'; }); await waitResult(page, 'heat');
  assert.ok((await page.$$eval('#preset option', (a) => a.map((o) => o.textContent))).includes('[ユーザー] エクスポート確認用'));
  // 復元:最初のバックアップ(サンプル追加前)に戻す
  await page.click('#btn-data'); page.once('dialog', (d) => d.accept()); await page.click('#backup-table tbody tr:first-child button:has-text("復元")'); await page.waitForTimeout(400);
  assert.match(await page.textContent('#data-msg'), /復元しました/);
  await ctx2.close();
});

test('CSV 出力・PNG 保存', { skip }, async () => {
  const ctx = await browser.newContext({ acceptDownloads: true }); const { page } = await open(ctx, '#exp=quartercar');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-csv')]);
  const f = path.join(SHOTS, 'qc.csv'); await dl.saveAs(f); const txt = fs.readFileSync(f, 'utf8');
  assert.ok(txt.startsWith('\ufeff')); assert.match(txt.split('\r\n')[0], /t \[s\],z_r \[m\],z_s \[m\]/); assert.ok(txt.split('\r\n').length > 100);
  const [png] = await Promise.all([page.waitForEvent('download'), page.click('#plots .plot:first-child .pfoot button')]);
  assert.match(png.suggestedFilename(), /\.png$/);
  await ctx.close();
});

test('アニメーションの再生・停止・コマ送り', { skip }, async () => {
  const ctx = await browser.newContext(); const { page } = await open(ctx, '#exp=sho');
  await page.click('#btn-play'); await page.waitForTimeout(600); await page.click('#btn-play');
  const t1 = await page.evaluate(() => window.__SES_APP__.anim.t); assert.ok(t1 > 0.1, '再生で時刻が進む');
  await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('ArrowRight');
  const t2 = await page.evaluate(() => window.__SES_APP__.anim.t); assert.ok(t2 > t1);
  await ctx.close();
});

test('タブレット表示(1024×768、768×1024)でレイアウトが崩れない', { skip }, async () => {
  for (const [w, h] of [[1024, 768], [768, 1024]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: true }); const { page, errors } = await open(ctx, '#exp=quartercar');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); assert.ok(overflow <= 1, '横スクロールが発生: ' + overflow);
    await page.click('#btn-sidebar'); assert.ok(await page.isVisible('#exp-list'));
    await page.screenshot({ path: path.join(SHOTS, 'tablet-' + w + 'x' + h + '.png') });
    assert.deepEqual(errors, []); await ctx.close();
  }
});

test('破損した保存データでも起動し、通知を表示', { skip }, async () => {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.goto(URL0); await page.evaluate(() => localStorage.setItem('ses.state.v1', '{broken')); await page.reload(); await waitResult(page);
  assert.match(await page.textContent('#notices'), /退避/);
  assert.ok(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('ses.corrupt.'))));
  await ctx.close();
});
