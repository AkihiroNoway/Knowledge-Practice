/*
 * 画面の結合テスト(Playwright)。
 * 実行: node tests/e2e/ui_e2e.js   (Python 3.10+ と Node.js、playwright パッケージが必要)
 * 一時 DB でサーバを起動し、主要操作を通しで確認する。スクリーンショットは tests/e2e/out/ に保存。
 */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
let chromium;
try { ({ chromium } = require("playwright")); } catch (e) {
  console.log("SKIP: playwright が見つかりません (npm i -D playwright で導入できます)"); process.exit(0);
}

const ROOT = path.resolve(__dirname, "..", "..");
const OUT = path.join(__dirname, "out");
const PORT = 8800 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}/`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ttm-e2e-"));
const DB = path.join(tmp, "ttm.sqlite3");
const PY = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? " - " + detail : ""}`);
}

function startServer() {
  const p = spawn(PY, ["run.py", "--db", DB, "--port", String(PORT), "--no-browser"], { cwd: ROOT });
  return new Promise((resolve, reject) => {
    let buf = "";
    p.stdout.on("data", (d) => { buf += d.toString(); if (buf.includes("URL:")) resolve(p); });
    p.stderr.on("data", (d) => { buf += d.toString(); });
    p.on("exit", (c) => reject(new Error("server exited " + c + "\n" + buf)));
    setTimeout(() => reject(new Error("server start timeout\n" + buf)), 15000);
  });
}
const stopServer = (p) => new Promise((r) => { p.removeAllListeners("exit"); p.on("exit", r); p.kill(); });

