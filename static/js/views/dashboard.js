// ダッシュボード: 今日取り組むこと / 進行中のプロジェクト / 学習状況 / 最近の成果物 / 未処理のアイデア
import { api } from '../api.js';
import { h, toast, dueLabel, relDays, minutesLabel, parseTags, todayISO } from '../util.js';

const RES_LABEL = { ai_requests: 'AI成果物', notes: 'ナレッジ', projects: '完了PJ' };

function panel(id, title, count, actions, body, foot) {
  return h('section', { class: 'dash-panel', id: `dash-${id}`, 'aria-labelledby': `dash-${id}-title` },
    h('header', { class: 'dash-head' },
      h('h2', { id: `dash-${id}-title` }, title, count !== null ? h('span', { class: 'count' }, count) : null),
      h('div', { class: 'dash-actions' }, actions)),
    h('div', { class: 'dash-body' }, body),
    foot ? h('footer', { class: 'dash-foot' }, foot) : null);
}

const sampleTag = (it) => (it.is_sample ? h('span', { class: 'tag tag-sample', title: 'サンプルデータ' }, 'サンプル') : null);
const empty = (msg) => h('p', { class: 'empty' }, msg);

function bar(pct, label) {
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': label || '進捗' },
    h('div', { class: 'bar-fill', style: `width:${v}%` }));
}

