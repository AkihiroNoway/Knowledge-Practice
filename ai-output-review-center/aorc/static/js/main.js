/* 起動処理とルート定義 */
"use strict";

addRoute("/", viewDashboard, "dashboard");
addRoute("/artifacts", viewArtifacts, "artifacts");
addRoute("/artifacts/new", viewArtifactNew, "artifacts");
addRoute("/artifacts/:id", viewArtifact, "artifacts");
addRoute("/reviews/:id", viewReview, "artifacts");
addRoute("/findings", viewFindings, "findings");
addRoute("/analytics", viewAnalytics, "analytics");
addRoute("/criteria", viewCriteria, "criteria");
addRoute("/data", viewData, "data");
addRoute("/settings", viewSettings, "settings");

async function boot() {
  applyTheme();
  if (window.matchMedia) window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  $("#theme-toggle").addEventListener("click", () => {
    const order = ["auto", "light", "dark"];
    const cur = localStorage.getItem("aorc.theme") || "auto";
    localStorage.setItem("aorc.theme", order[(order.indexOf(cur) + 1) % order.length]);
    applyTheme();
  });
  $("#help-button").addEventListener("click", showShortcuts);
  const sm = $("#sample-mode");
  sm.value = sampleMode();
  sm.addEventListener("change", () => { localStorage.setItem("aorc.sample", sm.value); rerender(); });
  document.addEventListener("keydown", onKeydown);
  window.addEventListener("hashchange", render);
  try {
    App.meta = await api("GET", "/api/meta");
  } catch (e) {
    clear($("#view")).appendChild(h("div", { class: "panel" }, h("h1", null, "起動できません"), h("p", null, e.message)));
    return;
  }
  $("#nav-foot").textContent = `v${App.meta.version}`;
  render();
}
document.addEventListener("DOMContentLoaded", boot);
