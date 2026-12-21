// モジュール固有の拡張(一覧の追加列、表示プリセット、編集パネルの追加機能)
import { api } from '../api.js';
import { h, toast, todayISO, minutesLabel, openModal, relDays } from '../util.js';

function bar(pct) {
  const v = Math.max(0, Math.min(100, Math.round(pct || 0)));
  return h('span', { class: 'bar', role: 'progressbar', 'aria-valuenow': v, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { class: 'bar-fill', style: `width:${v}%` }));
}

// ---- 表示プリセット(よく使う絞り込み)
export const PRESETS = {
  tasks: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'open', label: '未完了', params: () => ({ status: '未着手|進行中|保留' }) },
    { id: 'today', label: '今日', params: () => ({ today: 1 }) },
    { id: 'done', label: '完了', params: () => ({ status: '完了' }) },
  ],
  projects: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'active', label: '進行中', params: () => ({ status: '進行中' }) },
    { id: 'open', label: '未完了', params: () => ({ status: '構想|計画中|進行中|保留' }) },
  ],
  notes: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'inbox', label: '未処理', params: () => ({ status: '未処理' }) },
    { id: 'ideas', label: 'アイデア', params: () => ({ kind: 'アイデア' }) },
    { id: 'knowledge', label: 'ナレッジ・手順', params: () => ({ kind: 'ナレッジ|手順' }) },
  ],
  learning_plans: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'active', label: '学習中', params: () => ({ status: '学習中' }) },
  ],
  books: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'reading', label: '読書中', params: () => ({ status: '読書中' }) },
    { id: 'stack', label: '積読', params: () => ({ status: '積読' }) },
  ],
  ai_requests: [
    { id: '', label: 'すべて', params: () => ({}) },
    { id: 'review', label: 'レビュー待ち', params: () => ({ status: '依頼済み|レビュー中' }) },
    { id: 'adopted', label: '採用', params: () => ({ status: '採用' }) },
  ],
};

// ---- 一覧の追加列(計算列)
export const COLUMNS_EXTRA = {
  projects: [{ name: 'tasks', label: '未完了/全タスク', sortKey: 'task_open', render: (it) => h('span', { class: 'num' }, `${it.task_open}/${it.task_total}`) }],
  learning_plans: [{
    name: 'total', label: '累計 / 目標', sortKey: 'total_minutes',
    render: (it) => h('span', { class: 'cell-progress' }, it.target_hours ? bar((it.total_minutes / (it.target_hours * 60)) * 100) : null,
      h('span', { class: 'num' }, `${minutesLabel(it.total_minutes)}${it.target_hours ? ` / ${it.target_hours}h` : ''}`)),
  }, {
    name: 'last_studied', label: '最終学習日', sortKey: 'last_studied',
    render: (it) => (it.last_studied ? h('span', { class: relDays(it.last_studied) <= -7 && it.status === '学習中' ? 'warn' : '' }, it.last_studied) : ''),
  }],
  books: [{
    name: 'pages', label: '進捗', render: (it) => (it.total_pages ? h('span', { class: 'cell-progress' }, bar(((it.current_page || 0) / it.total_pages) * 100), h('span', { class: 'num' }, `${it.current_page || 0}/${it.total_pages}`)) : ''),
  }],
};

// ---- 共通: 結果表示モーダル
function resultModal(title, text, actions = []) {
  const ta = h('textarea', { class: 'input', rows: 14, readonly: true, 'aria-label': title });
  ta.value = text;
  openModal({
    title, wide: true, body: ta,
    actions: [{ label: 'コピー', onClick: async () => { await copy(text); } }, ...actions, { label: '閉じる', primary: true }],
  });
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('クリップボードにコピーしました。', 'success'); }
  catch { toast('コピーできませんでした。テキストを選択して手動でコピーしてください。', 'error'); }
}

const btn = (label, onclick, title) => h('button', { type: 'button', class: 'btn btn-small', onclick, title }, label);

// ---- 子データ一覧(プロジェクトのタスク、学習テーマの記録)
function childPanel(title, items, renderItem, addForm) {
  return h('section', { class: 'child-panel' }, h('h3', {}, title, h('span', { class: 'count' }, items.length)), addForm,
    items.length ? h('ul', { class: 'child-list' }, items.map(renderItem)) : h('p', { class: 'empty' }, 'まだありません。'));
}

