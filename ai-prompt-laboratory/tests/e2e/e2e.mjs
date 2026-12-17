// ブラウザE2Eテスト(Playwright)。主要な利用シナリオを実ブラウザで通しで検証する。
// 実行: npm run test:e2e   (Playwright が無い環境では SKIP を表示して終了コード0)
// 出力: test-results/e2e/*.png(画面キャプチャ), 結果は標準出力
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../server/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results', 'e2e');
let chromium;
try {
  const req = createRequire(import.meta.url);
  try { ({ chromium } = req('playwright')); }
  catch { ({ chromium } = req(path.join(execSync('npm root -g').toString().trim(), 'playwright'))); }
} catch {
  console.log('SKIP: Playwright が見つからないため E2E テストを実行しません(npm i -D playwright で導入可能)');
  process.exit(0);
}
fs.mkdirSync(OUT, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apl-e2e-'));
const env = { LAB_ENABLE_MOCK: '1' };
let srv = createServer({ dataDir, env });
const PORT = 8899;
await new Promise((r) => srv.server.listen(PORT, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${PORT}/`;

const results = [];
const errors = [];
async function step(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('PASS', name); }
  catch (e) { await page.screenshot({ path: path.join(OUT, `FAIL_${results.length + 1}.png`), fullPage: true }).catch(() => {}); results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n   ', e.message.split('\n')[0]); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// ロケール未設定の環境では日本語のダウンロード名が既定名になるため UTF-8 を指定
const browser = await chromium.launch({ env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message} @ ${page.url()} ${e.stack?.split('\n')[1] || ''}`));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('dialog', (d) => { errors.push(`unexpected native dialog: ${d.message()}`); d.dismiss(); });
const modal = page.locator('#modal');
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`), fullPage: true });
const waitToast = (re) => page.locator('.toast', { hasText: re }).first().waitFor({ timeout: 5000 });
const confirmOk = async () => { await modal.locator('[data-ok]').click(); };

await page.goto(BASE);
await page.evaluate(() => { localStorage.clear(); localStorage.setItem('apl.ws', 'main'); });
await page.reload();

await step('初回表示: 実データは空で「はじめに」を表示', async () => {
  await page.locator('h1', { hasText: 'ホーム' }).waitFor();
  assert(await page.locator('text=はじめに').isVisible(), 'はじめに が無い');
  assert(await page.locator('#ws-banner').isHidden(), '実データでサンプルバナーが出ている');
  await shot('01_home_empty');
});

await step('プロンプト作成(初版・変数自動検出・機密情報警告)', async () => {
  await page.keyboard.press('g'); await page.keyboard.press('p');
  await page.locator('h1', { hasText: 'プロンプト' }).waitFor();
  await page.keyboard.press('n');
  await modal.locator('input[name=title]').fill('E2E 要約プロンプト');
  await modal.locator('input[name=taskType]').fill('要約');
  await modal.locator('input[name=tags]').fill('e2e, 研修');
  await modal.locator('textarea[name=body]').fill('連絡先 test@example.com\n{{本文}}を{{文字数}}字で要約してください。');
  await modal.locator('text=機密・個人情報らしき文字列を検出しました').waitFor();
  await modal.locator('textarea[name=body]').fill('{{本文}}を{{文字数}}字で要約してください。');
  await page.keyboard.press('Control+Enter');
  await page.locator('h1', { hasText: 'E2E 要約プロンプト' }).waitFor();
  const vars = await page.locator('td.mono').allInnerTexts();
  assert(vars.join(',') === '{{本文}},{{文字数}}', `変数: ${vars}`);
});

await step('新しい版を作成(派生)し、差分を表示', async () => {
  await page.locator('#new-version').click();
  await modal.locator('textarea[name=systemText]').fill('あなたは上長向けの要約担当です。');
  await modal.locator('textarea[name=body]').fill('{{本文}}を{{読者}}向けに{{文字数}}字以内で要約してください。\n- 結論\n- 要点3つ');
  await page.waitForTimeout(500);
  await modal.locator('input[name=var_def_2]').fill('200');
  await modal.locator('textarea[name=changeNote]').fill('読者と出力形式を追加');
  await modal.locator('button[type=submit]').click();
  await page.locator('h2', { hasText: 'v2 の内容' }).waitFor();
  assert(await page.locator('.diff .add').count() >= 2, '差分の追加行が無い');
  await shot('02_prompt_detail');
});

await step('変数を入れて試す(未入力警告とコピー用組み立て)', async () => {
  await page.locator('#v-try').click();
  await modal.locator('text=未入力の変数').waitFor();
  await modal.locator('textarea[name=本文]').fill('研修の報告');
  await modal.locator('textarea[name=読者]').fill('上長');
  const out = await modal.locator('#try-out').innerText();
  assert(out.startsWith('研修の報告を上長向けに200字以内'), out);
  await modal.locator('[data-close]').first().click();
});

let expUrl;
await step('実験作成(版・変数セット・対象モデル・反復)', async () => {
  await page.locator('a', { hasText: 'この版で実験を作成' }).click();
  await modal.waitFor();
  await modal.locator('input[name=title]').fill('E2E 実験');
  await modal.locator('input[name=repetitions]').fill('2');
  // 既定の3対象のうち3つ目を削除し、2つ目をAPI(モック)にする
  await modal.locator('[data-rm-target="2"]').click();
  await modal.locator('input[name=t_model_0]').fill('ChatGPT Web');
  await modal.locator('select[name=t_provider_1]').selectOption('anthropic');
  await modal.locator('input[name=t_model_1]').fill('mock-claude');
  await modal.locator('select[name=t_channel_1]').selectOption('api');
  await modal.locator('#add-set').click();
  await modal.locator('textarea[name="s_val_0_本文"]').fill('2日間のGit研修でブランチとレビューを学んだ。');
  await modal.locator('textarea[name="s_val_0_読者"]').fill('上長');
  await modal.locator('button[type=submit]').click();
  await page.locator('h2', { hasText: '実行マトリクス' }).waitFor();
  expUrl = page.url();
  const prog = await page.locator('.panel', { hasText: '進捗' }).innerText();
  assert(prog.includes('0 / 4'), prog);
});

await step('手動記録(コピー→貼り付け想定、所要時間・修正工数)を2回', async () => {
  for (const [i, text] of [[1, '結論: Git研修でブランチとレビューを習得。\n要点: 1 2 3'], [2, '結論: Git研修でブランチとレビューを習得した。\n要点: 1 2 3']]) {
    await page.goto(expUrl); await page.locator('h2', { hasText: '実行マトリクス' }).waitFor();
    await page.locator('a.btn', { hasText: '手動記録' }).first().click();
    await page.locator('h1', { hasText: '実行結果の記録' }).waitFor();
    const input = await page.locator('textarea[name=inputText]').inputValue();
    assert(input.includes('2日間のGit研修') && !input.includes('{{'), '変数が展開されていない');
    await page.locator('textarea[name=output]').fill(text);
    await page.locator('input[name=durationSec]').fill(String(10 + i));
    await page.locator('input[name=fixMinutes]').fill(String(i * 3));
    await page.keyboard.press('Control+Enter');
    await page.locator('h2', { hasText: '出力結果' }).waitFor();
  }
  await shot('03_run_detail');
});

await step('API実行(モック)×2 を確認ダイアログ経由で記録', async () => {
  await page.goto(expUrl); await page.locator('h2', { hasText: '実行マトリクス' }).waitFor();
  await page.locator('button', { hasText: 'API実行×2' }).click();
  await modal.locator('text=外部APIへの送信').waitFor();
  await confirmOk();
  await waitToast(/2 件のAPI実行を記録/);
  await page.locator('.panel', { hasText: '4 / 4' }).waitFor();
  await shot('04_experiment_done');
});

await step('入力検証: 必須の出力が空だと保存できない', async () => {
  await page.goto(BASE + '#/runs/new');
  await page.locator('textarea[name=inputText]').fill('x');
  await page.locator('input[name=model]').fill('m');
  await page.locator('button[type=submit]').click();
  await page.locator('.toast-error', { hasText: '出力結果は必須' }).waitFor();
});

await step('出力比較(並列・差分・モデル名を隠す)', async () => {
  await page.goto(expUrl); await page.locator('a.btn', { hasText: '出力を比較' }).click();
  await page.locator('.compare-col').first().waitFor();
  await page.locator('#hide-model').check();
  assert(await page.locator('.compare-col header strong', { hasText: '回答 A' }).count() === 1, '匿名化されていない');
  await page.locator('[data-mode=diff]').click();
  await page.locator('.diff').waitFor();
  await page.locator('[data-mode=side]').click();
  await page.locator('#hide-model').uncheck();
  await shot('05_compare');
});

await step('ブラインド評価(無作為化・キーボード採点・開示)', async () => {
  await page.goto(expUrl); await page.locator('#start-blind').click();
  await modal.locator('input[name=evaluator]').fill('E2E評価者');
  await modal.locator('button[type=submit]').click();
  await page.locator('.progress-line').waitFor();
  const text = await page.locator('main').innerText();
  assert(!/mock-claude|ChatGPT Web/.test(text), 'ブラインド画面にモデル名が表示されている');
  for (let k = 0; k < 4; k++) {
    await page.locator('h2', { hasText: `回答 ${'ABCD'[k]}` }).waitFor();
    const rows = page.locator('.score-row');
    const n = await rows.count();
    for (let i = 0; i < n; i++) {
      await rows.nth(i).locator('input[type=radio]').first().focus();
      await page.keyboard.press(String(((i + k) % 5) + 1));
    }
    await page.keyboard.press('Control+Enter');
    await waitToast(new RegExp(`回答 ${'ABCD'[k]} の評価を保存`));
  }
  await page.locator('#reveal').click();
  await confirmOk();
  await page.locator('h1', { hasText: '開示済み' }).waitFor();
  const rev = await page.locator('main').innerText();
  assert(rev.includes('mock-claude') && rev.includes('ChatGPT Web'), '開示後にモデル名が無い');
  await shot('06_blind_revealed');
});

await step('分析: 用途別適性・プロファイル比較・マトリクス・再現性・コスト', async () => {
  await page.goto(BASE + '#/analysis');
  await page.locator('h2', { hasText: '用途プロファイル別の比較' }).waitFor();
  assert(await page.locator('text=Claude / mock-claude').first().isVisible(), '集計行が無い');
  await page.locator('[data-c=maxFixMinutes]').fill('1'); await page.locator('[data-c=maxFixMinutes]').dispatchEvent('change');
  await page.locator('.tag.danger', { hasText: '超過' }).first().waitFor();
  await page.locator('#p-reset').click();
  for (const tab of ['タスク種別マトリクス', '再現性の検証', 'コスト・時間・修正工数']) {
    await page.getByRole('tab', { name: tab }).click();
    await page.waitForTimeout(150);
  }
  await page.getByRole('tab', { name: '再現性の検証' }).click();
  const repro = await page.locator('.kpi', { hasText: '検証可能な条件' }).innerText();
  assert(repro.includes('2'), repro);
  await shot('07_analysis_repro');
  await page.getByRole('tab', { name: '用途・制約別の適性' }).click();
});

await step('Markdownテンプレート出力', async () => {
  await page.goto(BASE + '#/prompts'); await page.locator('a', { hasText: 'E2E 要約プロンプト' }).click();
  await page.locator('#v-export').click();
  const md = await modal.locator('#md-out').inputValue();
  assert(md.includes('# E2E 要約プロンプト(v2)') && md.includes('`{{読者}}`') && md.includes('## 検証結果(モデル別)') && md.includes('mock-claude'), md.slice(0, 300));
  const [dl] = await Promise.all([page.waitForEvent('download'), modal.locator('#md-dl').click()]);
  assert(dl.suggestedFilename().endsWith('_v2.md'), dl.suggestedFilename());
  await modal.locator('[data-close]').first().click();
});

await step('検索・絞り込み・並べ替えと画面状態の保持', async () => {
  await page.goto(BASE + '#/runs');
  await page.keyboard.press('f');
  await page.keyboard.type('mock');
  await page.waitForTimeout(400);
  assert((await page.locator('.count').innerText()).startsWith('2 /'), await page.locator('.count').innerText());
  await page.locator('[data-sort=duration]').click();
  await page.keyboard.press('/'); await page.keyboard.type('要約');
  await page.locator('#search-results a').first().waitFor();
  await page.keyboard.press('Escape');
});

await step('バックアップ作成 → サーバー再起動 → データと画面状態の復元', async () => {
  await page.goto(BASE + '#/data');
  await page.locator('#backup-now').click();
  await waitToast(/バックアップを作成/);
  await new Promise((r) => { srv.server.closeAllConnections(); srv.server.close(r); });
  srv = createServer({ dataDir, env });
  await new Promise((r) => srv.server.listen(PORT, '127.0.0.1', r));
  await page.goto(BASE + '#/runs'); await page.reload();
  await page.locator('h1', { hasText: '実行記録' }).waitFor();
  assert(await page.locator('#f-q').inputValue() === 'mock', '絞り込み条件が復元されていない');
  assert((await page.locator('.count').innerText()).includes('/ 4'), '再起動後に件数が一致しない');
});

await step('エクスポート → 削除 → バックアップから復元', async () => {
  await page.goto(BASE + '#/data');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#export').click()]);
  const json = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  assert(json.app === 'ai-prompt-laboratory' && json.data.runs.length === 4, 'エクスポート内容');
  await page.goto(BASE + '#/runs'); await page.locator('#f-q').fill(''); await page.waitForTimeout(400);
  await page.locator('tbody a').first().click();
  await page.locator('#del-run').click(); await confirmOk();
  await waitToast(/削除しました/);
  await page.goto(BASE + '#/data');
  await page.locator('tr', { hasText: '削除前' }).first().locator('[data-restore]').click();
  await confirmOk();
  await waitToast(/復元しました/);
  await page.goto(BASE + '#/runs');
  assert((await page.locator('.count').innerText()).includes('4 / 4'), await page.locator('.count').innerText());
});

await step('サンプル切替(バナー表示)と実データ非混入', async () => {
  await page.locator('#ws-select').selectOption('sample');
  await page.locator('#ws-banner', { hasText: 'サンプルワークスペース' }).waitFor();
  await page.goto(BASE + '#/prompts');
  assert((await page.locator('main').innerText()).includes('【サンプル】'), 'サンプルが表示されない');
  assert(!(await page.locator('main').innerText()).includes('E2E 要約プロンプト'), '実データが混入');
  await page.locator('#ws-select').selectOption('main');
});

await step('ダークモード・タブレット表示', async () => {
  await page.locator('#theme-toggle').click(); await page.locator('#theme-toggle').click();
  assert(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'ダークにならない');
  await page.goto(BASE + '#/analysis'); await page.waitForTimeout(300);
  await shot('08_dark_analysis');
  await page.locator('#theme-toggle').click();
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto(expUrl); await page.waitForTimeout(300);
  await shot('09_tablet_experiment');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 0, `横方向にはみ出し ${overflow}px`);
});

await step('ブラウザのエラー・ネイティブダイアログが発生していない', async () => {
  assert(errors.length === 0, errors.join('\n'));
});

await browser.close();
await new Promise((r) => { srv.server.closeAllConnections(); srv.server.close(r); });
fs.rmSync(dataDir, { recursive: true, force: true });
const failed = results.filter((r) => r[0] === 'FAIL');
console.log(`\nE2E: ${results.length - failed.length} / ${results.length} PASS`);
fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
process.exit(failed.length ? 1 : 0);
