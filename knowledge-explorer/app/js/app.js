// Knowledge Explorer — アプリケーション本体(状態管理・描画の調停・キーボード操作)
import { h, clear, toast, openDialog, confirmDialog, isDialogOpen, isTypingTarget, debounce } from './ui.js';
import { validateData, deepClone, RELATION_TYPES, relationTrust, TRUST_LABELS, generateId, normalizeRelation, relationKey, nowIso, countData, emptyData } from './model.js';
import { parseJSON } from './io.js';
import { createStore } from './store.js';
import { renderList } from './views/listView.js';
import { renderTree } from './views/treeView.js';
import { createGraphView } from './views/graphView.js';
import { renderDetail } from './views/detailPanel.js';
import { openEditor } from './dialogs/editor.js';
import { openPathDialog } from './dialogs/pathDialog.js';
import { openInferDialog } from './dialogs/inferDialog.js';
import { openDataDialog } from './dialogs/dataDialog.js';

const ALL_TRUST = ['human-verified', 'ai-verified', 'ai-unverified', 'human-unverified', 'rejected'];
const DEFAULT_UI = Object.freeze({
  view: 'graph',
  selectedId: null,
  query: '',
  domains: [],
  origin: 'all',
  understanding: 'all',
  relTypes: Object.keys(RELATION_TYPES),
  trust: ['human-verified', 'ai-verified', 'ai-unverified', 'human-unverified'],
  focusDepth: 0,
  treeAxis: 'hypernym',
  listSort: { key: 'name', dir: 'asc' },
  theme: null,
  pathOptions: null,
});
const MAX_HISTORY = 30;

function normalizeText(s) {
  return String(s || '').normalize('NFKC').toLowerCase();
}

class App {
  constructor() {
    this.store = createStore(window.localStorage);
    this.data = emptyData();
    this.ui = { ...DEFAULT_UI };
    this.history = [];
    this.treeExpanded = new Set();
    this.treeFocusId = null;
    this.highlightPath = null;
    this.listOrder = [];
    this.loadStatus = null;
    this.saveUiLater = debounce(() => this.store.saveUi(this.ui), 300);
  }

  // ---------- 起動 ----------
  async init() {
    const savedUi = this.store.loadUi();
    this.ui = { ...DEFAULT_UI, ...sanitizeUi(savedUi) };
    this.applyTheme();
    const res = this.store.load();
    this.loadStatus = res;
    if (res.status === 'ok') {
      this.data = res.data;
    } else if (res.status === 'empty') {
      const sample = await this.fetchSample();
      if (sample) {
        this.data = sample;
        const sv = this.store.save(this.data);
        if (!sv.ok) toast(sv.error, { type: 'error' });
        toast('初回起動のためサンプルデータを読み込みました。「データ管理」から削除できます。', { duration: 8000 });
      }
    } else {
      toast('保存データを読み込めませんでした。破損データは退避済みです。「データ管理」からバックアップを復元できます。', { type: 'error', duration: 10000 });
    }
    if (this.ui.selectedId && !this.byId(this.ui.selectedId)) this.ui.selectedId = null;
    this.bindChrome();
    this.graph = createGraphView(this, document.getElementById('view-graph'));
    this.buildSidebar();
    document.getElementById('search').value = this.ui.query;
    this.render();
    window.__ke = this; // 動作確認・自動テスト用
  }