(async () => {
  let server = await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // 入力検証で意図的に発生させる 400 応答のログは除外する
  page.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) errors.push(m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(OUT, n + ".png") });
  try {
    await page.goto(BASE);
    await page.waitForSelector(".kpis");
    check("ダッシュボード表示", await page.isVisible("text=対応表のカバレッジ"));
    check("サンプル区分の表示", await page.isVisible("#sampleBadge"));
    await shot("01_dashboard");

    await page.fill("#actorInput", "E2E検証者");
    await page.press("#actorInput", "Tab");

    // キーボード: g i で項目管理へ
    await page.click("main h1");
    await page.keyboard.press("g"); await page.keyboard.press("i");
    await page.waitForSelector("#itemTable");
    check("キーボード g i で項目管理へ移動", page.url().endsWith("#/items"));
    await page.click("main h1");
    await page.keyboard.press("j"); await page.keyboard.press("j");
    check("j キーで行選択", (await page.$eval("#itemTable tbody tr.sel", (r) => r.dataset.index)) === "2");
    // 検索・並べ替え
    await page.fill("#itemSearch", "EVM");
    const n1 = await page.$$eval("#itemTable tbody tr[data-open]", (r) => r.length);
    check("検索で絞り込み", n1 > 0 && n1 < 10, `${n1}件`);
    await page.fill("#itemSearch", "");
    await page.click("th[data-sort=minutes]");
    await page.click("th[data-sort=minutes]");
    const firstMin = await page.$eval("#itemTable tbody tr td:nth-child(7)", (t) => t.textContent);
    check("時間の降順並べ替え", firstMin === "180", firstMin);

    // 新規作成
    await page.click("main h1");
    await page.keyboard.press("n");
    await page.waitForSelector("#f_type");
    await page.selectOption("#f_type", "OBJ");
    await page.fill("#f_title", "E2Eで追加した到達目標");
    await page.selectOption("#attr_level", "応用");
    await page.click("#itemForm [type=submit]");
    await page.waitForSelector("#pickList");
    const uid = await page.textContent(".drawer-head .mono");
    check("新規項目の登録とID採番", /PMO-OBJ-007/.test(uid), uid.trim());
    // 関連付け
    await page.selectOption("#pickType", "TR");
    await page.selectOption("#pickList", { index: 0 });
    await page.click("#pickAdd");
    await page.waitForSelector(".rel-row");
    check("関連の追加", (await page.$$(".rel-row")).length === 1);
    await shot("02_drawer_links");

    // 承認
    await page.click("[data-tab=basic]");
    await page.click("[data-approval=approve]");
    await page.click("#dlgOk");
    await page.waitForSelector(".approval-box .st-承認済");
    check("承認操作", true);
    // 承認済みの内容変更 → 再承認(下書き)
    await page.fill("#f_title", "E2Eで追加した到達目標(改訂)");
    await page.keyboard.press("Control+s");
    await page.waitForSelector(".approval-box .st-下書き");
    check("内容変更で再承認が必要になる(Ctrl+S保存)", true);
    await page.click("[data-tab=history]");
    await page.waitForSelector("details.hist");
    const histText = await page.textContent("#drawerBody");
    check("履歴に変更差分と利用者名", histText.includes("E2E検証者") && histText.includes("(改訂)"));
    await page.keyboard.press("Escape");
    check("Esc で詳細を閉じる", await page.isHidden("#drawer"));

    // 不正入力
    await page.click("main h1");
    await page.keyboard.press("n");
    await page.waitForSelector("#f_type");
    await page.selectOption("#f_type", "EX");
    await page.fill("#f_title", "時間が不正な演習");
    await page.fill("#f_minutes", "-5");
    await page.evaluate(() => { document.querySelector("#f_minutes").removeAttribute("min"); });
    await page.click("#itemForm [type=submit]");
    await page.waitForFunction(() => document.querySelector("#formErr")?.textContent.includes("0以上"));
    check("入力検証エラーの表示(時間に負数)", true);
    await page.keyboard.press("Escape");

    // 対応表
    await page.goto(BASE + "#/matrix/ex_ev");
    await page.waitForSelector("table.matrix");
    const empty = await page.$("td.cell:not(.direct):not(.indirect)");
    const r = await empty.getAttribute("data-r"), c = await empty.getAttribute("data-c");
    await empty.click();
    await page.waitForSelector(`td.cell.direct[data-r="${r}"][data-c="${c}"]`);
    check("対応表のセルクリックで直接関連を追加", true);
    await page.click(`td.cell.direct[data-r="${r}"][data-c="${c}"]`);
    await page.click("#dlgOk");
    await page.waitForSelector(`td.cell[data-r="${r}"][data-c="${c}"]:not(.direct)`);
    check("対応表のセルクリックで関連を解除(確認あり)", true);
    await page.goto(BASE + "#/matrix/req_mat");
    await page.waitForSelector("table.matrix");
    await shot("03_matrix");

    // 検出結果・影響分析・承認
    await page.goto(BASE + "#/issues");
    await page.waitForSelector("h2:has-text('演習時間と研修時間の不整合')");
    check("検出結果に時間不整合", await page.isVisible("text=一致しません"));
    await shot("04_issues");
    await page.goto(BASE + "#/impact");
    await page.waitForSelector("text=分析結果");
    check("変更影響分析の表示", await page.isVisible("text=再承認が必要な承認済み項目"));
    await shot("05_impact");
    await page.goto(BASE + "#/approval");
    await page.waitForSelector("text=未承認事項");
    await shot("06_approval");

    // ベースライン
    await page.goto(BASE + "#/history");
    await page.waitForSelector("#blName");
    await page.fill("#blName", "E2E基準版");
    await page.click("#blCreate");
    await page.waitForSelector("[data-bldiff]");
    await page.click("[data-bldiff]");
    await page.waitForSelector("text=差分はありません。");
    check("ベースライン作成と比較", true);
    await shot("07_history");

    // Excel 出力
    await page.goto(BASE + "#/data");
    await page.waitForSelector("#xlsxBtn");
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#xlsxBtn")]);
    const fname = dl.suggestedFilename();
    const fpath = path.join(tmp, fname);
    await dl.saveAs(fpath);
    const head = fs.readFileSync(fpath).subarray(0, 2).toString();
    check("Excel ダウンロード", fname.endsWith(".xlsx") && head === "PK", fname);
    await shot("08_data");

    // 再起動後の状態復元
    await stopServer(server);
    server = await startServer();
    await page.goto(BASE + "#/items");
    await page.waitForSelector("#itemTable");
    await page.fill("#itemSearch", "E2Eで追加");
    const after = await page.$$eval("#itemTable tbody tr[data-open]", (rows) => rows.map((x) => x.textContent));
    check("サーバ再起動後もデータを保持", after.length === 1 && after[0].includes("(改訂)"));
    check("再起動後も選択プロジェクトを復元", (await page.$eval("#projectSelect", (s) => s.selectedOptions[0].textContent)).startsWith("PMO"));

    // ダークモード・タブレット
    await page.evaluate(() => localStorage.setItem("ttm.theme", "dark"));
    await page.goto(BASE + "#/dashboard");
    await page.reload();
    await page.waitForSelector(".kpis");
    check("ダークモード", (await page.getAttribute("html", "data-theme")) === "dark");
    await shot("09_dark");
    await page.evaluate(() => localStorage.setItem("ttm.theme", "light"));
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(BASE + "#/items");
    await page.reload();
    await page.waitForSelector("#itemTable");
    await page.click("#itemTable tbody tr[data-open]");
    await page.waitForSelector(".drawer-head");
    await shot("10_tablet");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("タブレット幅で横はみ出しなし", !overflow);

    check("コンソールエラーなし", errors.length === 0, errors.join(" | "));
  } catch (e) {
    check("E2E 実行", false, e.stack || String(e));
    await shot("zz_error").catch(() => {});
  } finally {
    await browser.close();
    await stopServer(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(results, null, 1));
  process.exit(failed ? 1 : 0);
})();
