// 評価ルーブリック管理・人間によるブラインド評価
import { esc, fmtDate, table, options, openModal, closeModal, formValues, toast, showError, confirmDialog, pageHead, badge, persistedState } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getRun, getRubric, getSession, getExperiment, versionLabel } from '../state.js';
import { providerLabel } from '../core/constants.js';
import { settingsSummary } from '../core/condition.js';
import { scoreFormHtml, bindScoreForm, readScores } from './common.js';

const tabState = persistedState('evaluation', { tab: 'blind' });
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const blindLabel = (i) => (i < 26 ? `回答 ${LETTERS[i]}` : `回答 ${i + 1}`);

function sessionProgress(s) {
  const evs = state.data.evaluations.filter((e) => e.sessionId === s.id);
  const done = new Set(evs.map((e) => e.runId));
  return { done: s.runIds.filter((r) => done.has(r)).length, total: s.runIds.length };
}

export async function renderIndex(main, { refresh }) {
  const d = state.data;
  const draw = () => {
    const sessions = [...d.blindSessions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((s) => ({ ...s, _p: sessionProgress(s) }));
    main.innerHTML = pageHead('評価', `<button class="btn btn-primary" data-shortcut="new" id="new-btn">${tabState.tab === 'blind' ? '新規ブラインド評価(N)' : '新規ルーブリック(N)'}</button>`, '評価観点(ルーブリック)を管理し、モデル名を伏せた状態で出力を人間が評価します。') + `
      <div class="tabs" role="tablist">
        <button role="tab" aria-selected="${tabState.tab === 'blind'}" data-tab="blind">ブラインド評価</button>
        <button role="tab" aria-selected="${tabState.tab === 'rubrics'}" data-tab="rubrics">評価ルーブリック</button>
      </div>
      ${tabState.tab === 'blind' ? `
        <p class="help">ブラインド評価では、提供元・モデル名・設定・コストを伏せ、提示順を無作為化して「回答A・B…」として評価します。全件評価後に結果を開示できます。</p>
        ${table({
          state: {}, rows: sessions, empty: 'ブラインド評価はまだありません。実験画面または実行記録の選択から開始できます。',
          columns: [
            { key: 't', label: 'セッション', render: (s) => `<a href="#/blind/${s.id}">${esc(s.title)}</a>` },
            { key: 'x', label: '実験', render: (s) => (s.experimentId ? esc(getExperiment(s.experimentId)?.title || '—') : '—') },
            { key: 'r', label: 'ルーブリック', render: (s) => esc(getRubric(s.rubricId)?.name || '—') },
            { key: 'e', label: '評価者', render: (s) => esc(s.evaluator || '—') },
            { key: 'p', label: '進捗', cls: 'num', render: (s) => `${s._p.done} / ${s._p.total}` },
            { key: 's', label: '状態', render: (s) => (s.revealed ? badge('開示済み', 'ok') : badge('評価中', 'accent')) },
            { key: 'c', label: '作成日時', cls: 'nowrap', render: (s) => fmtDate(s.createdAt) },
            { key: 'a', label: '', render: (s) => `<button class="btn btn-small btn-danger" data-del-session="${s.id}">削除</button>` },
          ],
        })}` : rubricsHtml()}`;
    main.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { tabState.tab = b.dataset.tab; draw(); }));
    main.querySelector('#new-btn').addEventListener('click', () => (tabState.tab === 'blind' ? openBlindCreate({}) : openRubricEditor(null, refresh)));
    main.querySelectorAll('[data-del-session]').forEach((b) => b.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'ブラインド評価の削除', message: 'セッションを削除します。入力済みの評価結果は残ります(削除前に自動バックアップを作成します)。', okLabel: '削除する', danger: true })) return;
      try { await api.del(wsPath(`/blindSessions/${b.dataset.delSession}`)); toast('削除しました', 'ok'); refresh(); } catch (err) { showError(err); }
    }));
    main.querySelectorAll('[data-edit-rubric]').forEach((b) => b.addEventListener('click', () => openRubricEditor(getRubric(b.dataset.editRubric), refresh)));
    main.querySelectorAll('[data-copy-rubric]').forEach((b) => b.addEventListener('click', () => {
      const src = getRubric(b.dataset.copyRubric);
      openRubricEditor({ ...structuredClone(src), id: null, name: `${src.name}(複製)` }, refresh);
    }));
    main.querySelectorAll('[data-del-rubric]').forEach((b) => b.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'ルーブリックの削除', message: '評価・実験で使用中のルーブリックは削除できません。', okLabel: '削除する', danger: true })) return;
      try { await api.del(wsPath(`/rubrics/${b.dataset.delRubric}`)); toast('削除しました', 'ok'); refresh(); } catch (err) { showError(err, '削除できません'); }
    }));
  };
  draw();
}

