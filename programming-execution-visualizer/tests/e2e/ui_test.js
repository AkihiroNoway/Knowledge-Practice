// 画面の E2E テスト(Playwright)。scripts/run_e2e.sh から起動する。
// 環境変数: PEV_URL_CUSTOM(自由入力モードのサーバー), PEV_URL_SAMPLES(サンプル限定モードのサーバー)
const path = require("path");
const fs = require("fs");
const { chromium } = require("playwright");

const CUSTOM = process.env.PEV_URL_CUSTOM || "http://127.0.0.1:8791/";
const SAMPLES = process.env.PEV_URL_SAMPLES || "http://127.0.0.1:8792/";
const SHOTS = path.join(__dirname, "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`);
}

async function ready(p) {
  await p.waitForSelector("#item-list li[data-id]");
}
async function run(p) {
  await p.click("#btn-run");
  await p.waitForFunction(() => !document.querySelector("#btn-run").disabled && document.querySelector("#step-count").textContent !== "未実行");
}
const text = (p, sel) => p.$eval(sel, (e) => e.textContent);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  // 1. 起動と一覧
  await p.goto(CUSTOM);
  await ready(p);
  check("サンプル一覧が表示される", (await p.$$("#item-list li[data-id]")).length >= 15);
  check("モード表示が自由入力モード", (await text(p, "#mode-label")) === "自由入力モード");

  // 2. 検索・絞り込み・並べ替え
  await p.fill("#search", "再帰");
  check("検索で絞り込める", (await p.$$("#item-list li[data-id]")).length === 1);
  await p.fill("#search", "");
  await p.selectOption("#filter-category", "繰り返し");
  const loopCount = (await p.$$("#item-list li[data-id]")).length;
  check("カテゴリで絞り込める", loopCount === 3, `${loopCount} 件`);
  await p.selectOption("#filter-category", "");
  await p.selectOption("#filter-level", "3");
  const lv3 = await p.$$eval("#item-list li[data-id] .m", (els) => els.map((e) => e.textContent));
  check("レベルで絞り込める", lv3.length > 0 && lv3.every((t) => t.includes("上級")));
  await p.selectOption("#filter-level", "");
  await p.selectOption("#sort", "title");
  const titles = await p.$$eval("#item-list li[data-id] .t", (els) => els.map((e) => e.textContent));
  check("タイトル順に並べ替えられる", JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b, "ja"))));
  await p.selectOption("#sort", "default");

  // 3. 実行とステップ操作
  await p.click('#item-list li[data-id="s-alias"]');
  await run(p);
  check("実行後にステップ数が表示される", /ステップ 1 \/ \d+/.test(await text(p, "#step-count")));
  await p.focus("body");
  for (let i = 0; i < 3; i++) await p.keyboard.press("ArrowRight");
  check("→ キーでステップが進む", (await text(p, "#step-count")).startsWith("ステップ 4"));
  check("現在行が強調される", (await p.$eval("#code-view li.cur", (e) => e.dataset.line)) === "4");
  check("リストの変化が強調される", (await p.$$(".cell.changed")).length === 1);
  check("参照の矢印が描かれる", (await p.$$("#arrows polyline")).length >= 2);
  check("エイリアスの解説が出る", (await text(p, "#explain-body")).includes("リスト #1 の末尾に 4 が追加"));
  await p.keyboard.press("ArrowLeft");
  check("← キーでステップが戻る", (await text(p, "#step-count")).startsWith("ステップ 3"));
  await p.keyboard.press("End");
  check("End キーで最後へ", (await p.$eval("#btn-next", (e) => e.disabled)));
  check("標準出力が表示される", (await text(p, "#output")).includes("[1, 2, 3, 4]"));
  await p.keyboard.press("Home");
  check("Home キーで最初へ", (await text(p, "#step-count")).startsWith("ステップ 1 "));
  await p.screenshot({ path: path.join(SHOTS, "01-alias.png") });

  // 4. ブレークポイント
  await p.click('#code-view li[data-line="7"] .ln');
  await p.click("#btn-bp");
  check("ブレークポイントの行まで進む", (await p.$eval("#code-view li.cur", (e) => e.dataset.line)) === "7");

  // 5. 条件分岐とループの解説
  await p.click('#item-list li[data-id="s-if-grade"]');
  await run(p);
  for (let i = 0; i < 3; i++) await p.keyboard.press("ArrowRight");
  const ex = await text(p, "#explain-body");
  check("条件分岐の判定結果が解説される", ex.includes("は True でした") || ex.includes("は False でした"), ex.slice(0, 80));
  check("繰り返しの回数が表示される", ex.includes("1 回目"));

  // 6. 例外
  await p.click('#item-list li[data-id="s-uncaught"]');
  await run(p);
  check("例外パネルは発生前は非表示", await p.$eval("#error-panel", (e) => e.hidden));
  await p.keyboard.press("End");
  check("最後に例外パネルが表示される", !(await p.$eval("#error-panel", (e) => e.hidden)));
  check("例外の行が示される", (await text(p, "#error-panel")).includes("2 行目: IndexError"));
  await p.click("text=例外が発生したステップへ移動");
  check("例外ステップへ移動できる", (await p.$$("#code-view li.exc")).length === 1);
  await p.screenshot({ path: path.join(SHOTS, "02-exception.png") });

  // 7. 予測問題
  await p.click('.tab[data-tab="quizzes"]');
  await p.click('#item-list li[data-id="q-range-sum"]');
  await p.fill("#quiz-text", "10");
  await p.click("text=回答する");
  check("予測問題の正解判定", (await text(p, "#quiz-feedback")).startsWith("正解"));
  const listed = await p.waitForFunction(() => document.querySelector('#item-list li[data-id="q-range-sum"] .s')?.textContent === "正解",
    null, { timeout: 5000 }).then(() => true).catch(() => false);
  check("一覧に学習状況が反映される", listed);
  await p.selectOption("#filter-status", "done");
  check("学習状況で絞り込める", (await p.$$("#item-list li[data-id]")).length === 1);
  await p.selectOption("#filter-status", "");

  // 8. 演習(自由入力)
  await p.click('.tab[data-tab="exercises"]');
  await p.click('#item-list li[data-id="e-max"]');
  await p.fill("#editor", "numbers = [12, 45, 7, 30]\nbiggest = numbers[0]\nfor n in numbers:\n    if n > biggest:\n        biggest = n\nprint(biggest)\n");
  await p.click("text=判定する");
  await p.waitForSelector("#exercise-result .feedback");
  check("演習の判定で合格", (await text(p, "#exercise-result")).includes("すべてのテストに合格"));
  await p.screenshot({ path: path.join(SHOTS, "03-exercise.png") });

  // 9. マイコード: 作成・保存・再読み込み後の復元・削除
  await p.click('.tab[data-tab="snippets"]');
  await p.click("#btn-new-snippet");
  await p.fill("#item-title-input", "E2E テスト用コード");
  await p.fill("#editor", "total = 0\nfor i in range(3):\n    total += i\nprint(total)\n");
  await p.keyboard.press("Control+s");
  await p.waitForSelector('#item-list li[data-id^="u-"]');
  check("マイコードを保存できる", (await text(p, "#item-list")).includes("E2E テスト用コード"));
  await p.fill("#editor", "total = 0\nfor i in range(3):\n    total += i\nprint(total)\nprint('draft')\n");
  await p.waitForTimeout(600);
  await p.reload();
  await ready(p);
  check("再読み込み後に選択中の教材が復元される", (await p.inputValue("#item-title-input")) === "E2E テスト用コード");
  check("再読み込み後に編集中のコードが復元される", (await p.inputValue("#editor")).includes("print('draft')"));
  check("復元メッセージが表示される", (await text(p, "#code-state")).includes("復元"));
  await p.click("#btn-delete");
  await p.click("#confirm-ok");
  await p.waitForTimeout(300);
  check("マイコードを削除できる", !(await text(p, "#item-list")).includes("E2E テスト用コード"));

  // 10. データ管理
  await p.click("#btn-data");
  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#btn-export")]);
  check("エクスポートでファイルが保存される", download.suggestedFilename().startsWith("pev-userdata-"));
  const rows = await p.$$("#backup-list tr");
  check("削除前の自動バックアップが一覧にある", (await text(p, "#backup-list")).includes("before-delete"), `${rows.length} 行`);
  await p.screenshot({ path: path.join(SHOTS, "04-data-dialog.png") });
  await p.keyboard.press("Escape");

  // 11. ダークモードの保持
  await p.click("#btn-theme");
  const theme = await p.$eval("html", (e) => e.dataset.theme);
  await p.reload();
  await ready(p);
  check("テーマが再読み込み後も保持される", (await p.$eval("html", (e) => e.dataset.theme)) === theme);
  if (theme === "dark") await p.click("#btn-theme");

  // 12. タブレット表示
  const tab = await ctx.newPage();
  await tab.setViewportSize({ width: 820, height: 1180 });
  await tab.goto(CUSTOM);
  await ready(tab);
  await tab.click('.tab[data-tab="samples"]');
  await tab.click('#item-list li[data-id="s-call-stack"]');
  await run(tab);
  for (let i = 0; i < 8; i++) await tab.click("#btn-next");
  const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("タブレット幅で横スクロールが発生しない", overflow <= 0, `${overflow}px`);
  await tab.screenshot({ path: path.join(SHOTS, "05-tablet.png"), fullPage: true });

  // 13. サンプル限定モード
  const s = await ctx.newPage();
  await s.goto(SAMPLES);
  await ready(s);
  check("モード表示がサンプル限定モード", (await text(s, "#mode-label")) === "サンプル限定モード");
  await s.click('#item-list li[data-id="s-variables"]');
  await s.click("#btn-edit");
  await s.fill("#editor", "print('not registered')\n");
  check("編集すると実行不可の表示になる", (await text(s, "#code-state")).includes("サンプル限定モードでは実行できません"));
  await run(s);
  check("未登録コードは実行が拒否される", (await text(s, "#error-panel")).includes("登録済みのコード以外は実行できません"));
  await s.click("#btn-reset-code");
  await s.click("#confirm-ok");
  await run(s);
  check("登録済みコードは実行できる", /ステップ 1 \/ \d+/.test(await text(s, "#step-count")));
  await s.screenshot({ path: path.join(SHOTS, "06-samples-mode.png") });

  check("ブラウザのエラーが発生していない", errors.length === 0, errors.join(" | "));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} / ${results.length} 件合格`);
  fs.writeFileSync(path.join(SHOTS, "result.json"), JSON.stringify(results, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
