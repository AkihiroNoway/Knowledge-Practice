// 関係推定ダイアログ:ローカル推定(外部通信なし)の候補を確認し、「AI推定・未検証」として登録する
import { h, openDialog, toast } from '../ui.js';
import { RELATION_TYPES } from '../model.js';
import { providers } from '../infer.js';

export async function openInferDialog(app) {
  const scopeSel = h('select', { id: 'infer-scope' },
    h('option', { value: 'all', text: 'すべての概念' }),
    app.ui.selectedId ? h('option', { value: 'selected', text: `選択中の概念のみ(${app.byId(app.ui.selectedId)?.name})`, selected: true }) : null);
  const tableBox = h('div');
  let candidates = [];
  let checks = [];

  function run() {
    const scopeIds = scopeSel.value === 'selected' ? [app.ui.selectedId] : null;
    candidates = providers.local.infer(app.data, { scopeIds, maxResults: 80 });
    checks = candidates.map(() => h('input', { type: 'checkbox', checked: false }));
    tableBox.replaceChildren(candidates.length
      ? h('table', { class: 'grid cand-table' },
        h('thead', {}, h('tr', {}, h('th', {}, h('input', { type: 'checkbox', 'aria-label': 'すべて選択', on: { change: (e) => checks.forEach((c) => { c.checked = e.target.checked; }) } })),
          ['種別', '関係', '確信度', '根拠'].map((t) => h('th', { text: t })))),
        h('tbody', {}, candidates.map((c, i) => h('tr', {},
          h('td', {}, checks[i]),
          h('td', { text: RELATION_TYPES[c.type].label }),
          h('td', { text: RELATION_TYPES[c.type].sentence.replace('{from}', app.byId(c.from).name).replace('{to}', app.byId(c.to).name) }),
          h('td', { class: 'num', text: `${Math.round(c.confidence * 100)}%` }),
          h('td', { class: 'muted', text: c.reason })))))
      : h('p', { class: 'muted', text: '新しい候補は見つかりませんでした(既存の関係・却下済みの関係は除外しています)。' }));
  }
  scopeSel.addEventListener('change', run);

  const body = h('div', {},
    h('p', { class: 'small-text' },
      '概念の名称・定義・原理・使用条件・タグを手がかりに、関係の候補を推定します。推定は端末内で行い、外部への送信はありません。',
      '登録した関係は「AI推定・未検証」として区別され、詳細パネルで人間が「検証済みにする」か「却下」するまで、検証済みの関係とは別の線種(破線)で表示されます。'),
    h('div', { class: 'toolbar' }, h('label', { for: 'infer-scope', text: '対象: ' }), scopeSel, h('span', { class: 'muted small-text', text: `推定器: ${providers.local.label}` })),
    tableBox);

  const res = await openDialog({
    title: '関係の推定(AI推定)',
    body,
    wide: true,
    id: 'infer-dialog',
    buttons: [{ label: '閉じる', value: null }, { label: '選択した候補を未検証として登録', value: 'add', primary: true }],
    onOpen: () => { run(); scopeSel.focus(); },
  });
  if (res !== 'add') return;
  const picked = candidates.filter((_, i) => checks[i].checked);
  if (!picked.length) { toast('候補が選択されていません'); return; }
  const n = app.addRelations(picked.map((c) => ({ type: c.type, from: c.from, to: c.to, provenance: 'ai', status: 'unverified', confidence: c.confidence, note: `推定根拠: ${c.reason}` })));
  if (n) toast(`${n} 件の関係を「AI推定・未検証」として登録しました`);
}
