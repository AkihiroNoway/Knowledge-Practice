// ブラウザE2Eテスト(任意): Node.js と Playwright が必要です。
// 実行: node tests/e2e/e2e.mjs   (アプリを一時データディレクトリで自動起動します)
// 環境変数 SCREENSHOTS=1 で tests/e2e/screenshots/ に画面を保存します。
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const port = 8790 + Math.floor(Math.random() * 100);
const dataDir = mkdtempSync(join(tmpdir(), "ars-e2e-"));
const base = `http://127.0.0.1:${port}`;
const shotDir = join(root, "tests", "e2e", "screenshots");
const shots = process.env.SCREENSHOTS === "1";
if (shots) mkdirSync(shotDir, { recursive: true });

let passed = 0, failed = 0;
const results = [];
async function step(name, fn) {
  try { await fn(); passed++; results.push(`PASS ${name}`); }
  catch (e) { failed++; if (globalThis.__page) console.log("  [debug] " + await globalThis.__page.evaluate(() => location.hash + " / " + (document.querySelector("h1")?.textContent) + " / dialog=" + !!document.querySelector("dialog[open]")).catch(() => "")); if (shots && globalThis.__page) await globalThis.__page.screenshot({ path: join(shotDir, "FAIL_" + passed + failed + ".png") }).catch(() => {}); results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 3).join(" ").slice(0, 400)}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const server = spawn(process.env.PYTHON || "python3", ["run.py", "--port", String(port), "--data-dir", dataDir, "--no-browser"], { cwd: root, stdio: "ignore" });
async function waitServer() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(base + "/api/meta"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not start");
}