  async fetchSample() {
    try {
      const resp = await fetch('data/sample-data.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const parsed = parseJSON(await resp.text());
      if (!parsed.data) throw new Error(parsed.errors.join(' / '));
      return parsed.data;
    } catch (e) {
      toast(`サンプルデータを読み込めませんでした: ${e.message}`, { type: 'error' });
      return null;
    }
  }

  // ---------- 参照 ----------
  byId(id) {
    if (!this._index || this._indexData !== this.data) {
      this._index = new Map(this.data.concepts.map((c) => [c.id, c]));
      this._indexData = this.data;
    }
    return this._index.get(id) || null;
  }

  domainLabel(id) {
    const d = this.data.domains.find((x) => x.id === id);
    return d ? d.label : id || '';
  }

  visibleConcepts({ ignoreQuery = false } = {}) {
    const ui = this.ui;
    const q = ignoreQuery ? '' : normalizeText(ui.query.trim());
    const terms = q ? q.split(/\s+/) : [];
    return this.data.concepts.filter((c) => {
      if (ui.domains.length && !ui.domains.includes(c.domain)) return false;
      if (ui.origin !== 'all' && c.origin !== ui.origin) return false;
      if (ui.understanding === 'learning' && c.understanding >= 3) return false;
      if (ui.understanding === 'understood' && c.understanding < 3) return false;
      if (terms.length) {
        const hay = normalizeText([c.name, c.id, ...c.aliases, ...c.tags, c.definition].join(' '));
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }

  relationFilter() {
    const types = new Set(this.ui.relTypes);
    const trust = new Set(this.ui.trust);
    return (r) => types.has(r.type) && trust.has(relationTrust(r));
  }

  // ---------- UI 状態 ----------
  setUi(patch) {
    Object.assign(this.ui, patch);
    this.saveUiLater();
  }

  setQuery(q) {
    this.setUi({ query: q });
    document.getElementById('search').value = q;
    this.render();
  }

  select(id) {
    if (id && !this.byId(id)) return;
    this.setUi({ selectedId: id });
    document.body.classList.remove('hide-detail');
    this.render();
  }

  applyTheme() {
    const theme = this.ui.theme || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = theme;
    const btn = document.getElementById('btnTheme');
    if (btn) btn.textContent = theme === 'dark' ? '表示: ダーク' : '表示: ライト';
  }

  // ---------- 変更(すべてこの経路で検証・保存・履歴記録する) ----------
  mutate(label, fn) {
    const draft = deepClone(this.data);
    fn(draft);
    const res = validateData(draft);
    if (!res.data) {
      toast(`変更を保存できません: ${res.errors.slice(0, 3).join(' / ')}`, { type: 'error' });
      return false;
    }
    return this.commit(res.data, label);
  }

  commit(next, label) {
    const sv = this.store.save(next);
    if (!sv.ok) {
      toast(`${sv.error}(変更は適用していません)`, { type: 'error' });
      return false;
    }
    this.history.push({ label, data: this.data });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.data = next;
    if (this.ui.selectedId && !this.byId(this.ui.selectedId)) this.ui.selectedId = null;
    this.render();
    return true;
  }

  // 重要な変更(インポート、サンプル削除、初期化)は自動バックアップを取ってから適用する
  replaceData(next, backupReason, label) {
    const bk = this.store.createBackup(this.data, backupReason);
    if (!bk.ok) {
      toast(`自動バックアップに失敗したため中止しました: ${bk.error}`, { type: 'error' });
      return false;
    }
    const res = validateData(next);
    if (!res.data) {
      toast(`データの検証に失敗しました: ${res.errors.slice(0, 3).join(' / ')}`, { type: 'error' });
      return false;
    }
    const ok = this.commit(res.data, label);
    if (ok) this.buildSidebar();
    return ok;
  }

  adoptData(data, label) {
    this.history.push({ label, data: this.data });
    this.data = data;
    if (this.ui.selectedId && !this.byId(this.ui.selectedId)) this.ui.selectedId = null;
    this.buildSidebar();
    this.render();
  }

  undo() {
    const last = this.history.pop();
    if (!last) { toast('元に戻せる操作はありません'); return; }
    const sv = this.store.save(last.data);
    if (!sv.ok) { this.history.push(last); toast(sv.error, { type: 'error' }); return; }
    this.data = last.data;
    if (this.ui.selectedId && !this.byId(this.ui.selectedId)) this.ui.selectedId = null;
    this.buildSidebar();
    this.render();
    toast(`「${last.label}」を取り消しました`);
  }

  addRelation({ type, from, to, note = '', provenance = 'human', status, confidence = null }) {
    if (!RELATION_TYPES[type]) return { ok: false, error: '関係の種別が不正です' };
    if (from === to) return { ok: false, error: '同じ概念どうしの関係は登録できません' };
    const r = normalizeRelation({ id: generateId('r', (x) => this.data.relations.some((y) => y.id === x)), type, from, to, note, provenance, status, confidence, verifiedAt: provenance === 'human' ? nowIso() : '' });
    const key = relationKey(r);
    if (this.data.relations.some((x) => relationKey(x) === key)) return { ok: false, error: '同じ関係が既に登録されています' };
    const ok = this.mutate(`関係「${RELATION_TYPES[type].label}」の追加`, (d) => { d.relations.push(r); });
    return ok ? { ok: true } : { ok: false, error: '保存に失敗しました' };
  }

  addRelations(list) {
    const keys = new Set(this.data.relations.map(relationKey));
    const ids = new Set(this.data.relations.map((r) => r.id));
    const add = [];
    for (const item of list) {
      const r = normalizeRelation({ ...item, id: generateId('r', (x) => ids.has(x)) });
      const k = relationKey(r);
      if (keys.has(k) || r.from === r.to) continue;
      keys.add(k); ids.add(r.id);
      add.push(r);
    }
    if (!add.length) return 0;
    return this.mutate(`推定関係 ${add.length} 件の登録`, (d) => { d.relations.push(...add); }) ? add.length : 0;
  }

  setRelationStatus(id, status) {
    const label = { verified: '検証済みに変更', rejected: '却下', unverified: '未検証に戻す' }[status];
    this.mutate(`関係の${label}`, (d) => {
      const r = d.relations.find((x) => x.id === id);
      if (!r) return;
      r.status = status;
      r.updatedAt = nowIso();
      r.verifiedAt = status === 'verified' ? nowIso() : '';
    });
  }

  async deleteRelation(id) {
    const r = this.data.relations.find((x) => x.id === id);
    if (!r) return;
    if (this.mutate('関係の削除', (d) => { d.relations = d.relations.filter((x) => x.id !== id); })) {
      toast('関係を削除しました', { action: { label: '元に戻す', run: () => this.undo() } });
    }
  }

  async deleteConcept(id) {
    const c = this.byId(id);
    if (!c) return;
    const rels = this.data.relations.filter((r) => r.from === id || r.to === id).length;
    const ok = await confirmDialog(`概念「${c.name}」を削除しますか。関係 ${rels} 件も削除されます。`, { okLabel: '削除する', danger: true, detail: '削除直後は「元に戻す」(Ctrl+Z)で取り消せます。' });
    if (!ok) return;
    if (this.mutate(`「${c.name}」の削除`, (d) => {
      d.concepts = d.concepts.filter((x) => x.id !== id);
      d.relations = d.relations.filter((r) => r.from !== id && r.to !== id);
    })) {
      toast(`「${c.name}」を削除しました`, { action: { label: '元に戻す', run: () => this.undo() } });
    }
  }

  editConcept(id) { return openEditor(this, id || null); }
  openPath(id) {
    const target = id || this.ui.selectedId;
    if (!target) { toast('学習順序を求める概念を先に選択してください(一覧・グラフ・ツリーで選択)'); return; }
    return openPathDialog(this, target);
  }

  // ---------- 描画 ----------
  render() {
    const view = this.ui.view;
    for (const v of ['graph', 'tree', 'list']) {
      document.getElementById(`view-${v}`).classList.toggle('active', v === view);
      const tab = document.getElementById(`tab-${v}`);
      tab.setAttribute('aria-selected', String(v === view));
      tab.tabIndex = v === view ? 0 : -1;
    }
    if (view === 'graph') this.graph.render();
    else if (view === 'tree') renderTree(this, document.getElementById('view-tree'));
    else renderList(this, document.getElementById('view-list'));

    const detail = document.getElementById('detail');
    const keepScroll = detail.dataset.id === (this.ui.selectedId || '') ? detail.scrollTop : 0;
    renderDetail(this, detail);
    detail.dataset.id = this.ui.selectedId || '';
    detail.scrollTop = keepScroll;

    this.updateSidebarCounts();
    const cnt = countData(this.data);
    const badge = document.getElementById('dataBadge');
    badge.textContent = `概念 ${cnt.concepts}・関係 ${cnt.relations}${cnt.sampleConcepts ? `(サンプル ${cnt.sampleConcepts})` : ''}`;
    document.getElementById('btnUndo').disabled = !this.history.length;
    document.getElementById('btnUndo').title = this.history.length ? `元に戻す: ${this.history[this.history.length - 1].label}(Ctrl+Z)` : '元に戻す(Ctrl+Z)';
    this.renderBanner(cnt);
    this.saveUiLater();
  }

  renderBanner(cnt) {
    const b = clear(document.getElementById('banner'));
    if (this.loadStatus && this.loadStatus.status === 'corrupt') {
      b.append(h('div', { class: 'banner error' },
        h('span', { text: '保存データが破損していたため空の状態で起動しました。元のデータは退避済みです。' }),
        h('button', { type: 'button', class: 'btn small', text: 'データ管理を開く', on: { click: () => openDataDialog(this) } }),
        h('button', { type: 'button', class: 'btn small ghost', text: '閉じる', on: { click: () => { this.loadStatus = null; this.render(); } } })));
    } else if (cnt.sampleConcepts && cnt.sampleConcepts === cnt.concepts && !this.ui.sampleBannerClosed) {
      b.append(h('div', { class: 'banner warn' },
        h('span', { text: '現在はサンプルデータのみです。サンプルは「サンプル」区分で実データと区別され、データ管理から一括削除できます。' }),
        h('button', { type: 'button', class: 'btn small ghost', text: '閉じる', on: { click: () => { this.setUi({ sampleBannerClosed: true }); this.render(); } } })));
    }
  }

  buildSidebar() {
    const sb = clear(document.getElementById('sidebar'));
    const ui = this.ui;
    this._sidebarDomains = this.data.domains.map((d) => d.id).join(',');
    sb.append(h('h2', { text: 'データ' }), h('div', { id: 'dataBadge', class: 'small-text' }));
    const rerender = () => this.render();
    const domainBoxes = this.data.domains.map((d) => h('label', {},
      h('input', { type: 'checkbox', checked: !ui.domains.length || ui.domains.includes(d.id), dataset: { domain: d.id }, on: { change: () => {
        const checked = [...sb.querySelectorAll('input[data-domain]')].filter((x) => x.checked).map((x) => x.dataset.domain);
        this.setUi({ domains: checked.length === this.data.domains.length ? [] : checked });
        rerender();
      } } }),
      h('span', { class: 'domain-mark', style: null, dataset: { d: d.id } }), h('span', { text: d.label }), h('span', { class: 'muted small-text', dataset: { count: d.id } })));
    sb.append(h('h2', { text: '分野' }), ...domainBoxes);
    // 分野マーカーの色(CSP のため style 属性ではなく CSSOM で設定)
    sb.querySelectorAll('.domain-mark').forEach((el) => { el.style.borderColor = `var(--d-${['cs', 'network', 'database', 'math'].includes(el.dataset.d) ? el.dataset.d : 'other'})`; });

    const radio = (name, value, label, current, key) => h('label', {}, h('input', { type: 'radio', name, value, checked: current === value, on: { change: () => { this.setUi({ [key]: value }); rerender(); } } }), label);
    sb.append(h('h2', { text: 'データ区分' }),
      radio('origin', 'all', 'すべて', ui.origin, 'origin'), radio('origin', 'user', '実データのみ', ui.origin, 'origin'), radio('origin', 'sample', 'サンプルのみ', ui.origin, 'origin'));
    sb.append(h('h2', { text: '理解度' }),
      radio('und', 'all', 'すべて', ui.understanding, 'understanding'), radio('und', 'learning', '学習中・未学習(0〜2)', ui.understanding, 'understanding'), radio('und', 'understood', '理解済み(3〜5)', ui.understanding, 'understanding'));

    sb.append(h('h2', { text: '関係の種別(グラフ・ツリー)' }), ...Object.values(RELATION_TYPES).map((d) => h('label', {},
      h('input', { type: 'checkbox', checked: ui.relTypes.includes(d.key), on: { change: (e) => {
        this.setUi({ relTypes: e.target.checked ? [...new Set([...ui.relTypes, d.key])] : ui.relTypes.filter((t) => t !== d.key) });
        rerender();
      } } }),
      legendLine(`var(--r-${d.key})`, ''), d.label)));

    sb.append(h('h2', { text: '関係の出典・検証状態' }), ...ALL_TRUST.map((t) => h('label', {},
      h('input', { type: 'checkbox', checked: ui.trust.includes(t), on: { change: (e) => {
        this.setUi({ trust: e.target.checked ? [...new Set([...ui.trust, t])] : ui.trust.filter((x) => x !== t) });
        rerender();
      } } }),
      legendLine('currentColor', { 'human-verified': '', 'ai-verified': '', 'ai-unverified': 'dashed', 'human-unverified': 'dotted', rejected: 'dotted' }[t]),
      TRUST_LABELS[t])));
    sb.append(h('p', { class: 'muted small-text', text: '実線: 検証済み / 破線: AI推定・未検証 / 点線: 人間登録・未検証、却下' }));
    sb.append(h('button', { type: 'button', class: 'btn small', text: '絞り込みをリセット', on: { click: () => {
      this.setUi({ domains: [], origin: 'all', understanding: 'all', relTypes: Object.keys(RELATION_TYPES), trust: [...DEFAULT_UI.trust], query: '' });
      document.getElementById('search').value = '';
      this.buildSidebar();
      rerender();
    } } }));
  }

  updateSidebarCounts() {
    for (const el of document.querySelectorAll('[data-count]')) {
      el.textContent = `(${this.data.concepts.filter((c) => c.domain === el.dataset.count).length})`;
    }
    const known = this.data.domains.map((d) => d.id).join(',');
    if (known !== this._sidebarDomains) {
      this._sidebarDomains = known;
      this.buildSidebar();
    }
  }

  // ---------- 画面上部・キーボード ----------
  bindChrome() {
    const $ = (id) => document.getElementById(id);
    for (const btn of document.querySelectorAll('[data-view]')) {
      btn.addEventListener('click', () => this.switchView(btn.dataset.view));
      btn.addEventListener('keydown', (e) => {
        const order = ['graph', 'tree', 'list'];
        const i = order.indexOf(btn.dataset.view);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const next = order[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3];
          this.switchView(next);
          $(`tab-${next}`).focus();
        }
      });
    }
    const search = $('search');
    const onSearch = debounce(() => { this.setUi({ query: search.value }); this.render(); }, 150);
    search.addEventListener('input', onSearch);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { search.value = ''; this.setQuery(''); search.blur(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        this.setUi({ query: search.value });
        const first = this.visibleConcepts()[0];
        if (first) this.select(first.id); else this.render();
      }
    });
    $('btnNew').addEventListener('click', () => this.editConcept(null));
    $('btnPath').addEventListener('click', () => this.openPath());
    $('btnInfer').addEventListener('click', () => openInferDialog(this));
    $('btnData').addEventListener('click', () => openDataDialog(this));
    $('btnUndo').addEventListener('click', () => this.undo());
    $('btnHelp').addEventListener('click', () => this.openHelp());
    $('btnFilters').addEventListener('click', () => document.body.classList.toggle('show-filters'));
    $('btnTheme').addEventListener('click', () => this.toggleTheme());
    document.addEventListener('keydown', (e) => this.onKey(e));
  }

  switchView(view) {
    this.setUi({ view });
    this.render();
  }

  toggleTheme() {
    const now = document.documentElement.dataset.theme;
    this.setUi({ theme: now === 'dark' ? 'light' : 'dark' });
    this.applyTheme();
  }

  onKey(e) {
    if (isDialogOpen()) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 'z' && !isTypingTarget(e.target)) { e.preventDefault(); this.undo(); }
      return;
    }
    if (e.altKey || isTypingTarget(e.target)) return;
    const k = e.key;
    const act = {
      '/': () => { const s = document.getElementById('search'); s.focus(); s.select(); },
      1: () => this.switchView('graph'),
      2: () => this.switchView('tree'),
      3: () => this.switchView('list'),
      n: () => this.editConcept(null),
      e: () => this.ui.selectedId && this.editConcept(this.ui.selectedId),
      p: () => this.openPath(),
      d: () => openDataDialog(this),
      t: () => this.toggleTheme(),
      f: () => this.ui.view === 'graph' && this.graph.fit(),
      '?': () => this.openHelp(),
      Delete: () => this.ui.selectedId && this.deleteConcept(this.ui.selectedId),
      Escape: () => {
        if (this.highlightPath) { this.highlightPath = null; this.render(); }
        else if (this.ui.selectedId) this.select(null);
      },
      j: () => this.moveSelection(1),
      k: () => this.moveSelection(-1),
      ArrowDown: () => this.ui.view === 'list' && this.moveSelection(1),
      ArrowUp: () => this.ui.view === 'list' && this.moveSelection(-1),
      Enter: () => { if (this.ui.view === 'list' && this.ui.selectedId) document.getElementById('detail').focus(); },
    }[k.length === 1 ? k.toLowerCase() : k];
    if (act) {
      if (['ArrowDown', 'ArrowUp'].includes(k) && this.ui.view !== 'list') return;
      if (k === 'Enter' && e.target.closest && e.target.closest('button, a, [role="treeitem"], .g-node')) return;
      e.preventDefault();
      act();
    }
  }

