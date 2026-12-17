/* 画面のスモークテスト(任意)。Playwright が使える環境で実行する。
   事前に別端末で: python -m eqs.server --data-dir <新しい一時フォルダ> --with-sample --no-browser
   実行: EQS_URL=http://127.0.0.1:8765/ SHOT_DIR=./shots node tests/e2e/ui_smoke.js
   全画面を巡回し、JavaScript エラーがないこと、主要操作(編成→保存→受験→採点、新規作成→保存、
   未保存の離脱確認、再読込後の受験再開)が完了することを確認する。 */
const { chromium } = require("playwright");
const fs = require("fs");
const base = process.env.EQS_URL || "http://127.0.0.1:8765/";
const dir = process.env.SHOT_DIR || "";

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  const fails = [];
  const check = (cond, msg) => { if (!cond) fails.push(msg); };
  p.on("pageerror", e => errs.push(e.message));
  p.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
  const shot = async n => {
    await p.waitForTimeout(500);
    if (dir) { fs.mkdirSync(dir, { recursive: true }); await p.screenshot({ path: `${dir}/${n}.png` }); }
  };
  const visit = async (h, n) => { await p.goto(base + h); await shot(n); };

  await visit("#/", "01_dashboard");
  check((await p.textContent("h1")) === "ダッシュボード", "dashboard title");
  await visit("#/questions", "02_list");
  check((await p.$$("#qbody tr[data-id]")).length > 0, "list has rows");
  await p.keyboard.press("j");
  await p.keyboard.press("Enter");
  await p.waitForTimeout(500);
  check(/#\/q\/\d+/.test(p.url()), "J+Enter opens question");
  await shot("03_editor");
  for (const t of ["preview", "stats", "history"]) { await p.click(`button[data-tab="${t}"]`); await shot("03_tab_" + t); }
  await visit("#/quality", "04_quality");

  await visit("#/builder", "05_builder");
  await p.selectOption("#b_exam", "PYB");
  await p.selectOption("#b_sample", "only");
  await p.fill("#b_total", "4");
  await p.click("#b_run");
  await p.waitForSelector("#b_save");
  await shot("05_builder_result");
  await p.click("#b_save");
  await p.waitForTimeout(700);
  const mid = p.url().split("/").pop();
  check(/^\d+$/.test(mid), "mock saved");
  await shot("06_mock");

  await p.goto(base + "#/take/" + mid);
  await p.fill("#t_label", "T001");
  await p.click("#t_start");
  await p.waitForTimeout(300);
  await p.keyboard.press("2");
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("1");
  await p.reload();
  await p.waitForTimeout(600);
  check((await p.textContent("#t_prog")).includes("解答済み 2"), "take state restored after reload");
  await shot("07_take");
  await p.click("#t_submit");
  await p.click("#modalActions button[value=ok]");
  await p.waitForTimeout(600);
  check((await p.textContent("h1")).startsWith("採点結果"), "result shown");
  await shot("08_result");

  for (const [h, n] of [["#/analytics", "09_analytics"], ["#/io", "10_io"], ["#/backup", "11_backup"],
    ["#/trash", "12_trash"], ["#/settings", "13_settings"]]) await visit(h, n);

  // 新規作成 → Ctrl+S で保存
  await p.goto(base + "#/q/new");
  await p.waitForTimeout(300);
  await p.selectOption("#e_exam", "IP");
  await p.selectOption("#e_syl", { index: 3 });
  await p.fill("#e_obj", "E2Eテストの学習目標");
  await p.fill("#e_stem", "E2Eテストで作成した問題文はどれか。");
  const choiceTexts = await p.$$(".c-text");
  for (let i = 0; i < choiceTexts.length; i++) await choiceTexts[i].fill(`E2E選択肢${i + 1}の本文`);
  await p.locator(".c-ok").nth(1).click(); // 正答の切替で選択肢表が再描画される
  check(await p.locator(".c-ok").nth(1).isChecked(), "correct choice set");
  await p.fill("#e_expl", "正解はイ。");
  await p.keyboard.press("Control+s");
  await p.waitForTimeout(800);
  check(/#\/q\/\d+/.test(p.url()), "Ctrl+S created question");
  await shot("14_created");

  // 未保存の離脱確認
  await p.fill("#e_stem", "変更途中");
  await p.evaluate(() => { location.hash = "#/questions"; });
  await p.waitForTimeout(400);
  check(await p.isVisible("#modal"), "unsaved guard dialog");
  await p.click("#modalActions button[value=cancel]");

  await p.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await shot("15_dark");
  await p.setViewportSize({ width: 820, height: 1180 });
  await p.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await shot("16_tablet");
  await b.close();
  console.log(JSON.stringify({ errors: errs, failures: fails }, null, 1));
  process.exit(errs.length || fails.length ? 1 : 0);
})();
