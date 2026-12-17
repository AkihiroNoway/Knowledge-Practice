// 学習順序ダイアログ:前提知識を抽出し、トポロジカル順に提示する
import { h, clear, openDialog, download, toast } from '../ui.js';
import { learningPath } from '../graph.js';
import { learningPathToMarkdown } from '../io.js';
import { UNDERSTOOD_THRESHOLD } from '../model.js';

export async function openPathDialog(app, targetId) {
  const opts = { types: ['prerequisite'], includeUnverified: true, hideUnderstood: false, ...(app.ui.pathOptions || {}) };
  let current = null;
  const sorted = app.data.concepts.slice().sort((a, b) => a.name.localeCompare(b.name, 'ja'));
  const targetSel = h('select', { id: 'path-target', 'aria-label': '目標とする概念' }, sorted.map((c) => h('option', { value: c.id, text: c.name, selected: c.id === targetId })));
  const cb = (label, checked, onChange) => h('label', {}, h('input', { type: 'checkbox', checked, on: { change: (e) => { onChange(e.target.checked); run(); } } }), ` ${label}`);
  const typeToggle = (type) => (on) => { opts.types = on ? [...new Set([...opts.types, type])] : opts.types.filter((t) => t !== type); };
  const out = h('div', { 'aria-live': 'polite' });
  targetSel.addEventListener('change', run);

  const body = h('div', {},
    h('div', { class: 'form-grid' },
      h('label', { for: 'path-target', text: '目標の概念' }), targetSel,
      h('label', { text: 'たどる関係' }), h('div', {},
        h('label', {}, h('input', { type: 'checkbox', checked: true, disabled: true }), ' 前提知識(常に使用)'),
        cb('構成要素(全体の理解には構成要素が必要)', opts.types.includes('component'), typeToggle('component')),
        cb('上位概念(下位概念の理解には上位概念が必要)', opts.types.includes('hypernym'), typeToggle('hypernym'))),
      h('label', { text: '条件' }), h('div', {},
        cb('AI推定・未検証の関係も含める', opts.includeUnverified, (v) => { opts.includeUnverified = v; }),
        cb(`理解済み(理解度 ${UNDERSTOOD_THRESHOLD} 以上)の概念を省く`, opts.hideUnderstood, (v) => { opts.hideUnderstood = v; }))),
    out);

  function run() {
    clear(out);
    const id = targetSel.value;
    if (!id) return;
    app.setUi({ pathOptions: { ...opts } });
    try {
      current = learningPath(app.data, id, opts);
    } catch (e) {
      out.append(h('div', { class: 'errors', text: e.message }));
      return;
    }
    const p = current;
    out.append(h('p', {}, `前提知識 ${p.totalPrerequisites} 件`, p.unverifiedEdgeCount ? `(うち未検証の関係 ${p.unverifiedEdgeCount} 本を含む)` : '', '。上から順に学習すると、各概念の前提が先に揃います。'));
    if (p.cycles.length) {
      out.append(h('div', { class: 'warnings' }, h('strong', { text: '循環する前提関係があります(同じ段階にまとめて表示)。関係の見直しを推奨します: ' }),
        h('ul', {}, p.cycles.map((cyc) => h('li', { text: cyc.map((x) => app.byId(x).name).join(' ⇄ ') })))));
    }
    if (p.totalPrerequisites === 0) out.append(h('p', { class: 'muted', text: 'この概念には登録済みの前提知識がありません。詳細パネルの「関係を追加」や「関係推定」で前提知識を登録できます。' }));
    const ol = h('ol', { class: 'path-list' });
    for (const s of p.steps) {
      const flags = [];
      if (s.understood) flags.push(h('span', { class: 'badge user', text: '理解済み' }));
      if (s.inCycle) flags.push(h('span', { class: 'badge sample', text: '循環' }));
      if (s.unverifiedEdges) flags.push(h('span', { class: 'badge t-ai-unverified', text: '未検証の関係あり' }));
      ol.append(h('li', { class: `${s.isTarget ? 'target' : ''}${s.understood ? ' understood' : ''}` },
        h('span', { class: 'lv', text: `段階 ${s.level + 1}` }),
        h('button', { type: 'button', class: 'pname', text: s.isTarget ? `【目標】${s.name}` : s.name, on: { click: () => { app.select(s.id); } } }),
        h('span', { class: 'muted small-text', text: `理解度 ${s.understanding}` }),
        flags,
        s.requires.length ? h('span', { class: 'muted small-text', text: `← ${s.requires.map((x) => app.byId(x).name).join('、')}` }) : null));
    }
    out.append(ol);
  }

  const res = await openDialog({
    title: '学習順序の提示',
    body,
    wide: true,
    id: 'path-dialog',
    buttons: [
      { label: 'Markdown で保存', value: 'md' },
      { label: 'グラフで強調表示', value: 'graph' },
      { label: '閉じる', value: null, primary: true },
    ],
    onOpen: () => { run(); targetSel.focus(); },
  });
  if (!current) return;
  if (res === 'md') {
    const name = app.byId(current.targetId).name;
    download(`学習順序_${name}.md`, learningPathToMarkdown(app.data, current, opts), 'text/markdown');
    toast('学習順序を Markdown で保存しました');
  } else if (res === 'graph') {
    app.highlightPath = current.steps.map((s) => s.id).concat(current.steps.length ? [] : [current.targetId]);
    app.setUi({ view: 'graph', focusDepth: 0 });
    app.select(current.targetId);
  }
}
