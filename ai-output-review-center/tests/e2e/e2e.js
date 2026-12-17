// 画面操作のE2Eテスト(任意)。Playwright が必要: npm i -D playwright もしくは導入済み環境で実行。
//   node tests/e2e/e2e.js [--shots]
// 一時データディレクトリでサーバーを起動し、8工程のワークフローを画面から一通り操作する。
"use strict";
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..", "..");
const PORT = 8790 + Math.floor(Math.random() * 100);
const URL = `http://127.0.0.1:${PORT}/`;
const SHOTS = process.argv.includes("--shots");
const SHOT_DIR = path.join(__dirname, "screenshots");
let passed = 0;
const failures = [];

let currentPage = null;
async function step(name, fn) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) {
    failures.push(name);
    console.log("  NG  " + name + "\n      " + (e.message || e).split("\n")[0]);
    if (currentPage) {
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      await currentPage.screenshot({ path: path.join(SHOT_DIR, `fail-${failures.length}.png`) }).catch(() => {});
    }
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || "assertion failed"); }
async function waitServer() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(URL + "api/meta"); if (r.ok) return; } catch (e) { /* 起動待ち */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server did not start");
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "aorc-e2e-"));
  const py = process.platform === "win32" ? "python" : "python3";
  const srv = spawn(py, ["-m", "aorc", "--data-dir", dataDir, "serve", "--port", String(PORT), "--quiet"], { cwd: ROOT, stdio: "ignore" });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  currentPage = page;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // 入力検証エラー(400/409)はブラウザが自動でコンソールに記録するため、意図した応答として除外する
  page.on("console", (m) => { if (m.type() === "error" && !/status of (400|409)/.test(m.text())) errors.push(m.text()); });
  const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(SHOT_DIR, name + ".png"), fullPage: false }); } };
  const modal = () => page.locator(".modal").last();
  try {
    await waitServer();
    console.log("E2E: " + URL);
    await step("ダッシュボード表示(初回は空の案内)", async () => {
      await page.goto(URL);
      await page.getByRole("heading", { name: "ダッシュボード" }).waitFor();
      assert(await page.getByText("まだ成果物が登録されていません").isVisible());
      await page.evaluate(() => localStorage.setItem("aorc.theme", "light"));
      await shot("01-dashboard-empty");
    });
    await step("設定: レビュアー名の保存", async () => {
      await page.goto(URL + "#/settings");
      await page.locator("input[name=reviewer_name]").fill("E2E 査読者");
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByText("設定を保存しました").waitFor();
    });
    await step("1-3. 成果物登録(初版・要求・評価基準)と入力検証", async () => {
      await page.keyboard.press("n");
      await page.getByRole("heading", { name: "成果物の登録" }).waitFor();
      await page.getByRole("button", { name: /登録する/ }).click();
      await page.locator(".field-error").filter({ hasText: "タイトルは必須です" }).waitFor();
      await page.locator("input[name=title]").fill("E2E 研修テキスト");
      await page.locator("select[name=artifact_type]").selectOption("material");
      await page.locator("input[name=author]").fill("作成 太郎");
      await page.locator("input[name=ai_model]").fill("claude-opus-5-5");
      await page.locator("textarea[name=content]").fill("# 第1章\nGitは必ず最新版を使う。\nTODO: 演習を追加\n");
      await page.locator("textarea[name=prompt]").fill("研修テキストを書いて");
      await page.locator("textarea[name=requirements_text]").fill("受講者が手順を再現できる\n完成条件: 演習と解答がある");
      await shot("02-new-artifact");
      await page.keyboard.press("Control+Enter");
      await page.getByRole("heading", { name: "E2E 研修テキスト" }).waitFor();
      assert((await page.locator(".workflow .step.done").count()) === 3, "工程1-3が完了になる");
    });
    await step("自動ルールチェック(候補の生成と採用)", async () => {
      await page.getByRole("tab", { name: /レビュー/ }).click();
      await page.getByRole("button", { name: "自動ルールチェック" }).click();
      await page.getByRole("heading", { name: /自動ルールチェック.* 第1回/ }).waitFor();
      assert(await page.getByText("参考情報です").isVisible());
      const cands = await page.locator("article.finding").count();
      assert(cands >= 2, "候補が2件以上(TODO・断定表現)");
      await page.locator("article.finding").first().getByRole("button", { name: "採用", exact: true }).click();
      await page.locator("article.finding .st-open").first().waitFor();
      await shot("03-rule-check");
    });
    await step("4-5. 独立レビュー: 行クリックで指摘登録、重大度・優先順位", async () => {
      await page.goto(URL + "#/artifacts/1?tab=reviews");
      await page.getByRole("button", { name: "独立レビューを開始" }).click();
      assert((await modal().locator("input[name=reviewer]").inputValue()) === "E2E 査読者", "既定レビュアー名");
      await modal().getByRole("button", { name: "開始" }).click();
      await page.getByRole("heading", { name: /独立レビュー 第1回/ }).waitFor();
      await page.locator(".code-view tr[data-line='2'] td.ln").click();
      assert((await modal().locator("input[name=location]").inputValue()) === "行2");
      await modal().locator("select[name=severity]").selectOption("critical");
      await modal().locator("textarea[name=problem]").fill("「必ず最新版」は誤解を招く");
      await modal().locator("textarea[name=evidence]").fill("バージョン差で挙動が変わる");
      await modal().locator("textarea[name=impact]").fill("受講者が混乱する");
      await modal().locator("textarea[name=suggestion]").fill("前提バージョンを明記する");
      await modal().locator("input[name=defect_type]").fill("過度な一般化");
      await modal().getByRole("button", { name: "登録" }).click();
      await page.locator("article.finding .f-no", { hasText: /F-00\d/ }).last().waitFor();
      const txt = await page.locator("article.finding").last().innerText();
      assert(txt.includes("致命") && txt.includes("P1"), "致命→P1 が自動設定");
      await page.locator("select[name=verdict]").selectOption("fail");
      await page.keyboard.press("Control+s");
      await page.getByText("評価を保存しました").waitFor();
      await shot("04-review");
      await page.getByRole("button", { name: "レビューを完了" }).click();
      await page.getByRole("button", { name: "再開" }).waitFor();
    });
    await step("指摘一覧: 検索・絞り込み・並べ替え", async () => {
      await page.keyboard.press("g"); await page.keyboard.press("f");
      await page.getByRole("heading", { name: "指摘一覧" }).waitFor();
      await page.keyboard.press("/");
      await page.keyboard.type("最新版");
      await page.waitForTimeout(500);
      assert((await page.locator("table.data tbody tr").count()) === 1, "検索で1件");
      await page.locator("table.data th", { hasText: "重大度" }).click();
      await page.locator("table.data tbody tr").first().press("Enter");
      await modal().getByRole("heading", { name: /F-00/ }).waitFor();
      await page.keyboard.press("Escape");
      await shot("05-findings");
    });
    await step("6. 修正版の登録と差分確認", async () => {
      await page.goto(URL + "#/artifacts/1?tab=versions");
      await page.getByRole("button", { name: "修正版を登録" }).click();
      await modal().locator("textarea[name=content]").fill("# 第1章\n本章の前提: Git 2.40 以降。\n## 演習\n1. コミットする\n解答: git commit\n");
      await modal().locator("textarea[name=change_note]").fill("指摘を反映");
      const boxes = modal().locator("input[name=fixed_finding_ids]");
      for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
      await modal().getByRole("button", { name: "登録" }).click();
      await page.getByText("v2 を登録しました").waitFor();
      await page.getByRole("tab", { name: /差分/ }).click();
      await page.locator(".diff-stats").waitFor();
      assert(await page.locator(".diff .seg-insert, .diff tr.insert").count() > 0, "追加行が表示");
      assert(await page.getByText("関連する指摘(修正確認用)").isVisible());
      await shot("06-diff");
    });
    await step("7. 再レビュー: 前回指摘の検証", async () => {
      await page.getByRole("tab", { name: /レビュー/ }).click();
      await page.getByRole("button", { name: "再レビューを開始" }).click();
      await modal().getByRole("button", { name: "開始" }).click();
      await page.getByRole("heading", { name: /独立レビュー 第2回 — v2/ }).waitFor();
      const verifyBtns = page.getByRole("button", { name: "検証済にする" });
      const n = await verifyBtns.count();
      assert(n >= 1, "検証対象がある");
      for (let i = 0; i < n; i++) {
        await page.getByRole("button", { name: "検証済にする" }).first().click();
        await modal().getByRole("button", { name: "記録" }).click();
        await page.getByText("検証結果を記録しました").last().waitFor();
        await page.waitForFunction((left) => document.querySelectorAll(".finding .btn-primary").length <= left, n - i - 1);
      }
      const selects = page.locator(".score-grid select");
      for (let i = 0; i < await selects.count(); i++) await selects.nth(i).selectOption("4");
      const reqs = page.locator(".req-grid select");
      for (let i = 0; i < await reqs.count(); i++) await reqs.nth(i).selectOption("met");
      await page.locator("select[name=verdict]").selectOption("pass");
      await shot("07-rereview");
      await page.getByRole("button", { name: "レビューを完了" }).click();
      await page.getByRole("button", { name: "再開" }).waitFor();
    });
    await step("8. 完成判定", async () => {
      await page.goto(URL + "#/artifacts/1?tab=decision");
      await page.getByText("必須条件をすべて満たしています").waitFor();
      await page.getByRole("button", { name: "判定を記録" }).click();
      await page.getByText("完成判定を記録しました").waitFor();
      assert((await page.locator(".workflow .step.done, .workflow .step.skipped").count()) === 8, "8工程完了");
      await shot("08-decision");
    });
    await step("再読み込み後の状態復元", async () => {
      await page.reload();
      await page.getByText("状態: 完成").waitFor();
      assert((await page.locator("#sample-mode").inputValue()) === "all");
    });
    await step("サンプル読込・分析画面・実データ/サンプル切替", async () => {
      await page.goto(URL + "#/data");
      await page.getByRole("button", { name: "サンプルを読み込む" }).click();
      await page.getByText(/サンプルデータを読み込みました/).waitFor();
      await page.goto(URL + "#/analytics");
      await page.getByText("AI自己評価と独立レビューの差").waitFor();
      await shot("09-analytics");
      await page.locator("#sample-mode").selectOption("real");
      await page.goto(URL + "#/artifacts");
      await page.waitForTimeout(300);
      assert((await page.locator("table.data tbody tr").count()) === 1, "実データのみ1件");
      await page.locator("#sample-mode").selectOption("all");
    });
    await step("バックアップ作成と復元(確認入力が必要)", async () => {
      await page.goto(URL + "#/data");
      await page.getByRole("button", { name: "今すぐバックアップ" }).click();
      await page.getByText(/作成しました: aorc-/).waitFor();
      await page.getByRole("button", { name: "復元" }).first().click();
      const ok = modal().getByRole("button", { name: "復元する" });
      assert(await ok.isDisabled(), "確認入力前は押せない");
      await modal().locator("input").fill("復元");
      await ok.click();
      await page.getByText(/復元しました/).waitFor();
    });
    await step("ダークモード・タブレット幅で表示崩れがない", async () => {
      await page.evaluate(() => localStorage.setItem("aorc.theme", "dark"));
      await page.setViewportSize({ width: 820, height: 1180 });
      await page.goto(URL + "#/artifacts/1?tab=diff");
      await page.reload();
      await page.locator(".diff-stats").waitFor();
      assert((await page.evaluate(() => document.documentElement.dataset.theme)) === "dark", "ダークテーマ適用");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(overflow <= 1, "横スクロールが発生しない: " + overflow);
      await shot("10-tablet-dark");
    });
    await step("ブラウザのJSエラーがない", async () => { assert(errors.length === 0, errors.join(" | ")); });
  } finally {
    await browser.close();
    srv.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\nE2E: ${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
})();
