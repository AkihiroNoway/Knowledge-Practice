// テーマの初期適用(描画前に実行してちらつきを防ぐ)
(function () {
  var t = localStorage.getItem('apl.theme') || 'auto';
  var dark = t === 'dark' || (t === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themePref = t;
})();
