// 画面の E2E テスト (任意)。Node.js と Playwright が必要: npm i -D playwright && npx playwright install chromium
// 実行: node tests/e2e/e2e.mjs
// 一時フォルダにデータを作り、サーバーを起動・停止・再起動して画面操作を検証する。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('Playwright が見つかりません。E2E テストを実行するには npm i -D playwright を実行してください。');
  process.exit(2);
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 18765 + Math.floor(Math.random() * 1000);
const BASE = `http://localhost:${PORT}/`;
const dataDir = mkdtempSync(join(tmpdir(), 'apls-e2e-'));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

let server;
async function startServer() {
  server = spawn(python, ['-m', 'apls', '--data-dir', dataDir, '--port', String(PORT)], { cwd: ROOT, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + 'api/meta'); if (r.ok) return; } catch (e) { /* 起動待ち */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('サーバーが起動しませんでした');
}
async function stopServer() {
  server.kill();
  await new Promise((r) => server.once('exit', r));
}

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  OK   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${detail}`); }
}

const ROUTES = ['dashboard', 'plans', 'reviews', 'syllabus', 'syllabus/C9', 'concepts', 'map', 'books', 'questions',
  'analytics', 'analytics?tab=period', 'analytics?tab=errors', 'analytics?tab=bfields', 'sessions', 'settings', 'search?q=SQL'];

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  try {
    console.log('[1] 初回起動と空状態');
    await page.goto(BASE);
    await page.waitForSelector('#main h1');
    check('ホームが表示される', (await page.textContent('#main h1')) === 'ホーム');
    check('空状態の案内が出る', await page.isVisible('text=サンプルデータを読み込む'));

    console.log('[2] サンプル読込と全画面の表示');
    await page.click('text=サンプルデータを読み込む');
    await page.waitForSelector('.metric');
    for (const r of ROUTES) {
      await page.goto(BASE + '#/' + r);
      await page.waitForSelector('#main h1');
      await page.waitForTimeout(150);
    }
    check('全画面でスクリプトエラーがない', pageErrors.length === 0, pageErrors.join(' | '));

    console.log('[3] 学習プログラム生成 (180/60/15分)');
    for (const [label, total] of [['通常版', 180], ['短縮版', 60], ['最小版', 15]]) {
      await page.goto(BASE + '#/plans');
      await page.waitForSelector('.mode-cards');
      await page.locator('.mode-card', { hasText: label }).locator('input').check();
      await page.fill('#pg-days', '1');
      await page.click('form.panel button[type=submit]');
      await page.waitForSelector('.plan-blocks');
      const head = await page.textContent('#main h1');
      check(`${label}の計画が生成される`, head.includes(`${total}分`), head);
      for (const sec of ['学習目標', '対象範囲・使用教材', '時間配分', '確認問題', '成果物']) {
        check(`  ${label}: 「${sec}」がある`, await page.locator('.panel-title', { hasText: sec }).count() > 0);
      }
    }

    console.log('[4] 概念の理解度 (自力説明には説明文が必須)');
    await page.goto(BASE + '#/concepts');
    await page.fill('[data-search]', '正規化');
    await page.waitForTimeout(500);
    await page.locator('.table tbody tr').first().click();
    await page.waitForSelector('text=理解度を記録');
    const form = page.locator('form', { hasText: '理解度を記録' });
    await form.locator('select[name=level]').selectOption('3');
    await form.locator('textarea[name=my_explanation]').fill('');
    await form.locator('button[type=submit]').click();
    await page.waitForTimeout(300);
    check('説明なしでは理解度3にできない', (await form.locator('.form-error').textContent()).includes('説明'));
    await form.locator('textarea[name=my_explanation]').fill('部分関数従属と推移的関数従属を取り除き、更新時異状を防ぐために表を分解すること。');
    await form.locator('button[type=submit]').click();
    await page.waitForTimeout(600);
    check('理解度3が記録される', (await page.locator('.page-head .tag').allTextContents()).some((t) => t.startsWith('3')));

    console.log('[5] 問題演習の記録と段階・誤答原因');
    await page.goto(BASE + '#/questions');
    await page.waitForSelector('.table tbody tr');
    await page.locator('.table tbody tr').first().locator('button', { hasText: '演習を記録' }).click();
    const dlg = page.locator('dialog[open]');
    await dlg.locator('select[name=result]').selectOption('incorrect');
    check('不正解では自力正解を選べない', await dlg.locator('select[name=stage_after] option[value="3"]').isDisabled());
    await dlg.locator('button[type=submit]').click();
    await page.waitForTimeout(300);
    check('誤答原因が必須', (await dlg.locator('.form-error').textContent()).includes('誤答原因'));
    await dlg.locator('select[name=error_cause]').selectOption('misconception');
    await dlg.locator('button[type=submit]').click();
    await page.waitForTimeout(600);
    check('記録後にダイアログが閉じる', (await page.locator('dialog[open]').count()) === 0);

    console.log('[6] 復習 (キーボード評価)');
    await page.goto(BASE + '#/reviews');
    await page.waitForSelector('.review-card');
    const first = await page.textContent('.review-card .q');
    await page.keyboard.press(' ');
    await page.waitForSelector('.answer:not([hidden])');
    await page.keyboard.press('2');
    await page.waitForTimeout(600);
    const second = await page.textContent('.review-card .q').catch(() => '');
    check('評価後に次の項目へ進む', first !== second, `${first} -> ${second}`);

    console.log('[7] キーボード操作・表示切替');
    await page.locator('#main').click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('g');
    await page.keyboard.press('q');
    await page.waitForTimeout(500);
    check('g→q で問題演習へ移動', page.url().endsWith('#/questions'));
    await page.keyboard.press('t');
    await page.waitForTimeout(400);
    check('t で詳細表示に切替', await page.evaluate(() => document.body.classList.contains('density-detail')));
    await page.click('#theme-toggle');
    await page.waitForTimeout(400);
    check('ダークモードに切替', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'));

    console.log('[8] 実データ登録と再起動後の復元');
    await page.goto(BASE + '#/concepts');
    await page.waitForSelector('#main [data-new]');
    await page.locator('#main h1').click();
    await page.keyboard.press('n');
    const cd = page.locator('dialog[open]');
    await cd.locator('input[name=name]').fill('E2E確認用の概念');
    await cd.locator('select[name=syllabus_id]').selectOption('C10-3');
    await cd.locator('button[type=submit]').click();
    await page.waitForSelector('text=E2E確認用の概念');
    await stopServer();
    await startServer();
    await page.goto(BASE + '#/search?q=E2E');
    await page.waitForSelector('#main h1');
    await page.waitForTimeout(300);
    check('再起動後も登録データが残る', await page.isVisible('td >> text=E2E確認用の概念'));
    check('再起動後も表示設定が残る', await page.evaluate(() => document.documentElement.dataset.theme === 'dark' && document.body.classList.contains('density-detail')));

    console.log('[9] サンプル削除で実データが残る');
    await page.goto(BASE + '#/settings');
    await page.click('button:has-text("サンプルデータを削除")');
    await page.locator('dialog[open] button', { hasText: '削除' }).click();
    await page.waitForTimeout(800);
    const concepts = await (await fetch(BASE + 'api/concepts')).json();
    check('サンプル削除後は実データのみ', concepts.length === 1 && concepts[0].name === 'E2E確認用の概念', JSON.stringify(concepts.map((c) => c.name)));
    const backups = await (await fetch(BASE + 'api/backups')).json();
    check('削除前の自動バックアップがある', backups.some((b) => b.name.includes('before_sample_clear')));

    console.log('[10] タブレット幅');
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto(BASE + '#/dashboard');
    await page.waitForSelector('#main h1');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('横方向にはみ出さない', overflow <= 1, `overflow=${overflow}px`);
    check('E2E 全体でスクリプトエラーがない', pageErrors.length === 0, pageErrors.join(' | '));
  } catch (e) {
    failed++;
    console.error('  FAIL 例外:', e.message);
  } finally {
    await browser.close();
    await stopServer();
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nE2E: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
