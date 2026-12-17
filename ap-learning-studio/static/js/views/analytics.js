// 分析: 分野別・期間別の学習状況、誤答原因、苦手分野、科目Bの分野別状況。
import { api, dataTable, h, handleError, meter, pct, section } from '../ui.js';
import { go, nodeLabel, sampleParam, state } from '../app.js';
import { columnChart, hbars, pageHead } from './common.js';

const TABS = [
  ['fields', '分野別'],
  ['period', '期間別'],
  ['errors', '誤答原因'],
  ['bfields', '科目B分野'],
];

export async function render(root, parts, query) {
  const tab = query.tab || 'fields';
  root.appendChild(pageHead('分析', '理解(概念の理解度)と再現性(自力正解・自力説明の到達)を主指標とし、学習時間・演習数は補助指標として表示します。'));
  root.appendChild(h('div', { class: 'btn-group', role: 'tablist', style: 'margin-bottom:12px' }, TABS.map(([k, l]) =>
    h('button', { class: 'btn', role: 'tab', 'aria-selected': k === tab, 'aria-pressed': k === tab, onclick: () => go(`analytics?tab=${k}`) }, l))));
  const body = h('div');
  root.appendChild(body);
  if (tab === 'fields') await fields(body);
  else if (tab === 'period') await period(body, query);
  else if (tab === 'errors') await errors(body, query);
  else await bfields(body);
}

async function fields(root) {
  const rows = await api('GET', `/api/analytics/fields?${sampleParam()}`);
  // 大分類ごとの集約
  const majors = state.meta.nodes.filter((n) => n.level === 'major');
  const majorRows = majors.map((m) => {
    const mids = state.meta.nodes.filter((n) => n.parent_id === m.id).map((n) => n.id);
    const sub = rows.filter((r) => mids.includes(r.id));
    const studied = sub.reduce((a, r) => a + r.studied_concepts, 0);
    const concepts = sub.reduce((a, r) => a + r.concepts, 0);
    const attempted = sub.reduce((a, r) => a + r.attempted, 0);
    const repro = sub.reduce((a, r) => a + (r.reproduction_rate || 0) * r.attempted, 0);
    const uSum = sub.reduce((a, r) => a + (r.avg_understanding || 0) * r.studied_concepts, 0);
    return { label: `${m.code} ${m.name}`, concepts, studied, avg: studied ? uSum / studied : null, attempted, repro: attempted ? repro / attempted : null };
  });
  root.appendChild(section('大分類別の概要', h('table', { class: 'table compact' },
    h('thead', {}, h('tr', {}, h('th', {}, '大分類'), h('th', { class: 'num' }, '概念(学習済み)'), h('th', {}, '平均理解度'), h('th', { class: 'num' }, '演習済み問題'), h('th', {}, '再現率'))),
    h('tbody', {}, majorRows.map((r) => h('tr', {},
      h('td', {}, r.label), h('td', { class: 'num' }, `${r.concepts} (${r.studied})`),
      h('td', {}, r.avg === null ? '—' : [meter(r.avg, 4, '平均理解度'), ` ${r.avg.toFixed(2)}`]),
      h('td', { class: 'num' }, String(r.attempted)),
      h('td', {}, r.repro === null ? '—' : [meter(r.repro, 1, '再現率'), ` ${pct(r.repro)}`])))))));

  root.appendChild(section('中分類別の詳細', dataTable([
    { key: 'code', label: '中分類', sort: (r) => Number(r.code), render: (r) => h('button', { class: 'linklike', onclick: () => go(`syllabus/${r.id}`) }, `${r.code} ${r.name}`) },
    { key: 'status', label: '状態' },
    { key: 'coverage', label: '概念の学習率', render: (r) => (r.concepts ? `${r.studied_concepts}/${r.concepts}` : '—'), sort: (r) => r.coverage },
    { key: 'avg_understanding', label: '平均理解度', num: true, render: (r) => (r.avg_understanding === null ? '—' : r.avg_understanding.toFixed(2)) },
    { key: 'concept_explain_rate', label: '概念説明率', num: true, render: (r) => pct(r.concept_explain_rate) },
    { key: 'attempted', label: '演習済み', num: true, render: (r) => `${r.attempted}/${r.questions}` },
    { key: 'reproduction_rate', label: '再現率', num: true, render: (r) => pct(r.reproduction_rate) },
    { key: 'error_rate', label: '誤答率(60日)', num: true, render: (r) => pct(r.error_rate) },
    { key: 'overdue_reviews', label: '復習超過', num: true },
    { key: 'weakness', label: '苦手度', num: true, render: (r) => pct(r.weakness) },
    { key: 'reasons', label: '根拠', sort: false, render: (r) => h('span', { class: 'small' }, r.reasons.join(' / ')) },
  ], rows, { initialSort: { key: 'weakness', dir: -1 } }),
  h('p', { class: 'small muted detail-only' }, '苦手度は「学習済みなのに定着していない度合い」です。未学習(理解度0)の概念だけの分野は「未着手」として扱い、苦手度は算出しません。')));
}

