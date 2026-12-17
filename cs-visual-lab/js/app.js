/*
 * CS Visual Laboratory アプリケーション本体
 * 画面遷移(ハッシュ)、一覧・検索、入力フォーム、再生制御、解説、確認問題、データ管理を担当する。
 */
(function (CSL) {
  'use strict';
  var U = CSL.util, esc = U.esc, h = U.h;
  var store = new CSL.storage.Store();
  var D = store.get();

  var state = { sim: null, tab: 'sim', input: null, out: null, verify: null, source: null, logItems: [] };
  var player = new CSL.Player({ speed: D.settings.speed, onChange: onPlayerChange });
  var savePosition = U.debounce(function () {
    if (state.sim && state.out && state.out.ok) { D.positions[state.sim.id] = player.index; store.save(); }
  }, 400);

  /* ================= 共通 ================= */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function toast(msg, kind) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show ' + (kind || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.className = 'toast'; }, 3200);
  }
  function persist() { if (!store.save()) toast('ブラウザに保存できませんでした(保存容量不足またはプライベートモード)。データ管理からエクスポートしてください。', 'error'); }

  /* ================= テーマ ================= */
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    var t = D.settings.theme;
    var eff = t === 'system' ? (mq && mq.matches ? 'dark' : 'light') : t;
    document.documentElement.setAttribute('data-theme', eff);
    $('#theme').value = t;
  }
  if (mq && mq.addEventListener) mq.addEventListener('change', applyTheme);
  $('#theme').addEventListener('change', function (e) { D.settings.theme = e.target.value; persist(); applyTheme(); });

  /* ================= 一覧(サイドバー) ================= */
  var catSel = $('#f-category');
  Object.keys(CSL.CATEGORIES).forEach(function (k) { catSel.appendChild(h('option', { value: k, text: CSL.CATEGORIES[k] })); });

  function normalize(s) { return String(s || '').toLowerCase().normalize('NFKC'); }
  function matches(sim, q) {
    if (!q) return true;
    var hay = normalize([sim.no, sim.title, sim.summary, CSL.CATEGORIES[sim.category]].concat(sim.keywords || []).join(' '));
    return normalize(q).split(/\s+/).filter(Boolean).every(function (w) { return hay.indexOf(w) >= 0; });
  }
  function filteredSims() {
    var q = $('#search').value.trim(), cat = catSel.value, st = $('#f-status').value, sort = $('#f-sort').value;
    var list = CSL.sims.filter(function (s) { return matches(s, q) && (!cat || s.category === cat) && (!st || s.status === st); });
    var catOrder = Object.keys(CSL.CATEGORIES);
    list.sort(function (a, b) {
      if (sort === 'title') return a.title.localeCompare(b.title, 'ja');
      if (sort === 'category') return catOrder.indexOf(a.category) - catOrder.indexOf(b.category) || a.no - b.no;
      return a.no - b.no;
    });
    return list;
  }
  function quizScore(sim) {
    var qs = (sim.content && sim.content.quiz) || [], rec = D.quiz[sim.id] || {};
    var correct = qs.filter(function (_, i) { return rec[i] && rec[i].correct; }).length;
    return { correct: correct, total: qs.length };
  }
  function renderNav() {
    var list = filteredSims(), ul = $('#nav-list');
    ul.innerHTML = '';
    list.forEach(function (s) {
      var sc = quizScore(s);
      var a = h('a', { href: '#/sim/' + s.id, class: 'nav-item' + (state.sim && state.sim.id === s.id ? ' active' : '') + (s.status === 'planned' ? ' planned' : ''), 'aria-current': state.sim && state.sim.id === s.id ? 'page' : null }, [
        h('span', { class: 'nav-no', text: String(s.no) }),
        h('span', { class: 'nav-title', text: s.title }),
        h('span', { class: 'nav-meta', text: s.status === 'planned' ? '予定' : (sc.total ? sc.correct + '/' + sc.total : '') })
      ]);
      ul.appendChild(h('li', {}, [a]));
    });
    $('#nav-count').textContent = list.length + ' 件 / 全 ' + CSL.sims.length + ' 件';
    if (!list.length) ul.appendChild(h('li', { class: 'muted pad', text: '該当するシミュレーターはありません。' }));
  }
  ['#search', '#f-category', '#f-status', '#f-sort'].forEach(function (sel) {
    $(sel).addEventListener('input', function () { renderNav(); if (location.hash === '' || location.hash === '#/') renderHome(); });
  });
  $('#search').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { var first = filteredSims()[0]; if (first) { location.hash = '#/sim/' + first.id; e.target.blur(); } }
    if (e.key === 'Escape') { e.target.value = ''; renderNav(); e.target.blur(); }
  });
  $('#nav-toggle').addEventListener('click', function () {
    var open = document.body.classList.toggle('nav-open');
    this.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  /* ================= ルーティング ================= */
  function route() {
    player.pause(true);
    document.body.classList.remove('nav-open');
    var m = location.hash.match(/^#\/(sim)\/([\w-]+)(?:\/(sim|learn|quiz))?$/);
    var main = $('#main');
    main.innerHTML = '';
    document.querySelectorAll('.header-links a').forEach(function (a) { a.classList.remove('active'); });
    if (m) {
      var sim = CSL.findSim(m[2]);
      if (!sim) { state.sim = null; renderNotFound(); renderNav(); return; }
      openSim(sim, m[3] || (state.sim === sim ? state.tab : D.settings.lastTab) || 'sim');
    } else if (location.hash === '#/data') { state.sim = null; mark('data'); renderData(); }
    else if (location.hash === '#/help') { state.sim = null; mark('help'); renderHelp(); }
    else { state.sim = null; mark('home'); renderHome(); }
    renderNav();
  }
  function mark(r) { var a = document.querySelector('.header-links a[data-route="' + r + '"]'); if (a) a.classList.add('active'); }
  window.addEventListener('hashchange', route);

  function renderNotFound() {
    $('#main').appendChild(h('section', { class: 'page' }, [h('h1', { text: 'ページが見つかりません' }), h('p', {}, [h('a', { href: '#/', text: '一覧へ戻る' })])]));
  }

  /* ================= ホーム ================= */
  function renderHome() {
    var main = $('#main');
    main.innerHTML = '';
    var ready = CSL.sims.filter(function (s) { return s.status === 'ready'; }).length;
    var rows = filteredSims().map(function (s) {
      var sc = quizScore(s);
      return '<tr><td class="num">' + s.no + '</td><td>' + esc(CSL.CATEGORIES[s.category]) + '</td><td><a href="#/sim/' + s.id + '">' + esc(s.title) + '</a>' + (s.priority ? ' <span class="tag">重点</span>' : '') + '<div class="muted small">' + esc(s.summary) + '</div></td><td>' + (s.status === 'ready' ? '実装済み' : '実装予定') + '</td><td class="num">' + (sc.total ? sc.correct + ' / ' + sc.total : '-') + '</td></tr>';
    }).join('');
    main.appendChild(h('section', { class: 'page', html:
      '<h1>CS Visual Laboratory</h1>' +
      '<p class="lead">コンピュータサイエンスの原理を、入力条件を変えながら処理過程・内部状態・計算結果の変化として観察する学習用シミュレーター集です。各シミュレーターは「定義・原理・具体例・確認問題」を備え、可視化の結果を独立した参照実装と毎回照合しています。</p>' +
      '<p class="muted">実装済み ' + ready + ' / 全 ' + CSL.sims.length + ' 分野。データはこのブラウザ内にのみ保存され、外部には送信しません。</p>' +
      '<h2>シミュレーター一覧</h2><div class="scroll-x"><table class="data-table home-table"><thead><tr><th class="num">No.</th><th>分野</th><th>シミュレーター</th><th>状態</th><th class="num">確認問題</th></tr></thead><tbody>' + (rows || '<tr><td colspan="5" class="muted">該当なし(検索・絞り込み条件を変更してください)</td></tr>') + '</tbody></table></div>' +
      '<h2>基本操作</h2><table class="kv"><tbody>' +
      '<tr><th>Space</th><td>再生 / 一時停止</td></tr><tr><th>→ / ←</th><td>1ステップ進む / 1つ戻る</td></tr><tr><th>Home / End</th><td>リセット(最初へ) / 最後へ</td></tr><tr><th>/</th><td>検索欄へ移動</td></tr><tr><th>1 / 2 / 3</th><td>シミュレーション / 解説 / 確認問題 タブ</td></tr></tbody></table>'
    }));
  }

  /* ================= シミュレーター画面 ================= */
  function defaultInput(sim) { return Object.assign({}, sim.samples[0].input); }
  function sameInput(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function describeSource(sim, input) {
    for (var i = 0; i < sim.samples.length; i++) if (sameInput(sim.samples[i].input, input)) return { kind: 'sample', name: sim.samples[i].name, key: 's' + i };
    var ps = D.presets[sim.id] || [];
    for (var j = 0; j < ps.length; j++) if (sameInput(ps[j].input, input)) return { kind: 'user', name: ps[j].name, key: 'u' + j };
    return { kind: 'edited', name: '編集中の入力', key: '' };
  }

  function openSim(sim, tab) {
    var main = $('#main');
    var changed = state.sim !== sim;
    state.sim = sim;
    state.tab = tab;
    D.settings.lastSim = sim.id; D.settings.lastTab = tab; persist();
    var head = h('section', { class: 'sim-head' }, [
      h('p', { class: 'crumb', text: 'No.' + sim.no + ' ・ ' + CSL.CATEGORIES[sim.category] }),
      h('h1', { text: sim.title }),
      h('p', { class: 'lead', text: sim.summary })
    ]);
    var tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': '表示の切り替え' }, [['sim', 'シミュレーション'], ['learn', '解説(定義・原理・具体例)'], ['quiz', '確認問題']].map(function (t, i) {
      var dis = sim.status === 'planned' && t[0] !== 'learn';
      return h('a', { href: dis ? null : '#/sim/' + sim.id + '/' + t[0], role: 'tab', 'aria-selected': tab === t[0] ? 'true' : 'false', class: 'tab' + (tab === t[0] ? ' active' : '') + (dis ? ' disabled' : ''), 'aria-disabled': dis ? 'true' : null, text: (i + 1) + '. ' + t[1] });
    }));
    main.appendChild(head);
    main.appendChild(tabs);
    if (sim.status === 'planned') {
      main.appendChild(h('section', { class: 'panel', html: '<h2>実装予定</h2><p>このシミュレーターは次期以降に実装予定です(BACKLOG.md 参照)。概要のみ掲載しています。</p><h3>定義(概要)</h3>' + sim.content.definition }));
      return;
    }
    if (tab === 'learn') return renderLearn(sim, main);
    if (tab === 'quiz') return renderQuiz(sim, main);
    if (changed || !state.input) {
      state.input = Object.assign(defaultInput(sim), D.inputs[sim.id] || {});
    }
    renderSimTab(sim, main);
  }

  function renderSimTab(sim, main) {
    var wrap = h('div', { class: 'sim-grid' });
    var inputPanel = h('section', { class: 'panel input-panel', 'aria-labelledby': 'input-h' });
    var outPanel = h('section', { class: 'sim-out' });
    wrap.appendChild(inputPanel); wrap.appendChild(outPanel);
    main.appendChild(wrap);
    buildInputPanel(sim, inputPanel);
    outPanel.innerHTML =
      '<div class="panel controls-panel">' +
      '<div class="controls" role="group" aria-label="再生操作">' +
      '<button type="button" class="btn" data-act="reset" title="リセット(Home)">リセット</button>' +
      '<button type="button" class="btn" data-act="back" title="1つ戻る(←)">1つ戻る</button>' +
      '<button type="button" class="btn primary" data-act="play" title="再生/一時停止(Space)">再生</button>' +
      '<button type="button" class="btn" data-act="step" title="1ステップ実行(→)">1ステップ</button>' +
      '<button type="button" class="btn" data-act="end" title="最後へ(End)">最後へ</button>' +
      '<label class="speed">速度 <input type="range" min="1" max="10" step="1" id="speed" aria-label="再生速度"></label>' +
      '</div>' +
      '<div class="seek"><input type="range" id="seek" min="0" max="0" value="0" aria-label="ステップ位置"><span id="frame-no" class="frame-no" aria-live="off"></span></div>' +
      '<p id="step-desc" class="step-desc" aria-live="polite"></p>' +
      '</div>' +
      '<div id="errors" class="alert" hidden></div>' +
      '<div class="panel viz-panel"><h2 class="panel-h">可視化</h2><div id="viz" class="viz"></div></div>' +
      '<div class="two-col">' +
      '<div class="panel"><h2 class="panel-h">内部状態</h2><div id="state"></div></div>' +
      '<div class="panel"><h2 class="panel-h">処理ログ <span class="muted small">(クリックでその時点へ)</span></h2><ol id="log" class="log"></ol></div>' +
      '</div>' +
      '<div class="panel"><h2 class="panel-h">計算結果</h2><div id="result"></div></div>' +
      '<div class="panel"><h2 class="panel-h">検証(可視化と参照実装の一致)</h2><div id="verify"></div></div>';
    $('#speed').value = player.speed;
    $('#speed').addEventListener('input', function (e) { player.setSpeed(e.target.value); D.settings.speed = player.speed; persist(); });
    $('#seek').addEventListener('input', function (e) { player.pause(true); player.seek(e.target.value); });
    outPanel.querySelector('.controls').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b) return;
      act(b.getAttribute('data-act'));
    });
    $('#log').addEventListener('click', function (e) {
      var li = e.target.closest('li[data-i]');
      if (li) { player.pause(true); player.seek(Number(li.getAttribute('data-i'))); }
    });
    execute(true);
  }

  function act(a) {
    if (!state.out || !state.out.ok) return;
    if (a === 'reset') player.reset();
    else if (a === 'back') player.back();
    else if (a === 'play') player.toggle();
    else if (a === 'step') { player.pause(true); player.step(); }
    else if (a === 'end') player.end();
  }

  /* ----- 入力フォーム ----- */
  function buildInputPanel(sim, panel) {
    panel.innerHTML = '';
    panel.appendChild(h('h2', { class: 'panel-h', id: 'input-h', text: '入力条件' }));
    // サンプル / マイデータ
    var sel = h('select', { id: 'preset', 'aria-label': '入力データの選択' });
    function fillPresets() {
      sel.innerHTML = '';
      var src = describeSource(sim, state.input);
      sel.appendChild(h('option', { value: '', text: src.kind === 'edited' ? '(編集中の入力)' : '選択してください' }));
      var g1 = h('optgroup', { label: 'サンプル(組み込み・読み取り専用)' });
      sim.samples.forEach(function (s, i) { g1.appendChild(h('option', { value: 's' + i, text: '[サンプル] ' + s.name })); });
      sel.appendChild(g1);
      var ps = D.presets[sim.id] || [];
      var g2 = h('optgroup', { label: 'マイデータ(あなたが保存した入力)' });
      if (!ps.length) g2.appendChild(h('option', { value: '', disabled: true, text: '(保存したデータはありません)' }));
      ps.forEach(function (p, i) { g2.appendChild(h('option', { value: 'u' + i, text: '[マイデータ] ' + p.name })); });
      sel.appendChild(g2);
      sel.value = src.key;
      var badge = $('#src-badge', panel);
      if (badge) {
        badge.textContent = src.kind === 'sample' ? 'サンプルデータを表示中' : src.kind === 'user' ? 'マイデータ「' + src.name + '」を表示中' : 'ユーザー入力(未保存の編集)';
        badge.className = 'src-badge ' + src.kind;
      }
      $('#del-preset', panel).disabled = src.kind !== 'user';
    }
    sel.addEventListener('change', function () {
      var v = sel.value;
      if (!v) return;
      var inp = v.charAt(0) === 's' ? sim.samples[Number(v.slice(1))].input : D.presets[sim.id][Number(v.slice(1))].input;
      setInput(sim, Object.assign(defaultInput(sim), inp), true);
    });
    panel.appendChild(h('label', { class: 'field' }, [h('span', { class: 'field-label', text: 'データの選択' }), sel]));
    panel.appendChild(h('p', { id: 'src-badge', class: 'src-badge' }));

    var form = h('form', { class: 'fields', novalidate: true, onsubmit: function (e) { e.preventDefault(); } });
    sim.fields.forEach(function (f) {
      var id = 'in-' + f.key, ctrl;
      var val = state.input[f.key];
      if (f.type === 'select') {
        ctrl = h('select', { id: id }, f.options.map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
        ctrl.value = String(val);
      } else if (f.type === 'textarea') {
        ctrl = h('textarea', { id: id, rows: f.rows || 4, class: f.mono ? 'mono' : null, spellcheck: 'false' });
        ctrl.value = val == null ? '' : String(val);
      } else if (f.type === 'checkbox') {
        ctrl = h('input', { id: id, type: 'checkbox' });
        ctrl.checked = !!val;
      } else {
        ctrl = h('input', { id: id, type: f.type === 'number' ? 'number' : 'text', min: f.min, max: f.max, autocomplete: 'off', spellcheck: 'false' });
        ctrl.value = val == null ? '' : String(val);
      }
      ctrl.setAttribute('data-key', f.key);
      var onCh = function () {
        var v = f.type === 'checkbox' ? ctrl.checked : ctrl.value;
        if (f.number) v = v === '' ? '' : Number(v);
        state.input[f.key] = v;
        updateVisibility();
        fillPresets();
        if (f.type === 'select' || f.type === 'checkbox') runNow(); else runLater();
      };
      ctrl.addEventListener(f.type === 'select' || f.type === 'checkbox' ? 'change' : 'input', onCh);
      var row = f.type === 'checkbox'
        ? h('div', { class: 'field check', 'data-field': f.key }, [ctrl, h('label', { for: id, text: f.label })])
        : h('div', { class: 'field', 'data-field': f.key }, [h('label', { for: id, class: 'field-label', text: f.label }), ctrl]);
      if (f.help) row.appendChild(h('p', { class: 'help', text: f.help }));
      if (f.actions) row.appendChild(h('div', { class: 'field-actions' }, f.actions.map(function (a) {
        return h('button', { type: 'button', class: 'btn small', text: a.label, onclick: function () { setInput(sim, a.apply(Object.assign({}, state.input)), true); } });
      })));
      form.appendChild(row);
    });
    panel.appendChild(form);
    function updateVisibility() {
      sim.fields.forEach(function (f) { var el = form.querySelector('[data-field="' + f.key + '"]'); if (el) el.hidden = f.showIf ? !f.showIf(state.input) : false; });
    }
    updateVisibility();

    var nameIn = h('input', { type: 'text', id: 'preset-name', maxlength: '60', placeholder: '保存名(例: 研修用データ1)', 'aria-label': 'マイデータの保存名' });
    var save = h('button', { type: 'button', class: 'btn small', text: 'マイデータとして保存', onclick: function () {
      var name = nameIn.value.trim();
      if (!name) { toast('保存名を入力してください。', 'error'); nameIn.focus(); return; }
      if (!state.out || !state.out.ok) { toast('入力にエラーがあるため保存できません。', 'error'); return; }
      var ps = D.presets[sim.id] = D.presets[sim.id] || [];
      var ex = ps.filter(function (p) { return p.name === name; })[0];
      if (ex) { ex.input = Object.assign({}, state.input); ex.createdAt = new Date().toISOString(); }
      else { if (ps.length >= 50) { toast('マイデータは1シミュレーターにつき50件までです。', 'error'); return; } ps.push({ name: name, input: Object.assign({}, state.input), createdAt: new Date().toISOString() }); }
      persist(); nameIn.value = ''; fillPresets();
      toast('マイデータ「' + name + '」を' + (ex ? '上書き' : '') + '保存しました。');
    } });
    var del = h('button', { type: 'button', class: 'btn small danger', id: 'del-preset', text: '選択中のマイデータを削除', onclick: function () {
      var src = describeSource(sim, state.input);
      if (src.kind !== 'user') return;
      if (del.getAttribute('data-confirm') !== '1') {
        del.setAttribute('data-confirm', '1'); del.textContent = 'もう一度押すと削除(元に戻すにはバックアップから復元)';
        setTimeout(function () { del.removeAttribute('data-confirm'); del.textContent = '選択中のマイデータを削除'; }, 4000);
        return;
      }
      store.backup('マイデータ「' + src.name + '」削除前の自動バックアップ');
      D.presets[sim.id].splice(Number(src.key.slice(1)), 1);
      persist(); del.removeAttribute('data-confirm'); del.textContent = '選択中のマイデータを削除';
      fillPresets(); toast('マイデータ「' + src.name + '」を削除しました(削除前の状態はバックアップ済み)。');
    } });
    var reset = h('button', { type: 'button', class: 'btn small', text: '最初のサンプルに戻す', onclick: function () { setInput(sim, defaultInput(sim), true); } });
    panel.appendChild(h('div', { class: 'preset-box' }, [h('div', { class: 'row' }, [nameIn, save]), h('div', { class: 'row' }, [del, reset])]));
    panel._fillPresets = fillPresets;
    fillPresets();
  }

  function setInput(sim, input, rebuild) {
    state.input = input;
    if (rebuild) buildInputPanel(sim, $('.input-panel'));
    runNow();
  }

  var runLater = U.debounce(function () { runNow(); }, 350);
  function runNow() { execute(false); }

  /** 入力条件で処理を実行し、フレームを再生器に読み込む */
  function execute(restorePosition) {
    var sim = state.sim;
    if (!sim || !$('#viz')) return;
    var out;
    try { out = sim.logic.run(state.input); }
    catch (e) { out = { ok: false, errors: ['内部エラーが発生しました: ' + e.message + '(入力を見直すか、不具合として報告してください)'] }; }
    state.out = out;
    var err = $('#errors');
    if (!out.ok) {
      player.load([], 0);
      err.hidden = false;
      err.innerHTML = '<strong>入力エラー</strong><ul>' + out.errors.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul>';
      $('#viz').innerHTML = '<p class="muted">入力を修正すると可視化が表示されます。</p>';
      $('#state').innerHTML = ''; $('#log').innerHTML = ''; $('#result').innerHTML = ''; $('#verify').innerHTML = '';
      $('#step-desc').textContent = '';
      $('#frame-no').textContent = '0 / 0';
      setControlsEnabled(false);
      return;
    }
    err.hidden = true; err.innerHTML = '';
    D.inputs[sim.id] = Object.assign({}, state.input);
    if (!restorePosition) D.positions[sim.id] = 0;
    persist();
    setControlsEnabled(true);
    // 検証
    try { state.verify = sim.logic.verify(state.input, out); }
    catch (e) { state.verify = { ok: false, checks: [{ label: '検証処理でエラー: ' + e.message, ok: false, expected: '-', actual: '-' }] }; }
    renderVerify();
    $('#result').innerHTML = U.kvTable(sim.resultRows(out, state.input));
    // ログ
    var log = $('#log');
    log.innerHTML = '';
    var frag = document.createDocumentFragment();
    state.logItems = out.frames.map(function (f, i) {
      var li = document.createElement('li');
      li.setAttribute('data-i', i);
      li.textContent = f.desc;
      frag.appendChild(li);
      return li;
    });
    log.appendChild(frag);
    var seek = $('#seek');
    seek.max = out.frames.length - 1;
    var pos = restorePosition ? (D.positions[sim.id] || 0) : 0;
    player.load(out.frames, Math.min(pos, out.frames.length - 1));
  }

  function setControlsEnabled(on) {
    document.querySelectorAll('.controls button, #seek').forEach(function (b) { b.disabled = !on; });
  }

  function renderVerify() {
    var v = state.verify;
    $('#verify').innerHTML = '<p class="verify-sum ' + (v.ok ? 'ok' : 'ng') + '">' + (v.ok ? '一致: 可視化の最終状態・計算結果は、独立した参照実装の結果と一致しています。' : '不一致: 参照実装と結果が異なります。不具合の可能性があります(入力条件を添えて報告してください)。') + '</p>' +
      '<table class="data-table"><thead><tr><th>検証項目</th><th>期待値(参照)</th><th>実際の値</th><th>判定</th></tr></thead><tbody>' +
      v.checks.map(function (c) { return '<tr><td>' + esc(c.label) + '</td><td class="mono">' + esc(c.expected) + '</td><td class="mono">' + esc(c.actual) + '</td><td class="' + (c.ok ? 'ok' : 'ng') + '">' + (c.ok ? '一致' : '不一致') + '</td></tr>'; }).join('') + '</tbody></table>';
  }

  function onPlayerChange(ev) {
    var playBtn = document.querySelector('.controls [data-act="play"]');
    if (playBtn) { playBtn.textContent = ev.playing ? '一時停止' : '再生'; playBtn.setAttribute('aria-pressed', ev.playing ? 'true' : 'false'); }
    if (!state.out || !state.out.ok || !ev.total) return;
    var f = player.current();
    var r;
    try { r = state.sim.render(f, state.out, state.input); }
    catch (e) { r = { viz: '<p class="alert">描画中にエラーが発生しました: ' + esc(e.message) + '</p>', state: [] }; }
    $('#viz').innerHTML = r.viz;
    $('#state').innerHTML = U.kvTable(r.state.map(function (x) { return [x[0], String(x[1])]; }));
    $('#step-desc').textContent = f.desc;
    $('#frame-no').textContent = 'ステップ ' + (ev.index + 1) + ' / ' + ev.total;
    $('#seek').value = ev.index;
    var prev = document.querySelector('#log li.cur');
    if (prev) prev.classList.remove('cur');
    var li = state.logItems[ev.index];
    if (li) {
      li.classList.add('cur');
      var log = $('#log');
      var top = li.offsetTop - log.offsetTop;
      if (top < log.scrollTop || top > log.scrollTop + log.clientHeight - li.offsetHeight) log.scrollTop = Math.max(0, top - log.clientHeight / 2);
    }
    var bBack = document.querySelector('.controls [data-act="back"]'), bStep = document.querySelector('.controls [data-act="step"]');
    if (bBack) bBack.disabled = ev.index === 0;
    if (bStep) bStep.disabled = ev.index >= ev.total - 1;
    savePosition();
  }

  /* ----- 解説 ----- */
  function renderLearn(sim, main) {
    var c = sim.content;
    var sec = h('section', { class: 'panel learn' });
    sec.innerHTML = '<h2>定義</h2>' + c.definition + '<h2>原理・仕組み</h2>' + c.principle + '<h2>具体例</h2>' + c.example + (c.points ? '<h2>注意点・発展</h2>' + c.points : '') +
      '<h2>試してみる</h2><p>次のサンプルをシミュレーションで実行できます。</p><ul class="sample-links">' +
      sim.samples.map(function (s, i) { return '<li><a href="#" data-sample="' + i + '">' + esc(s.name) + '</a></li>'; }).join('') + '</ul>';
    sec.addEventListener('click', function (e) {
      var a = e.target.closest('a[data-sample]');
      if (!a) return;
      e.preventDefault();
      state.input = Object.assign(defaultInput(sim), sim.samples[Number(a.getAttribute('data-sample'))].input);
      D.inputs[sim.id] = Object.assign({}, state.input); D.positions[sim.id] = 0; persist();
      location.hash = '#/sim/' + sim.id + '/sim';
    });
    main.appendChild(sec);
  }

  /* ----- 確認問題 ----- */
  function renderQuiz(sim, main) {
    var qs = sim.content.quiz, rec = D.quiz[sim.id] = D.quiz[sim.id] || {};
    var sec = h('section', { class: 'panel quiz' });
    var score = h('p', { class: 'quiz-score' });
    function updateScore() {
      var sc = quizScore(sim), answered = Object.keys(rec).length;
      score.textContent = '正解 ' + sc.correct + ' / ' + sc.total + ' 問(解答済み ' + answered + ' 問)';
    }
    sec.appendChild(h('h2', { text: '確認問題' }));
    sec.appendChild(score);
    qs.forEach(function (q, qi) {
      var name = 'q-' + sim.id + '-' + qi;
      var fb = h('div', { class: 'feedback', 'aria-live': 'polite' });
      var fs = h('fieldset', { class: 'question' }, [h('legend', { text: '問' + (qi + 1) + '. ' + q.q })].concat(q.choices.map(function (c, ci) {
        var id = name + '-' + ci;
        return h('div', { class: 'choice' }, [h('input', { type: 'radio', name: name, id: id, value: String(ci) }), h('label', { for: id, text: String.fromCharCode(65 + ci) + '. ' + c })]);
      })));
      var btn = h('button', { type: 'button', class: 'btn', text: '解答する', onclick: function () {
        var chosen = fs.querySelector('input:checked');
        if (!chosen) { fb.className = 'feedback warn'; fb.textContent = '選択肢を選んでから解答してください。'; return; }
        var ci = Number(chosen.value);
        rec[qi] = { choice: ci, correct: ci === q.answer, at: new Date().toISOString() };
        persist(); show(); updateScore(); renderNav();
      } });
      function show() {
        var r = rec[qi];
        if (!r) { fb.className = 'feedback'; fb.innerHTML = ''; return; }
        var radio = fs.querySelector('input[value="' + r.choice + '"]');
        if (radio) radio.checked = true;
        fs.querySelectorAll('.choice').forEach(function (el, ci) { el.classList.toggle('correct', ci === q.answer); el.classList.toggle('wrong', ci === r.choice && !r.correct); });
        fb.className = 'feedback ' + (r.correct ? 'ok' : 'ng');
        fb.innerHTML = '<strong>' + (r.correct ? '正解' : '不正解(正解は ' + String.fromCharCode(65 + q.answer) + ')') + '</strong> ' + q.explain;
      }
      fs.appendChild(h('div', { class: 'q-actions' }, [btn]));
      fs.appendChild(fb);
      sec.appendChild(fs);
      show();
    });
    sec.appendChild(h('div', { class: 'q-actions' }, [h('button', { type: 'button', class: 'btn small', text: 'この分野の解答記録をリセット', onclick: function () {
      D.quiz[sim.id] = {}; persist(); route();
    } })]));
    updateScore();
    main.appendChild(sec);
  }

  /* ================= データ管理 ================= */
  function renderData() {
    var main = $('#main');
    main.innerHTML = '';
    var sec = h('section', { class: 'page' });
    var nPresets = Object.keys(D.presets).reduce(function (s, k) { return s + D.presets[k].length; }, 0);
    var nQuiz = Object.keys(D.quiz).reduce(function (s, k) { return s + Object.keys(D.quiz[k]).length; }, 0);
    var size = 0; try { size = (localStorage.getItem(CSL.storage.KEY) || '').length + (localStorage.getItem(CSL.storage.BACKUP_KEY) || '').length; } catch (e) { size = 0; }
    sec.innerHTML = '<h1>データ管理</h1>' +
      '<p class="lead">入力条件・マイデータ・確認問題の記録・設定は、このブラウザの localStorage にのみ保存されます。外部サーバーへの送信や外部 AI API の利用は一切ありません。</p>' +
      (store.available ? '' : '<p class="alert">ブラウザへの保存ができない状態です(プライベートモード等)。作業結果はエクスポートで保存してください。</p>') +
      (store.loadError ? '<p class="alert">' + esc(store.loadError) + '</p>' : '') +
      '<h2>現在のデータ</h2>' + U.kvTable([['マイデータ(保存した入力)', nPresets + ' 件'], ['確認問題の解答記録', nQuiz + ' 問'], ['最終更新', U.fmtDate(D.updatedAt)], ['使用容量(目安)', Math.ceil(size / 1024) + ' KB']]) +
      '<p class="muted">区別: 「サンプル」はアプリに組み込まれた読み取り専用の例です。「マイデータ」はあなたが保存した入力で、エクスポート対象になります。</p>' +
      '<h2>エクスポート(バックアップファイルの作成)</h2><p><button type="button" class="btn primary" id="export">JSON ファイルをダウンロード</button></p>' +
      '<h2>インポート(復元)</h2><p>エクスポートした JSON ファイルを読み込みます。読み込む前の状態は自動的にバックアップされます。</p>' +
      '<div class="row"><label>読み込み方法 <select id="import-mode"><option value="replace">置き換え(現在のデータを置き換える)</option><option value="merge">統合(マイデータと解答記録を追加する)</option></select></label>' +
      '<input type="file" id="import-file" accept="application/json,.json" aria-label="インポートするファイル"></div>' +
      '<h2>自動バックアップ(直近5世代)</h2><p class="muted">インポート・削除・初期化・復元の直前に自動で作成されます。</p><div id="backups"></div>' +
      '<h2>全データの初期化</h2><p>すべての保存データを消去し、初期状態に戻します(直前の状態は自動バックアップされます)。</p><p><button type="button" class="btn danger" id="clear">全データを初期化</button></p>';
    main.appendChild(sec);
    $('#export').addEventListener('click', function () {
      U.download('cs-visual-lab-backup-' + U.timestamp() + '.json', store.exportJson());
      toast('エクスポートしました。');
    });
    $('#import-file').addEventListener('change', function (e) {
      var file = e.target.files[0];
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) { toast('ファイルが大きすぎます(2MB まで)。', 'error'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var r = store.importJson(String(reader.result), $('#import-mode').value);
        if (!r.ok) { toast('インポートできませんでした: ' + r.error, 'error'); e.target.value = ''; return; }
        D = store.get(); applyTheme(); player.setSpeed(D.settings.speed);
        toast('インポートしました' + (r.isSample ? '(サンプル用データファイルです)' : '') + '。直前の状態はバックアップ済みです。');
        state.input = null; renderData(); renderNav();
      };
      reader.onerror = function () { toast('ファイルを読み込めませんでした。', 'error'); };
      reader.readAsText(file, 'utf-8');
    });
    renderBackups();
    var clear = $('#clear');
    clear.addEventListener('click', function () {
      if (clear.getAttribute('data-confirm') !== '1') {
        clear.setAttribute('data-confirm', '1'); clear.textContent = 'もう一度押すと初期化します';
        setTimeout(function () { clear.removeAttribute('data-confirm'); clear.textContent = '全データを初期化'; }, 4000);
        return;
      }
      store.clearAll(); D = store.get(); applyTheme(); state.input = null;
      toast('初期化しました。直前の状態は自動バックアップから復元できます。');
      renderData(); renderNav();
    });
  }
  function renderBackups() {
    var list = store.backups(), box = $('#backups');
    if (!list.length) { box.innerHTML = '<p class="muted">バックアップはまだありません。</p>'; return; }
    box.innerHTML = '<table class="data-table"><thead><tr><th>作成日時</th><th>理由</th><th></th></tr></thead><tbody>' + list.map(function (b, i) {
      return '<tr><td>' + esc(U.fmtDate(b.at)) + '</td><td>' + esc(b.reason) + '</td><td><button type="button" class="btn small" data-restore="' + i + '">この状態に復元</button></td></tr>';
    }).join('') + '</tbody></table>';
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-restore]');
      if (!b) return;
      var r = store.restoreBackup(Number(b.getAttribute('data-restore')));
      if (!r.ok) { toast('復元できませんでした: ' + r.error, 'error'); return; }
      D = store.get(); applyTheme(); state.input = null;
      toast('復元しました(復元前の状態もバックアップ済み)。');
      renderData(); renderNav();
    });
  }

  /* ================= 使い方 ================= */
  function renderHelp() {
    $('#main').appendChild(h('section', { class: 'page', html:
      '<h1>使い方</h1>' +
      '<h2>基本の流れ</h2><ol><li>左の一覧(または検索)からシミュレーターを選びます。</li><li>「入力条件」でサンプルを選ぶか、値を編集します。入力を変えると自動的に再計算されます。</li><li>再生・1ステップ・1つ戻る・リセットで処理過程を追跡し、「内部状態」「処理ログ」「計算結果」を確認します。</li><li>「解説」で定義・原理・具体例を読み、「確認問題」で理解を確かめます。</li></ol>' +
      '<h2>キーボード操作</h2><table class="kv"><tbody><tr><th>Space</th><td>再生 / 一時停止</td></tr><tr><th>→ または L</th><td>1ステップ進む</td></tr><tr><th>← または J</th><td>1つ戻る</td></tr><tr><th>Home または R</th><td>リセット(最初のステップへ)</td></tr><tr><th>End</th><td>最後のステップへ</td></tr><tr><th>1 / 2 / 3</th><td>シミュレーション / 解説 / 確認問題</td></tr><tr><th>/</th><td>検索欄へ移動(Enter で先頭の候補を開く、Esc で消去)</td></tr></tbody></table><p class="muted">入力欄に文字を入力している間はショートカットは無効です(Esc で入力欄から抜けます)。</p>' +
      '<h2>検証表示について</h2><p>各シミュレーターは、画面に表示する処理過程(フレーム)を生成する実装とは別に、標準機能や別の計算方法による<b>参照実装</b>を持ち、実行のたびに結果を照合して「検証」欄に表示します。例: ソートは Array.prototype.sort、サブネットはビット演算を使わない整数除算、SQL は直積と選択による定義どおりの計算(開発時には SQLite とも照合)。</p>' +
      '<h2>データの保存と復元</h2><p>入力・マイデータ・解答記録は自動保存され、ブラウザを閉じても次回に復元されます。別の PC へ移すときやバックアップには「データ管理」のエクスポート/インポートを使います。</p>' +
      '<h2>動作環境</h2><p>Chrome・Edge・Firefox・Safari の最新版。インターネット接続は不要です。index.html をブラウザで開くだけで動作します。</p>'
    }));
  }

  /* ================= キーボード ================= */
  document.addEventListener('keydown', function (e) {
    var t = e.target, tag = t && t.tagName;
    var typing = tag === 'INPUT' && !/^(range|checkbox|radio|button)$/.test(t.type) || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable);
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('#search').focus(); return; }
    if (state.sim && state.sim.status === 'ready') {
      if (e.key === '1' || e.key === '2' || e.key === '3') { location.hash = '#/sim/' + state.sim.id + '/' + ['sim', 'learn', 'quiz'][Number(e.key) - 1]; return; }
    }
    if (!state.sim || state.tab !== 'sim' || !$('#viz')) return;
    var map = { ' ': 'play', 'ArrowRight': 'step', 'l': 'step', 'ArrowLeft': 'back', 'j': 'back', 'Home': 'reset', 'r': 'reset', 'End': 'end' };
    var a = map[e.key];
    if (!a) return;
    if (tag === 'BUTTON' && e.key === ' ') return; // ボタン上の Space はボタン自身の操作
    if (tag === 'INPUT' && t.type === 'range' && /Arrow|Home|End/.test(e.key)) return; // スライダー操作を優先
    e.preventDefault();
    act(a);
  });

  /* ================= 起動 ================= */
  applyTheme();
  if (!location.hash && D.settings.lastSim && CSL.findSim(D.settings.lastSim)) {
    location.replace('#/sim/' + D.settings.lastSim + '/' + (D.settings.lastTab || 'sim'));
  }
  if (store.loadError) toast(store.loadError, 'error');
  route();

  // テスト・デバッグ用の読み取り専用フック
  CSL.app = { state: state, player: player, store: store };
}(CSL));
