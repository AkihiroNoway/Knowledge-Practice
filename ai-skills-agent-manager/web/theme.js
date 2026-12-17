// 画面のちらつきを防ぐため、描画前に表示モードを適用する。
(function () {
  var m = localStorage.getItem("aisam.theme") || "auto";
  document.documentElement.setAttribute("data-theme", m);
})();
