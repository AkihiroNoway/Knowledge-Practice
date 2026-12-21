// 画面の E2E テスト(Playwright)。一時データでサーバーを起動し、実ブラウザで操作する。
// 実行: node tests/e2e/e2e.mjs   (要: npm i -D playwright && npx playwright install chromium)
// スクリーンショットは tests/e2e/screenshots/ に保存する。
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = join(ROOT, 'tests', 'e2e', 'screenshots');
mkdirSync(SHOTS, { recursive: true });
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

async function startServer(dataDir, port, extra = []) {
  const proc = spawn(PY, ['-m', 'app', '--data-dir', dataDir, '--port', String(port), ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', (d) => (log += d));
  proc.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/v1/health`); if (r.ok) return proc; } catch { /* 起動待ち */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error('サーバーが起動しません:\n' + log);
}
const stopServer = (proc) => new Promise((res) => { proc.once('exit', res); proc.kill(); });

const results = [];
async function test(name, fn) {
  try { await fn(); results.push([name, 'PASS']); console.log(`PASS  ${name}`); }
  catch (e) {
    results.push([name, 'FAIL', e.message]);
    console.log(`FAIL  ${name}\n      ${e.message.split('\n').slice(0, 3).join('\n      ')}`);
    try { await globalThis.__page?.screenshot({ path: join(SHOTS, `FAILED-${results.length}.png`) }); } catch { /* 無視 */ }
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
// 前の操作の通知が残っていると待機条件を誤って満たすため、操作前に消去する
const clearToasts = (p) => p.evaluate(() => document.querySelector('#toasts').replaceChildren());

const dataDir = mkdtempSync(join(tmpdir(), 'kc-e2e-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}/`;
let server = await startServer(dataDir, port);
const browser = await chromium.launch();
const consoleErrors = [];

async function newPage(width, height, colorScheme = 'light') {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme, locale: 'ja-JP' });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // 意図的に発生させた API の 4xx 応答(入力検証エラー等)と、再起動中の接続断は対象外
    if (/status of 4\d\d/.test(text) || (globalThis.__restarting && /ERR_CONNECTION_REFUSED/.test(text))) return;
    consoleErrors.push(`${width}x${height}: ${text}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`${width}x${height}: ${e.message}`));
  return { ctx, page };
}

try {
  const { ctx, page } = await newPage(1920, 720);
  globalThis.__page = page;

  await test('初回起動: データなしの案内が表示される', async () => {
    await page.goto(base);
    await page.waitForSelector('.view-dashboard');
    assert(await page.isVisible('.onboarding'), '案内が表示されない');
  });

  await test('クイック記録(Cキー)でアイデアを登録し、ダッシュボードに表示', async () => {
    await page.keyboard.press('c');
    await page.waitForSelector('.capture-form');
    await page.fill('.capture-form input.input', 'E2Eで記録したアイデア');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('#dash-ideas .item-title:has-text("E2Eで記録したアイデア")');
  });

  await test('クイック記録: タイトル未入力はエラー表示', async () => {
    await page.keyboard.press('c');
    await page.waitForSelector('.capture-form');
    await page.keyboard.press('Control+Enter');
    const msg = await page.textContent('.capture-form .form-error');
    assert(msg.includes('タイトル'), `エラー文: ${msg}`);
    await page.keyboard.press('Escape');
    assert(!(await page.isVisible('.modal')), 'Escでモーダルが閉じない');
  });

  await test('サンプルデータ読込と「サンプル」表示', async () => {
    await page.goto(base + '#/data');
    await clearToasts(page);
    await page.click('text=サンプルデータを読み込む');
    await page.waitForSelector('.toast-success:has-text("サンプルデータを")');
    await page.goto(base + '#/dashboard');
    await page.waitForSelector('#dash-today .dash-item');
    assert(await page.isVisible('#sample-indicator'), 'サンプル表示が出ない');
    assert((await page.locator('#dash-projects .tag-sample').count()) > 0, 'サンプル印がない');
  });

  await test('1920×720: ダッシュボード5領域が1画面に収まる(ページ全体の縦スクロールなし)', async () => {
    await page.goto(base + '#/dashboard');
    await page.waitForSelector('#dash-ideas');
    const ids = await page.$$eval('.dash-panel', (els) => els.map((e) => e.id));
    assert(ids.join() === 'dash-today,dash-projects,dash-learning,dash-outputs,dash-ideas', ids.join());
    const m = await page.evaluate(() => {
      const main = document.querySelector('main');
      const rects = [...document.querySelectorAll('.dash-panel')].map((e) => e.getBoundingClientRect());
      return { overflow: main.scrollHeight - main.clientHeight, top: Math.max(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
    });
    assert(m.overflow <= 1, `main がスクロールする: ${m.overflow}px`);
    assert(m.bottom <= 720 && m.top < 120, `パネル配置が不正: ${JSON.stringify(m)}`);
    await page.screenshot({ path: join(SHOTS, 'dashboard-1920x720.png') });
  });

  await test('ダッシュボードからタスク完了', async () => {
    const before = await page.locator('#dash-today .dash-item').count();
    await page.locator('#dash-today .check').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('#dash-today .dash-item').length === n - 1, before);
  });

  await test('キーボード移動(G→P)と新規作成(N)・保存(Ctrl+S)', async () => {
    await page.click('main');
    await page.keyboard.press('g');
    await page.keyboard.press('p');
    await page.waitForSelector('.view-resource h1:has-text("プロジェクト")');
    await page.keyboard.press('n');
    await page.waitForSelector('#f-title');
    await page.fill('#f-title', 'E2E プロジェクト');
    await page.selectOption('#f-status', '進行中');
    await page.fill('#f-tags', 'E2E, 自動テスト');
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.data-table td:has-text("E2E プロジェクト")');
    assert((await page.textContent('.editor-head h2')).includes('E2E プロジェクト'), '保存後の見出しが不正');
    await page.screenshot({ path: join(SHOTS, 'projects-1920x720.png') });
  });

  await test('入力検証: 必須・範囲・日付前後のエラーを項目ごとに表示', async () => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('n');
    await page.fill('#f-progress', '150');
    await page.fill('#f-start_date', '2026-05-10');
    await page.fill('#f-due_date', '2026-05-01');
    await page.click('.editor-actions .btn-primary');
    await page.waitForSelector('#f-title-err:not(:empty)');
    const t = await page.textContent('#f-title-err');
    const p = await page.textContent('#f-progress-err');
    assert(t.includes('必須') && p.includes('100以下'), `${t} / ${p}`);
    await page.fill('#f-title', 'x'); await page.fill('#f-progress', '10');
    await page.click('.editor-actions .btn-primary');
    await page.waitForSelector('#f-due_date-err:not(:empty)');
    await page.screenshot({ path: join(SHOTS, 'validation-1920x720.png') });
  });

  await test('未保存の変更がある状態で閉じると確認ダイアログ', async () => {
    await page.keyboard.press('Escape'); // 未保存の変更があるため確認が出る
    await page.waitForSelector('.modal:has-text("保存していない変更")');
    await page.click('.modal button:has-text("キャンセル")'); // キャンセルすると編集内容は残る
    assert((await page.inputValue('#f-title')) === 'x', '編集内容が失われた');
    await page.click('.editor-head .btn-icon');
    await page.waitForSelector('.modal:has-text("保存していない変更")');
    await page.click('.modal .btn-danger');
    await page.waitForSelector('.editor-empty');
  });

  await test('一覧の検索・絞り込み・並べ替え・J/K選択', async () => {
    await page.fill('.toolbar input[type=search]', 'E2E');
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length === 1);
    await page.fill('.toolbar input[type=search]', '');
    await page.click('.seg-btn:has-text("進行中")');
    await page.waitForFunction(() => [...document.querySelectorAll('.data-table tbody tr')].every((tr) => tr.textContent.includes('進行中')));
    await page.click('th:has-text("優先度")');
    await page.waitForSelector('th[aria-sort="ascending"]:has-text("優先度")');
    const first = await page.textContent('.data-table tbody tr:first-child');
    assert(first.includes('高'), '優先度の並べ替え(高→)が不正: ' + first);
    await page.click('main h1');
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.editor-head h2');
  });

  await test('再読み込み後も一覧条件とテーマが復元される', async () => {
    await page.click('#theme-btn'); // auto -> light
    await page.click('#theme-btn'); // light -> dark
    await page.reload();
    await page.waitForSelector('.view-resource');
    const theme = await page.getAttribute('html', 'data-theme');
    const active = await page.textContent('.seg-btn.active');
    assert(theme === 'dark', 'テーマが復元されない: ' + theme);
    assert(active === '進行中', '絞り込みが復元されない: ' + active);
    await page.screenshot({ path: join(SHOTS, 'projects-dark-1920x720.png') });
    await page.click('#theme-btn'); // dark -> auto
    await page.click('.seg-btn:has-text("すべて")');
  });

  await test('ゴミ箱への移動と復元', async () => {
    await page.fill('.toolbar input[type=search]', 'E2E プロジェクト');
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length === 1);
    await page.click('.data-table tbody tr');
    await page.click('text=ゴミ箱へ移動');
    await page.click('.modal .btn-danger');
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length === 0);
    await page.click('.head-actions button:has-text("ゴミ箱")');
    await page.click('.data-table tbody tr');
    await clearToasts(page);
    await page.click('.editor-actions button:has-text("復元")');
    await page.waitForSelector('.toast-success:has-text("復元")');
    await page.click('.head-actions button:has-text("ゴミ箱")');
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length === 1);
    await page.fill('.toolbar input[type=search]', '');
  });

  await test('横断検索(/)から該当データを開く', async () => {
    await page.click('main h1');
    await page.keyboard.press('/');
    await page.fill('.search-input', 'Java');
    await page.waitForSelector('.search-item');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.editor-head h2');
    assert(/#\/r\/\w+\/\d+/.test(page.url()), page.url());
  });

  await test('学習テーマ: 記録の追加で累計時間が増える', async () => {
    await page.goto(base + '#/r/learning_plans');
    await page.waitForSelector('.data-table tbody tr');
    await page.click('.data-table tbody tr:first-child');
    await page.waitForSelector('.child-panel');
    const before = await page.textContent('.stat strong');
    await page.fill('.quick-add input[placeholder^="学習内容"]', 'E2E 学習');
    await page.fill('.quick-add input[type=number]', '15');
    await page.click('.quick-add button[type=submit]');
    await page.waitForSelector('.child-item:has-text("E2E 学習")');
    const after = await page.textContent('.stat strong');
    assert(before !== after, `累計が変わらない: ${before} -> ${after}`);
    await page.screenshot({ path: join(SHOTS, 'learning-1920x720.png') });
  });

  await test('レビュー: 自動集計の挿入', async () => {
    await page.goto(base + '#/r/reviews/new');
    await page.waitForSelector('#f-period');
    await page.click('text=自動集計を挿入');
    await page.waitForFunction(() => document.querySelector('#f-metrics').value.includes('学習時間'));
    await page.click('text=タイトルを自動設定');
    await clearToasts(page);
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.toast-success:has-text("保存")');
  });

  await test('AI依頼: 外部APIなしでプロンプト雛形を生成', async () => {
    await page.goto(base + '#/r/ai_requests/new');
    await page.waitForSelector('#f-title');
    await page.fill('#f-title', '確認問題の作成');
    await page.click('text=プロンプト雛形');
    await page.waitForFunction(() => document.querySelector('#f-prompt').value.includes('確認問題の作成'));
    assert(await page.isVisible('text=外部AI: 無効'), '外部AI無効の表示がない');
    await clearToasts(page);
    await page.keyboard.press('Control+s');
    await page.waitForSelector('.toast-success:has-text("保存")');
  });

  await test('サーバー再起動後もデータが保持される', async () => {
    globalThis.__restarting = true;
    await stopServer(server);
    server = await startServer(dataDir, port);
    await page.goto(base + '#/r/projects');
    await page.waitForSelector('.data-table');
    globalThis.__restarting = false;
    await page.fill('.toolbar input[type=search]', 'E2E プロジェクト');
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length === 1);
    await page.fill('.toolbar input[type=search]', '');
  });

  await ctx.close();

  for (const [w, hgt, scheme, label] of [[1366, 768, 'light', 'pc'], [1024, 768, 'light', 'tablet-landscape'], [768, 1024, 'dark', 'tablet-portrait']]) {
    await test(`${w}×${hgt}: 主要画面の表示(横はみ出しなし)`, async () => {
      const { ctx: c2, page: p2 } = await newPage(w, hgt, scheme);
      for (const route of ['dashboard', 'r/tasks', 'r/notes/1', 'data']) {
        await p2.goto(base + '#/' + route);
        await p2.waitForTimeout(500);
        const overflowX = await p2.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert(overflowX <= 1, `${route} が横にはみ出す: ${overflowX}px`);
        await p2.screenshot({ path: join(SHOTS, `${route.replace(/\//g, '_')}-${label}-${w}x${hgt}.png`) });
      }
      await c2.close();
    });
  }

  await test('コンソールエラーがない', async () => {
    assert(consoleErrors.length === 0, consoleErrors.join('\n'));
  });
} finally {
  await browser.close();
  await stopServer(server);
  rmSync(dataDir, { recursive: true, force: true });
}

const failed = results.filter((r) => r[1] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
