/* 画面の E2E テスト(Playwright)。
   実行: node tests/e2e/e2e_test.js   (playwright が require できる環境が必要)
   一時データフォルダでサーバーを起動し、主要な操作・表示・再起動後の状態復元を検証する。
   スクリーンショットは tests/e2e/screenshots/ に保存する。 */
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const SHOTS = path.join(__dirname, "screenshots");
const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = "http://127.0.0.1:" + PORT + "/";
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "arw-e2e-"));
const PY = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

let passed = 0;
let page = null;
const failures = [];
async function step(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  ok   " + name);
  } catch (e) {
    failures.push(name + ": " + e.message);
    // 失敗した手順のダイアログが後続の手順を妨げないように片付ける
    if (page) await page.evaluate(() => document.querySelectorAll(".overlay").forEach((o) => o.remove())).catch(() => {});
    console.log("  FAIL " + name + "\n       " + e.message.split("\n").slice(0, 6).join("\n       "));
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || "assertion failed"); }

function startServer() {
  const proc = spawn(PY, [path.join(ROOT, "run.py"), "--data-dir", DATA, "--port", String(PORT)], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "";
    const onData = (d) => { out += d; if (out.indexOf("URL") >= 0) resolve(proc); };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", (d) => { out += d; });
    proc.on("exit", (code) => reject(new Error("server exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("server start timeout\n" + out)), 15000);
  });
}
function stopServer(proc) {
  return new Promise((resolve) => { proc.removeAllListeners("exit"); proc.on("exit", resolve); proc.kill("SIGINT"); setTimeout(() => { proc.kill("SIGKILL"); resolve(); }, 3000); });
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  let server = await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const consoleErrors = [];
  // 入力検証テストで意図的に発生させる 422 応答はエラーとして数えない
  page.on("console", (m) => { if (m.type() === "error" && m.text().indexOf("status of 422") < 0) consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  page.on("dialog", (d) => d.accept());  // 想定外の window.confirm に備える
  const key = async (k) => { await page.locator("body").press(k); await page.waitForTimeout(250); };
  console.log("E2E: " + BASE);

  await step("ホーム画面にサンプル3件が「サンプル」表示で並ぶ", async () => {
    await page.goto(BASE);
    await page.waitForSelector("#home-list tbody tr");
    assert((await page.locator("#home-list tbody tr").count()) === 3, "rows");
    assert((await page.locator("#home-list .tag.sample").count()) === 3, "sample tags");
    await page.screenshot({ path: path.join(SHOTS, "01_home.png") });
  });

  await step("n キーで新規テーマを作成し、テーマ画面へ遷移する", async () => {
    await key("n");
    await page.fill("#f-title", "E2E 検証テーマ");
    await page.fill("#f-purpose", "画面操作の検証");
    await page.locator("#f-title").press("Control+Enter");
    await page.waitForSelector("h1:has-text('E2E 検証テーマ')");
    assert((await page.locator(".page-head .tag.real").count()) === 1, "実データ表示");
  });

  await step("必須未入力でエラーが項目に表示され、保存されない", async () => {
    await key("2");
    await key("n");
    await page.click(".dialog .btn.primary");
    await page.waitForSelector('.field[data-field="text"].invalid');
    const msg = await page.textContent('.field[data-field="text"] .err');
    assert(msg.indexOf("必須") >= 0, msg);
    await page.fill("#f-text", "生成AIは学習を助けるか");
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#lst tbody tr");
  });

  await step("不正なURLは拒否され、修正後に登録できる", async () => {
    await key("4");
    await key("n");
    await page.fill("#f-title", "検証用の資料");
    await page.fill("#f-url", "ftp://example.com/x");
    await page.click(".dialog .btn.primary");
    await page.waitForSelector('.field[data-field="url"].invalid');
    await page.fill("#f-url", "http://127.0.0.1:1/never");
    await page.fill("#f-publisher", "検証機関");
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#lst tbody tr:has-text('検証用の資料')");
  });

  await step("エビデンスを記述区分つきで登録する", async () => {
    await key("5");
    await key("n");
    await page.fill("#f-content", "実験では練習成績が上がった");
    await page.check('input[name="kind"][value="事実"]');
    const val = await page.$eval("#f-source_id", (sel) => Array.from(sel.options).find((o) => o.text.indexOf("検証用の資料") >= 0).value);
    await page.selectOption("#f-source_id", val);
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#lst tbody tr .kind[data-kind='事実']");
  });

  await step("主張を登録し、根拠を対応付ける", async () => {
    await key("6");
    await key("n");
    await page.fill("#f-text", "練習成績と定着は分けて評価すべきだ");
    await page.check('input[name="kind"][value="解釈"]');
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#detail .stmt[data-kind='解釈']");
    assert((await page.textContent("#detail")).indexOf("根拠が対応付けられていません") >= 0, "未対応付け表示");
    await page.click("#detail [data-action='add-link']");
    await page.selectOption("#f-evidence_id", { index: 1 });
    await page.fill("#f-note", "実験結果が評価軸の違いを示す");
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#detail .link-list .rel:has-text('支持')");
    await page.screenshot({ path: path.join(SHOTS, "02_claims.png") });
  });

  await step("検査で未確認の主張とリンク未確認が検出される", async () => {
    await key("c");
    await page.waitForSelector("#lst tbody tr");
    const text = await page.textContent("#lst");
    assert(text.indexOf("C01") >= 0, "C01");
    assert(text.indexOf("S07") >= 0, "S07");
    await page.screenshot({ path: path.join(SHOTS, "03_checks.png") });
  });

  await step("リンク検査で到達不能が記録される", async () => {
    await page.click("[data-action='linkcheck']");
    await page.waitForSelector(".toast:has-text('リンク検査完了')", { timeout: 20000 });
    await key("4");
    const t = await page.textContent("#lst tbody");
    assert(t.indexOf("到達不能") >= 0 || t.indexOf("エラー") >= 0, t);
  });

  await step("レポート節に主張を割り当て、プレビューに区分ラベル付きで出る", async () => {
    await key("0");
    await key("n");
    await page.fill("#f-title", "考察");
    await page.check('input[name="__claim"]');
    await page.click(".dialog .btn.primary");
    await page.waitForSelector("#pv h2:has-text('考察')");
    const pv = await page.textContent("#pv");
    assert(pv.indexOf("[解釈] 練習成績と定着は分けて評価すべきだ[1]") >= 0, pv.slice(0, 400));
    assert(pv.indexOf("参考文献") >= 0, "参考文献");
    const href = await page.getAttribute("#dl-md", "href");
    assert(/download=1/.test(href), href);
    await page.screenshot({ path: path.join(SHOTS, "04_report.png") });
  });

  await step("再読込しても表示中のタブと出力オプションが復元される", async () => {
    await page.uncheck('input[data-opt="include_hypotheses"]');
    await page.reload();
    await page.waitForSelector("#pv h2:has-text('考察')");
    assert(await page.locator(".tabs a.active:has-text('レポート')").count() === 1, "tab");
    assert(!(await page.isChecked('input[data-opt="include_hypotheses"]')), "opt");
  });

  await step("一覧の絞り込みと並べ替えが動作し、状態が保存される", async () => {
    await page.goto(BASE + "#/p/1/sources");
    await page.waitForSelector("#lst tbody tr");
    const all = await page.locator("#lst tbody tr").count();
    await key("/");
    await page.keyboard.type("UNESCO");
    await page.waitForTimeout(200);
    assert((await page.locator("#lst tbody tr").count()) === 1, "filtered");
    await page.click("#lst th[data-sort='published_date']");
    await page.reload();
    await page.waitForSelector("#lst tbody tr");
    assert((await page.inputValue(".list-q")) === "UNESCO", "search kept");
    await page.fill(".list-q", "");
    assert((await page.locator("#lst tbody tr").count()) === all, "reset");
  });

  await step("Ctrl+K 横断検索から項目を開ける", async () => {
    await page.goto(BASE + "#/p/1/overview");
    await page.waitForSelector(".stats");
    await page.locator("body").press("Control+k");
    await page.keyboard.type("ガードレール");
    await page.waitForSelector("#search-results button");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".dialog");
    assert((await page.textContent(".dialog header")).indexOf("仮説") >= 0, "opened");
    await page.keyboard.press("Escape");
  });

  await step("? で操作一覧、Esc で閉じる", async () => {
    await key("?");
    await page.waitForSelector(".dialog:has-text('キーボード操作')");
    await page.keyboard.press("Escape");
    assert((await page.locator(".overlay").count()) === 0, "closed");
  });

  await step("削除はゴミ箱へ移動し、元に戻せる", async () => {
    await page.goto(BASE + "#/p/1/questions");
    await page.waitForSelector("#lst tbody tr");
    const before = await page.locator("#lst tbody tr").count();
    await page.click("#lst tbody tr >> nth=0");
    await page.click(".dialog .btn.danger");
    await page.click(".dialog .btn.primary:has-text('ゴミ箱へ移動')");
    await page.waitForSelector(".toast button:has-text('元に戻す')");
    await page.waitForFunction((n) => document.querySelectorAll("#lst tbody tr").length === n, before - 1);
    await page.click(".toast button:has-text('元に戻す')");
    await page.waitForFunction((n) => document.querySelectorAll("#lst tbody tr").length === n, before);
  });

  await step("AI比較で回答を並べ、未登録URLと断定表現が指摘される", async () => {
    await page.goto(BASE + "#/p/1/ai");
    await page.waitForSelector(".ai-col");
    assert((await page.locator(".ai-col").count()) === 3, "3 cols");
    const notes = await page.textContent(".banner.warn");
    assert(notes.indexOf("未登録") >= 0 && notes.indexOf("断定") >= 0, notes);
    assert(await page.locator("[data-action='ai-run'][disabled]").count() === 3, "API buttons disabled");
    await page.screenshot({ path: path.join(SHOTS, "05_ai.png") });
  });

  await step("ダークモードに切り替え、再読込後も維持される", async () => {
    await page.click("#theme-btn");  // 自動 → ライト
    await page.click("#theme-btn");  // ライト → ダーク
    await page.reload();
    await page.waitForSelector(".ai-col");
    assert((await page.getAttribute("html", "data-theme")) === "dark", "dark");
    await page.goto(BASE + "#/p/1/claims");
    await page.waitForSelector("#detail .stmt");
    await page.screenshot({ path: path.join(SHOTS, "06_claims_dark.png") });
    await page.click("#theme-btn");  // ダーク → 自動
  });

  await step("タブレット幅でもメニューを開閉して操作できる", async () => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto(BASE + "#/p/2/hypotheses");
    await page.waitForSelector(".hyp");
    assert(await page.isVisible(".nav-toggle"), "toggle visible");
    await page.click(".nav-toggle");
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, "07_tablet_nav.png") });
    await page.click("#main");  // メニュー外をタップすると閉じる
    await page.waitForTimeout(300);
    assert(!(await page.evaluate(() => document.body.classList.contains("nav-open"))), "nav closed");
    await page.screenshot({ path: path.join(SHOTS, "08_tablet_hypotheses.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await step("サーバー再起動後もデータと画面状態が復元される", async () => {
    await stopServer(server);
    server = await startServer();
    await page.goto(BASE);
    await page.waitForSelector("#home-list tbody tr");
    const text = await page.textContent("#home-list");
    assert(text.indexOf("E2E 検証テーマ") >= 0, "project kept");
    assert((await page.locator("#home-list tbody tr").count()) === 4, "count");
  });

  await step("設定画面でバックアップを作成できる", async () => {
    await page.goto(BASE + "#/settings");
    await page.waitForSelector("[data-action='backup']");
    const before = await page.locator("[data-action='restore-backup']").count();
    await page.click("[data-action='backup']");
    await page.waitForTimeout(600);
    assert((await page.locator("[data-action='restore-backup']").count()) === before + 1, "backup added");
    await page.screenshot({ path: path.join(SHOTS, "09_settings.png") });
  });

  await step("ブラウザのコンソールエラーがない", async () => {
    assert(consoleErrors.length === 0, consoleErrors.join("\n"));
  });

  await browser.close();
  await stopServer(server);
  fs.rmSync(DATA, { recursive: true, force: true });
  console.log("\nE2E: " + passed + " passed, " + failures.length + " failed");
  if (failures.length) { failures.forEach((f) => console.log(" - " + f)); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
