// 画面のスモークテスト (任意。Node.js と Playwright が必要)
//
//   1. 新しいデータフォルダでサンプルを読み込んで起動する
//        python -m pdrl --data-dir /tmp/pdrl-e2e load-samples
//        python -m pdrl --data-dir /tmp/pdrl-e2e serve --port 8766 --no-browser
//   2. 別の端末で実行する
//        node tests/e2e/ui_smoke.js            (PDRL_URL で接続先を変更可)
//
// 各操作の画面を tests/e2e/shots/ に保存し、確認項目の合否を表示する。
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const U = process.env.PDRL_URL || "http://127.0.0.1:8766/";
const SHOTS = path.join(__dirname, "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); };

(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1400, height: 900 } });
  const errs = [];
  page.on("pageerror", (e) => errs.push("PAGEERR " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/status of 400/.test(m.text())) errs.push(m.text()); });
  const shot = (n) => page.screenshot({ path: path.join(SHOTS, n) });
  try {
    await page.goto(U); await page.waitForTimeout(800); await shot("01-home.png");
    check("ホーム表示: 統計カード", await page.locator(".stat").count() >= 4);

    // キーボードで検索 → j で選択 → Enter で本文
    await page.keyboard.press("/"); await page.keyboard.type("保存則 エネルギー"); await page.keyboard.press("Enter");
    await page.waitForSelector(".result-group"); await shot("02-search.png");
    check("全文検索: 結果がハイライト付きで表示", await page.locator(".hit-row mark").count() > 0);
    await page.keyboard.press("j"); await page.keyboard.press("Enter");
    await page.waitForSelector(".reader-text mark"); await shot("03-doc.png");
    check("検索結果から該当ページの本文を表示", /#\/doc\/\d+\?page=\d+/.test(page.url()));
    await page.keyboard.press("]"); await page.waitForTimeout(400);
    check("キーボードでページ送り", /page=2/.test(page.url()));
    await page.keyboard.press("["); await page.waitForTimeout(400);

    // 選択範囲を引用に追加
    await page.evaluate(() => {
      const el = document.querySelector(".reader-text"); const t = el.firstChild;
      const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, Math.min(12, t.length));
      getSelection().removeAllRanges(); getSelection().addRange(r);
    });
    await page.click("text=選択範囲を引用"); await page.waitForSelector("dialog[open]");
    await page.fill("#f-topic", "保存則の意義"); await shot("04-quote-dialog.png");
    await page.click("dialog button.primary"); await page.waitForTimeout(800); await shot("05-doc-quotes.png");
    check("引用の登録 (出典・ページ付き)", (await page.locator(".citation").first().textContent()).includes("p.1"));

    // 書誌編集: 不正ISBN → エラー表示、正しい値 → 保存
    await page.click("button[data-tab=meta]");
    await page.fill("#m-isbn", "978-4-00-000000-1"); await page.click("form.form-grid button[type=submit]"); await page.waitForTimeout(400);
    check("入力検証: 不正ISBNのエラー表示", (await page.textContent(".error-text")).includes("ISBN"));
    await page.fill("#m-isbn", "9784999000012"); await page.fill("#m-tags", "物理, 教材候補"); await page.fill("#m-classification", "NDC 420");
    await page.click("form.form-grid button[type=submit]"); await page.waitForTimeout(800);

    await page.goto(U + "#/library"); await page.waitForSelector("table.data"); await shot("06-library.png");
    check("蔵書一覧にタグ表示", (await page.locator(".tag").count()) >= 2);
    await page.click("th.sortable:has-text('頁')"); await page.waitForTimeout(500);
    check("並べ替え (列見出しクリック)", /sort=page_count/.test(page.url()));

    // OCR要検討 → OCR実行
    await page.goto(U + "#/library?ocr=need"); await page.waitForTimeout(500);
    await page.click("table.data tbody a"); await page.waitForSelector(".notice.warn"); await shot("07-noocr.png");
    check("OCR未実施資料の識別表示", (await page.textContent(".notice.warn")).includes("OCR"));
    const st = await (await page.request.get(U + "api/status")).json();
    if (st.ocr.available) {
      await page.click(".notice.warn button"); await page.waitForSelector("dialog[open]"); await page.click("dialog button.primary");
      await page.waitForFunction(() => !document.querySelector(".notice.warn"), null, { timeout: 120000 });
      await shot("08-after-ocr.png");
      await page.goto(U + "#/search?q=気温"); await page.waitForSelector(".result-group"); await shot("09-search-ocr.png");
      check("OCR後に本文検索が可能", (await page.locator(".hit-row").count()) === 1);
    } else check("OCR (未導入のため省略)", true, "skipped");

    await page.goto(U + "#/duplicates"); await page.waitForTimeout(800); await shot("10-dups.png");
    check("重複検出 (完全一致)", (await page.textContent("main")).includes("完全一致 (1 グループ)"));

    await page.goto(U + "#/export?q=保存則"); await page.waitForTimeout(800);
    await page.click("text=Markdownを生成"); await page.waitForTimeout(800); await shot("11-export.png");
    const md = await page.inputValue("textarea.preview");
    check("AI用Markdown出力 (参照キー・注意書き)", md.includes("[D") && md.includes("著作権"));

    await page.goto(U + "#/quotes"); await page.waitForTimeout(800); await shot("12-quotes.png");
    check("引用一覧", (await page.locator("blockquote").count()) >= 1);

    await page.goto(U + "#/backup"); await page.waitForTimeout(500);
    await page.click("text=バックアップを作成"); await page.waitForTimeout(1000); await shot("13-backup.png");
    check("バックアップ作成", (await page.locator("table.data tbody tr").count()) >= 1);
    await page.click("table.data tbody tr:first-child button.danger"); await page.waitForSelector("dialog[open]");
    await page.click("dialog button.danger"); await page.waitForTimeout(1500);
    check("バックアップから復元 (自動の復元前バックアップ付き)", (await page.locator("table.data tbody tr").count()) >= 2);

    await page.goto(U + "#/folders"); await page.waitForTimeout(800); await shot("14-folders.png");
    await page.click("#theme-toggle"); await page.goto(U + "#/search?q=FTS5"); await page.waitForTimeout(800); await shot("15-dark.png");
    check("ダークテーマ切替", (await page.evaluate(() => document.documentElement.dataset.theme)) === "dark");

    await page.setViewportSize({ width: 800, height: 1100 });
    await page.goto(U + "#/library"); await page.waitForTimeout(800);
    const navBottom = await page.evaluate(() => document.querySelector(".sidenav").getBoundingClientRect().bottom);
    const mainTop = await page.evaluate(() => document.querySelector("main").getBoundingClientRect().top);
    check("タブレット幅でメニューと本文が重ならない", mainTop >= navBottom - 1, `${navBottom} / ${mainTop}`);
    await page.goto(U + "#/doc/3?page=1&q=保存則"); await page.waitForTimeout(800); await shot("16-tablet.png");

    // 再読み込み後の状態復元 (サーバー保存分)
    await page.reload(); await page.waitForSelector(".reader-text");
    check("再読み込み後も同じページを表示", /page=1/.test(page.url()));

    const r = await page.request.get(U + "api/documents/3/file");
    check("PDFの配信 (application/pdf)", r.status() === 200 && r.headers()["content-type"] === "application/pdf");
  } catch (e) {
    check("例外なく完走", false, e.message.split("\n")[0]);
  }
  check("画面のJavaScriptエラーなし", errs.length === 0, errs.join(" | "));
  await b.close();
  for (const x of results) console.log(`${x.ok ? "OK  " : "NG  "} ${x.name}${x.detail ? `  (${x.detail})` : ""}`);
  const ng = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - ng}/${results.length} 項目OK`);
  process.exit(ng ? 1 : 0);
})();