function rubricsHtml() {
  return state.data.rubrics.map((r) => {
    const used = state.data.evaluations.filter((e) => e.rubricId === r.id).length;
    return `<div class="panel"><div class="inline" style="justify-content:space-between"><div class="panel-title">${esc(r.name)}</div>
      <div class="actions"><button class="btn btn-small" data-edit-rubric="${r.id}">編集</button><button class="btn btn-small" data-copy-rubric="${r.id}">複製</button><button class="btn btn-small btn-danger" data-del-rubric="${r.id}">削除</button></div></div>
      <p class="muted small">${esc(r.description || '')}</p>
      <p class="small">尺度 ${r.scaleMin}〜${r.scaleMax} / 観点 ${r.criteria.length} / 使用中の評価 ${used} 件${used ? '(尺度変更・観点削除は不可)' : ''}</p>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>キー</th><th>観点</th><th>説明</th><th class="num">既定の重み</th><th>評価基準</th></tr></thead><tbody>
      ${r.criteria.map((c) => `<tr><td class="mono">${esc(c.key)}</td><td><strong>${esc(c.label)}</strong></td><td>${esc(c.description)}</td><td class="num">${c.weight}</td><td class="small">${Object.entries(c.anchors || {}).map(([k, v]) => `${k}: ${esc(v)}`).join('<br>')}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  }).join('');
}

