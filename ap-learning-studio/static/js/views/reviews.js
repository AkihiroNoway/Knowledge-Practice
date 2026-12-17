// 復習: 忘却対策の間隔反復。見ずに想起 → 答え合わせ → 4段階で自己評価。
import { api, dataTable, h, handleError, levelTag, multiline, section, toast } from '../ui.js';
import { go, sampleParam, state } from '../app.js';
import { hbars, pageHead } from './common.js';

export async function render(root) {
  const [items, forecast] = await Promise.all([
    api('GET', `/api/reviews?${sampleParam()}`),
    api('GET', `/api/reviews/forecast?${sampleParam()}`),
  ]);
  root.appendChild(pageHead('復習', '期限が来た概念・問題を、何も見ずに説明・解答してから答え合わせをし、4段階で評価します。評価に応じて次回の復習日が決まります(忘れた: 翌日 / あいまい: 少し延長 / できた・余裕: 間隔を拡大)。'));

  const ratings = state.meta.review_ratings;
  const queue = items.slice().sort((a, b) => (a.due_on.localeCompare(b.due_on)) || (a.level - b.level));
  let idx = 0;
  let revealed = false;
  let done = 0;
  const card = h('div', { class: 'review-card', tabindex: -1 });
  const progress = h('p', { class: 'small muted' });

  async function showCard() {
    while (card.firstChild) card.removeChild(card.firstChild);
    revealed = false;
    progress.textContent = `残り ${queue.length - idx}件 / 本日評価済み ${done}件`;
    if (idx >= queue.length) {
      card.appendChild(h('p', {}, queue.length ? '期限が来た復習はすべて完了しました。' : '期限が来た復習はありません。'));
      card.appendChild(h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: () => go('dashboard') }, 'ホームへ')));
      return;
    }
    const it = queue[idx];
    const isConcept = it.item_type === 'concept';
    card.appendChild(h('div', { class: 'small muted' }, `${isConcept ? '概念' : '問題 科目' + it.exam_part} ・ ${it.syllabus_label || ''} ・ 期限 ${it.due_on}${it.overdue_days > 0 ? `(${it.overdue_days}日超過)` : ''}`));
    card.appendChild(h('div', { class: 'q' }, it.name));
    card.appendChild(h('p', {}, isConcept ? '何も見ずに、定義・なぜ必要か・具体例を説明してください。' : '問題を解き直すか、正解の根拠と誤答選択肢の誤りを説明してください。'));
    const answer = h('div', { class: 'answer', hidden: true });
    const revealBtn = h('button', { class: 'btn', onclick: reveal }, '答え合わせ (Space)');
    card.appendChild(revealBtn);
    card.appendChild(answer);
    const buttons = h('div', { class: 'rating-buttons' }, ratings.map((r) => h('button', { class: r.value >= 2 ? 'btn btn-primary' : 'btn', onclick: () => rate(r.value) },
      `${r.value} ${r.label}`, h('small', {}, r.desc))));
    card.appendChild(buttons);
    card.appendChild(h('div', { class: 'toolbar' },
      h('button', { class: 'btn btn-quiet', onclick: () => { idx += 1; showCard(); } }, 'スキップ'),
      h('button', { class: 'btn btn-quiet', onclick: () => go(isConcept ? `concepts/${it.item_id}` : `questions/${it.item_id}`) }, '詳細を開く')));

    async function reveal() {
      if (revealed) return;
      revealed = true;
      revealBtn.hidden = true;
      answer.hidden = false;
      try {
        if (isConcept) {
          const c = await api('GET', `/api/concepts/${it.item_id}`);
          answer.append(h('p', {}, levelTag(c.understanding, state.meta.understanding_levels, 'lv')),
            h('h3', {}, '要約'), multiline(c.summary || '—'),
            c.my_explanation ? [h('h3', {}, '前回の自分の説明'), h('div', { class: 'explain-box' }, c.my_explanation)] : null,
            c.detail ? h('div', { class: 'detail-only' }, h('h3', {}, '詳細解説'), multiline(c.detail)) : null);
        } else {
          const q = await api('GET', `/api/questions/${it.item_id}`);
          answer.append(h('p', {}, levelTag(q.stage, state.meta.question_stages, 'st'), ` ${q.book_ref || ''}`),
            q.explanation ? [h('h3', {}, '自分の解説'), h('div', { class: 'explain-box' }, q.explanation)] : h('p', { class: 'muted' }, '自分の解説は未登録です。'),
            q.memo ? [h('h3', {}, 'メモ'), multiline(q.memo)] : null);
        }
      } catch (e) { handleError(e); }
    }
    card.reveal = reveal;
    card.focus();
  }

  async function rate(value) {
    const it = queue[idx];
    if (!it) return;
    try {
      const res = await api('POST', `/api/reviews/${it.id}`, { rating: value });
      done += 1;
      toast(`次回 ${res.due_on}(${res.interval_days}日後)${value === 0 && it.item_type === 'concept' && it.level > 2 ? '。理解度を2に戻しました' : ''}`, 'ok');
      idx += 1;
      showCard();
    } catch (e) { handleError(e); }
  }

  const keyHandler = (ev) => {
    if (!document.body.contains(card)) { document.removeEventListener('keydown', keyHandler); return; }
    if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'TEXTAREA' || document.querySelector('dialog[open]')) return;
    if (ev.key === ' ') { ev.preventDefault(); card.reveal && card.reveal(); }
    if (['0', '1', '2', '3'].includes(ev.key)) { ev.preventDefault(); rate(Number(ev.key)); }
  };
  document.addEventListener('keydown', keyHandler);

  root.appendChild(h('div', { class: 'grid-2' },
    section('想起練習', progress, card, h('p', { class: 'small muted detail-only' }, 'キー操作: Space 答え合わせ / 0〜3 評価。「忘れた」と評価した概念は理解度を2(読んで理解)に戻し、正直な記録を保ちます。')),
    section('復習予定(14日)', hbars(forecast.map((f, i) => ({ label: i === 0 ? `${f.date.slice(5)} 今日まで` : f.date.slice(5), value: f.count }))))));

  root.appendChild(section(`期限が来た項目 (${items.length})`, dataTable([
    { key: 'item_type', label: '種別', render: (r) => (r.item_type === 'concept' ? '概念' : `問題(${r.exam_part})`) },
    { key: 'name', label: '名前' },
    { key: 'syllabus_label', label: '分類', render: (r) => h('span', { class: 'small' }, r.syllabus_label) },
    { key: 'due_on', label: '期限' },
    { key: 'overdue_days', label: '超過日数', num: true },
    { key: 'interval_days', label: '前回間隔', num: true },
    { key: 'lapses', label: '忘却回数', num: true },
  ], items, { onOpen: (r) => go(r.item_type === 'concept' ? `concepts/${r.item_id}` : `questions/${r.item_id}`), initialSort: { key: 'due_on', dir: 1 } })));
  showCard();
}
