/*
 * CPU スケジューリング(FCFS / SJF / SRTF / RR / 優先度[非横取り・横取り])
 * 単位時間ごとにシミュレーションし、ガントチャートと各種指標を求める。
 *
 * 同順位の扱い(教材での約束事):
 *   - 到着時刻が同じなら入力順(上の行が先)
 *   - SJF/SRTF は残り時間、優先度方式は優先度の値が小さいほど優先。同値なら到着時刻、さらに入力順
 *   - RR では、同じ時刻に「新しく到着したプロセス」と「タイムクォンタムを使い切ったプロセス」が
 *     レディキューに入る場合、新しく到着したプロセスを先に並べる
 *   - 横取り方式(SRTF・優先度横取り)は、厳密に有利な場合だけ横取りする
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.CSL = root.CSL || {}; root.CSL.logic = root.CSL.logic || {}; root.CSL.logic.cpusched = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ALGORITHMS = {
    FCFS: { label: 'FCFS(到着順)', preemptive: false },
    SJF: { label: 'SJF(最短ジョブ優先・非横取り)', preemptive: false },
    SRTF: { label: 'SRTF(残り時間最短優先・横取り)', preemptive: true },
    RR: { label: 'ラウンドロビン', preemptive: true },
    PRIO: { label: '優先度順(非横取り)', preemptive: false },
    PPRIO: { label: '優先度順(横取り)', preemptive: true }
  };
  var MAX_P = 10, MAX_BURST = 30, MAX_ARRIVAL = 100;

  function parseProcesses(text) {
    var list = [], errors = [], names = {};
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (raw, idx) {
      var line = raw.replace(/#.*/, '').trim();
      if (!line) return;
      var f = line.split(/[\s,]+/);
      var no = (idx + 1) + ' 行目: ';
      if (f.length < 3 || f.length > 4) { errors.push(no + '「名前, 到着時刻, 実行時間[, 優先度]」の形式で入力してください。'); return; }
      var name = f[0];
      if (!/^[A-Za-z0-9_]{1,8}$/.test(name)) { errors.push(no + 'プロセス名は8文字以内の英数字にしてください。'); return; }
      if (names[name]) { errors.push(no + 'プロセス名 ' + name + ' が重複しています。'); return; }
      var arr = Number(f[1]), burst = Number(f[2]), prio = f.length === 4 ? Number(f[3]) : 0;
      if (!/^\d+$/.test(f[1]) || arr > MAX_ARRIVAL) { errors.push(no + '到着時刻は 0 ～ ' + MAX_ARRIVAL + ' の整数です。'); return; }
      if (!/^\d+$/.test(f[2]) || burst < 1 || burst > MAX_BURST) { errors.push(no + '実行時間は 1 ～ ' + MAX_BURST + ' の整数です。'); return; }
      if (f.length === 4 && (!/^\d+$/.test(f[3]) || prio > 99)) { errors.push(no + '優先度は 0 ～ 99 の整数です(小さいほど優先)。'); return; }
      names[name] = true;
      list.push({ name: name, arrival: arr, burst: burst, priority: prio, order: list.length });
    });
    if (list.length > MAX_P) errors.push('プロセスは ' + MAX_P + ' 個以内にしてください。');
    if (!list.length && !errors.length) errors.push('プロセスを1つ以上入力してください。');
    return { list: list, errors: errors };
  }

  function validate(input) {
    var p = parseProcesses(input.processes);
    var errors = p.errors.slice();
    if (!ALGORITHMS[input.algorithm]) errors.push('アルゴリズムの指定が不正です。');
    var q = Number(input.quantum);
    if (input.algorithm === 'RR' && (!Number.isInteger(q) || q < 1 || q > 10)) errors.push('タイムクォンタムは 1 ～ 10 の整数にしてください。');
    return { ok: errors.length === 0, errors: errors, procs: p.list, quantum: q };
  }

  function better(algo, a, b, rem) {
    // a が b より優先されるなら負
    var ka, kb;
    if (algo === 'SJF' || algo === 'SRTF') { ka = rem[a.name]; kb = rem[b.name]; }
    else if (algo === 'PRIO' || algo === 'PPRIO') { ka = a.priority; kb = b.priority; }
    else { ka = 0; kb = 0; }
    return (ka - kb) || (a.arrival - b.arrival) || (a.order - b.order);
  }

  function run(input) {
    var v = validate(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    var algo = input.algorithm, procs = v.procs, q = v.quantum;
    var rem = {}, first = {}, done = {}, frames = [], gantt = [], ready = [], running = null, used = 0, t = 0, finished = 0;
    procs.forEach(function (p) { rem[p.name] = p.burst; });
    var byArrival = procs.slice().sort(function (a, b) { return a.arrival - b.arrival || a.order - b.order; });
    var ai = 0;
    var total = procs.reduce(function (s, p) { return s + p.burst; }, 0) + Math.max.apply(null, procs.map(function (p) { return p.arrival; })) + 1;
    function pickIndex() {
      if (algo === 'FCFS' || algo === 'RR') return 0;
      var bi = 0;
      for (var i = 1; i < ready.length; i++) if (better(algo, ready[i], ready[bi], rem) < 0) bi = i;
      return bi;
    }
    function snapshot(event) {
      frames.push({ t: t, running: running ? running.name : null, ready: ready.map(function (p) { return p.name; }), rem: Object.assign({}, rem), gantt: gantt.slice(), used: used, event: event, done: Object.assign({}, done), desc: 't=' + t + ': ' + event });
    }
    while (finished < procs.length && t <= total + 1) {
      var events = [];
      var arrivals = [];
      while (ai < byArrival.length && byArrival[ai].arrival === t) { arrivals.push(byArrival[ai]); ready.push(byArrival[ai]); ai++; }
      if (arrivals.length) events.push(arrivals.map(function (p) { return p.name; }).join('・') + ' が到着しレディキューへ');
      if (running && algo === 'RR' && used >= q) {
        events.push(running.name + ' はクォンタム ' + q + ' を使い切ったためキュー末尾へ');
        ready.push(running); running = null; used = 0;
      }
      if (running && ALGORITHMS[algo].preemptive && algo !== 'RR' && ready.length) {
        var bi = pickIndex();
        if (better(algo, ready[bi], running, rem) < 0 && (algo === 'SRTF' ? rem[ready[bi].name] < rem[running.name] : ready[bi].priority < running.priority)) {
          events.push(ready[bi].name + ' が' + (algo === 'SRTF' ? '残り時間 ' + rem[ready[bi].name] + ' < ' + rem[running.name] : '優先度 ' + ready[bi].priority + ' < ' + running.priority) + ' のため ' + running.name + ' を横取り');
          ready.push(running); running = null; used = 0;
        }
      }
      if (!running && ready.length) {
        var idx = pickIndex();
        running = ready.splice(idx, 1)[0]; used = 0;
        if (first[running.name] == null) first[running.name] = t;
        events.push(running.name + ' に CPU を割り当て');
      }
      snapshot(events.length ? events.join('。') + '。' : (running ? running.name + ' が実行を継続。' : 'CPU はアイドル(実行可能なプロセスなし)。'));
      gantt.push(running ? running.name : null);
      if (running) { rem[running.name]--; used++; }
      t++;
      if (running && rem[running.name] === 0) {
        done[running.name] = t; finished++;
        running = null; used = 0;
      }
    }
    var metrics = procs.map(function (p) {
      var tat = done[p.name] - p.arrival;
      return { name: p.name, arrival: p.arrival, burst: p.burst, priority: p.priority, start: first[p.name], completion: done[p.name], turnaround: tat, waiting: tat - p.burst, response: first[p.name] - p.arrival };
    });
    function avg(k) { return metrics.reduce(function (s, m) { return s + m[k]; }, 0) / metrics.length; }
    var busy = gantt.filter(function (g) { return g !== null; }).length;
    var result = { gantt: gantt, metrics: metrics, avgTurnaround: avg('turnaround'), avgWaiting: avg('waiting'), avgResponse: avg('response'), makespan: gantt.length, utilization: busy / gantt.length, contextSwitches: countSwitches(gantt) };
    frames.push({ t: t, running: null, ready: [], rem: Object.assign({}, rem), gantt: gantt.slice(), done: Object.assign({}, done), final: true, desc: 't=' + t + ': 全プロセスが完了。平均ターンアラウンド時間 ' + round2(result.avgTurnaround) + '、平均待ち時間 ' + round2(result.avgWaiting) + '。' });
    return { ok: true, frames: frames, result: result };
  }
  function round2(x) { return Math.round(x * 100) / 100; }
  function countSwitches(g) { var c = 0; for (var i = 1; i < g.length; i++) if (g[i] !== g[i - 1] && g[i] !== null && g[i - 1] !== null) c++; return c; }

  /** 参照実装(非横取り方式): イベント駆動で完了時刻を直接計算する */
  function referenceNonPreemptive(input) {
    var v = validate(input);
    var pending = v.procs.slice(), t = 0, res = {};
    while (pending.length) {
      var avail = pending.filter(function (p) { return p.arrival <= t; });
      if (!avail.length) { t = Math.min.apply(null, pending.map(function (p) { return p.arrival; })); continue; }
      var rem = {}; avail.forEach(function (p) { rem[p.name] = p.burst; });
      avail.sort(function (a, b) { return input.algorithm === 'FCFS' ? (a.arrival - b.arrival || a.order - b.order) : better(input.algorithm, a, b, rem); });
      var p = avail[0];
      t += p.burst; res[p.name] = t;
      pending.splice(pending.indexOf(p), 1);
    }
    return res;
  }

  /** 検証: 非横取り方式は参照実装との一致、全方式で不変条件を確認 */
  function verify(input, out) {
    var v = validate(input), r = out.result, checks = [];
    var execOk = true, arriveOk = true, idleOk = true;
    v.procs.forEach(function (p) {
      var cnt = 0;
      r.gantt.forEach(function (g, t) { if (g === p.name) { cnt++; if (t < p.arrival) arriveOk = false; } });
      if (cnt !== p.burst) execOk = false;
    });
    r.gantt.forEach(function (g, t) {
      if (g !== null) return;
      // アイドル時刻に「到着済みかつ未完了」のプロセスがあってはならない
      v.procs.forEach(function (p) { var m = r.metrics.filter(function (x) { return x.name === p.name; })[0]; if (p.arrival <= t && m.completion > t) idleOk = false; });
    });
    checks.push({ label: '各プロセスの実行時間の合計 = 指定した実行時間', ok: execOk, expected: '全プロセス一致', actual: execOk ? '一致' : '不一致あり' });
    checks.push({ label: '到着前に実行されたプロセスがない', ok: arriveOk, expected: 'なし', actual: arriveOk ? 'なし' : 'あり' });
    checks.push({ label: '実行可能なプロセスがあるのに CPU が遊んでいない', ok: idleOk, expected: 'なし', actual: idleOk ? 'なし' : 'あり' });
    var tatOk = r.metrics.every(function (m) { return m.turnaround === m.waiting + m.burst && m.waiting >= 0 && m.response >= 0 && m.response <= m.waiting; });
    checks.push({ label: 'ターンアラウンド = 待ち + 実行、0 ≤ 応答 ≤ 待ち', ok: tatOk, expected: '成立', actual: tatOk ? '成立' : '不成立' });
    if (!ALGORITHMS[input.algorithm].preemptive) {
      var ref = referenceNonPreemptive(input);
      var same = r.metrics.every(function (m) { return ref[m.name] === m.completion; });
      checks.push({ label: '完了時刻 = 参照実装(イベント駆動計算)', ok: same, expected: Object.keys(ref).map(function (k) { return k + ':' + ref[k]; }).join(' '), actual: r.metrics.map(function (m) { return m.name + ':' + m.completion; }).join(' ') });
    }
    return { ok: checks.every(function (c) { return c.ok; }), checks: checks };
  }

  return { ALGORITHMS: ALGORITHMS, parseProcesses: parseProcesses, validate: validate, run: run, verify: verify, referenceNonPreemptive: referenceNonPreemptive };
}));