function openRubricEditor(rubric, refresh) {
  let criteria = rubric ? structuredClone(rubric.criteria) : structuredClone(state.data.rubrics[0]?.criteria || []);
  const isEdit = Boolean(rubric?.id);
  const critRows = () => criteria.map((c, i) => `<fieldset><legend>観点 ${i + 1}</legend><div class="form-grid">
      <label class="field"><span class="req">キー(英字)</span><input type="text" name="c_key_${i}" value="${esc(c.key)}" required pattern="[A-Za-z][A-Za-z0-9_]*"></label>
      <label class="field"><span class="req">観点名</span><input type="text" name="c_label_${i}" value="${esc(c.label)}" required></label>
      <label class="field"><span>既定の重み</span><input type="number" name="c_weight_${i}" value="${c.weight ?? 1}" min="0" max="100" step="0.5"></label>
      <div class="field" style="justify-content:flex-end"><button type="button" class="btn btn-small" data-rm="${i}">この観点を削除</button></div>
      <label class="field wide"><span>説明</span><input type="text" name="c_desc_${i}" value="${esc(c.description)}"></label>
      <label class="field wide"><span>評価基準(1行に「点数: 説明」)</span><textarea name="c_anchors_${i}" rows="3">${esc(Object.entries(c.anchors || {}).map(([k, v]) => `${k}: ${v}`).join('\n'))}</textarea></label>
    </div></fieldset>`).join('');
  openModal({
    title: isEdit ? 'ルーブリックを編集' : '新規ルーブリック', wide: true,
    body: `<form id="rb-form"><div class="form-grid">
        <label class="field wide"><span class="req">名前</span><input type="text" name="name" required value="${esc(rubric?.name || '')}"></label>
        <label class="field wide"><span>説明</span><textarea name="description" rows="2">${esc(rubric?.description || '')}</textarea></label>
        <label class="field"><span>尺度の最小値</span><input type="number" name="scaleMin" value="${rubric?.scaleMin ?? 1}" min="0" max="99"></label>
        <label class="field"><span>尺度の最大値</span><input type="number" name="scaleMax" value="${rubric?.scaleMax ?? 5}" min="1" max="100"></label>
      </div><div id="crit-box">${critRows()}</div>
      <button type="button" class="btn btn-small" id="add-crit">観点を追加</button>
      <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button></div></form>`,
    onOpen: (dlg) => {
      const form = dlg.querySelector('#rb-form');
      const read = () => {
        const fv = formValues(form);
        criteria = criteria.map((c, i) => ({
          key: fv[`c_key_${i}`] ?? c.key, label: fv[`c_label_${i}`] ?? c.label, description: fv[`c_desc_${i}`] ?? c.description,
          weight: Number(fv[`c_weight_${i}`] ?? c.weight ?? 1),
          anchors: Object.fromEntries(String(fv[`c_anchors_${i}`] ?? '').split(/\r?\n/).map((l) => l.match(/^\s*(\d+)\s*[:：]\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]])),
        }));
      };
      dlg.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-rm]');
        if (rm) { read(); criteria.splice(Number(rm.dataset.rm), 1); dlg.querySelector('#crit-box').innerHTML = critRows(); }
      });
      dlg.querySelector('#add-crit').addEventListener('click', () => { read(); criteria.push({ key: `custom${criteria.length + 1}`, label: '', description: '', weight: 1, anchors: {} }); dlg.querySelector('#crit-box').innerHTML = critRows(); });
      form.addEventListener('submit', async (e) => {
        e.preventDefault(); read();
        const fv = formValues(form);
        const payload = { name: fv.name, description: fv.description, scaleMin: Number(fv.scaleMin), scaleMax: Number(fv.scaleMax), criteria };
        try {
          if (isEdit) await api.put(wsPath(`/rubrics/${rubric.id}`), payload); else await api.post(wsPath('/rubrics'), payload);
          toast('ルーブリックを保存しました', 'ok'); closeModal(); refresh();
        } catch (err) { showError(err, '保存できません'); }
      });
    },
  });
}

/** ブラインド評価セッションの作成 */
export function openBlindCreate({ experimentId = '', runIds = [], rubricId = '', title = '' }) {
  const d = state.data;
  openModal({
    title: 'ブラインド評価を開始',
    body: `<form id="bs-form"><div class="form-grid">
      <label class="field wide"><span class="req">セッション名</span><input type="text" name="title" required value="${esc(title || 'ブラインド評価')}"></label>
      <label class="field"><span>対象の実験</span><select name="experimentId">${options(d.experiments.map((x) => ({ id: x.id, label: x.title })), experimentId, { empty: '(選択した実行のみ)' })}</select></label>
      <label class="field"><span>ルーブリック</span><select name="rubricId">${options(d.rubrics.map((r) => ({ id: r.id, label: r.name })), rubricId || getExperiment(experimentId)?.rubricId || 'rb_default')}</select></label>
      <label class="field"><span>評価者名</span><input type="text" name="evaluator" value="${esc(settings().evaluatorName || '')}" placeholder="複数人で評価する場合は人ごとにセッションを作成"></label>
      <label class="check field wide"><input type="checkbox" name="showPrompt" checked> 評価画面に投入プロンプトを表示する</label>
      <p class="help field wide" id="bs-count"></p></div>
      <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">開始</button></div></form>`,
    onOpen: (dlg) => {
      const form = dlg.querySelector('#bs-form');
      const target = () => (form.experimentId.value ? d.runs.filter((r) => r.experimentId === form.experimentId.value && r.status !== 'error').map((r) => r.id) : runIds);
      const upd = () => { dlg.querySelector('#bs-count').textContent = `対象の実行: ${target().length} 件(エラーの実行は除外)。提示順は無作為化されます。`; };
      form.experimentId.addEventListener('change', upd); upd();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fv = formValues(form);
        try {
          const s = await api.post(wsPath('/blindSessions'), { title: fv.title, experimentId: fv.experimentId, rubricId: fv.rubricId, evaluator: fv.evaluator, showPrompt: fv.showPrompt, runIds: target() });
          closeModal(); toast('ブラインド評価を開始しました', 'ok');
          const { refresh } = await import('../app.js');
          location.hash = `#/blind/${s.id}`; await refresh();
        } catch (err) { showError(err, '開始できません'); }
      });
    },
  });
}

