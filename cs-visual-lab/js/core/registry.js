/* シミュレーター登録簿。各 js/sims/*.js が CSL.registerSim() で自身を登録する。 */
(function (root) {
  'use strict';
  var CSL = root.CSL = root.CSL || {};
  CSL.CATEGORIES = {
    basic: '基礎(数値表現・論理)',
    algo: 'アルゴリズム・データ構造',
    network: 'ネットワーク',
    db: 'データベース',
    os: 'OS・システム'
  };
  CSL.sims = [];
  CSL.registerSim = function (def) {
    if (!def.id || !def.title) throw new Error('シミュレーター定義に id と title が必要です');
    def.status = def.status || 'ready';
    CSL.sims.push(def);
  };
  CSL.findSim = function (id) { return CSL.sims.filter(function (s) { return s.id === id; })[0] || null; };
}(typeof globalThis !== 'undefined' ? globalThis : this));
