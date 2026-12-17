// 実験条件管理: 比較するプロンプト版 × 変数セット × 対象モデル(設定) × 反復回数
import { esc, fmtDate, table, bindSort, persistedState, matches, options, openModal, closeModal, formValues, toast, showError, confirmDialog, pageHead, badge, debounce } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getExperiment, getVersion, getPrompt, getRubric, versionLabel } from '../state.js';
import { EXPERIMENT_STATUS, PROVIDERS, CHANNELS, labelOf, providerLabel, channelLabel } from '../core/constants.js';
import { experimentPlan } from '../core/analysis.js';
import { settingsSummary } from '../core/condition.js';
import { buildDraft, executeViaApi, runsTableHtml, bindRunsTable } from './runs.js';

const listState = persistedState('experiments', { q: '', status: '', taskType: '', sortKey: 'createdAt', sortDir: 'desc' });
const statusKind = { planned: '', running: 'accent', done: 'ok' };
const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export async function renderList(main, { query, refresh }) {
  const d = state.data;
  const draw = () => {
    const rows = d.experiments.filter((x) => matches(listState.q, x.title, x.objective, x.hypothesis, x.taskType) && (!listState.status || x.status === listState.status) && (!listState.taskType || x.taskType === listState.taskType))
      .map((x) => ({ ...x, _plan: experimentPlan(x, d.runs) }));
    const taskTypes = [...new Set(d.experiments.map((x) => x.taskType).filter(Boolean))];
    main.innerHTML = pageHead('実験', `<button class="btn btn-primary" data-shortcut="new" id="new-exp">新規実験(N)</button>`, '比較したいプロンプト版・変数・モデル・設定・反復回数を実験条件として定義し、実行状況を管理します。') + `
      <div class="filter-bar" role="search">
        <input type="search" id="f-q" data-shortcut="filter" placeholder="実験名・目的で絞り込み(F)" value="${esc(listState.q)}" aria-label="絞り込み">
        <select id="f-status" aria-label="状態">${options(EXPERIMENT_STATUS, listState.status, { empty: '状態: すべて' })}</select>
        <select id="f-task" aria-label="タスク種別">${options(taskTypes, listState.taskType, { empty: 'タスク種別: すべて' })}</select>
        <span class="count">${rows.length} / ${d.experiments.length} 件</span>
      </div>
      ${table({
        state: listState, rows, empty: d.experiments.length ? '条件に一致する実験はありません' : '実験がまだありません。プロンプトを登録してから「新規実験」で作成してください。',
        columns: [
          { key: 'title', label: '実験名', sort: (r) => r.title, render: (r) => `<a href="#/experiments/${r.id}">${esc(r.title)}</a>` },
          { key: 'taskType', label: 'タスク種別', sort: (r) => r.taskType, render: (r) => esc(r.taskType || '—') },
          { key: 'status', label: '状態', sort: (r) => r.status, render: (r) => badge(labelOf(EXPERIMENT_STATUS, r.status), statusKind[r.status]) },
          { key: 'versions', label: '版', cls: 'num', sort: (r) => r.promptVersionIds.length, render: (r) => r.promptVersionIds.length },
          { key: 'targets', label: '対象モデル', cls: 'num', sort: (r) => r.targets.length, render: (r) => r.targets.length },
          { key: 'progress', label: '進捗(実行/計画)', cls: 'num', sort: (r) => (r._plan.planned ? r._plan.done / r._plan.planned : 0), render: (r) => `${r._plan.done} / ${r._plan.planned}` },
          { key: 'createdAt', label: '作成日時', cls: 'nowrap', sort: (r) => r.createdAt, render: (r) => fmtDate(r.createdAt) },
        ],
      })}`;
    const q = main.querySelector('#f-q');
    q.addEventListener('input', debounce(() => { if (!q.isConnected) return; listState.q = q.value; draw(); const el = main.querySelector('#f-q'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250));
    main.querySelector('#f-status').addEventListener('change', (e) => { listState.status = e.target.value; draw(); });
    main.querySelector('#f-task').addEventListener('change', (e) => { listState.taskType = e.target.value; draw(); });
    main.querySelector('#new-exp').addEventListener('click', () => openExperimentForm(null, refresh));
    bindSort(main, listState, draw);
  };
  draw();
  if (query.newWithVersion) {
    history.replaceState(null, '', '#/experiments');
    openExperimentForm(null, refresh, { versionIds: [query.newWithVersion] });
  }
}

function versionPicker(selected) {
  const d = state.data;
  const groups = d.prompts.map((p) => ({ p, vs: d.versions.filter((v) => v.promptId === p.id).sort((a, b) => b.versionNo - a.versionNo) })).filter((g) => g.vs.length);
  if (!groups.length) return '<p class="notice warn">プロンプトが登録されていません。先に「プロンプト」で登録してください。</p>';
  return `<div class="table-wrap" style="max-height:220px;overflow:auto"><table class="data-table"><tbody>
    ${groups.map((g) => `<tr><td><strong>${esc(g.p.title)}</strong>${g.p.sensitivity === 'confidential' ? ' ' + badge('機密', 'danger') : ''}</td><td>${g.vs.map((v) => `<label class="check" style="margin-right:12px"><input type="checkbox" name="ver" value="${v.id}" ${selected.includes(v.id) ? 'checked' : ''}> v${v.versionNo}<span class="small muted">${v.status === 'adopted' ? '(採用)' : ''}</span></label>`).join('')}</td></tr>`).join('')}
  </tbody></table></div>`;
}

function targetRow(t, i) {
  const cands = settings().modelCandidates?.[t.provider] || [];
  return `<tr data-ti="${i}">
    <td><select name="t_provider_${i}" aria-label="提供元">${options(PROVIDERS.map((p) => ({ id: p.id, label: p.label })), t.provider)}</select></td>
    <td><input type="text" name="t_model_${i}" value="${esc(t.model)}" list="models-${i}" placeholder="モデル名" aria-label="モデル名" required><datalist id="models-${i}">${cands.map((m) => `<option value="${esc(m)}">`).join('')}</datalist></td>
    <td><select name="t_channel_${i}" aria-label="利用経路">${options(CHANNELS, t.channel)}</select></td>
    <td><input type="number" name="t_temp_${i}" value="${t.settings?.temperature ?? ''}" min="0" max="2" step="0.1" style="width:80px" aria-label="temperature"></td>
    <td><input type="number" name="t_max_${i}" value="${t.settings?.maxTokens ?? ''}" min="1" step="1" style="width:100px" aria-label="最大出力トークン"></td>
    <td><select name="t_effort_${i}" aria-label="effort">${options(['low', 'medium', 'high', 'xhigh', 'max'], t.settings?.effort, { empty: '—' })}</select></td>
    <td><input type="text" name="t_mode_${i}" value="${esc(t.settings?.mode || '')}" placeholder="例: 思考モードON" style="width:140px" aria-label="モード・その他"></td>
    <td><button type="button" class="btn btn-small" data-rm-target="${i}" aria-label="削除">削除</button><input type="hidden" name="t_id_${i}" value="${esc(t.id)}"></td></tr>`;
}

function varSetsHtml(sets, varNames) {
  if (!varNames.length) return '<p class="muted small">選択した版に変数はありません(変数セットは不要)。</p>';
  return sets.map((s, i) => `<fieldset data-si="${i}"><legend>変数セット ${i + 1}</legend>
    <div class="form-grid"><label class="field"><span class="req">セット名</span><input type="text" name="s_label_${i}" value="${esc(s.label)}" required></label>
    <div class="field" style="justify-content:flex-end"><button type="button" class="btn btn-small" data-rm-set="${i}">このセットを削除</button></div></div>
    <input type="hidden" name="s_id_${i}" value="${esc(s.id)}">
    <div class="form-grid">${varNames.map((n) => `<label class="field wide"><span>{{${esc(n)}}}</span><textarea name="s_val_${i}_${esc(n)}" rows="2">${esc(s.values?.[n] ?? '')}</textarea></label>`).join('')}</div>
  </fieldset>`).join('') || '<p class="muted small">変数セットがありません。追加しない場合は各版の既定値が使われます。</p>';
}

export function openExperimentForm(exp, refresh, preset = {}) {
  const d = state.data;
  let selected = exp ? [...exp.promptVersionIds] : [...(preset.versionIds || [])];
  let targets = exp ? structuredClone(exp.targets) : [
    { id: uid('t'), provider: 'openai', model: '', channel: 'web', settings: {} },
    { id: uid('t'), provider: 'anthropic', model: '', channel: 'web', settings: {} },
    { id: uid('t'), provider: 'google', model: '', channel: 'web', settings: {} },
  ];
  let sets = exp ? structuredClone(exp.variableSets) : [];
  const firstPrompt = selected.length ? getPrompt(getVersion(selected[0])?.promptId) : null;
  const varNamesOf = () => [...new Set(selected.flatMap((id) => (getVersion(id)?.variables || []).map((v) => v.name)))];
  const hasRuns = exp && d.runs.some((r) => r.experimentId === exp.id);

  openModal({
    title: exp ? '実験条件を編集' : '新規実験', wide: true,
    body: `<form id="exp-form">
      ${hasRuns ? '<p class="notice warn">この実験には実行記録があります。条件を変更すると既存の記録と条件が一致しなくなる場合があります。大きく変える場合は新しい実験として作成してください。</p>' : ''}
      <div class="form-grid">
        <label class="field wide"><span class="req">実験名</span><input type="text" name="title" required value="${esc(exp?.title || (firstPrompt ? `${firstPrompt.title} のモデル比較` : ''))}"></label>
        <label class="field"><span>タスク種別</span><input type="text" name="taskType" list="exp-task-types" value="${esc(exp?.taskType || firstPrompt?.taskType || '')}"><datalist id="exp-task-types">${(settings().taskTypes || []).map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>
        <label class="field"><span>状態</span><select name="status">${options(EXPERIMENT_STATUS, exp?.status || 'planned')}</select></label>
        <label class="field"><span>反復回数(再現性検証)</span><input type="number" name="repetitions" min="1" max="20" value="${exp?.repetitions ?? 2}"></label>
        <label class="field"><span>評価ルーブリック</span><select name="rubricId">${options(d.rubrics.map((r) => ({ id: r.id, label: r.name })), exp?.rubricId || 'rb_default')}</select></label>
        <label class="field wide"><span>目的</span><textarea name="objective" rows="2">${esc(exp?.objective || '')}</textarea></label>
        <label class="field wide"><span>仮説</span><textarea name="hypothesis" rows="2">${esc(exp?.hypothesis || '')}</textarea></label>
        <label class="field wide"><span>用途・制約条件(例: 予算、納期、文字数、禁止事項)</span><textarea name="constraints" rows="2">${esc(exp?.constraints || '')}</textarea></label>
      </div>
      <h3>比較するプロンプト版 <span class="req"></span></h3><div id="ver-box">${versionPicker(selected)}</div>
      <h3>対象モデル・設定</h3>
      <p class="help">モデル名は利用画面の表示名やAPIのモデルIDを記録します。temperature等が画面で指定できない場合は空欄のままにします。</p>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>提供元</th><th>モデル</th><th>利用経路</th><th>temperature</th><th>最大出力</th><th>effort</th><th>モード・その他</th><th></th></tr></thead><tbody id="targets-body">${targets.map(targetRow).join('')}</tbody></table></div>
      <button type="button" class="btn btn-small" id="add-target" style="margin-top:6px">対象モデルを追加</button>
      <h3>変数セット(入力条件)</h3>
      <div id="sets-box">${varSetsHtml(sets, varNamesOf())}</div>
      <button type="button" class="btn btn-small" id="add-set">変数セットを追加</button>
      <label class="field wide" style="margin-top:12px"><span>メモ</span><textarea name="notes" rows="2">${esc(exp?.notes || '')}</textarea></label>
      <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button></div>
    </form>`,
    onOpen: (dlg) => {
      const form = dlg.querySelector('#exp-form');
      const readTargets = () => {
        const fv = formValues(form);
        targets = targets.map((t, i) => ({
          id: fv[`t_id_${i}`] || t.id,
          provider: fv[`t_provider_${i}`] ?? t.provider,
          model: (fv[`t_model_${i}`] ?? t.model).trim(),
          channel: fv[`t_channel_${i}`] ?? t.channel,
          settings: { temperature: fv[`t_temp_${i}`], maxTokens: fv[`t_max_${i}`], effort: fv[`t_effort_${i}`], mode: fv[`t_mode_${i}`] },
        }));
      };
      const readSets = () => {
        const fv = formValues(form);
        const names = varNamesOf();
        sets = sets.map((s, i) => ({ id: fv[`s_id_${i}`] || s.id, label: fv[`s_label_${i}`] ?? s.label, values: Object.fromEntries(names.map((n) => [n, fv[`s_val_${i}_${n}`] ?? s.values?.[n] ?? ''])) }));
      };
      const redrawTargets = () => { dlg.querySelector('#targets-body').innerHTML = targets.map(targetRow).join(''); };
      const redrawSets = () => { dlg.querySelector('#sets-box').innerHTML = varSetsHtml(sets, varNamesOf()); };
      dlg.querySelector('#ver-box').addEventListener('change', () => {
        readSets();
        selected = [...form.querySelectorAll('input[name=ver]:checked')].map((x) => x.value);
        redrawSets();
      });
      dlg.querySelector('#targets-body').addEventListener('change', (e) => {
        if (e.target.name?.startsWith('t_provider_')) { readTargets(); redrawTargets(); }
      });
      dlg.addEventListener('click', (e) => {
        const rt = e.target.closest('[data-rm-target]');
        if (rt) { readTargets(); targets.splice(Number(rt.dataset.rmTarget), 1); redrawTargets(); }
        const rs = e.target.closest('[data-rm-set]');
        if (rs) { readSets(); sets.splice(Number(rs.dataset.rmSet), 1); redrawSets(); }
      });
      dlg.querySelector('#add-target').addEventListener('click', () => { readTargets(); targets.push({ id: uid('t'), provider: 'openai', model: '', channel: 'web', settings: {} }); redrawTargets(); });
      dlg.querySelector('#add-set').addEventListener('click', () => {
        readSets();
        const defaults = {};
        for (const id of selected) for (const v of getVersion(id)?.variables || []) if (!(v.name in defaults)) defaults[v.name] = v.defaultValue || '';
        sets.push({ id: uid('s'), label: `入力${sets.length + 1}`, values: defaults });
        redrawSets();
      });
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        readTargets(); readSets();
        selected = [...form.querySelectorAll('input[name=ver]:checked')].map((x) => x.value);
        const fv = formValues(form);
        const payload = {
          title: fv.title, taskType: fv.taskType, status: fv.status, repetitions: Number(fv.repetitions) || 1, rubricId: fv.rubricId,
          objective: fv.objective, hypothesis: fv.hypothesis, constraints: fv.constraints, notes: fv.notes,
          promptVersionIds: selected, targets, variableSets: varNamesOf().length ? sets : [],
        };
        try {
          const saved = exp ? await api.put(wsPath(`/experiments/${exp.id}`), payload) : await api.post(wsPath('/experiments'), payload);
          toast('実験を保存しました', 'ok'); closeModal();
          location.hash = `#/experiments/${saved.id}`;
          await refresh();
        } catch (err) { showError(err, '保存できません'); }
      });
    },
  });
}