export async function renderBlind(main, { params, query, refresh }) {
  const s = getSession(params[0]);
  if (!s) { main.innerHTML = '<p>ブラインド評価が見つかりません。<a href="#/evaluation">評価へ</a></p>'; return; }
  const d = state.data;
  const rubric = getRubric(s.rubricId);
  const evs = d.evaluations.filter((e) => e.sessionId === s.id);
  const evOf = (runId) => evs.find((e) => e.runId === runId && (e.evaluator || '') === (s.evaluator || '')) || evs.find((e) => e.runId === runId);
  const total = s.runIds.length;
  const doneCount = s.runIds.filter((r) => evOf(r)).length;

  if (s.revealed || query.reveal === '1') {
    if (!s.revealed) { main.innerHTML = '<p class="muted">開示処理中…</p>'; return; }
    renderReveal(main, s, rubric, evOf);
    return;
  }
  if (!total) { main.innerHTML = '<p>対象の実行がありません(削除された可能性があります)。</p>'; return; }
  let i = Math.min(Math.max(0, Number(query.i) || s.runIds.findIndex((r) => !evOf(r))), total - 1);
  if (i < 0) i = 0;
  const run = getRun(s.runIds[i]);
  const existing = evOf(run.id);

  main.innerHTML = `<div class="breadcrumb"><a href="#/evaluation">評価</a> / ${esc(s.title)}</div>` +
    pageHead(s.title, `<button class="btn" id="reveal" ${doneCount < total ? '' : 'data-ready'}>${doneCount < total ? `結果を開示(未評価 ${total - doneCount} 件)` : '評価完了・結果を開示'}</button>`,
      `評価者: ${esc(s.evaluator || '—')} / ルーブリック: ${esc(rubric?.name || '—')} / 進捗 ${doneCount} / ${total}`) + `
    <nav class="progress-line" aria-label="回答の一覧">${s.runIds.map((rid, k) => `<a href="#/blind/${s.id}?i=${k}" class="${evOf(rid) ? 'done' : ''} ${k === i ? 'current' : ''}" aria-current="${k === i}">${esc(blindLabel(k).replace('回答 ', ''))}</a>`).join('')}</nav>
    <div class="blind-layout">
      <div>
        ${s.showPrompt ? `<details class="panel"><summary>投入プロンプトを表示</summary>${run.systemText ? `<div class="field-label" style="margin-top:8px">システムプロンプト</div><div class="textbox">${esc(run.systemText)}</div>` : ''}<div class="field-label" style="margin-top:8px">プロンプト</div><div class="textbox">${esc(run.inputText)}</div></details>` : ''}
        <h2>${esc(blindLabel(i))}<span class="small muted">(${(run.output || '').length.toLocaleString()} 字)</span></h2>
        <div class="textbox prose" style="max-height:none">${esc(run.output || '')}</div>
      </div>
      <form id="blind-form" class="panel">
        <div class="panel-title">評価(数字キーで点数、j/kで移動)</div>
        ${rubric ? scoreFormHtml(rubric, existing) : '<p class="notice danger">ルーブリックが見つかりません</p>'}
        <label class="field" style="margin-top:8px"><span>コメント</span><textarea name="comment" rows="4">${esc(existing?.comment || '')}</textarea></label>
        <div class="form-actions">
          <button type="button" class="btn" data-shortcut="prev" ${i === 0 ? 'disabled' : ''} id="prev">前へ(K)</button>
          <button type="button" class="btn" data-shortcut="next" ${i >= total - 1 ? 'disabled' : ''} id="next">次へ(J)</button>
          <button type="submit" class="btn btn-primary">保存して次へ(Ctrl+Enter)</button>
        </div>
        ${existing ? '<p class="small muted">この回答は評価済みです。保存すると上書きされます。</p>' : ''}
      </form>
    </div>`;

  const form = main.querySelector('#blind-form');
  if (rubric) bindScoreForm(form, rubric);
  const go = (k) => { location.hash = `#/blind/${s.id}?i=${k}`; };
  main.querySelector('#prev').addEventListener('click', () => go(i - 1));
  main.querySelector('#next').addEventListener('click', () => go(i + 1));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = { runId: run.id, rubricId: rubric.id, sessionId: s.id, evaluator: s.evaluator, blind: true, scores: readScores(form, rubric), comment: form.comment.value };
    try {
      if (existing) await api.put(wsPath(`/evaluations/${existing.id}`), payload); else await api.post(wsPath('/evaluations'), payload);
      toast(`${blindLabel(i)} の評価を保存しました`, 'ok');
      await (await import('../state.js')).loadData();
      const nextIdx = s.runIds.findIndex((rid, k) => k > i && !state.data.evaluations.some((ev) => ev.sessionId === s.id && ev.runId === rid));
      if (nextIdx >= 0) go(nextIdx); else if (i < total - 1) go(i + 1); else refresh();
    } catch (err) { showError(err, '保存できません'); }
  });
  main.querySelector('#reveal').addEventListener('click', async () => {
    const msg = doneCount < total ? `未評価の回答が ${total - doneCount} 件あります。開示すると、以降の評価はブラインド評価として扱われません。開示しますか?` : '評価結果を開示し、各回答のモデル名を表示します。開示後に編集した評価は非ブラインド扱いになります。';
    if (!await confirmDialog({ title: '結果の開示', message: msg, okLabel: '開示する' })) return;
    try {
      await api.put(wsPath(`/blindSessions/${s.id}`), { ...s, revealed: true, status: 'completed' });
      toast('結果を開示しました', 'ok'); refresh();
    } catch (err) { showError(err); }
  });
}

