/*
 * フレーム再生制御(再生・一時停止・1ステップ・1つ戻る・リセット・最後へ・任意位置へ移動)
 * DOM に依存しないため Node.js でも単体テストできる。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.Player = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 速度レベル 1(遅い) ～ 10(速い) → 1フレームあたりの待ち時間(ミリ秒) */
  var SPEEDS = [1400, 1000, 750, 550, 400, 280, 180, 110, 60, 25];

  function Player(opts) {
    opts = opts || {};
    this.frames = [];
    this.index = 0;
    this.playing = false;
    this.speed = opts.speed || 5;
    this.onChange = opts.onChange || function () {};
    this.setTimer = opts.setTimer || function (fn, ms) { return setTimeout(fn, ms); };
    this.clearTimer = opts.clearTimer || function (id) { clearTimeout(id); };
    this._timer = null;
  }
  Player.SPEEDS = SPEEDS;
  Player.prototype.load = function (frames, index) {
    this.pause(true);
    this.frames = frames || [];
    this.index = Math.max(0, Math.min(index || 0, this.frames.length - 1));
    this._emit('load');
  };
  Player.prototype._emit = function (reason) { this.onChange({ index: this.index, total: this.frames.length, playing: this.playing, reason: reason }); };
  Player.prototype.atEnd = function () { return this.index >= this.frames.length - 1; };
  Player.prototype.seek = function (i, reason) {
    if (!this.frames.length) return;
    var n = Math.max(0, Math.min(Number(i) || 0, this.frames.length - 1));
    this.index = n;
    this._emit(reason || 'seek');
  };
  Player.prototype.step = function () {
    if (this.atEnd()) { this.pause(); return false; }
    this.seek(this.index + 1, 'step');
    return true;
  };
  Player.prototype.back = function () { this.pause(true); if (this.index > 0) this.seek(this.index - 1, 'back'); };
  Player.prototype.reset = function () { this.pause(true); this.seek(0, 'reset'); };
  Player.prototype.end = function () { this.pause(true); this.seek(this.frames.length - 1, 'end'); };
  Player.prototype._tick = function () {
    var self = this;
    this._timer = this.setTimer(function () {
      if (!self.playing) return;
      if (self.step() && !self.atEnd()) self._tick();
      else self.pause();
    }, SPEEDS[this.speed - 1]);
  };
  Player.prototype.play = function () {
    if (this.playing || this.frames.length <= 1) return;
    if (this.atEnd()) this.index = 0; // 最後まで再生済みなら先頭から
    this.playing = true;
    this._emit('play');
    this._tick();
  };
  Player.prototype.pause = function (silent) {
    var was = this.playing;
    this.playing = false;
    if (this._timer != null) { this.clearTimer(this._timer); this._timer = null; }
    if (was && !silent) this._emit('pause');
    else if (was) this._emit('pause');
  };
  Player.prototype.toggle = function () { if (this.playing) this.pause(); else this.play(); };
  Player.prototype.setSpeed = function (s) { this.speed = Math.max(1, Math.min(10, Number(s) || 5)); };
  Player.prototype.current = function () { return this.frames[this.index]; };

  return Player;
}));
