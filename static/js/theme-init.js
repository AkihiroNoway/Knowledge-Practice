// 画面描画前にテーマを適用し、ちらつきを防ぐ(CSP のためインラインスクリプトは使わない)
(function () {
  try {
    var t = localStorage.getItem('kc.theme') || 'auto';
    var dark = t === 'dark' || (t === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (localStorage.getItem('kc.nav') === 'collapsed') document.documentElement.classList.add('nav-collapsed');
  } catch (e) { /* localStorage 不可でも動作させる */ }
})();