  moveSelection(delta) {
    const order = this.ui.view === 'list' && this.listOrder.length ? this.listOrder : this.visibleConcepts().map((c) => c.id).sort((a, b) => this.byId(a).name.localeCompare(this.byId(b).name, 'ja'));
    if (!order.length) return;
    const i = order.indexOf(this.ui.selectedId);
    const next = i < 0 ? (delta > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, i + delta));
    this.select(order[next]);
  }

  openHelp() {
    const keys = [
      ['/', '検索欄へ移動(Enter で先頭の結果を選択、Esc で消去)'],
      ['1 / 2 / 3', 'グラフ / ツリー / 一覧 に切り替え'],
      ['j / k(一覧では ↓ / ↑ も可)', '次 / 前の概念を選択'],
      ['N', '新しい概念を作成'],
      ['E', '選択中の概念を編集'],
      ['P', '選択中の概念の学習順序を表示'],
      ['D', 'データ管理(インポート・エクスポート・バックアップ)'],
      ['Delete', '選択中の概念を削除(確認あり)'],
      ['Ctrl + Z', '直前の変更を元に戻す'],
      ['F', 'グラフを全体表示'],
      ['T', 'ライト / ダーク表示の切り替え'],
      ['Esc', '選択解除・学習順序の強調解除・ダイアログを閉じる'],
      ['Ctrl + Enter', '編集ダイアログで保存'],
    ];
    const body = h('div', {},
      h('h3', { text: 'キーボード操作' }),
      h('table', { class: 'kbd-table' }, h('tbody', {}, keys.map(([k, d]) => h('tr', {}, h('td', {}, h('kbd', { text: k })), h('td', { text: d }))))),
      h('h3', { text: '関係の区別' }),
      h('p', { class: 'small-text', text: '人間が登録した関係は「検証済み」、関係推定で登録した関係は「AI推定・未検証」になります。詳細パネルで「検証済みにする」を押すと「AI推定・人間検証済み」に、「却下」を押すと非表示(推定でも再提案されない)になります。学習順序では未検証の関係を含めるかを選べます。' }),
      h('p', { class: 'small-text', text: '詳しくは USER_GUIDE.md を参照してください。' }));
    return openDialog({ title: '操作ガイド', body, buttons: [{ label: '閉じる', value: null, primary: true }] });
  }
}

