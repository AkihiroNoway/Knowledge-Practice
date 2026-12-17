// ホーム: 今日やること、理解と再現性の指標、苦手分野。
import { api, h, handleError, toast } from '../ui.js';
import { go, sampleParam, state } from '../app.js';
import { hbars, metric, pageHead, rate, stageStack } from './common.js';

export async function render(root) {
  const sp = sampleParam();
  const [ov, weak, forecast, todays] = await Promise.all([
    api('GET', `/api/analytics/overview?${sp}`),
    api('GET', `/api/analytics/weakness?${sp}`),
    api('GET', `/api/reviews/forecast?${sp}`),
    api('GET', `/api/plans?from=${state.meta.today}&to=${state.meta.today}`),
  ]);
  const examText = ov.days_to_exam === null ? '試験日未設定' : (ov.days_to_exam >= 0 ? `試験まで ${ov.days_to_exam}日` : '試験日を過ぎています');
  root.appendChild(pageHead('ホーム', '今日やることと、理解・再現性の状況を確認します。学習時間や問題数より「何も見ずに説明・正解できるか」を重視して表示します。',
    h('span', { class: 'muted' }, `${ov.today} / ${examText}`)));

  if (!ov.concepts_total && !ov.questions_total) {
    root.appendChild(h('div', { class: 'notice' },
      h('p', {}, 'まだデータがありません。サンプルデータで操作を試すか、参考書・概念・問題を登録して始めてください。'),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn btn-primary', onclick: async () => {
          try { await api('POST', '/api/sample/load'); toast('サンプルデータを読み込みました', 'ok'); go('dashboard'); location.reload(); } catch (e) { handleError(e); }
        } }, 'サンプルデータを読み込む'),
        h('button', { class: 'btn', onclick: () => go('books') }, '参考書を登録する'),
        h('button', { class: 'btn', onclick: () => go('concepts') }, '概念を登録する'))));
  } else if (ov.sample_rows && state.sample !== 'exclude') {
    root.appendChild(h('div', { class: 'notice warn small' },
      'サンプルデータ(架空)を含めて表示しています。実データだけを見るには上部の「サンプル」切替を使うか、設定・データ画面でサンプルを削除してください。'));
  }

  root.appendChild(h('div', { class: 'metrics' },
    metric('再現率', rate(ov.reproduction_rate), '演習済み問題のうち自力正解以上', true),
    metric('説明可能率', rate(ov.explain_rate), '演習済み問題のうち自力説明可能', true),
    metric('概念説明率', rate(ov.concept_explain_rate), `${ov.concepts_total}概念のうち自力説明以上`, true),
    metric('復習定着率(30日)', rate(ov.review_retention_30d), `${ov.reviews_30d}回の復習のうち想起成功`),
    metric('今日の復習', String(ov.review_due), ov.review_overdue ? `うち期限超過 ${ov.review_overdue}` : '期限超過なし'),
    metric('自力正解への昇格(7日)', String(ov.promotions_7d), `演習 ${ov.attempts_7d}回 / 学習 ${ov.minutes_7d}分`)));

  // 今日の計画
  const planPanel = h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, '今日の学習計画'));
  if (todays.length) {
    for (const p of todays) {
      const c = p.content;
      planPanel.appendChild(h('div', { class: 'stack' },
        h('p', {}, h('button', { class: 'linklike', onclick: () => go(`plans/${p.id}`) }, p.title), ` (進捗 ${Math.round(p.progress * 100)}%)`),
        h('ol', { class: 'plain' }, c.goals.map((g) => h('li', {}, g)))));
    }
  } else {
    planPanel.appendChild(h('p', { class: 'muted' }, '今日の計画はまだありません。使える時間に合わせて生成してください。'));
    planPanel.appendChild(h('div', { class: 'toolbar' }, state.meta.plan_modes.map((m) =>
      h('button', { class: m.value === state.settings.daily_mode ? 'btn btn-primary' : 'btn', onclick: async () => {
        try {
          const created = await api('POST', '/api/plans/generate', { mode: m.value, days: 1, sample: state.sample });
          go(`plans/${created[0].id}`);
        } catch (e) { handleError(e); }
      } }, `${m.label} ${m.minutes}分を生成`))));
  }

  const weakPanel = h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, '苦手分野(優先して取り組む分野)'));
  if (weak.length) {
    weakPanel.appendChild(h('table', { class: 'table compact' },
      h('thead', {}, h('tr', {}, h('th', {}, '中分類'), h('th', { class: 'num' }, '苦手度'), h('th', {}, '根拠'), h('th', { class: 'detail-only' }, '推奨行動'))),
      h('tbody', {}, weak.map((w) => h('tr', {},
        h('td', {}, h('button', { class: 'linklike', onclick: () => go(`syllabus/${w.id}`) }, `${w.code} ${w.name}`)),
        h('td', { class: 'num' }, rate(w.weakness)),
        h('td', { class: 'small' }, w.reasons.join(' / ') || '—'),
        h('td', { class: 'small detail-only' }, w.action))))));
    weakPanel.appendChild(h('p', { class: 'small muted detail-only' },
      '苦手度 = 1 − 習熟度。習熟度は「学習済み概念の平均理解度(40%)」「演習済み問題の平均段階(40%)」「直近60日の正答度(20%)」を、データのある項目だけで加重平均したものです。'));
  } else {
    weakPanel.appendChild(h('p', { class: 'muted' }, '理解度の記録や演習記録が増えると表示されます。'));
  }

  const levels = h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, '理解と再現の分布'),
    h('h3', {}, '概念の理解度'), stageStack(ov.concept_levels, state.meta.understanding_levels, 'lv'),
    h('h3', { style: 'margin-top:12px' }, '問題演習の段階'), stageStack(ov.question_stages, state.meta.question_stages, 'st'));

  const fc = h('section', { class: 'panel' }, h('h2', { class: 'panel-title' }, '復習予定(14日)'),
    hbars(forecast.map((f, i) => ({ label: i === 0 ? `${f.date.slice(5)} (今日まで)` : f.date.slice(5), value: f.count }))),
    h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: () => go('reviews') }, '復習を始める')));

  root.appendChild(h('div', { class: 'grid-2' }, planPanel, weakPanel));
  root.appendChild(h('div', { class: 'grid-2', style: 'margin-top:16px' }, levels, fc));
}