export async function renderDetail(main, { params, refresh }) {
  const exp = getExperiment(params[0]);
  if (!exp) { main.innerHTML = '<p>実験が見つかりません。<a href="#/experiments">一覧へ</a></p>'; return; }
  const d = state.data;
  const plan = experimentPlan(exp, d.runs);
  const prov = state.health?.providers || {};
  const expRuns = d.runs.filter((r) => r.experimentId === exp.id);
  const okRuns = expRuns.filter((r) => r.status !== 'error');
  const sets = exp.variableSets?.length ? exp.variableSets : [{ id: '_none', label: '(既定値)', values: {} }];
  const confidential = exp.promptVersionIds.some((vid) => getPrompt(getVersion(vid)?.promptId)?.sensitivity === 'confidential');
  const pct = plan.planned ? Math.round((plan.done / plan.planned) * 100) : 0;

  const cellHtml = (vid, vs, t) => {
    const c = plan.cells.find((x) => x.versionId === vid && x.variableSet.id === vs.id && x.target.id === t.id);
    const canApi = t.channel === 'api' && (prov[t.provider] || (prov.mock && t.model.startsWith('mock'))) && !confidential;
    const remaining = Math.max(0, c.planned - c.done);
    return `<td><div class="num"><strong>${c.done}</strong> / ${c.planned}</div>
      <div class="inline" style="justify-content:center;margin-top:4px">
        <a class="btn btn-small" href="#/runs/new?exp=${exp.id}&version=${vid}&vs=${vs.id}&target=${t.id}">手動記録</a>
        ${canApi && remaining ? `<button class="btn btn-small" data-api="${vid}|${vs.id}|${t.id}|${remaining}">API実行×${remaining}</button>` : ''}
        ${c.runIds.length >= 2 ? `<a class="btn btn-small" href="#/compare?ids=${c.runIds.join(',')}">比較</a>` : ''}
      </div></td>`;
  };

  main.innerHTML = `<div class="breadcrumb"><a href="#/experiments">実験</a> / ${esc(exp.title)}</div>` +
    pageHead(exp.title, `
      <button class="btn" id="edit-exp">条件を編集</button>
      <a class="btn" href="#/compare?exp=${exp.id}">出力を比較</a>
      <button class="btn btn-primary" id="start-blind" ${okRuns.length < 2 ? 'disabled title="2件以上の実行が必要です"' : ''}>ブラインド評価を開始</button>
      <a class="btn" href="#/analysis?exp=${exp.id}">分析</a>
      <button class="btn btn-danger" id="del-exp">削除</button>`,
      `${badge(labelOf(EXPERIMENT_STATUS, exp.status), statusKind[exp.status])} ${exp.taskType ? badge(exp.taskType, 'accent') : ''} 反復 ${exp.repetitions} 回 / ルーブリック: ${esc(getRubric(exp.rubricId)?.name || '—')}`) + `
    <div class="two-col">
      <div class="panel"><div class="panel-title">目的・仮説</div><dl class="dl"><dt>目的</dt><dd class="pre">${esc(exp.objective || '—')}</dd><dt>仮説</dt><dd class="pre">${esc(exp.hypothesis || '—')}</dd><dt>用途・制約</dt><dd class="pre">${esc(exp.constraints || '—')}</dd></dl></div>
      <div class="panel"><div class="panel-title">進捗</div><div class="inline"><div class="bar" style="width:240px"><span style="width:${pct}%"></span></div><strong>${plan.done} / ${plan.planned}</strong>(${pct}%)</div>
        <p class="small muted">実行記録 ${expRuns.length} 件(エラー ${expRuns.length - okRuns.length} 件)。計画外の実行 ${plan.extraRuns.length} 件。</p>
        ${confidential ? '<p class="notice danger small">機密区分のプロンプトを含むため、外部APIでの実行は無効です。</p>' : ''}</div>
    </div>
    <h2>実行マトリクス</h2>
    <p class="help">セルごとに「手動記録」でChatGPT・Claude・Geminiの画面に貼り付けたプロンプトと回答を記録します。利用経路が「API」でAPIキー設定済みの対象は「API実行」も使えます。</p>
    <div class="table-wrap"><table class="data-table matrix"><thead><tr><th>プロンプト版 / 変数セット</th>${exp.targets.map((t) => `<th>${esc(providerLabel(t.provider))}<br><span class="mono small">${esc(t.model)}</span><br><span class="small muted">${esc(channelLabel(t.channel))}・${esc(settingsSummary(t.settings))}</span></th>`).join('')}</tr></thead>
    <tbody>${exp.promptVersionIds.flatMap((vid) => sets.map((vs) => `<tr><th class="nowrap" style="text-align:left">${esc(versionLabel(vid))}<br><span class="small muted">${esc(vs.label)}</span></th>${exp.targets.map((t) => cellHtml(vid, vs, t)).join('')}</tr>`)).join('')}</tbody></table></div>
    <h2>実行記録</h2>
    <div id="exp-runs">${runsTableHtml(expRuns, { sortKey: 'executedAt', sortDir: 'desc' })}</div>
    ${exp.notes ? `<h2>メモ</h2><div class="pre">${esc(exp.notes)}</div>` : ''}`;

  bindRunsTable(main.querySelector('#exp-runs'), expRuns);
  main.querySelector('#edit-exp').addEventListener('click', () => openExperimentForm(exp, refresh));
  main.querySelector('#del-exp').addEventListener('click', async () => {
    if (!await confirmDialog({ title: '実験の削除', message: `「${exp.title}」を削除します。${expRuns.length ? `\n実行記録 ${expRuns.length} 件とその評価もまとめて削除されます。` : ''}\n削除前に自動バックアップを作成します。`, okLabel: '削除する', danger: true })) return;
    try { await api.del(wsPath(`/experiments/${exp.id}${expRuns.length ? '?cascade=1' : ''}`)); toast('削除しました', 'ok'); location.hash = '#/experiments'; await refresh(); }
    catch (err) { showError(err, '削除できません'); }
  });
  main.querySelector('#start-blind').addEventListener('click', async () => {
    const { openBlindCreate } = await import('./evaluation.js');
    openBlindCreate({ experimentId: exp.id, runIds: okRuns.map((r) => r.id), rubricId: exp.rubricId, title: `${exp.title} のブラインド評価` });
  });
  main.querySelectorAll('[data-api]').forEach((b) => b.addEventListener('click', async () => {
    const [vid, vsId, tid, remaining] = b.dataset.api.split('|');
    const draft = buildDraft({ exp, versionId: vid, variableSetId: vsId, targetId: tid });
    if (draft.missing.length) { toast(`未入力の変数があります: ${draft.missing.join('、')}`, 'error'); return; }
    const ok = await confirmDialog({ title: '外部APIへの送信', message: `${providerLabel(draft.payload.provider)} / ${draft.payload.model} にプロンプトを ${remaining} 回送信します。\nAPI利用料が発生する場合があります。送信内容に機密情報が含まれていないことを確認してください。`, okLabel: '送信する' });
    if (!ok) return;
    b.disabled = true;
    let done = 0;
    for (let i = 0; i < Number(remaining); i++) {
      b.textContent = `実行中 ${i + 1}/${remaining}…`;
      try { await executeViaApi(draft, { replicateNo: plan.cells.find((c) => c.versionId === vid && c.variableSet.id === vsId && c.target.id === tid).done + i + 1 }); done++; }
      catch (err) { showError(err, 'API実行に失敗しました'); break; }
    }
    toast(`${done} 件のAPI実行を記録しました`, 'ok');
    await refresh();
  }));
}
