// 汎用リソース画面: 一覧(検索・絞り込み・並べ替え)+ 編集パネル。モジュール固有の機能は EXT で拡張する。
import { api } from '../api.js';
import {
  h, $, $$, toast, confirmDialog, fmtDate, fmtDateTime, dueLabel, relDays, minutesLabel, debounce, todayISO,
} from '../util.js';
import { EXT, PRESETS, COLUMNS_EXTRA } from './extensions.js';

const DONE_STATUS = new Set(['完了', '中止', '読了', '採用', '不採用', '却下']);
const DUE_FIELDS = new Set(['due_date', 'target_date']);

export class ResourceView {
  constructor(main, meta, resource) {
    this.main = main;
    this.meta = meta;
    this.resource = resource;
    this.def = meta.resources[resource];
    this.fields = this.def.fields;
    this.byName = Object.fromEntries(this.fields.map((f) => [f.name, f]));
    this.items = [];
    this.total = 0;
    this.sel = -1;
    this.current = null; // 編集中のレコード(新規は {})
    this.snapshot = null; // 編集開始時のフォーム値(未保存変更の判定に使用)
    this.refOptions = {};
    const saved = JSON.parse(localStorage.getItem(`kc.list.${resource}`) || 'null');
    this.params = saved || { q: '', sort: this.def.default_sort, order: this.def.default_order, sample: 'all', filters: {}, preset: '' };
    this.trash = false;
    this.limit = 200;
  }

  hash() { return `#/r/${this.resource}${this.current ? '/' + (this.current.id || 'new') : ''}`; }
  // 未保存の変更 = 現在のフォーム値が編集開始時(または保存時)の値と異なる
  get dirty() {
    if (!this.editorForm || !this.editorForm.isConnected || this.snapshot === null || this.isTrashed()) return false;
    return JSON.stringify(this.collect()) !== this.snapshot;
  }
  isDirty() { return this.dirty; }
  markDirty() { this.editor.classList.toggle('dirty', this.dirty); }
  persist() { localStorage.setItem(`kc.list.${this.resource}`, JSON.stringify(this.params)); }

  async mount(id) {
    this.main.replaceChildren(this.renderShell());
    await this.loadRefOptions();
    this.renderFilters();
    await this.reload();
    if (id) await this.open(id);
    else this.renderEditor();
  }

  async openFromRoute(id) {
    if (id === null) { if (this.current) this.close(true); return; }
    if (this.current && (this.current.id === id || (id === 'new' && !this.current.id))) return;
    await this.open(id);
  }

