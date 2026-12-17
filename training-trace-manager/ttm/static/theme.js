// 画面のちらつきを防ぐため、描画前にテーマを適用する
(function () {
  var t = localStorage.getItem("ttm.theme") || "auto";
  var dark = t === "dark" || (t === "auto" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();
