// 画面の結合テスト(Playwright)。前提: サーバーを --with-samples で起動済み。
// 実行: node tests/e2e/ui_smoke.mjs http://localhost:8765 ./screenshots
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const base = process.argv[2] || "http://localhost:8765";
const outDir = process.argv[3] || "screenshots";
const fs = require("fs");
fs.mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, cond, detail = "") => { results.push({ name, ok: !!cond, detail }); console.log(`${cond ? "OK " : "NG "} ${name} ${detail}`); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto(base);
await page.waitForSelector("#pkg-list li[data-id]");
check("一覧にサンプルが表示される", (await page.locator("#pkg-list li[data-id]").count()) >= 5);
check("サンプル表示がある", (await page.locator("#pkg-list .label-sample").count()) >= 5);

// 検索・絞り込み
await page.fill("#search", "検査デモ");
await page.waitForTimeout(400);
check("検索で絞り込める", (await page.locator("#pkg-list li[data-id]").count()) === 1);
await page.fill("#search", "");
await page.selectOption("#f-kind", "agent");
await page.waitForTimeout(300);
check("種別で絞り込める", (await page.locator("#pkg-list li[data-id]").count()) === 1);
await page.selectOption("#f-kind", "");
await page.waitForTimeout(300);

// パッケージ選択→ファイル
await page.locator("#pkg-list li", { hasText: "研修演習の作成" }).click();
await page.waitForSelector("#tree li[data-path]");
check("ファイルツリー表示", (await page.locator("#tree li[data-path]").count()) === 4);
check("SKILL.md が開かれる", (await page.inputValue("#editor")).includes("name: writing-training-exercises"));
await page.screenshot({ path: `${outDir}/01_files_pc.png` });

// 編集→下書き保存→確定
await page.click("#editor");
await page.keyboard.press("Control+End");
await page.keyboard.type("\n## 追記\n\nE2Eテストで追記した行。\n");
await page.keyboard.press("Control+s");
await page.waitForSelector("#draft-bar:not([hidden])");
check("Ctrl+Sで下書き保存し下書きバー表示", await page.isVisible("#draft-bar"));
await page.click("#draft-commit");
await page.fill("#r-text", "E2Eテストによる追記");
await page.keyboard.press("Control+Enter");
await page.waitForSelector("#draft-bar[hidden]", { state: "attached" });
await page.waitForTimeout(300);
check("確定後に下書きバーが非表示", !(await page.isVisible("#draft-bar")));
check("アーカイブ表示は非アーカイブ時に非表示", !(await page.isVisible("#d-archived")));
check("版として確定(版3)", (await page.textContent("#d-sub")).includes("最新 版3"));

// 検査タブ
await page.keyboard.press("2");
await page.waitForSelector("#check-table tbody tr");
check("検査結果の表示", (await page.textContent("#check-summary")).includes("共通検査"));
await page.screenshot({ path: `${outDir}/02_check_pc.png` });

// 版・差分
await page.keyboard.press("3");
await page.waitForSelector("#ver-table tbody tr");
check("版一覧に原本表示", (await page.textContent("#ver-table")).includes("原本"));
await page.click("#diff-run");
await page.waitForSelector("#diff-view .diff");
check("差分表示に追記行", (await page.textContent("#diff-view")).includes("E2Eテストで追記した行"));
await page.screenshot({ path: `${outDir}/03_versions_pc.png`, fullPage: true });

// テスト
await page.keyboard.press("4");
await page.waitForSelector("#sc-table tbody tr");
check("6分類が充足", (await page.textContent("#coverage")).includes("充足"));
await page.click("#reg-run");
await page.waitForSelector("#reg-view table");
check("回帰検査の表示", (await page.textContent("#reg-view")).includes("判定"));
await page.screenshot({ path: `${outDir}/04_tests_pc.png`, fullPage: true });
await page.click("#run-new");
await page.waitForSelector(".run-item");
const first = page.locator(".run-item").first();
await first.locator(".r-resp").fill("到達目標ごとに作成。模範解答と解説、誤答の分析、想定時間10分。");
await first.locator(".r-auto").click();
await page.waitForTimeout(400);
check("判定案の表示", (await first.locator(".r-auto-out").textContent()).includes("判定案"));
await page.screenshot({ path: `${outDir}/05_run_dialog.png` });
await page.click("#r-ok");
await page.waitForTimeout(500);
check("結果の記録", (await page.locator("#run-table tbody tr").count()) === 3);

// 出力
await page.keyboard.press("5");
await page.waitForSelector("#exp-table tbody tr button");
check("出力先の一覧", (await page.locator("#exp-table tbody tr").count()) >= 4);
const [dl] = await Promise.all([page.waitForEvent("download"), page.locator('#exp-table button[data-act="zip"]').first().click()]);
check("ZIP出力のダウンロード", (await dl.suggestedFilename()).endsWith(".zip"), await dl.suggestedFilename());
await page.locator('#exp-table button[data-act="report"]').first().click();
await page.waitForSelector("#exp-report:not([hidden])");
check("出力レポートに保証しない旨", (await page.textContent("#exp-report")).includes("互換性を保証しません"));
await page.screenshot({ path: `${outDir}/06_export_pc.png`, fullPage: true });

// 不備ありサンプル
await page.locator("#pkg-list li", { hasText: "検査デモ" }).click();
await page.keyboard.press("2");
await page.waitForFunction(() => document.querySelector("#check-table").textContent.includes("リンク切れ"), null, { timeout: 5000 }).catch(() => {});
const ct = await page.textContent("#check-table");
check("リンク切れ検出", ct.includes("リンク切れ"));
check("冗長検出", ct.includes("重複"));
check("名前規則違反検出", ct.includes("小文字英数字"));
await page.locator("#check-table tr", { hasText: "リンク切れ" }).first().click();
await page.waitForTimeout(500);
check("検査結果から該当ファイルへ移動", (await page.textContent("#ed-path")) === "SKILL.md" && (await page.evaluate(() => document.activeElement.id)) === "editor");
check("移動後にファイルタブ", (await page.getAttribute('.tabs button[data-tab="files"]', "aria-selected")) === "true");

// 再読み込み後の状態復元
await page.reload();
await page.waitForSelector("#detail:not([hidden])");
check("再読み込み後に選択中パッケージを復元", (await page.textContent("#d-title")).includes("検査デモ"));

// ダイアログ類
await page.click("#btn-platforms");
await page.waitForSelector("#dlg[open]");
check("仕様設定に確認日表示", (await page.textContent("#dlg")).includes("仕様確認日"));
await page.screenshot({ path: `${outDir}/07_platforms.png` });
await page.keyboard.press("Escape");
await page.click("#btn-backup");
await page.waitForSelector("#b-create");
await page.click("#b-create");
await page.waitForTimeout(500);
check("バックアップ作成", (await page.locator("#dlg [data-rs]").count()) >= 1);
await page.keyboard.press("Escape");
await page.click("#btn-import");
await page.setInputFiles("#i-file", { name: "evil.zip", mimeType: "application/zip", buffer: Buffer.from(fs.readFileSync(process.argv[4] || "/tmp/evil.zip")) });
await page.waitForSelector("#i-result h3");
check("危険なZIPを拒否", (await page.textContent("#i-result")).includes("拒否"));
await page.screenshot({ path: `${outDir}/08_import_reject.png` });
await page.keyboard.press("Escape");

// ダークモード
await page.click("#btn-theme"); await page.click("#btn-theme");
check("ダークモード切替", (await page.getAttribute("html", "data-theme")) === "dark");
await page.keyboard.press("1");
await page.waitForTimeout(300);
await page.screenshot({ path: `${outDir}/09_dark_pc.png` });
await page.click("#btn-theme");

// タブレット
const tab = await ctx.newPage();
await tab.setViewportSize({ width: 1024, height: 768 });
await tab.goto(base); await tab.waitForSelector("#detail:not([hidden])");
await tab.screenshot({ path: `${outDir}/10_tablet_landscape.png` });
await tab.setViewportSize({ width: 768, height: 1024 });
await tab.waitForTimeout(300);
await tab.screenshot({ path: `${outDir}/11_tablet_portrait.png` });
const overflow = await tab.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
check("タブレット縦で横はみ出しなし", !overflow);

check("コンソールエラーなし", errors.length === 0, errors.join(" | "));
await browser.close();
fs.writeFileSync(`${outDir}/e2e_results.json`, JSON.stringify(results, null, 2));
const ng = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - ng}/${results.length} OK`);
process.exit(ng ? 1 : 0);
