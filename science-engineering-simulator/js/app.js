/*
 * app.js  画面制御(一覧・パラメータ入力・計算実行・グラフ・アニメーション・解説・データ管理)
 */
(function () {
  'use strict';
  const SES = window.SES; const R = SES.registry, U = SES.util;
  const $ = (s, el = document) => el.querySelector(s);
  const el = (tag, attrs = {}, ...children) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children) if (c !== null && c !== undefined) e.append(c);
    return e;
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TABS = [
    { id: 'theory', label: '理論と支配方程式' },
    { id: 'assumptions', label: 'モデル化の仮定・条件' },
    { id: 'verification', label: '解析解と数値解の比較' },
    { id: 'limits', label: '誤差・近似・適用限界' },
    { id: 'applications', label: '工学への応用例' },
    { id: 'exercises', label: '考察課題・メモ' },
  ];

  const store = SES.store.createStore((() => { try { return window.localStorage; } catch (e) { return SES.store.memoryStorage(); } })(), R);
  const app = { exp: null, raw: {}, result: null, valid: null, plots: [], anim: { t: 0, playing: false, speed: 1, last: 0 }, runTimer: null, noteTimer: null, listIds: [] };
  window.__SES_APP__ = app; // テスト・デバッグ用

  // ------------------------------------------------------------ 起動
  function init() {
    store.load();
    const st = store.state;
    app.anim.speed = st.settings.animSpeed;
    $('#speed').value = String(app.anim.speed);
    $('#auto-run').checked = st.settings.autoRun;
    applyTheme();
    const catSel = $('#filter-cat');
    for (const c of R.CATEGORIES) if (R.list.some((e) => e.category === c.id)) catSel.append(el('option', { value: c.id, text: c.label }));
    bindEvents();
    const hashId = decodeURIComponent((location.hash.match(/exp=([\w-]+)/) || [])[1] || '');
    const first = R.get(hashId) ? hashId : (st.lastExperiment && R.get(st.lastExperiment) ? st.lastExperiment : R.list[0].id);
    renderList();
    if (window.matchMedia && window.matchMedia('(max-width: 1024px)').matches) toggleSidebar(false);
    selectExperiment(first, { keepTab: true });
    updateStorageStatus();
    flushNotices();
    if (window.ResizeObserver) { let to; new ResizeObserver(() => { clearTimeout(to); to = setTimeout(() => { drawAllPlots(); drawAnim(); }, 80); }).observe($('#plots')); }
    requestAnimationFrame(loop);
  }

  function updateStorageStatus() {
    const s = $('#storage-status');
    if (!store.persistent) { s.textContent = '保存不可:このブラウザでは内部ストレージが使えないため、データはタブを閉じると失われます。エクスポートしてください。'; s.classList.add('warn'); }
    else { s.textContent = store.state.savedAt ? '自動保存済み' : ''; s.classList.remove('warn'); }
  }
  function flushNotices() {
    if (!store.notices.length) return;
    const box = $('#notices');
    for (const n of store.notices.splice(0)) box.append(el('div', { class: 'msg info', text: n }));
  }

  // ------------------------------------------------------------ テーマ
  function resolvedTheme() { const t = store.state.settings.theme; if (t !== 'auto') return t; return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'; }
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', resolvedTheme());
    $('#btn-theme').textContent = 'テーマ:' + { auto: '自動', light: 'ライト', dark: 'ダーク' }[store.state.settings.theme];
    drawAllPlots(); drawAnim();
  }
  function cycleTheme() { const order = ['auto', 'light', 'dark']; store.update((s) => { s.settings.theme = order[(order.indexOf(s.settings.theme) + 1) % 3]; }); applyTheme(); }

  // ------------------------------------------------------------ 一覧(検索・フィルタ・並べ替え)
  const searchIndex = {};
  function plain(html) { return String(html).replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' '); }
  function norm(s) { return String(s).normalize('NFKC').toLowerCase(); }
  function indexText(e) {
    if (!searchIndex[e.id]) {
      const cat = R.CATEGORIES.find((c) => c.id === e.category).label;
      searchIndex[e.id] = norm([e.title, e.summary, e.tags.join(' '), cat, plain(e.theory), e.assumptions.join(' '), plain(e.limits), e.applications.join(' ')].join(' '));
    }
    return searchIndex[e.id];
  }
  function renderList() {
    const q = norm($('#search').value.trim()); const terms = q.split(/\s+/).filter(Boolean);
    const cat = $('#filter-cat').value; const sort = $('#sort').value;
    let items = R.list.filter((e) => (!cat || e.category === cat) && terms.every((t) => indexText(e).includes(t)));
    const recent = store.state.recent;
    const catIdx = (e) => R.CATEGORIES.findIndex((c) => c.id === e.category);
    if (sort === 'title') items.sort((a, b) => a.title.localeCompare(b.title, 'ja'));
    else if (sort === 'category') items.sort((a, b) => catIdx(a) - catIdx(b) || a.order - b.order);
    else if (sort === 'recent') items.sort((a, b) => { const ia = recent.indexOf(a.id), ib = recent.indexOf(b.id); return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) || a.order - b.order; });
    else items.sort((a, b) => a.order - b.order);
    const ul = $('#exp-list'); ul.innerHTML = '';
    app.listIds = items.map((e) => e.id);
    for (const e of items) {
      const catL = R.CATEGORIES.find((c) => c.id === e.category).label;
      let title = esc(e.title);
      for (const t of terms) { const i = norm(e.title).indexOf(t); if (i >= 0 && t.length) { title = esc(e.title.slice(0, i)) + '<mark>' + esc(e.title.slice(i, i + t.length)) + '</mark>' + esc(e.title.slice(i + t.length)); break; } }
      const b = el('button', { role: 'option', 'aria-selected': String(app.exp && app.exp.id === e.id), 'data-id': e.id, html: title + '<span class="cat">' + esc(catL) + '</span>' });
      b.addEventListener('click', () => selectExperiment(e.id));
      ul.append(el('li', {}, b));
    }
    $('#list-count').textContent = items.length + ' / ' + R.list.length + ' 件';
    if (!items.length) ul.append(el('li', { class: 'muted small', style: 'padding:8px', text: '該当する実験がありません。検索語や分野を変更してください。' }));
  }

  // ------------------------------------------------------------ 実験の選択
  function selectExperiment(id, opts = {}) {
    const exp = R.get(id); if (!exp) return;
    stopAnim();
    app.exp = exp; app.result = null;
    const saved = store.state.params[id] || {};
    app.raw = Object.assign(R.defaults(exp), saved);
    store.update((s) => { s.lastExperiment = id; s.recent = [id].concat(s.recent.filter((x) => x !== id)).slice(0, 20); });
    if (location.hash !== '#exp=' + id) history.replaceState(null, '', '#exp=' + id);
    $('#exp-title').textContent = exp.title;
    $('#exp-cat').textContent = R.CATEGORIES.find((c) => c.id === exp.category).label;
    $('#exp-summary').textContent = exp.summary;
    const tags = $('#exp-tags'); tags.innerHTML = ''; for (const t of exp.tags) tags.append(el('span', { class: 'tag', text: t }));
    document.title = exp.title + ' — Science & Engineering Simulator';
    for (const b of document.querySelectorAll('#exp-list button')) b.setAttribute('aria-selected', String(b.dataset.id === id));
    renderPresets(); buildForm(); renderTabs(opts.keepTab ? store.state.tab : store.state.tab || 'theory');
    $('#warnings').innerHTML = '';
    run();
    if (window.matchMedia('(max-width: 1024px)').matches && !opts.keepTab) toggleSidebar(false);
  }

  // ------------------------------------------------------------ 条件セット(プリセット)
  function renderPresets() {
    const sel = $('#preset'); sel.innerHTML = '';
    const g1 = el('optgroup', { label: 'サンプル条件(組込み・変更不可)' });
    app.exp.presets.forEach((p, i) => g1.append(el('option', { value: 'b:' + i, text: (p.demo ? '[観察用] ' : '[サンプル] ') + p.name })));
    sel.append(g1);
    const mine = store.state.presets.filter((p) => p.expId === app.exp.id);
    if (mine.length) {
      const g2 = el('optgroup', { label: '保存した条件' });
      for (const p of mine) g2.append(el('option', { value: 'u:' + p.id, text: (p.origin === 'sample' ? '[サンプル] ' : '[ユーザー] ') + p.name }));
      sel.append(g2);
    }
    updatePresetNote();
  }
  function selectedPreset() {
    const v = $('#preset').value; if (!v) return null;
    if (v.startsWith('b:')) { const p = app.exp.presets[+v.slice(2)]; return p && { kind: 'builtin', name: p.name, params: p.params, note: (p.demo ? '誤差・不安定・近似の破綻を観察するための条件です(検証が「不合格」になるのが正常)。' : '') + (p.note || '') }; }
    const p = store.state.presets.find((x) => x.id === v.slice(2)); return p && { kind: p.origin, id: p.id, name: p.name, params: p.params, note: (p.origin === 'sample' ? 'サンプルデータから読み込んだ条件です。' : '利用者が保存した条件です(' + new Date(p.createdAt).toLocaleString('ja-JP') + ')。') + (p.note ? ' ' + p.note : '') };
  }
  function updatePresetNote() {
    const p = selectedPreset(); $('#preset-note').textContent = p ? (p.note ? (p.kind === 'builtin' ? '説明:' : '') + p.note : '') : '';
    $('#btn-preset-del').disabled = !p || p.kind === 'builtin';
  }
  function applyPreset() {
    const p = selectedPreset(); if (!p) return;
    app.raw = Object.assign(R.defaults(app.exp), p.params);
    persistParams(); buildForm(); run();
  }
  function savePreset() {
    const name = window.prompt('この条件の名前を入力してください(100文字以内)', '');
    if (name === null) return;
    const v = R.validateParams(app.exp, app.raw);
    if (!v.ok) { showParamMsg('入力にエラーがあるため保存できません。', 'error'); return; }
    try { const pr = store.addPreset(app.exp.id, name, v.values); renderPresets(); $('#preset').value = 'u:' + pr.id; updatePresetNote(); showParamMsg('条件「' + pr.name + '」を保存しました。', 'info'); }
    catch (e) { showParamMsg(e.message, 'error'); }
  }
  function deletePreset() {
    const p = selectedPreset(); if (!p || p.kind === 'builtin') return;
    if (!window.confirm('保存した条件「' + p.name + '」を削除しますか?(削除前に自動バックアップを作成します)')) return;
    store.deletePreset(p.id); renderPresets(); showParamMsg('削除しました。データ管理のバックアップから復元できます。', 'info');
  }
  function showParamMsg(text, kind) { const box = $('#param-msg'); box.innerHTML = ''; box.append(el('div', { class: 'msg ' + (kind || ''), text })); }

  // ------------------------------------------------------------ パラメータ入力フォーム
  function isLogSlider(d) { return d.log || (d.min > 0 && d.max / d.min >= 1000); }
  function toSlider(d, v) { if (isLogSlider(d)) return Math.round(1000 * Math.log(v / d.min) / Math.log(d.max / d.min)); return Math.round(1000 * (v - d.min) / (d.max - d.min)); }
  function fromSlider(d, s) {
    let v = isLogSlider(d) ? d.min * Math.pow(d.max / d.min, s / 1000) : d.min + (d.max - d.min) * s / 1000;
    if (d.integer) return Math.round(v);
    const p = Math.pow(10, Math.floor(Math.log10(Math.abs(v) || 1)) - 2); v = Math.round(v / p) * p; return Number(v.toPrecision(4));
  }
  function buildForm() {
    const form = $('#param-form'); form.innerHTML = ''; $('#param-msg').innerHTML = '';
    for (const d of app.exp.params) {
      const id = 'p-' + d.key;
      const lab = el('label', { for: id, class: 'plabel' }, el('span', { text: d.label }), el('span', { class: 'sym', text: (d.symbol ? d.symbol : '') + (d.unit ? ' [' + d.unit + ']' : '') }));
      const wrap = el('div', { class: 'param', 'data-key': d.key });
      wrap.append(lab);
      let inputs;
      if (d.type === 'select') {
        const s = el('select', { id }); for (const o of d.options) s.append(el('option', { value: o.value, text: o.label }));
        s.value = app.raw[d.key]; s.addEventListener('change', () => onParam(d.key, s.value));
        inputs = el('div', { class: 'pinputs single' }, s);
      } else if (d.type === 'bool') {
        const c = el('input', { id, type: 'checkbox' }); c.checked = !!app.raw[d.key]; c.addEventListener('change', () => onParam(d.key, c.checked));
        inputs = el('div', { class: 'pinputs single' }, c);
      } else {
        const num = el('input', { id, type: 'number', step: 'any', min: d.min, max: d.max, inputmode: 'decimal', 'aria-describedby': id + '-err' });
        num.value = app.raw[d.key];
        const rng = el('input', { type: 'range', min: 0, max: 1000, step: 1, 'aria-label': d.label + '(スライダー)', tabindex: '-1' });
        if (Number.isFinite(+app.raw[d.key])) rng.value = toSlider(d, +app.raw[d.key]);
        num.addEventListener('input', () => { const v = num.value; if (v !== '' && Number.isFinite(+v)) rng.value = toSlider(d, +v); onParam(d.key, v); });
        rng.addEventListener('input', () => { const v = fromSlider(d, +rng.value); num.value = v; onParam(d.key, v); });
        inputs = el('div', { class: 'pinputs' }, rng, num);
      }
      wrap.append(inputs, el('div', { class: 'perr', id: id + '-err', role: 'alert' }));
      if (d.help) wrap.append(el('div', { class: 'muted small', text: d.help }));
      form.append(wrap);
    }
    updateVisibility(); validateAndShow();
  }
  function updateVisibility() {
    const v = R.validateParams(app.exp, app.raw).values;
    for (const d of app.exp.params) { const w = document.querySelector('.param[data-key="' + d.key + '"]'); if (w) w.hidden = !R.isVisible(d, v); }
  }
  function validateAndShow() {
    const v = R.validateParams(app.exp, app.raw); app.valid = v;
    for (const d of app.exp.params) {
      const e = $('#p-' + d.key + '-err'); const inp = $('#p-' + d.key); const msg = v.errors[d.key] || '';
      if (e) e.textContent = msg; if (inp) { inp.classList.toggle('invalid', !!msg); inp.setAttribute('aria-invalid', String(!!msg)); }
    }
    $('#btn-run').disabled = !v.ok;
    return v;
  }
  function onParam(key, value) {
    app.raw[key] = value; updateVisibility();
    const v = validateAndShow();
    if (v.ok) persistParams();
    if (v.ok && $('#auto-run').checked) { clearTimeout(app.runTimer); app.runTimer = setTimeout(run, 300); }
    else if (!v.ok) $('#run-status').textContent = '入力エラーがあるため計算していません。赤枠の項目を修正してください。';
  }
  function persistParams() {
    const v = R.validateParams(app.exp, app.raw); if (!v.ok) return;
    store.update((s) => { s.params[app.exp.id] = v.values; }); updateStorageStatus();
  }

  // ------------------------------------------------------------ 計算
  function run() {
    clearTimeout(app.runTimer);
    const v = validateAndShow();
    if (!v.ok) { $('#run-status').textContent = '入力エラーがあるため計算していません。'; return; }
    $('#run-status').textContent = '計算中…';
    const exp = app.exp;
    setTimeout(() => {
      if (exp !== app.exp) return;
      const t0 = performance.now(); let res;
      try { res = exp.compute(v.values); }
      catch (e) { $('#run-status').textContent = ''; renderWarnings(v.warnings, [], e); return; }
      const ms = performance.now() - t0;
      app.result = res; app.params = v.values;
      $('#run-status').textContent = '計算完了(' + ms.toFixed(0) + ' ms、' + new Date().toLocaleTimeString('ja-JP') + ')';
      renderWarnings(v.warnings, res.warnings || []);
      renderMetrics(); renderPlots();
      app.anim.t = 0; app.anim.duration = res.anim ? res.anim.duration : 0; drawAnim(); updateTimeUI();
      if (store.state.tab === 'verification') renderTabBody('verification');
    }, 10);
  }
  function renderWarnings(w1, w2, err) {
    const box = $('#warnings'); box.innerHTML = '';
    if (err) box.append(el('div', { class: 'msg error', text: '計算できませんでした:' + err.message }));
    for (const w of w1.concat(w2)) box.append(el('div', { class: 'msg', text: '注意:' + w }));
  }
  function renderMetrics() {
    const box = $('#metrics'); box.innerHTML = '';
    for (const m of app.result.metrics || []) box.append(el('div', { class: 'metric' }, el('div', { class: 'k', text: m.label }), el('div', {}, el('span', { class: 'v', text: U.fmt(m.value) }), el('span', { class: 'u', text: m.unit && m.unit !== '—' ? m.unit : '' }))));
    const ch = app.result.checks || []; const judged = ch.filter((c) => c.pass !== null);
    const pass = judged.filter((c) => c.pass).length; const cs = $('#check-summary'); cs.innerHTML = '';
    if (ch.length) {
      cs.append(el('span', { text: '解析解・参照解との比較:' }), el('span', { class: pass === judged.length ? 'badge-ok' : 'badge-ng', text: pass + ' / ' + judged.length + ' 項目が許容値以内' }));
      const a = el('button', { class: 'btn', style: 'margin-left:10px', text: '詳細を見る', onclick: () => { selectTab('verification'); $('#doc-tabs').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
      cs.append(a);
    }
  }

  // ------------------------------------------------------------ グラフ
  function renderPlots() {
    const box = $('#plots'); box.innerHTML = ''; app.plots = [];
    for (const spec of app.result.plots || []) {
      const base = el('canvas', { role: 'img', 'aria-label': spec.title || 'グラフ' });
      const over = el('canvas', { 'aria-hidden': 'true' });
      const readout = el('span', { class: 'mono', text: ' ' });
      const png = el('button', { class: 'btn', text: '画像保存', title: 'このグラフをPNG画像で保存' });
      const card = el('div', { class: 'plot' }, el('div', { class: 'pwrap' }, base, over), el('div', { class: 'pfoot' }, readout, png));
      box.append(card);
      const P = { spec, base, over, readout };
      app.plots.push(P);
      over.addEventListener('mousemove', (ev) => { const r = over.getBoundingClientRect(); const d = SES.plot.toData(base, ev.clientX - r.left, ev.clientY - r.top); readout.textContent = d ? 'x = ' + U.fmt(d.x, 5) + ',  y = ' + U.fmt(d.y, 5) : ' '; });
      over.addEventListener('mouseleave', () => { readout.textContent = ' '; });
      png.addEventListener('click', () => { base.toBlob((b) => download(b, 'ses_' + app.exp.id + '_' + (spec.id || 'plot') + '_' + stamp() + '.png')); });
    }
    drawAllPlots();
  }
  function drawAllPlots() { for (const P of app.plots) { SES.plot.render(P.base, P.spec); drawOverlay(P); } }
  function drawOverlay(P) {
    const c = P.over; const dpr = window.devicePixelRatio || 1; const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    const f = P.base._xform; if (!P.spec.timeCursor || !f || !app.result || !app.result.anim) return;
    const x = f.ox + (app.anim.t - f.X0) / (f.X1 - f.X0) * f.pw; if (x < f.ox || x > f.ox + f.pw) return;
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent'); ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(x, f.oy); ctx.lineTo(x, f.oy + f.ph); ctx.stroke();
  }

  // ------------------------------------------------------------ アニメーション
  function drawAnim() {
    const c = $('#anim'); if (!c) return; const dpr = window.devicePixelRatio || 1; const w = c.clientWidth, h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const ctx = c.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!app.result || !app.result.anim) { SES.draw.clear(ctx, w, h); SES.draw.text(ctx, 'この実験にはアニメーションがありません', 12, 12, SES.draw.colors()); return; }
    try { app.result.anim.draw(ctx, w, h, app.anim.t); } catch (e) { SES.draw.clear(ctx, w, h); SES.draw.text(ctx, '描画エラー:' + e.message, 12, 12, SES.draw.colors()); }
  }
  function updateTimeUI() {
    const d = app.anim.duration || 0; $('#time-slider').value = d ? Math.round(1000 * app.anim.t / d) : 0;
    $('#time-label').textContent = (app.result && app.result.anim && app.result.anim.timeLabel) ? app.result.anim.timeLabel(app.anim.t) : 't = ' + app.anim.t.toFixed(3) + ' s';
    $('#btn-play').textContent = app.anim.playing ? '一時停止' : '再生';
    for (const P of app.plots) drawOverlay(P);
  }
  function togglePlay() { if (!app.result || !app.result.anim) return; app.anim.playing = !app.anim.playing; app.anim.last = performance.now(); if (app.anim.playing && app.anim.t >= app.anim.duration) app.anim.t = 0; updateTimeUI(); }
  function stopAnim() { app.anim.playing = false; }
  function loop(now) {
    if (app.anim.playing && app.result && app.result.anim) {
      const dtReal = Math.min(0.1, (now - app.anim.last) / 1000); app.anim.last = now;
      const rate = app.result.anim.rate || 1; // 実時間1秒あたりのシミュレーション時間
      app.anim.t += dtReal * app.anim.speed * rate;
      if (app.anim.t > app.anim.duration) app.anim.t = app.result.anim.loop === false ? app.anim.duration : 0;
      drawAnim(); updateTimeUI();
    }
    requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------ 解説タブ
  function renderTabs(active) {
    const box = $('#doc-tabs'); box.innerHTML = '';
    TABS.forEach((t, i) => {
      const b = el('button', { role: 'tab', id: 'tab-' + t.id, 'aria-selected': 'false', 'aria-controls': 'doc-body', tabindex: '-1', text: (i + 1) + '. ' + t.label });
      b.addEventListener('click', () => selectTab(t.id));
      b.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') { const j = (i + (ev.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length; selectTab(TABS[j].id); $('#tab-' + TABS[j].id).focus(); ev.preventDefault(); } });
      box.append(b);
    });
    selectTab(TABS.some((t) => t.id === active) ? active : 'theory');
  }
  function selectTab(id) {
    for (const b of document.querySelectorAll('#doc-tabs button')) { const on = b.id === 'tab-' + id; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    $('#doc-body').setAttribute('aria-labelledby', 'tab-' + id);
    if (store.state.tab !== id) store.update((s) => { s.tab = id; });
    renderTabBody(id);
  }
  function list(items) { return '<ul>' + items.map((x) => '<li>' + x + '</li>').join('') + '</ul>'; }
  function renderTabBody(id) {
    const e = app.exp; const body = $('#doc-body');
    if (id === 'theory') body.innerHTML = e.theory;
    else if (id === 'assumptions') {
      const rows = e.params.map((d) => '<tr><td>' + esc(d.label) + '</td><td class="mono">' + esc(d.symbol || '—') + '</td><td>' + esc(d.unit || '—') + '</td><td class="num">' + (d.type === 'number' ? esc(U.fmt(d.min)) + ' 〜 ' + esc(U.fmt(d.max)) : '選択') + '</td><td class="num">' + esc(d.type === 'select' ? (d.options.find((o) => o.value === d.default) || {}).label : U.fmt(d.default)) + '</td></tr>').join('');
      body.innerHTML = '<h4>モデル化の仮定</h4>' + list(e.assumptions) +
        '<h4>初期条件・境界条件</h4><div class="cond"><div class="h">初期条件</div><div class="mono">' + e.conditions.initial + '</div></div><div class="cond"><div class="h">境界条件</div><div class="mono">' + e.conditions.boundary + '</div></div>' +
        '<h4>パラメータと単位(入力範囲)</h4><table class="tbl"><thead><tr><th>項目</th><th>記号</th><th>単位</th><th class="num">範囲</th><th class="num">既定値</th></tr></thead><tbody>' + rows + '</tbody></table>';
    } else if (id === 'verification') {
      let html = e.verification;
      const ch = app.result && app.result.checks;
      if (ch && ch.length) {
        html += '<h4>現在の条件での検証結果</h4><table class="tbl"><thead><tr><th>検証項目</th><th class="num">解析解・参照値</th><th class="num">数値解</th><th class="num">誤差</th><th class="num">許容値</th><th>判定</th><th>備考</th></tr></thead><tbody>' +
          ch.map((c) => '<tr><td>' + esc(c.label) + '</td><td class="num">' + esc(U.fmt(c.analytic, 6)) + '</td><td class="num">' + esc(U.fmt(c.numeric, 6)) + '</td><td class="num">' + esc(U.fmt(c.error, 3)) + (c.kind === 'rel' && c.analytic !== null ? '(相対)' : '') + '</td><td class="num">' + esc(U.fmt(c.tol, 3)) + '</td><td class="' + (c.pass === null ? '' : c.pass ? 'pass' : 'fail') + '">' + (c.pass === null ? '保留' : c.pass ? '合格' : '不合格') + '</td><td class="small">' + esc(c.note || '') + '</td></tr>').join('') + '</tbody></table>' +
          '<p class="muted small">「不合格」は計算の誤りではなく、選んだ解法・刻み幅では許容値を満たさないことを示します。条件を変えて原因を考察してください。</p>';
      }
      body.innerHTML = html;
    } else if (id === 'limits') body.innerHTML = e.limits;
    else if (id === 'applications') body.innerHTML = '<h4>実際の工学への応用例</h4>' + list(e.applications);
    else if (id === 'exercises') {
      body.innerHTML = '<h4>考察課題</h4><ol>' + e.exercises.map((x) => '<li>' + x + '</li>').join('') + '</ol>';
      const ta = el('textarea', { id: 'notes', 'aria-label': '考察メモ', placeholder: '考察・気づき・結果の記録(自動保存されます。データ管理からエクスポートできます)' });
      ta.value = store.state.notes[e.id] || '';
      const stat = el('span', { class: 'muted small' });
      ta.addEventListener('input', () => { clearTimeout(app.noteTimer); stat.textContent = '入力中…'; app.noteTimer = setTimeout(() => { store.update((s) => { if (ta.value) s.notes[e.id] = ta.value.slice(0, 20000); else delete s.notes[e.id]; }); stat.textContent = '保存しました(' + new Date().toLocaleTimeString('ja-JP') + ')'; }, 500); });
      body.append(el('div', { class: 'notes-area' }, el('h4', { text: '考察メモ(利用者データ)' }), ta, stat));
    }
  }

  // ------------------------------------------------------------ 出力
  function stamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); }
  function download(blob, name) { const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); }
  function csvCell(v) { if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''; const s = String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function exportCSV() {
    if (!app.result || !app.result.table) return;
    const tb = app.result.table; const lines = [tb.columns.map(csvCell).join(',')];
    for (const r of tb.rows) lines.push(r.map(csvCell).join(','));
    download(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }), 'ses_' + app.exp.id + '_' + stamp() + '.csv');
  }

  // ------------------------------------------------------------ データ管理ダイアログ
  function dataMsg(text, kind) { const box = $('#data-msg'); box.innerHTML = ''; for (const t of [].concat(text)) box.append(el('div', { class: 'msg ' + (kind || 'info'), text: t })); }
  function renderBackups() {
    const tb = $('#backup-table tbody'); tb.innerHTML = '';
    const bs = store.listBackups();
    if (!bs.length) tb.append(el('tr', {}, el('td', { colspan: 5, class: 'muted', text: 'バックアップはまだありません。' })));
    for (const b of bs) {
      const restore = el('button', { class: 'btn', text: '復元', onclick: () => { if (!confirm(new Date(b.createdAt).toLocaleString('ja-JP') + ' のバックアップに戻しますか?(現在のデータは自動でバックアップされます)')) return; try { store.restoreBackup(b.id); afterDataChange(); dataMsg('復元しました。'); } catch (e) { dataMsg(e.message, 'error'); } } });
      const del = el('button', { class: 'btn', text: '削除', onclick: () => { if (!confirm('このバックアップを削除しますか?この操作は元に戻せません。')) return; store.deleteBackup(b.id); renderBackups(); } });
      tb.append(el('tr', {}, el('td', { text: new Date(b.createdAt).toLocaleString('ja-JP') }), el('td', { text: b.reason }), el('td', { class: 'num', text: b.presets }), el('td', { class: 'num', text: b.notes }), el('td', {}, restore, ' ', del)));
    }
  }
  function afterDataChange() {
    applyTheme(); $('#auto-run').checked = store.state.settings.autoRun; renderList(); renderBackups(); updateStorageStatus();
    selectExperiment(app.exp.id, { keepTab: true });
  }
  function doImport(text, mode, label) {
    try {
      const r = store.importJSON(text, mode);
      const msgs = [label + 'を' + (mode === 'replace' ? '置換' : '追加') + 'で読み込みました' + (r.isSampleFile ? '(サンプルデータ)' : '') + '。' + (mode === 'merge' ? '追加した条件:' + (r.added || 0) + ' 件。' : '') + '読込前の状態はバックアップ済みです。'];
      afterDataChange(); dataMsg(msgs.concat(r.issues.map((x) => '注意:' + x)));
    } catch (e) { dataMsg('インポートできませんでした:' + e.message + '(現在のデータは変更していません)', 'error'); }
  }

  // ------------------------------------------------------------ サイドバー(狭い画面)
  function toggleSidebar(force) {
    const sb = $('#sidebar'); const show = force === undefined ? sb.classList.contains('collapsed') : force;
    sb.classList.toggle('collapsed', !show); $('#btn-sidebar').setAttribute('aria-expanded', String(show));
  }

  // ------------------------------------------------------------ イベント
  function bindEvents() {
    $('#search').addEventListener('input', renderList);
    $('#search').addEventListener('search', renderList);
    $('#filter-cat').addEventListener('change', renderList);
    $('#sort').addEventListener('change', renderList);
    $('#search').addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown') { const b = document.querySelector('#exp-list button'); if (b) b.focus(); ev.preventDefault(); }
      else if (ev.key === 'Enter') { if (app.listIds[0]) selectExperiment(app.listIds[0]); ev.preventDefault(); }
      else if (ev.key === 'Escape') { if ($('#search').value) { $('#search').value = ''; renderList(); } $('#search').blur(); }
    });
    $('#exp-list').addEventListener('keydown', (ev) => {
      const btns = [...document.querySelectorAll('#exp-list button')]; const i = btns.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown' && i < btns.length - 1) { btns[i + 1].focus(); ev.preventDefault(); }
      else if (ev.key === 'ArrowUp') { if (i > 0) btns[i - 1].focus(); else $('#search').focus(); ev.preventDefault(); }
      else if (ev.key === 'Home') { btns[0].focus(); ev.preventDefault(); } else if (ev.key === 'End') { btns[btns.length - 1].focus(); ev.preventDefault(); }
    });
    $('#btn-run').addEventListener('click', run);
    $('#btn-reset').addEventListener('click', () => { app.raw = R.defaults(app.exp); persistParams(); buildForm(); run(); });
    $('#auto-run').addEventListener('change', (ev) => store.update((s) => { s.settings.autoRun = ev.target.checked; }));
    $('#preset').addEventListener('change', updatePresetNote);
    $('#btn-preset-apply').addEventListener('click', applyPreset);
    $('#btn-preset-save').addEventListener('click', savePreset);
    $('#btn-preset-del').addEventListener('click', deletePreset);
    $('#param-form').addEventListener('submit', (ev) => { ev.preventDefault(); run(); });
    $('#btn-play').addEventListener('click', togglePlay);
    $('#time-slider').addEventListener('input', (ev) => { app.anim.t = (app.anim.duration || 0) * ev.target.value / 1000; drawAnim(); updateTimeUI(); });
    $('#speed').addEventListener('change', (ev) => { app.anim.speed = +ev.target.value; store.update((s) => { s.settings.animSpeed = app.anim.speed; }); });
    $('#btn-csv').addEventListener('click', exportCSV);
    $('#btn-theme').addEventListener('click', cycleTheme);
    $('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());
    $('#btn-sidebar').addEventListener('click', () => toggleSidebar());
    $('#btn-data').addEventListener('click', () => { renderBackups(); $('#data-msg').innerHTML = ''; $('#dlg-data').showModal(); });
    for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
    $('#btn-export').addEventListener('click', () => { download(new Blob([store.exportJSON()], { type: 'application/json' }), 'ses-userdata-' + stamp() + '.json'); dataMsg('エクスポートしました。'); });
    $('#btn-import').addEventListener('click', () => {
      const f = $('#file-import').files[0]; if (!f) { dataMsg('ファイルを選択してください。', 'error'); return; }
      const mode = $('#import-mode').value;
      if (mode === 'replace' && !confirm('現在のデータをファイルの内容で置き換えます。よろしいですか?(現在のデータは自動でバックアップされます)')) return;
      const rd = new FileReader(); rd.onload = () => doImport(String(rd.result), mode, 'ファイル「' + f.name + '」'); rd.onerror = () => dataMsg('ファイルを読み込めませんでした。', 'error'); rd.readAsText(f, 'utf-8');
    });
    $('#btn-load-sample').addEventListener('click', () => doImport(JSON.stringify(SES.sampleUserData), 'merge', 'サンプルデータ'));
    $('#btn-backup').addEventListener('click', () => { store.backup('手動バックアップ'); renderBackups(); dataMsg('バックアップを作成しました。'); });
    $('#btn-reset-all').addEventListener('click', () => { if (!confirm('すべての利用者データ(パラメータ・保存条件・メモ・設定)を初期化します。初期化前に自動バックアップを作成します。よろしいですか?')) return; store.resetAll(); afterDataChange(); dataMsg('初期化しました。バックアップから復元できます。'); });
    if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (store.state.settings.theme === 'auto') applyTheme(); });
    window.addEventListener('hashchange', () => { const m = location.hash.match(/exp=([\w-]+)/); if (m && R.get(m[1]) && (!app.exp || app.exp.id !== m[1])) selectExperiment(m[1]); });

    document.addEventListener('keydown', (ev) => {
      const tag = (ev.target.tagName || '').toLowerCase();
      const typing = ['input', 'textarea', 'select'].includes(tag) || ev.target.isContentEditable;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (document.querySelector('dialog[open]')) return;
      if (ev.key === '/' && !typing) { $('#search').focus(); $('#search').select(); ev.preventDefault(); return; }
      if (typing) return;
      const k = ev.key;
      if (k === ' ' && tag !== 'button') { togglePlay(); ev.preventDefault(); }
      else if (k === 'r' || k === 'R') run();
      else if (k === 't' || k === 'T') cycleTheme();
      else if (k === '?') $('#dlg-help').showModal();
      else if (k === '[' || k === ']') { const ids = app.listIds.length ? app.listIds : R.list.map((e) => e.id); const i = ids.indexOf(app.exp.id); const j = k === ']' ? Math.min(ids.length - 1, i + 1) : Math.max(0, i - 1); if (ids[j] && ids[j] !== app.exp.id) selectExperiment(ids[j]); }
      else if (/^[1-6]$/.test(k)) selectTab(TABS[+k - 1].id);
      else if ((k === 'ArrowRight' || k === 'ArrowLeft') && !app.anim.playing && tag !== 'button' && app.result && app.result.anim) { app.anim.t = Math.min(app.anim.duration, Math.max(0, app.anim.t + (k === 'ArrowRight' ? 1 : -1) * app.anim.duration / 200)); drawAnim(); updateTimeUI(); ev.preventDefault(); }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