export const EXT = {
  tasks: {
    actions: (view, rec) => (rec.id ? [
      btn('今日やる', async () => { view.setField('planned_date', todayISO()); await view.save(); }, '実施予定日を今日に設定して保存'),
      rec.status !== '完了' ? btn('完了にする', async () => { view.setField('status', '完了'); await view.save(); }) : null,
    ] : [btn('今日やる', () => view.setField('planned_date', todayISO()))]),
  },

  projects: {
    below: (view, rec) => {
      const wrap = h('div', { class: 'child-wrap' }, h('p', { class: 'muted' }, '読み込み中...'));
      const load = async () => {
        const res = await api.list('tasks', { project_id: rec.id, limit: 500, sort: 'status', order: 'asc' });
        const input = h('input', { class: 'input', placeholder: 'タスクを追加(Enter)', maxlength: 200, 'aria-label': 'タスク名' });
        const date = h('input', { class: 'input input-date', type: 'date', 'aria-label': '期限' });
        const add = h('form', { class: 'quick-add', onsubmit: async (e) => {
          e.preventDefault();
          if (!input.value.trim()) return;
          try { await api.create('tasks', { title: input.value.trim(), project_id: rec.id, due_date: date.value || null }); input.value = ''; await load(); input.focus(); view.reload(); }
          catch (err) { toast(Object.values(err.fields || {}).join(' ') || err.message, 'error'); }
        } }, input, date, h('button', { type: 'submit', class: 'btn btn-small' }, '追加'));
        wrap.replaceChildren(childPanel('タスク', res.items, (t) => h('li', { class: `child-item ${t.status === '完了' ? 'is-done' : ''}` },
          h('input', { type: 'checkbox', class: 'checkbox', checked: t.status === '完了', 'aria-label': `${t.title} の完了`, onchange: async (e) => {
            try { await api.update('tasks', t.id, { status: e.target.checked ? '完了' : '未着手' }); await load(); view.reload(); }
            catch (err) { toast(err.message, 'error'); }
          } }),
          h('a', { href: `#/r/tasks/${t.id}` }, t.title),
          h('span', { class: 'muted' }, t.status),
          t.due_date ? h('span', { class: relDays(t.due_date) < 0 && t.status !== '完了' ? 'warn' : 'muted' }, t.due_date) : null), add));
      };
      load().catch((e) => toast(e.message, 'error'));
      return wrap;
    },
  },

  learning_plans: {
    below: (view, rec) => {
      const wrap = h('div', { class: 'child-wrap' });
      const load = async () => {
        const res = await api.list('learning_logs', { plan_id: rec.id, limit: 500, sort: 'date', order: 'desc' });
        const total = res.items.reduce((s, l) => s + l.minutes, 0);
        const content = h('input', { class: 'input', placeholder: '学習内容(Enterで記録)', maxlength: 200, 'aria-label': '学習内容' });
        const minutes = h('input', { class: 'input input-num', type: 'number', min: 1, max: 1440, value: 30, 'aria-label': '学習時間(分)' });
        const und = h('select', { class: 'input input-small', 'aria-label': '理解度' }, h('option', { value: '' }, '理解度'), [1, 2, 3, 4, 5].map((n) => h('option', { value: n }, String(n))));
        const add = h('form', { class: 'quick-add', onsubmit: async (e) => {
          e.preventDefault();
          if (!content.value.trim()) return;
          try {
            await api.create('learning_logs', { plan_id: rec.id, content: content.value.trim(), minutes: Number(minutes.value), understanding: und.value ? Number(und.value) : null, date: todayISO() });
            content.value = ''; await load(); view.reload(); toast('学習を記録しました。', 'success');
          } catch (err) { toast(Object.values(err.fields || {}).join(' ') || err.message, 'error'); }
        } }, content, minutes, h('span', { class: 'muted' }, '分'), und, h('button', { type: 'submit', class: 'btn btn-small' }, '今日の記録'));
        const pct = rec.target_hours ? (total / (rec.target_hours * 60)) * 100 : null;
        wrap.replaceChildren(
          h('div', { class: 'stat-row' },
            h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, '累計'), h('strong', { class: 'num' }, minutesLabel(total))),
            h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, '目標'), h('strong', { class: 'num' }, rec.target_hours ? `${rec.target_hours}時間` : '未設定')),
            h('div', { class: 'stat stat-wide' }, h('span', { class: 'stat-label' }, '達成率'), pct !== null ? h('span', { class: 'cell-progress' }, bar(pct), h('strong', { class: 'num' }, `${Math.round(pct)}%`)) : '—')),
          childPanel('学習記録', res.items, (l) => h('li', { class: 'child-item' },
            h('span', { class: 'num' }, l.date), h('a', { href: `#/r/learning_logs/${l.id}` }, l.content),
            h('span', { class: 'num muted' }, minutesLabel(l.minutes)), l.understanding ? h('span', { class: 'muted' }, `理解度${l.understanding}`) : null), add));
      };
      load().catch((e) => toast(e.message, 'error'));
      return wrap;
    },
  },

  notes: {
    actions: (view) => [
      btn('キーワード→タグ候補', async () => {
        const text = `${view.getField('title')}\n${view.getField('body')}`;
        try {
          const r = await api.aiAssist({ action: 'keywords', text });
          const words = (r.keywords || []).map((k) => k.word).slice(0, 5);
          if (!words.length) { toast('キーワードが見つかりませんでした。', 'info'); return; }
          const cur = (view.getField('tags') || '').split(/[,、]/).map((s) => s.trim()).filter(Boolean);
          const merged = [...new Set([...cur, ...words])];
          view.setField('tags', merged);
          toast(`タグ候補を追加しました(${r.provider === 'local' ? 'ローカル処理' : '外部AI'})。不要なものは削除してください。`, 'success', 5000);
        } catch (e) { toast(e.message, 'error'); }
      }, '本文から重要語を抽出してタグ欄に追加します(外部通信なし)'),
      btn('要約', async () => {
        try {
          const r = await api.aiAssist({ action: 'summarize', text: view.getField('body') });
          resultModal(`要約(${r.provider === 'local' ? 'ローカル抽出型' : '外部AI'})`, r.result + (r.note ? `\n\n※${r.note}` : ''));
        } catch (e) { toast(e.message, 'error'); }
      }, '本文の要点を抽出します'),
    ],
  },

  ai_requests: {
    actions: (view) => {
      const external = view.meta.ai && view.meta.ai.provider === 'anthropic';
      return [
        btn('プロンプト雛形', () => {
          const prompt = view.getField('prompt');
          const make = async () => {
            const r = await api.aiAssist({ action: 'prompt', purpose: view.getField('purpose'), title: view.getField('title'), text: prompt });
            view.setField('prompt', r.result);
            toast('目的別の雛形をプロンプト欄に設定しました。(記入)箇所を埋めてください。', 'success', 5000);
          };
          if (prompt && prompt.trim()) {
            import('../util.js').then(({ confirmDialog }) => confirmDialog('現在のプロンプトを雛形に組み込んで置き換えます。よろしいですか?', { okLabel: '置き換える' }))
              .then((ok) => ok && make().catch((e) => toast(e.message, 'error')));
          } else make().catch((e) => toast(e.message, 'error'));
        }, '目的に応じた構造化プロンプトを作成します(外部通信なし)'),
        btn('プロンプトをコピー', () => copy(view.getField('prompt') || ''), '任意のAIツールに貼り付けて使用します'),
        external ? btn('外部AIで実行', async () => {
          const prompt = view.getField('prompt');
          if (!prompt || !prompt.trim()) { toast('プロンプトを入力してください。', 'error'); return; }
          const { confirmDialog } = await import('../util.js');
          const ok = await confirmDialog(`プロンプトを外部AI(${view.meta.ai.model})へ送信します。機密情報・個人情報が含まれていないことを確認してください。API利用料金が発生します。`, { okLabel: '送信する' });
          if (!ok) return;
          toast('外部AIで実行中です...', 'info');
          try {
            const r = await api.aiAssist({ action: 'run', text: prompt });
            if (r.error) { toast(r.error, 'error'); return; }
            view.setField('output', r.result);
            view.setField('status', 'レビュー中');
            view.setField('ai_tool', r.model || 'Claude');
            toast('生成結果を設定しました。内容を検証してから保存してください。', 'success', 5000);
          } catch (e) { toast(e.message, 'error'); }
        }, '設定済みの外部AI APIで実行します') : h('span', { class: 'muted hint' }, '外部AI: 無効(手動でコピー&貼り付け)'),
        btn('生成結果を要約', async () => {
          try {
            const r = await api.aiAssist({ action: 'summarize', text: view.getField('output') });
            resultModal('生成結果の要約', r.result);
          } catch (e) { toast(e.message, 'error'); }
        }),
      ];
    },
  },

  reviews: {
    actions: (view) => [
      btn('自動集計を挿入', async () => {
        try {
          const s = await api.reviewSummary(view.getField('period'), view.getField('period_start'));
          view.setField('metrics', s.text);
          toast('期間中の実績を「活動実績」に挿入しました。', 'success');
        } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, 'error'); }
      }, '対象期間の完了タスク・学習時間・ノート・読了・AI成果物を集計します'),
      btn('タイトルを自動設定', () => {
        view.setField('title', `${view.getField('period')}レビュー ${view.getField('period_start')}`);
      }),
      btn('前回の次の行動を参照', async () => {
        try {
          const res = await api.list('reviews', { period: view.getField('period'), sort: 'period_start', order: 'desc', limit: 5 });
          const prev = res.items.find((r) => r.period_start < view.getField('period_start'));
          if (!prev) { toast('前回のレビューがありません。', 'info'); return; }
          resultModal(`前回(${prev.period_start})の次の行動`, prev.next_actions || '(記入なし)');
        } catch (e) { toast(e.message, 'error'); }
      }),
    ],
  },
};