function renderReveal(main, s, rubric, evOf) {
  const rows = s.runIds.map((rid, k) => ({ k, run: getRun(rid), ev: evOf(rid) })).filter((x) => x.run);
  const crit = rubric?.criteria || [];
  main.innerHTML = `<div class="breadcrumb"><a href="#/evaluation">評価</a> / ${esc(s.title)}</div>` +
    pageHead(`${s.title}(開示済み)`, `<a class="btn" href="#/compare?ids=${s.runIds.join(',')}">出力を比較</a><a class="btn" href="#/analysis${s.experimentId ? `?exp=${s.experimentId}` : ''}">分析へ</a>`, `評価者: ${esc(s.evaluator || '—')} / ルーブリック: ${esc(rubric?.name || '—')}(尺度 ${rubric?.scaleMin}〜${rubric?.scaleMax})`) + `
    <p class="help">ブラインド状態で付けた点数と、開示されたモデル情報の対応表です。単一の総合順位ではなく観点ごとに確認してください。</p>
    <div class="table-wrap"><table class="data-table"><thead><tr><th>回答</th><th>提供元 / モデル</th><th>プロンプト版</th><th>設定</th>${crit.map((c) => `<th class="num">${esc(c.label)}</th>`).join('')}<th>コメント</th></tr></thead><tbody>
      ${rows.map(({ k, run, ev }) => `<tr><td class="nowrap"><a href="#/runs/${run.id}">${esc(blindLabel(k))}</a></td><td>${esc(providerLabel(run.provider))} / <span class="mono">${esc(run.model)}</span></td><td>${esc(versionLabel(run.promptVersionId))}</td><td class="small">${esc(settingsSummary(run.settings))}</td>${crit.map((c) => `<td class="num">${ev?.scores?.[c.key] ?? '—'}</td>`).join('')}<td class="small pre">${esc(ev?.comment || '')}${ev && !ev.blind ? ' ' + badge('開示後に編集', 'warn') : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
}