export async function renderDashboard(main, state) {
  const token = location.hash; // 描画完了前に別画面へ移動した場合は描画しない
  const rerender = () => { if (location.hash === token) renderDashboard(main, state); };
  let d;
  try { d = await api.dashboard(); } catch (e) { toast(e.message, 'error'); return; }

  // 1. 今日取り組むこと
  const completeTask = async (t, ev) => {
    ev.stopPropagation();
    try { await api.update('tasks', t.id, { status: '完了' }); toast(`完了: ${t.title}`, 'success'); rerender(); }
    catch (e) { toast(e.message, 'error'); }
  };
  const todayList = d.today.tasks.length ? h('ul', { class: 'dash-list' }, d.today.tasks.map((t) => {
    const n = relDays(t.due_date);
    return h('li', { class: 'dash-item', tabindex: 0, onclick: () => (location.hash = `#/r/tasks/${t.id}`),
      onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/tasks/${t.id}`; } },
      h('button', { type: 'button', class: 'check', title: '完了にする', 'aria-label': `${t.title} を完了にする`, onclick: (e) => completeTask(t, e) }, ''),
      h('div', { class: 'item-main' },
        h('div', { class: 'item-title' }, t.priority === '高' ? h('span', { class: 'prio-high', title: '優先度 高' }, '高') : null, t.title, sampleTag(t)),
        h('div', { class: 'item-sub' },
          t.project_title ? h('span', {}, t.project_title) : h('span', { class: 'muted' }, '単独タスク'),
          t.due_date ? h('span', { class: n < 0 ? 'warn' : '' }, `期限 ${dueLabel(t.due_date)}`) : null,
          t.estimate_min ? h('span', {}, `見積 ${minutesLabel(t.estimate_min)}`) : null)));
  })) : empty('今日予定のタスクはありません。タスクの「実施予定日」を今日にすると表示されます。');
  const est = d.today.tasks.reduce((s, t) => s + (t.estimate_min || 0), 0);

  // 2. 進行中のプロジェクト
  const projList = d.projects.length ? h('ul', { class: 'dash-list' }, d.projects.map((p) => h('li', {
    class: 'dash-item dash-item-block', tabindex: 0, onclick: () => (location.hash = `#/r/projects/${p.id}`),
    onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/projects/${p.id}`; } },
  h('div', { class: 'item-title' }, p.priority === '高' ? h('span', { class: 'prio-high' }, '高') : null, p.title, sampleTag(p)),
  h('div', { class: 'item-progress' }, bar(p.progress, `${p.title} の進捗`), h('span', { class: 'num' }, `${p.progress}%`)),
  h('div', { class: 'item-sub' },
    h('span', {}, p.category),
    p.due_date ? h('span', { class: relDays(p.due_date) < 0 ? 'warn' : '' }, `期限 ${p.due_date}(${dueLabel(p.due_date)})`) : null,
    h('span', {}, `未完了 ${p.task_open}/${p.task_total}`)),
  p.next_action ? h('div', { class: 'item-next' }, '次: ', p.next_action) : null)))
    : empty('進行中のプロジェクトはありません。');

  // 3. 学習状況
  const maxMin = Math.max(30, ...d.learning.last7.map((x) => x.minutes));
  const wd = ['日', '月', '火', '水', '木', '金', '土'];
  const chart = h('div', { class: 'mini-chart', role: 'img', 'aria-label': '直近7日間の学習時間: ' + d.learning.last7.map((x) => `${x.date.slice(5)} ${x.minutes}分`).join('、') },
    d.learning.last7.map((x) => {
      const dt = new Date(x.date + 'T00:00:00');
      return h('div', { class: 'mini-col', title: `${x.date}: ${x.minutes}分` },
        h('span', { class: 'mini-val num' }, x.minutes ? x.minutes : ''),
        h('div', { class: 'mini-bar-wrap' }, h('div', { class: `mini-bar ${x.date === todayISO() ? 'today' : ''}`, style: `height:${Math.round((x.minutes / maxMin) * 100)}%` })),
        h('span', { class: 'mini-label' }, wd[dt.getDay()]));
    }));
  const planList = d.learning.plans.length ? h('ul', { class: 'dash-list' }, d.learning.plans.map((p) => {
    const pct = p.target_hours ? (p.total_minutes / (p.target_hours * 60)) * 100 : 0;
    const since = relDays(p.last_studied);
    return h('li', { class: 'dash-item dash-item-block', tabindex: 0, onclick: () => (location.hash = `#/r/learning_plans/${p.id}`),
      onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/learning_plans/${p.id}`; } },
    h('div', { class: 'item-title' }, p.title, sampleTag(p)),
    p.target_hours ? h('div', { class: 'item-progress' }, bar(pct, `${p.title} の達成率`), h('span', { class: 'num' }, `${minutesLabel(p.total_minutes)} / ${p.target_hours}h`))
      : h('div', { class: 'item-sub' }, `累計 ${minutesLabel(p.total_minutes)}`),
    h('div', { class: 'item-sub' }, h('span', {}, p.area),
      p.last_studied ? h('span', { class: since <= -7 ? 'warn' : '' }, `最終 ${since === 0 ? '今日' : `${-since}日前`}`) : h('span', { class: 'warn' }, '未着手')),
    p.next_step ? h('div', { class: 'item-next' }, '次: ', p.next_step) : null);
  })) : empty('学習中のテーマはありません。');
  const reading = d.reading.length ? h('div', { class: 'dash-sub' }, h('h3', {}, '読書中'),
    h('ul', { class: 'dash-list compact' }, d.reading.map((b) => h('li', { class: 'dash-item', tabindex: 0, onclick: () => (location.hash = `#/r/books/${b.id}`),
      onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/books/${b.id}`; } },
    h('div', { class: 'item-main' }, h('div', { class: 'item-title' }, b.title, sampleTag(b)),
      b.total_pages ? h('div', { class: 'item-progress' }, bar((b.current_page || 0) / b.total_pages * 100, `${b.title} の読書進捗`), h('span', { class: 'num' }, `${b.current_page || 0}/${b.total_pages}p`)) : null))))) : null;

  // 4. 最近の成果物
  const outList = d.outputs.length ? h('ul', { class: 'dash-list' }, d.outputs.map((o) => h('li', {
    class: 'dash-item', tabindex: 0, onclick: () => (location.hash = `#/r/${o.resource}/${o.id}`),
    onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/${o.resource}/${o.id}`; } },
  h('div', { class: 'item-main' },
    h('div', { class: 'item-title' }, o.title, sampleTag(o)),
    h('div', { class: 'item-sub' }, h('span', { class: 'kind' }, RES_LABEL[o.resource]), h('span', {}, o.sub), h('span', {}, o.status), h('span', { class: 'num' }, o.date || ''))))))
    : empty('成果物はまだありません。AI依頼を「採用」にする、ナレッジを「整理済み」にすると表示されます。');

  // 5. 未処理のアイデア
  const triage = async (n, status, ev) => {
    ev.stopPropagation();
    try { await api.update('notes', n.id, { status }); toast(`「${n.title}」を${status}にしました。`, 'success'); rerender(); }
    catch (e) { toast(e.message, 'error'); }
  };
  const ideaList = d.ideas.items.length ? h('ul', { class: 'dash-list' }, d.ideas.items.map((n) => h('li', {
    class: 'dash-item dash-item-block', tabindex: 0, onclick: () => (location.hash = `#/r/notes/${n.id}`),
    onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/r/notes/${n.id}`; } },
  h('div', { class: 'item-title' }, n.title, sampleTag(n)),
  h('div', { class: 'item-sub' }, h('span', { class: 'kind' }, n.kind), parseTags(n.tags).slice(0, 3).map((t) => h('span', { class: 'tagtext' }, '#' + t)),
    h('span', { class: 'num muted' }, String(n.created_at).slice(5, 10))),
  h('div', { class: 'triage' },
    h('button', { type: 'button', class: 'btn btn-tiny', onclick: (e) => triage(n, '検討中', e) }, '検討中へ'),
    h('button', { type: 'button', class: 'btn btn-tiny', onclick: (e) => triage(n, '整理済み', e) }, '整理済み'),
    h('button', { type: 'button', class: 'btn btn-tiny', onclick: (e) => triage(n, '保留', e) }, '保留')))))
    : empty('未処理のアイデア・メモはありません。C キーで素早く記録できます。');

  const { openCapture } = await import('../app.js');
  const grid = h('div', { class: 'dash-grid' },
    panel('today', '今日取り組むこと', d.today.tasks.length,
      [h('a', { class: 'btn btn-tiny', href: '#/r/tasks' }, '一覧')], todayList,
      h('span', { class: 'muted' }, `本日完了 ${d.today.done_today}件 ・ 見積合計 ${minutesLabel(est)}`)),
    panel('projects', '進行中のプロジェクト', d.projects.length, [h('a', { class: 'btn btn-tiny', href: '#/r/projects' }, '一覧')], projList),
    panel('learning', '学習状況', null, [h('a', { class: 'btn btn-tiny', href: '#/r/learning_logs/new' }, '＋記録')],
      h('div', {}, h('div', { class: 'learn-summary' }, h('span', {}, '今週 '), h('strong', { class: 'num' }, minutesLabel(d.learning.week_minutes)), h('span', { class: 'muted' }, '(月曜起点)')), chart, planList, reading)),
    panel('outputs', '最近の成果物', d.outputs.length, [h('a', { class: 'btn btn-tiny', href: '#/r/ai_requests' }, 'AI成果物')], outList),
    panel('ideas', '未処理のアイデア', d.ideas.total,
      [h('button', { type: 'button', class: 'btn btn-tiny', onclick: () => openCapture('idea') }, '＋記録')], ideaList,
      d.ideas.total > d.ideas.items.length ? h('a', { href: '#/r/notes' }, `ほか ${d.ideas.total - d.ideas.items.length}件`) : null),
  );
  const head = h('div', { class: 'view-head dash-title' },
    h('h1', {}, 'ダッシュボード'),
    h('span', { class: 'muted' }, new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })),
    d.sample_count ? h('span', { class: 'notice' }, 'サンプルデータを含みます。実データと区別するため「サンプル」と表示しています。') : null,
    h('button', { type: 'button', class: 'btn btn-small push-right', onclick: rerender, title: '再読み込み' }, '更新'));
  if (location.hash !== token) return;
  main.replaceChildren(h('div', { class: 'view view-dashboard' }, head, grid));
  if (!d.sample_count && !d.projects.length && !d.today.tasks.length && !d.ideas.total && !d.learning.plans.length) {
    grid.before(h('div', { class: 'panel onboarding' },
      h('strong', {}, 'はじめに: '), 'データがまだありません。',
      h('a', { href: '#/data' }, 'データ管理'), ' でサンプルデータを読み込んで操作を試すか、C キーで最初のアイデアを記録してください。'));
  }
}