  // ------------------------------------------------------------ 画面骨格
  renderShell() {
    const mod = this.meta.modules.find((m) => m.id === this.def.module);
    this.searchInput = h('input', {
      type: 'search', class: 'input', placeholder: `${this.def.label}を検索`, 'aria-label': `${this.def.label}を検索 (F)`,
      value: this.params.q || '',
    });
    this.searchInput.addEventListener('input', debounce(() => { this.params.q = this.searchInput.value; this.persist(); this.reload(); }, 250));
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); this.searchInput.blur(); this.move(this.sel < 0 ? 0 : 0); }
    });
    this.filterBox = h('div', { class: 'filters' });
    this.countEl = h('span', { class: 'count-label', 'aria-live': 'polite' });
    this.tableWrap = h('div', { class: 'list-wrap', tabindex: -1 });
    this.editor = h('aside', { class: 'editor', 'aria-label': '編集パネル' });
    this.trashBtn = h('button', { type: 'button', class: 'btn btn-small', 'aria-pressed': 'false', onclick: () => this.toggleTrash() }, 'ゴミ箱');
    return h('div', { class: 'view view-resource' },
      h('div', { class: 'view-head' },
        h('h1', {}, this.def.label, h('span', { class: 'module-name' }, mod ? mod.label : '')),
        this.countEl,
        h('div', { class: 'head-actions' },
          h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: () => this.open('new') }, '新規作成 ', h('kbd', {}, 'N')),
          this.trashBtn,
          h('a', { class: 'btn btn-small', href: api.csvUrl(this.resource, true), download: '' }, 'CSV出力'))),
      h('div', { class: 'toolbar' }, this.searchInput, this.filterBox),
      h('div', { class: 'split' }, this.tableWrap, this.editor));
  }

  async loadRefOptions() {
    const refs = [...new Set(this.fields.filter((f) => f.type === 'ref').map((f) => f.ref))];
    await Promise.all(refs.map(async (r) => {
      const res = await api.list(r, { limit: 1000, sort: 'updated_at', order: 'desc' });
      this.refOptions[r] = res.items;
    }));
  }

  renderFilters() {
    const p = this.params;
    const nodes = [];
    const presets = PRESETS[this.resource];
    if (presets) {
      nodes.push(h('div', { class: 'seg', role: 'group', 'aria-label': '表示の切替' }, presets.map((ps) => h('button', {
        type: 'button', class: `seg-btn ${p.preset === ps.id ? 'active' : ''}`, 'aria-pressed': p.preset === ps.id ? 'true' : 'false',
        onclick: () => { p.preset = ps.id; this.persist(); this.renderFilters(); this.reload(); },
      }, ps.label))));
    }
    for (const f of this.fields.filter((x) => x.filter)) {
      let ctl;
      const val = p.filters[f.name] || '';
      if (f.type === 'enum') {
        ctl = h('select', { class: 'input input-small', 'aria-label': `${f.label}で絞り込み` },
          h('option', { value: '' }, `${f.label}: すべて`), f.options.map((o) => h('option', { value: o }, o)));
      } else if (f.type === 'ref') {
        ctl = h('select', { class: 'input input-small', 'aria-label': `${f.label}で絞り込み` },
          h('option', { value: '' }, `${f.label}: すべて`), h('option', { value: 'none' }, `${f.label}: なし`),
          (this.refOptions[f.ref] || []).map((o) => h('option', { value: o.id }, o.title || o.content)));
      } else if (f.type === 'bool') {
        ctl = h('select', { class: 'input input-small', 'aria-label': `${f.label}で絞り込み` },
          h('option', { value: '' }, `${f.label}: すべて`), h('option', { value: '1' }, `${f.label}のみ`));
      } else if (f.type === 'tags') {
        ctl = h('input', { class: 'input input-small input-tag', placeholder: 'タグ', 'aria-label': 'タグで絞り込み' });
      } else continue;
      ctl.value = val;
      ctl.addEventListener(ctl.tagName === 'INPUT' ? 'input' : 'change', debounce(() => {
        if (ctl.value) p.filters[f.name] = ctl.value; else delete p.filters[f.name];
        this.persist(); this.reload();
      }, ctl.tagName === 'INPUT' ? 300 : 0));
      nodes.push(ctl);
    }
    const sortable = this.fields.filter((f) => f.sort).map((f) => [f.name, f.label])
      .concat(this.def.computed.map((c) => [c.name, c.label]))
      .concat([['updated_at', '更新日時'], ['created_at', '作成日時']]);
    const sortSel = h('select', { class: 'input input-small', 'aria-label': '並べ替え項目' }, sortable.map(([v, l]) => h('option', { value: v }, `並べ替え: ${l}`)));
    sortSel.value = p.sort;
    sortSel.addEventListener('change', () => { p.sort = sortSel.value; this.persist(); this.reload(); });
    const orderBtn = h('button', { type: 'button', class: 'btn btn-small', title: '昇順/降順の切替', 'aria-label': p.order === 'asc' ? '昇順' : '降順',
      onclick: () => { p.order = p.order === 'asc' ? 'desc' : 'asc'; this.persist(); this.renderFilters(); this.reload(); } }, p.order === 'asc' ? '昇順 ↑' : '降順 ↓');
    const sampleSel = h('select', { class: 'input input-small', 'aria-label': 'サンプルデータの表示' },
      h('option', { value: 'all' }, 'データ: すべて'), h('option', { value: 'real' }, 'データ: 実データのみ'), h('option', { value: 'sample' }, 'データ: サンプルのみ'));
    sampleSel.value = p.sample || 'all';
    sampleSel.addEventListener('change', () => { p.sample = sampleSel.value; this.persist(); this.reload(); });
    const reset = h('button', { type: 'button', class: 'btn btn-small btn-quiet', onclick: () => {
      this.params = { q: '', sort: this.def.default_sort, order: this.def.default_order, sample: 'all', filters: {}, preset: '' };
      this.searchInput.value = ''; this.persist(); this.renderFilters(); this.reload();
    } }, '条件クリア');
    this.filterBox.replaceChildren(...nodes, sortSel, orderBtn, sampleSel, reset);
  }

  queryParams() {
    const p = this.params;
    p.q = this.searchInput.value; // 入力中(反映待ち)の検索語も常に反映する
    const q = { q: p.q, sort: p.sort, order: p.order, sample: p.sample, limit: this.limit, ...p.filters };
    const preset = (PRESETS[this.resource] || []).find((x) => x.id === p.preset);
    if (preset) Object.assign(q, preset.params());
    if (this.trash) q.trash = 1;
    return q;
  }

  async reload() {
    const seq = (this.reqSeq = (this.reqSeq || 0) + 1);
    try {
      const res = await api.list(this.resource, this.queryParams());
      if (seq !== this.reqSeq) return; // 古い要求の応答は破棄(連続操作時の表示ずれ防止)
      this.items = res.items;
      this.total = res.total;
    } catch (e) {
      toast(e.message, 'error');
      if (e.code === 'validation') { // 保存された条件が不正な場合は初期化
        localStorage.removeItem(`kc.list.${this.resource}`);
      }
      return;
    }
    this.countEl.textContent = this.trash ? `ゴミ箱 ${this.total}件` : `${this.total}件`;
    if (this.current && this.current.id) this.sel = this.items.findIndex((x) => x.id === this.current.id);
    else if (this.sel >= this.items.length) this.sel = this.items.length - 1;
    this.renderList();
  }

  toggleTrash() {
    this.trash = !this.trash;
    this.trashBtn.classList.toggle('active', this.trash);
    this.trashBtn.setAttribute('aria-pressed', String(this.trash));
    this.close(true);
    this.reload();
  }

  // ------------------------------------------------------------ 一覧
  columns() {
    const cols = this.fields.filter((f) => f.list).map((f) => ({ name: f.name, label: f.label, field: f }));
    for (const c of COLUMNS_EXTRA[this.resource] || []) cols.splice(c.at ?? cols.length, 0, c);
    return cols;
  }

  cell(col, item) {
    if (col.render) return col.render(item);
    const f = col.field;
    const v = item[col.name];
    if (col.name === this.def.title_field) {
      return h('span', { class: 'cell-title' }, item.pinned ? h('span', { class: 'pin', title: 'ピン留め' }, '■') : null,
        v || '(無題)', item.is_sample ? h('span', { class: 'tag tag-sample' }, 'サンプル') : null);
    }
    if (v === null || v === undefined || v === '') return '';
    switch (f.type) {
      case 'ref': return h('span', { class: item[`${f.name}__deleted`] ? 'muted' : '' }, item[`${f.name}__title`] || `#${v}`, item[`${f.name}__deleted`] ? '(削除済み)' : '');
      case 'tags': return h('span', { class: 'tagtext' }, v.map((t) => '#' + t).join(' '));
      case 'bool': return v ? '○' : '';
      case 'date': {
        if (DUE_FIELDS.has(f.name) && !DONE_STATUS.has(item.status)) {
          const n = relDays(v);
          return h('span', { class: n < 0 ? 'warn' : n === 0 ? 'strong' : '' }, fmtDate(v), h('span', { class: 'sub' }, ` ${dueLabel(v)}`));
        }
        return fmtDate(v);
      }
      case 'int':
        if (f.name === 'progress') return h('span', { class: 'cell-progress' }, h('span', { class: 'bar' }, h('span', { class: 'bar-fill', style: `width:${v}%` })), h('span', { class: 'num' }, `${v}%`));
        if (f.name === 'minutes') return minutesLabel(v);
        return String(v);
      case 'enum':
        if (f.name === 'priority') return h('span', { class: v === '高' ? 'prio-text-high' : '' }, v);
        return h('span', { class: `st st-${DONE_STATUS.has(v) ? 'done' : 'open'}` }, v);
      default: return String(v);
    }
  }

  renderList() {
    const cols = this.columns();
    const p = this.params;
    const thead = h('thead', {}, h('tr', {}, cols.map((c) => {
      const sortable = (c.field && c.field.sort) || c.sortKey || c.name === this.def.title_field;
      const key = c.sortKey || c.name;
      const active = p.sort === key;
      return h('th', {
        scope: 'col', class: `${c.field && ['int'].includes(c.field.type) ? 'num' : ''} ${sortable ? 'sortable' : ''}`,
        'aria-sort': active ? (p.order === 'asc' ? 'ascending' : 'descending') : null,
        onclick: sortable ? () => { if (p.sort === key) p.order = p.order === 'asc' ? 'desc' : 'asc'; else { p.sort = key; p.order = 'asc'; } this.persist(); this.renderFilters(); this.reload(); } : null,
      }, c.label, active ? (p.order === 'asc' ? ' ↑' : ' ↓') : '');
    })));
    const tbody = h('tbody', {}, this.items.map((item, i) => h('tr', {
      class: `${i === this.sel ? 'selected' : ''} ${item.is_sample ? 'is-sample' : ''} ${DONE_STATUS.has(item.status) ? 'is-done' : ''}`,
      dataset: { id: item.id }, onclick: () => { this.sel = i; this.open(item.id); },
    }, cols.map((c) => h('td', { class: c.field ? ({ int: 'num nowrap', date: 'nowrap', enum: 'nowrap' }[c.field.type] || '') : 'nowrap' }, this.cell(c, item))))));
    const table = h('table', { class: 'data-table', 'aria-label': `${this.def.label}一覧` }, thead, tbody);
    const children = [table];
    if (!this.items.length) {
      children.push(h('p', { class: 'empty' }, this.trash ? 'ゴミ箱は空です。' :
        (p.q || Object.keys(p.filters).length || p.preset ? '条件に一致するデータはありません。「条件クリア」で全件表示します。' : 'データがありません。「新規作成」(N キー)から登録してください。')));
    }
    if (this.total > this.items.length) {
      children.push(h('button', { type: 'button', class: 'btn btn-small more', onclick: () => { this.limit += 200; this.reload(); } }, `さらに表示(残り${this.total - this.items.length}件)`));
    }
    this.tableWrap.replaceChildren(...children);
    const selRow = this.tableWrap.querySelector('tr.selected');
    if (selRow) selRow.scrollIntoView({ block: 'nearest' });
  }

  move(delta) {
    if (!this.items.length) return;
    this.sel = this.sel < 0 ? 0 : Math.max(0, Math.min(this.items.length - 1, this.sel + delta));
    $$('tbody tr', this.tableWrap).forEach((tr, i) => tr.classList.toggle('selected', i === this.sel));
    const tr = $$('tbody tr', this.tableWrap)[this.sel];
    if (tr) tr.scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------ 編集
  async open(id) {
    if (this.dirty) {
      const ok = await confirmDialog('保存していない変更があります。破棄しますか?', { okLabel: '破棄する', danger: true });
      if (!ok) return;
    }
    if (id === 'new') {
      this.current = {};
      for (const f of this.fields) if (f.default !== undefined) this.current[f.name] = f.default;
      for (const [k, v] of Object.entries(this.params.filters)) {
        const f = this.byName[k];
        if (f && (f.type === 'enum' || f.type === 'ref') && v !== 'none') this.current[k] = f.type === 'ref' ? Number(v) : v;
      }
      if (this.prefill) { Object.assign(this.current, this.prefill); this.prefill = null; }
      this.sel = -1;
      this.move(0); this.sel = -1;
      $$('tbody tr', this.tableWrap).forEach((tr) => tr.classList.remove('selected'));
    } else {
      try { this.current = await api.get(this.resource, id); }
      catch (e) { toast(e.message, 'error'); this.current = null; this.renderEditor(); history.replaceState(null, '', `#/r/${this.resource}`); return; }
      this.sel = this.items.findIndex((x) => x.id === id);
      $$('tbody tr', this.tableWrap).forEach((tr, i) => tr.classList.toggle('selected', i === this.sel));
    }
    const target = this.hash();
    if (location.hash !== target) history.replaceState(null, '', target);
    this.renderEditor();
    document.documentElement.classList.add('editor-open');
    const first = this.editor.querySelector('input:not([type=checkbox]), textarea, select');
    if (first && id === 'new') first.focus();
  }

  close(force = false) {
    if (!force && this.dirty) {
      confirmDialog('保存していない変更があります。破棄して閉じますか?', { okLabel: '破棄する', danger: true })
        .then((ok) => { if (ok) this.close(true); });
      return;
    }
    this.current = null;
    document.documentElement.classList.remove('editor-open');
    if (location.hash !== `#/r/${this.resource}`) history.replaceState(null, '', `#/r/${this.resource}`);
    this.renderEditor();
    const tr = $$('tbody tr', this.tableWrap)[this.sel];
    if (tr) tr.focus?.();
  }

  input(f, value) {
    const id = `f-${f.name}`;
    const common = { id, name: f.name, 'aria-describedby': `${id}-err ${f.help ? id + '-help' : ''}`.trim() };
    let el;
    const readonly = f.readonly || this.isTrashed();
    switch (f.type) {
      case 'longtext':
        el = h('textarea', { ...common, class: 'input', rows: ['body', 'output', 'prompt', 'summary', 'metrics'].includes(f.name) ? 10 : 4, maxlength: f.max_len });
        el.value = value ?? '';
        break;
      case 'int':
        el = h('input', { ...common, class: 'input input-num', type: 'number', step: 1, min: f.min, max: f.max, inputmode: 'numeric' });
        el.value = value ?? '';
        break;
      case 'date':
        el = h('input', { ...common, class: 'input input-date', type: 'date', min: '1900-01-01', max: '2200-12-31' });
        el.value = value ?? '';
        break;
      case 'enum':
        el = h('select', { ...common, class: 'input' }, f.required ? null : h('option', { value: '' }, '(未設定)'), f.options.map((o) => h('option', { value: o }, o)));
        el.value = value ?? '';
        break;
      case 'ref': {
        const opts = this.refOptions[f.ref] || [];
        el = h('select', { ...common, class: 'input' }, h('option', { value: '' }, f.required ? '(選択してください)' : '(なし)'),
          opts.map((o) => h('option', { value: o.id }, o.title || o.content)));
        if (value && !opts.some((o) => o.id === value)) {
          el.append(h('option', { value }, `${this.current[`${f.name}__title`] || '#' + value}(削除済み)`));
        }
        el.value = value ?? '';
        break;
      }
      case 'bool':
        el = h('input', { ...common, type: 'checkbox', class: 'checkbox' });
        el.checked = !!value;
        break;
      case 'tags':
        el = h('input', { ...common, class: 'input', placeholder: 'カンマ区切り(例: Java, 研修)' });
        el.value = (value || []).join(', ');
        break;
      default:
        el = h('input', { ...common, class: 'input', type: 'text', maxlength: f.max_len });
        el.value = value ?? '';
    }
    if (readonly) { el.disabled = true; }
    if (f.required) el.setAttribute('aria-required', 'true');
    el.addEventListener('input', () => this.markDirty());
    el.addEventListener('change', () => this.markDirty());
    return el;
  }

  isTrashed() { return !!(this.current && this.current.deleted_at); }

  renderEditor() {
    const rec = this.current;
    this.editor.classList.remove('dirty');
    if (!rec) {
      this.editor.replaceChildren(h('div', { class: 'editor-empty' },
        h('p', {}, '一覧から選択すると、ここで詳細を表示・編集できます。'),
        h('ul', { class: 'hint-list' },
          h('li', {}, h('kbd', {}, 'J'), ' / ', h('kbd', {}, 'K'), ' 選択の移動、', h('kbd', {}, 'Enter'), ' 開く'),
          h('li', {}, h('kbd', {}, 'N'), ' 新規作成、', h('kbd', {}, 'F'), ' 検索欄へ移動'),
          h('li', {}, h('kbd', {}, 'Ctrl'), '+', h('kbd', {}, 'S'), ' 保存、', h('kbd', {}, 'Esc'), ' 閉じる'))));
      this.editorForm = null;
      this.snapshot = null;
      return;
    }
    const isNew = !rec.id;
    const ext = EXT[this.resource] || {};
    const form = h('form', { class: 'editor-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); this.save(); } });
    const grid = h('div', { class: 'form-grid' });
    for (const f of this.fields) {
      if (f.readonly && isNew) continue;
      const wide = ['longtext'].includes(f.type) || f.name === this.def.title_field || f.type === 'tags' || f.max_len > 100 || f.type === 'url';
      const el = this.input(f, rec[f.name]);
      const label = h('label', { for: `f-${f.name}`, class: 'form-label' }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null);
      const counter = (f.type === 'longtext' || f.type === 'text') && f.max_len ? h('span', { class: 'counter num' }) : null;
      if (counter) {
        const upd = () => { counter.textContent = `${el.value.length}/${f.max_len}`; counter.classList.toggle('warn', el.value.length > f.max_len * 0.9); };
        el.addEventListener('input', upd); upd();
      }
      grid.append(h('div', { class: `form-field ${wide ? 'wide' : ''} ${f.type === 'bool' ? 'field-bool' : ''}`, dataset: { field: f.name } },
        f.type === 'bool' ? h('label', { class: 'check-label', for: `f-${f.name}` }, el, ' ', f.label) : [label, el],
        f.help ? h('div', { class: 'help', id: `f-${f.name}-help` }, f.help) : null,
        h('div', { class: 'field-error', id: `f-${f.name}-err`, role: 'alert' }), counter));
    }
    const trashed = this.isTrashed();
    const buttons = trashed ? [
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => this.restore() }, '復元'),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: () => this.purge() }, '完全に削除'),
    ] : [
      h('button', { type: 'submit', class: 'btn btn-primary' }, isNew ? '登録' : '保存', h('kbd', {}, 'Ctrl+S')),
      !isNew ? h('button', { type: 'button', class: 'btn btn-danger-outline', onclick: () => this.remove() }, 'ゴミ箱へ移動') : null,
    ];
    const extActions = !trashed && ext.actions ? ext.actions(this, rec) : [];
    const head = h('div', { class: 'editor-head' },
      h('h2', {}, isNew ? `${this.def.label}の新規作成` : (rec[this.def.title_field] || '(無題)')),
      rec.is_sample ? h('span', { class: 'tag tag-sample' }, 'サンプル') : null,
      trashed ? h('span', { class: 'tag tag-trash' }, 'ゴミ箱') : null,
      h('button', { type: 'button', class: 'btn-icon push-right', 'aria-label': '閉じる (Esc)', title: '閉じる (Esc)', onclick: () => this.close() }, '×'));
    const formError = h('div', { class: 'form-error', role: 'alert' });
    form.append(...[
      extActions.length ? h('div', { class: 'ext-actions' }, extActions) : null,
      formError, grid,
      h('div', { class: 'editor-actions' }, buttons),
      !isNew ? h('div', { class: 'record-meta' },
        h('span', {}, `ID ${rec.id}`), h('span', {}, `作成 ${fmtDateTime(rec.created_at)}`), h('span', {}, `更新 ${fmtDateTime(rec.updated_at)}`),
        rec.deleted_at ? h('span', {}, `削除 ${fmtDateTime(rec.deleted_at)}`) : null,
        h('span', { class: 'uid', title: '他アプリ連携用の不変ID' }, `UID ${rec.uid}`)) : null].filter(Boolean));
    this.formError = formError;
    this.editorForm = form;
    const below = !isNew && !trashed && ext.below ? ext.below(this, rec) : null;
    this.editor.replaceChildren(head, h('div', { class: 'editor-scroll' }, form, below));
    this.snapshot = JSON.stringify(this.collect());
    this.editor.scrollTop = 0;
  }

  collect() {
    const data = {};
    for (const f of this.fields) {
      if (f.readonly) continue;
      const el = this.editorForm.querySelector(`[name="${f.name}"]`);
      if (!el) continue;
      let v;
      if (f.type === 'bool') v = el.checked;
      else if (f.type === 'int' || f.type === 'ref') v = el.value === '' ? null : Number(el.value);
      else if (f.type === 'tags') v = el.value;
      else v = el.value;
      if (f.type === 'int' && el.value !== '' && !el.validity.valid && el.validity.badInput) v = 'invalid';
      data[f.name] = v;
    }
    return data;
  }

  showErrors(fields) {
    $$('.field-error', this.editor).forEach((e) => (e.textContent = ''));
    $$('[aria-invalid]', this.editor).forEach((e) => e.removeAttribute('aria-invalid'));
    let first = null;
    for (const [name, msg] of Object.entries(fields || {})) {
      const err = this.editor.querySelector(`#f-${name}-err`);
      const el = this.editor.querySelector(`[name="${name}"]`);
      if (err) err.textContent = msg; else this.formError.textContent = msg;
      if (el) { el.setAttribute('aria-invalid', 'true'); first = first || el; }
    }
    if (first) first.focus();
  }

  async save() {
    if (!this.current || !this.editorForm || this.isTrashed()) return;
    const data = this.collect();
    this.formError.textContent = '';
    try {
      let rec;
      if (this.current.id) rec = await api.update(this.resource, this.current.id, { ...data, _expected_updated_at: this.current.updated_at });
      else rec = await api.create(this.resource, data);
        this.current = rec;
      this.snapshot = JSON.stringify(this.collect()); // 再描画完了前の画面移動でも未保存扱いにしない
      history.replaceState(null, '', this.hash());
      await this.reload();
      this.renderEditor();
      toast('保存しました。', 'success', 2000);
      const { refreshSampleIndicator } = await import('../app.js');
      refreshSampleIndicator();
    } catch (e) {
      if (e.code === 'validation') { this.formError.textContent = e.message; this.showErrors(e.fields); }
      else { this.formError.textContent = e.message; toast(e.message, 'error'); }
    }
  }

  async remove() {
    const rec = this.current;
    if (!rec || !rec.id) return;
    const ok = await confirmDialog(`「${rec[this.def.title_field]}」をゴミ箱へ移動します。ゴミ箱からいつでも復元できます。`, { okLabel: 'ゴミ箱へ移動', danger: true });
    if (!ok) return;
    try {
      await api.remove(this.resource, rec.id);
      toast('ゴミ箱へ移動しました。', 'success');
        this.close(true);
      await this.reload();
    } catch (e) { toast(e.message, 'error'); }
  }

  async restore() {
    try {
      this.current = await api.restore(this.resource, this.current.id);
      toast('復元しました。', 'success');
      await this.reload();
      this.renderEditor();
    } catch (e) { toast(e.message, 'error'); }
  }

  async purge() {
    const rec = this.current;
    const ok = await confirmDialog(`「${rec[this.def.title_field]}」を完全に削除します。この操作は元に戻せません(バックアップからの復元は可能)。`, { title: '完全削除の確認', okLabel: '完全に削除', danger: true });
    if (!ok) return;
    try {
      await api.purge(this.resource, rec.id);
      toast('完全に削除しました。', 'success');
      this.close(true);
      await this.reload();
    } catch (e) { toast(e.message, 'error'); }
  }

  // 拡張機能から編集中フォームの値を書き換える
  setField(name, value) {
    const el = this.editorForm && this.editorForm.querySelector(`[name="${name}"]`);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!value; else el.value = Array.isArray(value) ? value.join(', ') : (value ?? '');
    el.dispatchEvent(new Event('input'));
  }

  getField(name) {
    const el = this.editorForm && this.editorForm.querySelector(`[name="${name}"]`);
    return el ? (el.type === 'checkbox' ? el.checked : el.value) : undefined;
  }

  // ------------------------------------------------------------ キーボード
  onEscape() {
    if (this.current) { this.close(); return true; }
    return false;
  }

  onKey(e) {
    const k = e.key;
    if (k === 'n') { e.preventDefault(); this.open('new'); }
    else if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); this.move(1); }
    else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); this.move(-1); }
    else if (k === 'Enter' || k === 'o') { if (this.items[this.sel]) { e.preventDefault(); this.open(this.items[this.sel].id); } }
    else if (k === 'f') { e.preventDefault(); this.searchInput.focus(); this.searchInput.select(); }
    else if (k === 'e') { const el = this.editor.querySelector('input:not([type=checkbox]), textarea, select'); if (el) { e.preventDefault(); el.focus(); } }
    else if (k === 'Delete' || k === '#') {
      const item = this.items[this.sel];
      if (item && !this.trash) { e.preventDefault(); this.open(item.id).then(() => this.remove()); }
    }
  }
}

export { todayISO };
