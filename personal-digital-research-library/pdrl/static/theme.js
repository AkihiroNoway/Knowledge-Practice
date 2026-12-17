// 描画前にテーマを適用してちらつきを防ぐ
(function () {
  try {
    var t = localStorage.getItem("pdrl-theme");
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
  } catch (e) { /* localStorage 不可でも既定 (OS設定) で表示 */ }
})();