function legendLine(color, style) {
  const el = h('span', { class: `legend-line ${style || ''}`, 'aria-hidden': 'true' });
  el.style.borderTopColor = color;
  return el;
}

function sanitizeUi(u) {
  const out = {};
  if (!u || typeof u !== 'object') return out;
  if (['graph', 'tree', 'list'].includes(u.view)) out.view = u.view;
  if (typeof u.selectedId === 'string') out.selectedId = u.selectedId;
  if (typeof u.query === 'string') out.query = u.query.slice(0, 200);
  if (Array.isArray(u.domains)) out.domains = u.domains.filter((x) => typeof x === 'string');
  if (['all', 'user', 'sample'].includes(u.origin)) out.origin = u.origin;
  if (['all', 'learning', 'understood'].includes(u.understanding)) out.understanding = u.understanding;
  if (Array.isArray(u.relTypes)) out.relTypes = u.relTypes.filter((x) => RELATION_TYPES[x]);
  if (Array.isArray(u.trust)) out.trust = u.trust.filter((x) => ALL_TRUST.includes(x));
  if ([0, 1, 2, 3].includes(u.focusDepth)) out.focusDepth = u.focusDepth;
  if (['hypernym', 'component', 'prerequisite', 'domain'].includes(u.treeAxis)) out.treeAxis = u.treeAxis;
  if (u.listSort && typeof u.listSort.key === 'string') out.listSort = { key: u.listSort.key, dir: u.listSort.dir === 'desc' ? 'desc' : 'asc' };
  if (['light', 'dark'].includes(u.theme)) out.theme = u.theme;
  if (u.pathOptions && typeof u.pathOptions === 'object') {
    out.pathOptions = {
      types: Array.isArray(u.pathOptions.types) ? u.pathOptions.types.filter((t) => ['prerequisite', 'component', 'hypernym'].includes(t)) : ['prerequisite'],
      includeUnverified: u.pathOptions.includeUnverified !== false,
      hideUnderstood: !!u.pathOptions.hideUnderstood,
    };
    if (!out.pathOptions.types.includes('prerequisite')) out.pathOptions.types.unshift('prerequisite');
  }
  if (u.sampleBannerClosed === true) out.sampleBannerClosed = true;
  return out;
}

const app = new App();
app.init().catch((e) => {
  console.error(e);
  document.body.prepend(Object.assign(document.createElement('div'), { className: 'banner error', textContent: `起動に失敗しました: ${e.message}` }));
});