const browser = await chromium.launch();
try {
  await waitServer();
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  globalThis.__page = page;
  const consoleErrors = [];
  // 入力検証テストで意図的に発生させる 4xx 応答のログは除外する
  page.on("console", (m) => { if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push(String(e)));
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shotDir, name + ".png"), fullPage: true }); };

  await step("ホーム: 初回案内とサンプル読込", async () => {
    await page.goto(base + "/");
    await page.getByText("はじめに").waitFor();
    await shot("01_home_empty");
    await page.getByRole("button", { name: "サンプル問題を読み込む" }).click();
    await page.getByText("おすすめの問題").waitFor();
    await page.getByText("問題数 32(実データ 0 / サンプル 32)").waitFor();
    await shot("02_home");
  });

  await step("学習: 解答→答え合わせ→自己評価→推薦", async () => {
    await page.keyboard.press("g"); await page.keyboard.press("s");
    await page.waitForURL(/#\/study$/);
    await page.locator("select[name=type]").selectOption("calculation");
    await page.locator("input[name=limit]").fill("2");
    await page.getByRole("button", { name: "開始" }).click();
    await page.locator("#answer").waitFor();
    await shot("03_study_question");
    await page.locator("#answer").fill("途中計算をして 答え: 62");
    await page.locator("#explanation").fill("ホスト部のビット数から求めた");
    await page.locator("#answer").press("Control+Enter");
    await page.getByText("模範解答", { exact: true }).waitFor();
    assert(await page.getByText("重要な要素(想起できたものにチェック)").isVisible(), "重要な要素が表示されない");
    assert(await page.getByText("誤解しやすい点").isVisible(), "誤解しやすい点が表示されない");
    assert(await page.getByText("関連知識").isVisible(), "関連知識が表示されない");
    // 保存前に自己評価未選択はエラー
    await page.getByRole("button", { name: "自己評価を保存" }).click();
    await page.getByText("自己評価(0から3)を選んでください。").waitFor();
    await page.locator("input[name=kp]").first().check();
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("1");
    assert(await page.locator(".score-buttons button[data-score='1']").getAttribute("aria-pressed") === "true", "キー1で選択されない");
    await page.getByRole("button", { name: "自己評価を保存" }).click();
    await page.getByText(/次回の復習:/).waitFor();
    await page.getByRole("heading", { name: "前提知識の問題" }).first().waitFor();
    assert(await page.getByText("AI評価は無効です").isVisible(), "AI評価の任意表示がない");
    await shot("04_study_review");
    await page.getByRole("button", { name: /次の問題へ/ }).first().click();
    await page.locator("#answer").waitFor();
  });

  await step("問題一覧: 検索・フィルタ・キーボード", async () => {
    await page.goto(base + "/#/questions");
    await page.locator("#q-table").waitFor();
    await page.keyboard.press("/");
    await page.keyboard.type("3ウェイ");
    await page.waitForFunction(() => document.querySelectorAll("#q-table tbody tr").length === 1, null, { timeout: 5000 })
      .catch(async () => { throw new Error("検索結果: " + await page.evaluate(() => document.querySelector("#q-search").value + " / " + document.querySelectorAll("#q-table tbody tr").length)); });
    await page.locator("#main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("j");
    await page.keyboard.press("e");
    await page.waitForURL(/\/edit$/);
    await page.locator("#f-title").waitFor();
    await page.locator("#main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("g"); await page.keyboard.press("q");
    await page.waitForURL(/#\/questions$/);
    await page.getByRole("button", { name: "条件をクリア" }).click();
    await page.locator("select[name=type]").selectOption("diagram");
    await page.waitForFunction(() => document.querySelectorAll("#q-table tbody tr").length === 2, null, { timeout: 5000 })
      .catch(async () => { throw new Error("図の説明: " + await page.evaluate(() => [...document.querySelectorAll("#main select")].map((x) => x.name + "=" + x.value).join(",") + " / " + document.querySelectorAll("#q-table tbody tr").length + " / " + document.querySelector("#q-search").value)); });
    await shot("05_questions");
  });

  await step("問題作成: 入力検証と保存", async () => {
    await page.goto(base + "/#/questions/new");
    await page.locator("#f-title").fill("E2E問題");
    await page.getByRole("button", { name: /保存/ }).click();
    await page.getByText("問題文は必須です。").waitFor();
    await page.locator("#f-domain_id").selectOption("__new");
    await page.locator("input[name=new_domain]").fill("E2E分野");
    await page.locator("#f-prompt").fill("問題文");
    await page.locator("#f-model_answer").fill("模範解答");
    await page.locator("#f-key_points").fill("要素1\n要素2");
    await page.keyboard.press("Control+s");
    await page.waitForURL(/questions\/\d+\/edit$/);
    await shot("06_edit");
  });

  await step("一括登録: プレビューと登録", async () => {
    await page.goto(base + "/#/import");
    await page.locator("select[name=format]").selectOption("csv");
    await page.locator("textarea").fill("分野,形式,タイトル,問題,模範解答\nビジネススキル,用語の定義,E2E取込,p,a\nビジネススキル,謎,エラー行,p,a\n");
    await page.getByRole("button", { name: "内容を確認する" }).click();
    await page.getByText("全2件  登録可能 1件  エラー 1件  重複 0件").waitFor();
    await shot("07_import_preview");
    await page.getByText("エラーのある行を除外して登録する").click();
    await page.getByRole("button", { name: /登録する/ }).click();
    await page.getByText(/1件を登録しました。/).first().waitFor();
  });

  await step("履歴: 自己評価とAI評価の区別", async () => {
    await page.goto(base + "/#/history");
    await page.locator("table").waitFor();
    assert(await page.getByRole("columnheader", { name: "自己評価" }).isVisible(), "自己評価列がない");
    assert(await page.getByRole("columnheader", { name: "AI評価" }).isVisible(), "AI評価列がない");
    await shot("08_history");
  });

  await step("設定: ダークモードが再読込後も保持される", async () => {
    await page.goto(base + "/#/settings");
    await page.locator("select[name=theme]").selectOption("dark");
    await page.getByRole("button", { name: "表示設定を保存" }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await page.reload();
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await shot("09_settings_dark");
    await page.goto(base + "/#/study");
    await page.goto(base + "/#/");
    await page.getByText("おすすめの問題").waitFor();
    await shot("10_home_dark");
  });

  await step("サンプル削除: 確認入力が必要で、実データは残る", async () => {
    await page.goto(base + "/#/settings");
    await page.getByRole("button", { name: "サンプルデータを削除" }).click();
    await page.locator("dialog[open]").waitFor();
    await page.locator("dialog").getByRole("button", { name: "削除する" }).click();
    assert(await page.locator("dialog[open]").isVisible(), "確認入力なしで閉じた");
    await page.locator("dialog input").fill("サンプル削除");
    await page.locator("dialog").getByRole("button", { name: "削除する" }).click();
    await page.getByText(/サンプル問題 32件を削除しました/).waitFor();
    const r = await (await fetch(base + "/api/stats")).json();
    assert(r.sample_questions === 0 && r.real_questions === 2, `削除後の件数が不正: ${JSON.stringify([r.sample_questions, r.real_questions])}`);
  });

  await step("タブレット幅で表示が崩れない", async () => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.evaluate(() => sessionStorage.clear());
    await page.goto(base + "/#/questions");
    await page.locator("#q-table").waitFor();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 0, `横方向にはみ出し ${overflow}px`);
    await shot("11_tablet");
  });

  await step("コンソールエラーなし", async () => {
    assert(consoleErrors.length === 0, `${consoleErrors.length}件: ` + [...new Set(consoleErrors)].slice(0, 3).join(" | ").slice(0, 600));
  });
} finally {
  await browser.close();
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(results.join("\n"));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
