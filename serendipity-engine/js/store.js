/*
 * 利用者データの保存(ブラウザの localStorage)。
 * サーバーには送信しない。JSONで書き出し・読み込みできる。
 */
(function (root) {
  "use strict";
  var ISE = (root.ISE = root.ISE || {});
  var KEY = "ise.v1";

  function empty() {
    return {
      version: 1,
      profile: { interests: [], keywords: "", known: [] },
      concepts: [],      // 利用者・AIが追加した概念
      relations: [],     // 利用者・AIが追加した関連
      evaluations: {},   // 関連ID → { status, userLevel, interest, notes[], updated }
      settings: { serendipity: 0.5, excludeSameDomain: true, targetDomains: [], minLevel: "L0", origin: "" },
      lastSource: ""
    };
  }

  function normalize(d) {
    var e = empty();
    if (!d || typeof d !== "object") return e;
    return {
      version: 1,
      profile: Object.assign(e.profile, d.profile || {}),
      concepts: Array.isArray(d.concepts) ? d.concepts : [],
      relations: Array.isArray(d.relations) ? d.relations : [],
      evaluations: d.evaluations && typeof d.evaluations === "object" ? d.evaluations : {},
      settings: Object.assign(e.settings, d.settings || {}),
      lastSource: typeof d.lastSource === "string" ? d.lastSource : ""
    };
  }

  function load(storage) {
    try {
      var raw = storage.getItem(KEY);
      return normalize(raw ? JSON.parse(raw) : null);
    } catch (err) {
      return empty();
    }
  }

  function save(storage, data) {
    try {
      storage.setItem(KEY, JSON.stringify(data));
      return true;
    } catch (err) {
      return false;
    }
  }

  ISE.store = { KEY: KEY, empty: empty, normalize: normalize, load: load, save: save };
})(typeof window !== "undefined" ? window : globalThis);