function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + days);
  // toISOString は UTC 変換で日付がずれるため、ローカル日付から組み立てる
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function period(root, query) {
  const g = query.g || 'week';
  const today = state.meta.today;
  const defaults = { day: 13, week: 83, month: 364 };
  const from = query.from || shiftDate(today, -defaults[g]);
  const to = query.to || today;
  const gSel = h('select', { 'aria-label': '集計単位' }, [['day', '日'], ['week', '週'], ['month', '月']].map(([v, l]) => h('option', { value: v, selected: v === g }, l)));
  const fromI = h('input', { type: 'date', value: from, 'aria-label': '開始日' });
  const toI = h('input', { type: 'date', value: to, 'aria-label': '終了日' });
  const apply = () => go(`analytics?tab=period&g=${gSel.value}&from=${fromI.value}&to=${toI.value}`);
  gSel.addEventListener('change', () => go(`analytics?tab=period&g=${gSel.value}`));
  root.appendChild(h('div', { class: 'toolbar' }, h('label', {}, '集計単位'), gSel, h('label', {}, '期間'), fromI, '〜', toI, h('button', { class: 'btn', onclick: apply }, '表示')));
  let data;
  try {
    data = await api('GET', `/api/analytics/period?granularity=${g}&from=${from}&to=${to}&${sampleParam()}`);
  } catch (e) { handleError(e); return; }
  const fmt = (p) => (g === 'month' ? p : p.slice(5));
  root.appendChild(section('理解・再現の推移(主指標)', columnChart(data.rows, [
    { key: 'promotions', label: '自力正解への昇格', cls: 'bar-a' },
    { key: 'explained', label: '自力説明可能への到達', cls: 'bar-b' },
    { key: 'concepts_mastered', label: '概念の自力説明到達', cls: 'bar-c' },
  ], { formatLabel: fmt })));
  root.appendChild(section('学習量の推移(補助指標)', columnChart(data.rows, [
    { key: 'minutes', label: '学習時間(分)', cls: 'bar-a' },
  ], { formatLabel: fmt }), columnChart(data.rows, [
    { key: 'attempts', label: '演習回数', cls: 'bar-a' },
    { key: 'reviews', label: '復習回数', cls: 'bar-b' },
  ], { formatLabel: fmt })));
  root.appendChild(section('期間別の集計表', dataTable([
    { key: 'period', label: g === 'week' ? '週(月曜始まり)' : g === 'month' ? '月' : '日' },
    { key: 'promotions', label: '自力正解へ昇格', num: true },
    { key: 'explained', label: '自力説明到達', num: true },
    { key: 'regressions', label: '段階の後退', num: true },
    { key: 'concepts_mastered', label: '概念説明到達', num: true },
    { key: 'review_retention', label: '復習定着率', num: true, render: (r) => pct(r.review_retention) },
    { key: 'attempts', label: '演習', num: true },
    { key: 'correct_rate', label: '正答率', num: true, render: (r) => pct(r.correct_rate) },
    { key: 'minutes', label: '学習分', num: true },
  ], data.rows, { initialSort: { key: 'period', dir: -1 } })));
}

async function errors(root, query) {
  const data = await api('GET', `/api/analytics/errors?${sampleParam()}`);
  if (!data.total) {
    root.appendChild(h('p', { class: 'muted' }, '誤答原因の記録がまだありません。演習記録で不正解・部分正解を記録すると集計されます。'));
    return;
  }
  const groups = Object.entries(data.groups).map(([k, v]) => ({ label: k, value: v }));
  root.appendChild(h('div', { class: 'grid-2' },
    section(`誤答原因の内訳(${data.total}件)`, hbars(data.causes.filter((c) => c.count).sort((a, b) => b.count - a.count).map((c) => ({ label: c.label, value: c.count, note: c.remedy })))),
    section('原因グループ', hbars(groups),
      h('p', { class: 'small muted' }, '知識・理解の不足は概念学習で、解答技術の不足は演習方法の改善で対処します。'))));
  const mids = [...new Set(data.causes.flatMap((c) => Object.keys(c.by_middle)))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  root.appendChild(section('原因と改善策', dataTable([
    { key: 'label', label: '原因' },
    { key: 'group', label: 'グループ' },
    { key: 'count', label: '件数', num: true },
    { key: 'share', label: '割合', num: true, render: (c) => pct(c.share) },
    { key: 'A', label: '科目A', num: true },
    { key: 'B', label: '科目B', num: true },
    { key: 'remedy', label: '改善策', sort: false, render: (c) => h('span', { class: 'small' }, c.remedy) },
  ], data.causes.filter((c) => c.count), { initialSort: { key: 'count', dir: -1 } })));
  root.appendChild(section('分野 × 原因', h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
    h('thead', {}, h('tr', {}, h('th', {}, '原因'), mids.map((m) => h('th', { class: 'num', title: nodeLabel(m) }, m === '未分類' ? m : `中${m.slice(1)}`)))),
    h('tbody', {}, data.causes.filter((c) => c.count).map((c) => h('tr', {}, h('th', { scope: 'row' }, c.label),
      mids.map((m) => h('td', { class: 'num' }, c.by_middle[m] ? String(c.by_middle[m]) : '')))))))));
}

async function bfields(root) {
  const rows = await api('GET', `/api/analytics/bfields?${sampleParam()}`);
  root.appendChild(section('科目Bの分野別状況', dataTable([
    { key: 'name', label: '分野', render: (r) => [r.name, r.required ? '(必須)' : ''] },
    { key: 'selected', label: '選択予定', render: (r) => (r.selected ? '選択' : '—') },
    { key: 'questions', label: '登録問題', num: true },
    { key: 'attempted', label: '演習済み', num: true },
    { key: 'reproduction_rate', label: '再現率', num: true, render: (r) => pct(r.reproduction_rate) },
    { key: 'avg_score', label: '平均得点%', num: true, render: (r) => (r.avg_score === null ? '—' : r.avg_score.toFixed(1)) },
    { key: 'related', label: '関連中分類', sort: false, render: (r) => h('span', { class: 'small' }, r.related.map(nodeLabel).join(' / ')) },
  ], rows), h('p', { class: 'small muted' }, `選択予定の分野は「設定・データ」で変更できます。科目Bは問1(情報セキュリティ)必須、問2〜11から4問選択です(${state.meta.exam_format.source})。`)));
}
