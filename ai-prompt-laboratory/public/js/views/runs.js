// ChatGPT・Claude・Gemini への投入履歴(実行記録)。手動貼り付けを基本とし、API実行は任意。
import { esc, fmtDate, fmtNum, fmtMoney, toLocalInput, table, bindSort, persistedState, matches, options, toast, showError, confirmDialog, pageHead, badge, debounce, formValues, numOrNull, copyText, download, truncate } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getRun, getVersion, getPrompt, getExperiment, getRubric, evaluationsOf, versionLabel, taskTypeOfRun } from '../state.js';
import { PROVIDERS, CHANNELS, providerLabel, channelLabel } from '../core/constants.js';
import { renderTemplate, resolveValues } from '../core/template.js';
import { buildIndex, runScores, collectCriteriaKeys, criteriaLabelMap, estimateCost } from '../core/analysis.js';
import { settingsSummary, conditionKey } from '../core/condition.js';
import { mean } from '../core/stats.js';
import { sensitiveWarning, openEvaluationModal, scoreCell } from './common.js';

const listState = persistedState('runs', { q: '', provider: '', experiment: '', taskType: '', evaluated: '', source: '', sortKey: 'executedAt', sortDir: 'desc' });
let selectedIds = new Set();

function overallScore(run, idx, keys) {
  const { scores, evalCount } = runScores(run, idx);
  return { score: mean(keys.map((k) => scores[k])), evalCount };
}

/** 実行記録テーブル(他画面からも利用) */
export function runsTableHtml(runs, tstate, { selectable = false } = {}) {
  const d = state.data;
  const idx = buildIndex(d);
  const keys = collectCriteriaKeys(d);
  const cur = settings().currency;
  const rows = runs.map((r) => ({ ...r, _o: overallScore(r, idx, keys) }));
  return table({
    state: tstate, rows, empty: '実行記録はありません',
    rowAttr: (r) => (selectedIds.has(r.id) && selectable ? 'class="selected"' : ''),
    columns: [
      ...(selectable ? [{ key: 'sel', label: '選択', render: (r) => `<input type="checkbox" data-select="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} aria-label="比較対象に選択">` }] : []),
      { key: 'executedAt', label: '実行日時', cls: 'nowrap', sort: (r) => r.executedAt, render: (r) => `<a href="#/runs/${r.id}">${fmtDate(r.executedAt)}</a>` },
      { key: 'model', label: '提供元 / モデル', sort: (r) => `${providerLabel(r.provider)} ${r.model}`, render: (r) => `${esc(providerLabel(r.provider))} / <span class="mono">${esc(r.model)}</span>${r.status === 'error' ? ' ' + badge('エラー', 'danger') : ''}<div class="small muted">${esc(channelLabel(r.channel))}・${esc(settingsSummary(r.settings))}</div>` },
      { key: 'version', label: 'プロンプト版', sort: (r) => versionLabel(r.promptVersionId), render: (r) => `${esc(versionLabel(r.promptVersionId))}${r.experimentId ? `<div class="small muted">${esc(getExperiment(r.experimentId)?.title || '')}</div>` : ''}` },
      { key: 'output', label: '出力(冒頭)', render: (r) => `<span class="small">${esc(truncate(r.output || r.errorMessage, 70))}</span>` },
      { key: 'duration', label: '時間(秒)', cls: 'num', sort: (r) => r.durationSec, render: (r) => fmtNum(r.durationSec) },
      { key: 'cost', label: 'コスト', cls: 'num', sort: (r) => r.cost, render: (r) => `${fmtMoney(r.cost, cur)}${r.costSource === 'estimated' ? '<span class="small muted" title="単価表からの推定">*</span>' : ''}` },
      { key: 'fix', label: '修正(分)', cls: 'num', sort: (r) => r.fixMinutes, render: (r) => fmtNum(r.fixMinutes, 0) },
      { key: 'score', label: '評価', cls: 'num', sort: (r) => r._o.score, render: (r) => `${scoreCell(r._o.score)}<span class="small muted">(${r._o.evalCount})</span>` },
    ],
  });
}

export function bindRunsTable(root, runs, tstate = { sortKey: 'executedAt', sortDir: 'desc' }) {
  bindSort(root, tstate, () => { root.innerHTML = runsTableHtml(runs, tstate); bindRunsTable(root, runs, tstate); });
}

function filteredRuns() {
  const d = state.data;
  return d.runs.filter((r) =>
    matches(listState.q, r.model, providerLabel(r.provider), r.output, r.notes, r.tags, versionLabel(r.promptVersionId)) &&
    (!listState.provider || r.provider === listState.provider) &&
    (!listState.experiment || r.experimentId === listState.experiment) &&
    (!listState.taskType || taskTypeOfRun(r) === listState.taskType) &&
    (!listState.source || r.source === listState.source) &&
    (!listState.evaluated || (listState.evaluated === 'yes') === (evaluationsOf(r.id).length > 0)),
  );
}

export async function renderList(main, { query }) {
  const d = state.data;
  if (query.exp) listState.experiment = query.exp;
  selectedIds = new Set([...selectedIds].filter((id) => getRun(id)));
  const draw = () => {
    const runs = filteredRuns();
    const taskTypes = [...new Set(d.runs.map(taskTypeOfRun))];
    main.innerHTML = pageHead('実行記録', `
        <a class="btn btn-primary" data-shortcut="new" href="#/runs/new">手動で記録(N)</a>
        <button class="btn" id="cmp-sel" ${selectedIds.size < 2 ? 'disabled' : ''}>選択を比較(${selectedIds.size})</button>
        <button class="btn" id="blind-sel" ${selectedIds.size < 2 ? 'disabled' : ''}>選択をブラインド評価</button>
        <button class="btn" id="csv">CSV出力</button>`,
      'ChatGPT・Claude・Gemini へ投入したプロンプトと回答、モデル・設定・実行日時・コスト・所要時間・修正工数を記録します。') + `
      <div class="filter-bar" role="search">
        <input type="search" id="f-q" data-shortcut="filter" placeholder="モデル・出力・メモで絞り込み(F)" value="${esc(listState.q)}" aria-label="絞り込み">
        <select id="f-provider" aria-label="提供元">${options(PROVIDERS.map((p) => ({ id: p.id, label: p.label })), listState.provider, { empty: '提供元: すべて' })}</select>
        <select id="f-exp" aria-label="実験">${options(d.experiments.map((x) => ({ id: x.id, label: x.title })), listState.experiment, { empty: '実験: すべて' })}</select>
        <select id="f-task" aria-label="タスク種別">${options(taskTypes, listState.taskType, { empty: 'タスク種別: すべて' })}</select>
        <select id="f-eval" aria-label="評価状況">${options([{ id: 'yes', label: '評価済み' }, { id: 'no', label: '未評価' }], listState.evaluated, { empty: '評価: すべて' })}</select>
        <select id="f-src" aria-label="記録方法">${options([{ id: 'manual', label: '手動' }, { id: 'api', label: 'API' }], listState.source, { empty: '記録方法: すべて' })}</select>
        <span class="count">${runs.length} / ${d.runs.length} 件</span>
      </div>
      <div id="runs-table">${runsTableHtml(runs, listState, { selectable: true })}</div>
      <p class="small muted">評価は 0〜100 に正規化した全観点平均。括弧内は評価件数。コストの * は単価表からの推定値。</p>`;
    const q = main.querySelector('#f-q');
    q.addEventListener('input', debounce(() => { if (!q.isConnected) return; listState.q = q.value; draw(); const el = main.querySelector('#f-q'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250));
    for (const [id, key] of [['#f-provider', 'provider'], ['#f-exp', 'experiment'], ['#f-task', 'taskType'], ['#f-eval', 'evaluated'], ['#f-src', 'source']]) {
      main.querySelector(id).addEventListener('change', (e) => { listState[key] = e.target.value; draw(); });
    }
    bindSort(main, listState, draw);
    main.querySelectorAll('[data-select]').forEach((cb) => cb.addEventListener('change', () => {
      if (cb.checked) selectedIds.add(cb.dataset.select); else selectedIds.delete(cb.dataset.select);
      draw();
    }));
    main.querySelector('#cmp-sel').addEventListener('click', () => { location.hash = `#/compare?ids=${[...selectedIds].join(',')}`; });
    main.querySelector('#blind-sel').addEventListener('click', async () => {
      const { openBlindCreate } = await import('./evaluation.js');
      openBlindCreate({ runIds: [...selectedIds], title: `ブラインド評価 ${fmtDate(new Date().toISOString())}` });
    });
    main.querySelector('#csv').addEventListener('click', () => exportCsv(runs));
  };
  draw();
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportCsv(runs) {
  const d = state.data;
  const idx = buildIndex(d);
  const keys = collectCriteriaKeys(d);
  const labels = criteriaLabelMap(d);
  const head = ['id', '実行日時', '提供元', 'モデル', '利用経路', '設定', 'プロンプト', '版', '実験', 'タスク種別', '状態', '所要時間(秒)', '入力トークン', '出力トークン', `コスト(${settings().currency})`, 'コスト算出', '修正工数(分)', '記録方法', '評価件数', ...keys.map((k) => labels[k] || k), '出力'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of runs) {
    const v = getVersion(r.promptVersionId);
    const { scores, evalCount } = runScores(r, idx);
    lines.push([r.id, r.executedAt, providerLabel(r.provider), r.model, channelLabel(r.channel), settingsSummary(r.settings), getPrompt(r.promptId)?.title ?? '', v ? `v${v.versionNo}` : '', getExperiment(r.experimentId)?.title ?? '', taskTypeOfRun(r), r.status, r.durationSec, r.inputTokens, r.outputTokens, r.cost, r.costSource, r.fixMinutes, r.source, evalCount, ...keys.map((k) => (scores[k] === undefined ? '' : scores[k].toFixed(1))), r.output].map(csvCell).join(','));
  }
  download(`runs_${state.ws}_${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv');
}

/** 実験セルから実行の下書きを作る */
export function buildDraft({ exp, versionId, variableSetId, targetId }) {
  const v = getVersion(versionId);
  const vs = exp?.variableSets?.find((s) => s.id === variableSetId);
  const t = exp?.targets?.find((x) => x.id === targetId);
  const values = resolveValues(v?.variables || [], vs?.values || {});
  const body = renderTemplate(v?.body || '', values);
  const sys = renderTemplate(v?.systemText || '', values);
  return {
    missing: [...new Set([...body.missing, ...sys.missing])],
    payload: {
      experimentId: exp?.id || '', targetId: t?.id || '', variableSetId: vs?.id || (exp ? '_none' : ''),
      promptVersionId: v?.id || '', variables: values, systemText: sys.text, inputText: body.text,
      provider: t?.provider || 'openai', model: t?.model || '', channel: t?.channel || 'web', settings: t?.settings || {},
    },
  };
}

/** API で実行して記録する */
export async function executeViaApi(draft, extra = {}) {
  const p = draft.payload;
  const promptId = getVersion(p.promptVersionId)?.promptId;
  const executedAt = new Date().toISOString();
  try {
    const r = await api.post(wsPath('/llm/complete'), { provider: p.provider, model: p.model, systemText: p.systemText, prompt: p.inputText, settings: p.settings, channel: 'api', promptId });
    return await api.post(wsPath('/runs'), { ...p, ...extra, channel: 'api', executedAt, output: r.output, durationSec: r.durationSec, inputTokens: r.inputTokens, outputTokens: r.outputTokens, source: 'api', status: 'ok' });
  } catch (err) {
    if (err.status && err.status !== 400 && err.status !== 403) {
      // 失敗も記録(エラー率の分析に使う)
      await api.post(wsPath('/runs'), { ...p, ...extra, channel: 'api', executedAt, output: '', status: 'error', errorMessage: err.message, source: 'api' }).catch(() => {});
    }
    throw err;
  }
}

export async function renderNew(main, { query, refresh }) {
  const d = state.data;
  const editing = query.edit ? getRun(query.edit) : null;
  const exp = getExperiment(editing?.experimentId || query.exp);
  let draft;
  if (editing) draft = { missing: [], payload: { ...editing } };
  else if (exp) draft = buildDraft({ exp, versionId: query.version, variableSetId: query.vs, targetId: query.target });
  else {
    const v = getVersion(query.version);
    const values = resolveValues(v?.variables || [], {});
    draft = { missing: [], payload: { promptVersionId: v?.id || '', variables: values, systemText: renderTemplate(v?.systemText || '', values).text, inputText: v ? renderTemplate(v.body, values).text : '', provider: 'openai', model: '', channel: 'web', settings: {} } };
  }
  const p = draft.payload;
  const prevSame = d.runs.filter((r) => !editing && conditionKey(r) === conditionKey({ ...p }));
  const replicateNo = editing?.replicateNo ?? prevSame.length + 1;
  const versionsOpt = d.versions.map((v) => ({ id: v.id, label: versionLabel(v.id) })).sort((a, b) => a.label.localeCompare(b.label, 'ja'));
  const cands = (prov) => settings().modelCandidates?.[prov] || [];
  const prov = state.health?.providers || {};
  const promptRec = getPrompt(getVersion(p.promptVersionId)?.promptId);

  main.innerHTML = `<div class="breadcrumb"><a href="#/runs">実行記録</a> / ${editing ? '編集' : '手動で記録'}</div>` +
    pageHead(editing ? '実行記録の編集' : '実行結果の記録', '', exp ? `実験「<a href="#/experiments/${exp.id}">${esc(exp.title)}</a>」の条件で記録します。反復 ${replicateNo} 回目。` : 'AIの画面に貼り付けたプロンプトと、得られた回答を貼り付けて記録します。') + `
    <form id="run-form" data-primary>
      <h2>1. 投入したプロンプト</h2>
      <div class="form-grid">
        <label class="field wide"><span>プロンプト版(任意)</span><select name="promptVersionId" ${exp ? 'disabled' : ''}>${options(versionsOpt, p.promptVersionId, { empty: '(版を指定しない)' })}</select></label>
      </div>
      <div id="var-box"></div>
      ${draft.missing.length ? `<div class="notice warn">未入力の変数があります: ${esc(draft.missing.join('、'))}</div>` : ''}
      <label class="field wide"><span>システムプロンプト / カスタム指示(任意)</span><textarea name="systemText" rows="3" class="code">${esc(p.systemText || '')}</textarea></label>
      <label class="field wide" style="margin-top:8px"><span class="req">投入したプロンプト</span><textarea name="inputText" rows="10" class="code" required>${esc(p.inputText || '')}</textarea></label>
      <div class="inline" style="margin-top:6px"><button type="button" class="btn" id="copy-input">プロンプトをコピー(AI画面へ貼り付け用)</button>
        <button type="button" class="btn" id="stopwatch">所要時間の計測を開始</button><span id="sw-display" class="muted"></span></div>
      <h2>2. モデル・設定・日時</h2>
      <div class="form-grid">
        <label class="field"><span class="req">提供元</span><select name="provider" ${exp ? 'disabled' : ''}>${options(PROVIDERS.map((x) => ({ id: x.id, label: x.label })), p.provider)}</select></label>
        <label class="field"><span class="req">モデル</span><input type="text" name="model" required list="model-cands" value="${esc(p.model)}" ${exp ? 'readonly' : ''} placeholder="画面の表示名またはモデルID"><datalist id="model-cands">${cands(p.provider).map((m) => `<option value="${esc(m)}">`).join('')}</datalist></label>
        <label class="field"><span>利用経路</span><select name="channel" ${exp ? 'disabled' : ''}>${options(CHANNELS, p.channel)}</select></label>
        <label class="field"><span class="req">実行日時</span><input type="datetime-local" name="executedAt" required value="${toLocalInput(editing?.executedAt)}"></label>
        <label class="field"><span>temperature</span><input type="number" name="temperature" min="0" max="2" step="0.1" value="${p.settings?.temperature ?? ''}" ${exp ? 'readonly' : ''}></label>
        <label class="field"><span>最大出力トークン</span><input type="number" name="maxTokens" min="1" value="${p.settings?.maxTokens ?? ''}" ${exp ? 'readonly' : ''}></label>
        <label class="field"><span>effort</span><select name="effort" ${exp ? 'disabled' : ''}>${options(['low', 'medium', 'high', 'xhigh', 'max'], p.settings?.effort, { empty: '—' })}</select></label>
        <label class="field"><span>モード・その他設定</span><input type="text" name="mode" value="${esc(p.settings?.mode || '')}" ${exp ? 'readonly' : ''} placeholder="例: 思考モードON、Web検索OFF"></label>
      </div>
      ${exp ? '<p class="help">実験の条件(モデル・設定)は実験側で管理されています。変更する場合は実験の条件を編集してください。</p>' : ''}
      <h2>3. 出力結果</h2>
      <div class="inline"><label class="check"><input type="radio" name="status" value="ok" ${editing?.status !== 'error' ? 'checked' : ''}> 正常に回答を得た</label>
        <label class="check"><input type="radio" name="status" value="error" ${editing?.status === 'error' ? 'checked' : ''}> エラー・回答拒否</label>
        <span id="api-area"></span></div>
      <label class="field wide" style="margin-top:8px"><span>出力結果(回答を貼り付け)</span><textarea name="output" rows="14">${esc(editing?.output || '')}</textarea></label>
      <label class="field wide"><span>エラー内容</span><input type="text" name="errorMessage" value="${esc(editing?.errorMessage || '')}"></label>
      <div id="sens-warn"></div>
      <h2>4. コスト・所要時間・修正工数</h2>
      <div class="form-grid">
        <label class="field"><span>所要時間(秒)</span><input type="number" name="durationSec" min="0" step="0.1" value="${editing?.durationSec ?? ''}"></label>
        <label class="field"><span>入力トークン</span><input type="number" name="inputTokens" min="0" step="1" value="${editing?.inputTokens ?? ''}"></label>
        <label class="field"><span>出力トークン</span><input type="number" name="outputTokens" min="0" step="1" value="${editing?.outputTokens ?? ''}"></label>
        <label class="field"><span>コスト(${esc(settings().currency)})</span><input type="number" name="cost" min="0" step="any" value="${editing?.costSource === 'manual' ? editing.cost ?? '' : ''}" placeholder="空欄なら単価表から推定"><span class="help" id="cost-est"></span></label>
        <label class="field"><span>修正工数(分)</span><input type="number" name="fixMinutes" min="0" step="1" value="${editing?.fixMinutes ?? ''}"><span class="help">出力を実用できる状態にするまでの手作業時間</span></label>
        <label class="field"><span>タグ</span><input type="text" name="tags" value="${esc((editing?.tags || []).join(', '))}"></label>
        <label class="field wide"><span>メモ(気づき・問題点)</span><textarea name="notes" rows="3">${esc(editing?.notes || '')}</textarea></label>
      </div>
      <div class="form-actions">
        <a class="btn" href="${exp ? `#/experiments/${exp.id}` : '#/runs'}">キャンセル</a>
        ${editing ? '' : '<button type="button" class="btn" id="save-next">保存して同条件で続けて記録</button>'}
        <button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button>
      </div>
    </form>`;

  const form = main.querySelector('#run-form');
  let values = { ...(p.variables || {}) };
  const currentVersion = () => getVersion(form.promptVersionId.value);

  const drawVars = () => {
    const v = currentVersion();
    const box = main.querySelector('#var-box');
    if (!v || !(v.variables || []).length) { box.innerHTML = ''; return; }
    box.innerHTML = `<fieldset><legend>変数の値</legend><div class="form-grid">${v.variables.map((x) => `<label class="field ${String(values[x.name] ?? '').length > 60 ? 'wide' : ''}"><span>${esc(x.name)}</span><textarea data-var="${esc(x.name)}" rows="${String(values[x.name] ?? '').length > 60 ? 4 : 1}" ${exp ? 'readonly' : ''}>${esc(values[x.name] ?? x.defaultValue ?? '')}</textarea></label>`).join('')}</div>
      ${exp ? '' : '<button type="button" class="btn btn-small" id="apply-vars">変数を反映してプロンプトを再生成</button>'}</fieldset>`;
    box.querySelector('#apply-vars')?.addEventListener('click', () => {
      box.querySelectorAll('[data-var]').forEach((t) => { values[t.dataset.var] = t.value; });
      const vals = resolveValues(v.variables, values);
      form.inputText.value = renderTemplate(v.body, vals).text;
      form.systemText.value = renderTemplate(v.systemText || '', vals).text;
      updateWarn();
    });
  };
  form.promptVersionId.addEventListener('change', () => {
    const v = currentVersion();
    values = resolveValues(v?.variables || [], {});
    if (v) { form.inputText.value = renderTemplate(v.body, values).text; form.systemText.value = renderTemplate(v.systemText || '', values).text; }
    drawVars();
  });
  drawVars();

  const updateWarn = () => { if (!form.isConnected) return; main.querySelector('#sens-warn').innerHTML = sensitiveWarning(form.inputText.value, form.systemText.value, form.output.value); };
  form.inputText.addEventListener('input', debounce(updateWarn, 400));
  form.output.addEventListener('input', debounce(updateWarn, 400));
  updateWarn();

  form.provider.addEventListener('change', () => { main.querySelector('#model-cands').innerHTML = cands(form.provider.value).map((m) => `<option value="${esc(m)}">`).join(''); drawApi(); });
  const updateCost = () => {
    if (!form.isConnected) return;
    const est = estimateCost(settings().prices, form.provider.value, form.model.value, numOrNull(form.inputTokens.value), numOrNull(form.outputTokens.value));
    main.querySelector('#cost-est').textContent = est !== null ? `単価表による推定: ${fmtMoney(est, settings().currency)}` : '単価表に該当モデルがないか、トークン数が未入力です';
  };
  ['provider', 'model', 'inputTokens', 'outputTokens'].forEach((n) => form[n].addEventListener('input', updateCost));
  updateCost();

  main.querySelector('#copy-input').addEventListener('click', () => copyText(form.systemText.value ? `${form.systemText.value}\n\n${form.inputText.value}` : form.inputText.value));

  // ストップウォッチ(手動実行の所要時間)
  let swStart = null, swTimer = null;
  main.querySelector('#stopwatch').addEventListener('click', (e) => {
    if (!swStart) {
      swStart = performance.now();
      e.target.textContent = '計測を停止して記録';
      swTimer = setInterval(() => { main.querySelector('#sw-display').textContent = `${((performance.now() - swStart) / 1000).toFixed(1)} 秒`; }, 200);
    } else {
      clearInterval(swTimer);
      form.durationSec.value = ((performance.now() - swStart) / 1000).toFixed(1);
      swStart = null; e.target.textContent = '所要時間の計測を開始';
      toast('所要時間を入力しました');
    }
  });

  // API実行(任意)
  const drawApi = () => {
    if (!form.isConnected) return;
    const area = main.querySelector('#api-area');
    const provider = form.provider.value;
    const available = prov[provider] || (prov.mock && form.model.value.startsWith('mock'));
    if (form.channel.value !== 'api' || !available || editing) { area.innerHTML = form.channel.value === 'api' && !available ? '<span class="small muted">このプロバイダーのAPIキーは未設定です(手動で貼り付けてください)</span>' : ''; return; }
    if (promptRec?.sensitivity === 'confidential') { area.innerHTML = '<span class="small muted">機密区分のプロンプトはAPI送信できません</span>'; return; }
    area.innerHTML = '<button type="button" class="btn btn-small" id="run-api">APIで実行して出力を取得</button>';
    area.querySelector('#run-api').addEventListener('click', async (ev) => {
      if (!await confirmDialog({ title: '外部APIへの送信', message: `${providerLabel(provider)} / ${form.model.value} にプロンプトを送信します。API利用料が発生する場合があります。`, okLabel: '送信する' })) return;
      ev.target.disabled = true; ev.target.textContent = '実行中…';
      try {
        const st = collect();
        const r = await api.post(wsPath('/llm/complete'), { provider: st.provider, model: st.model, systemText: st.systemText, prompt: st.inputText, settings: st.settings, channel: 'api', promptId: promptRec?.id });
        form.output.value = r.output; form.durationSec.value = r.durationSec ?? ''; form.inputTokens.value = r.inputTokens ?? ''; form.outputTokens.value = r.outputTokens ?? '';
        form.executedAt.value = toLocalInput(new Date().toISOString());
        updateCost(); updateWarn(); toast('APIの出力を取得しました。内容を確認して保存してください。', 'ok');
      } catch (err) { showError(err, 'API実行に失敗しました'); }
      ev.target.disabled = false; ev.target.textContent = 'APIで実行して出力を取得';
    });
  };
  form.channel.addEventListener('change', drawApi);
  form.model.addEventListener('input', debounce(drawApi, 300));
  drawApi();

  const collect = () => {
    const fv = formValues(form);
    const v = currentVersion();
    main.querySelectorAll('[data-var]').forEach((t) => { values[t.dataset.var] = t.value; });
    return {
      experimentId: exp?.id || '', targetId: p.targetId || '', variableSetId: p.variableSetId || '',
      promptVersionId: v?.id || '', variables: v ? resolveValues(v.variables, values) : {},
      systemText: fv.systemText, inputText: fv.inputText,
      provider: exp ? p.provider : fv.provider, model: fv.model.trim(), channel: exp ? p.channel : fv.channel,
      settings: exp ? p.settings : { temperature: fv.temperature, maxTokens: fv.maxTokens, effort: fv.effort, mode: fv.mode },
      executedAt: fv.executedAt ? new Date(fv.executedAt).toISOString() : '',
      status: fv.status, output: fv.output, errorMessage: fv.errorMessage,
      durationSec: numOrNull(fv.durationSec), inputTokens: numOrNull(fv.inputTokens), outputTokens: numOrNull(fv.outputTokens),
      cost: numOrNull(fv.cost), costSource: fv.cost === '' ? '' : 'manual', fixMinutes: numOrNull(fv.fixMinutes),
      tags: fv.tags, notes: fv.notes, source: editing?.source || 'manual', replicateNo,
    };
  };
  const save = async (next) => {
    const payload = collect();
    try {
      const saved = editing ? await api.put(wsPath(`/runs/${editing.id}`), payload) : await api.post(wsPath('/runs'), payload);
      toast('実行記録を保存しました', 'ok');
      if (next) { await refresh(); return; }
      location.hash = `#/runs/${saved.id}`;
      await refresh();
    } catch (err) { showError(err, '保存できません'); }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); save(false); });
  main.querySelector('#save-next')?.addEventListener('click', () => { if (form.reportValidity()) save(true); });
}

export async function renderDetail(main, { params, refresh }) {
  const r = getRun(params[0]);
  if (!r) { main.innerHTML = '<p>実行記録が見つかりません。<a href="#/runs">一覧へ</a></p>'; return; }
  const d = state.data;
  const evals = evaluationsOf(r.id);
  const labels = criteriaLabelMap(d);
  const same = d.runs.filter((x) => x.id !== r.id && conditionKey(x) === conditionKey(r));
  const exp = getExperiment(r.experimentId);
  const cur = settings().currency;

  main.innerHTML = `<div class="breadcrumb"><a href="#/runs">実行記録</a> / ${fmtDate(r.executedAt)}</div>` +
    pageHead(`${providerLabel(r.provider)} / ${r.model}`, `
      <button class="btn btn-primary" id="add-eval">評価する</button>
      ${same.length ? `<a class="btn" href="#/compare?ids=${[r.id, ...same.map((x) => x.id)].join(',')}">同条件の実行と比較(${same.length + 1})</a>` : ''}
      <a class="btn" href="#/runs/new?edit=${r.id}">編集</a>
      <button class="btn btn-danger" id="del-run">削除</button>`,
      `${r.status === 'error' ? badge('エラー', 'danger') : badge('正常', 'ok')} ${badge(r.source === 'api' ? 'API記録' : '手動記録')} ${exp ? `実験: <a href="#/experiments/${exp.id}">${esc(exp.title)}</a>` : ''}`) + `
    <div class="two-col">
      <dl class="dl panel">
        <dt>プロンプト版</dt><dd>${r.promptVersionId ? `<a href="#/prompts/${r.promptId}?v=${r.promptVersionId}">${esc(versionLabel(r.promptVersionId))}</a>` : '—'}</dd>
        <dt>タスク種別</dt><dd>${esc(taskTypeOfRun(r))}</dd>
        <dt>利用経路</dt><dd>${esc(channelLabel(r.channel))}</dd>
        <dt>設定</dt><dd>${esc(settingsSummary(r.settings))}</dd>
        <dt>実行日時</dt><dd>${fmtDate(r.executedAt)}</dd>
        <dt>反復番号</dt><dd>${r.replicateNo ?? '—'}(同条件の実行: 計 ${same.length + 1} 件)</dd>
      </dl>
      <dl class="dl panel">
        <dt>所要時間</dt><dd>${fmtNum(r.durationSec)} 秒</dd>
        <dt>トークン</dt><dd>入力 ${r.inputTokens ?? '—'} / 出力 ${r.outputTokens ?? '—'}</dd>
        <dt>コスト</dt><dd>${fmtMoney(r.cost, cur)} ${r.costSource === 'estimated' ? '(単価表から推定)' : ''}</dd>
        <dt>修正工数</dt><dd>${fmtNum(r.fixMinutes, 0)} 分</dd>
        <dt>タグ</dt><dd>${(r.tags || []).map((t) => badge(t)).join('') || '—'}</dd>
        <dt>メモ</dt><dd class="pre">${esc(r.notes || '—')}</dd>
      </dl>
    </div>
    ${Object.keys(r.variables || {}).length ? `<h2>変数の値</h2><dl class="dl">${Object.entries(r.variables).map(([k, v]) => `<dt class="mono">{{${esc(k)}}}</dt><dd class="pre">${esc(v)}</dd>`).join('')}</dl>` : ''}
    ${r.systemText ? `<h2>システムプロンプト</h2><div class="textbox">${esc(r.systemText)}</div>` : ''}
    <h2>投入したプロンプト <button class="btn btn-small" id="copy-in">コピー</button></h2><div class="textbox">${esc(r.inputText)}</div>
    <h2>出力結果 <button class="btn btn-small" id="copy-out">コピー</button></h2>
    ${r.status === 'error' ? `<div class="notice danger">${esc(r.errorMessage || 'エラー')}</div>` : ''}
    <div class="textbox prose">${esc(r.output || '')}</div>
    <h2>評価(${evals.length}件)</h2>
    ${evals.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>評価者</th><th>方式</th><th>ルーブリック</th>${collectCriteriaKeys(d).map((k) => `<th class="num">${esc(labels[k] || k)}</th>`).join('')}<th>コメント</th><th></th></tr></thead><tbody>
      ${evals.map((e) => `<tr><td>${esc(e.evaluator || '—')}</td><td>${e.blind ? badge('ブラインド', 'accent') : badge('非ブラインド')}</td><td>${esc(getRubric(e.rubricId)?.name || '—')}</td>${collectCriteriaKeys(d).map((k) => `<td class="num">${e.scores?.[k] ?? '—'}</td>`).join('')}<td class="pre small">${esc(e.comment || '')}</td><td class="nowrap"><button class="btn btn-small" data-edit-eval="${e.id}">編集</button> <button class="btn btn-small btn-danger" data-del-eval="${e.id}">削除</button></td></tr>`).join('')}
    </tbody></table></div><p class="small muted">表の値は各ルーブリックの尺度のままの点数です。</p>` : '<p class="muted">まだ評価されていません。</p>'}`;

  main.querySelector('#copy-in').addEventListener('click', () => copyText(r.inputText));
  main.querySelector('#copy-out').addEventListener('click', () => copyText(r.output || ''));
  main.querySelector('#add-eval').addEventListener('click', async () => { if (await openEvaluationModal(r)) refresh(); });
  main.querySelectorAll('[data-edit-eval]').forEach((b) => b.addEventListener('click', async () => {
    const ev = evals.find((x) => x.id === b.dataset.editEval);
    if (await openEvaluationModal(r, ev)) refresh();
  }));
  main.querySelectorAll('[data-del-eval]').forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmDialog({ title: '評価の削除', message: 'この評価を削除します(削除前に自動バックアップを作成します)。', okLabel: '削除する', danger: true })) return;
    try { await api.del(wsPath(`/evaluations/${b.dataset.delEval}`)); toast('削除しました', 'ok'); refresh(); } catch (err) { showError(err); }
  }));
  main.querySelector('#del-run').addEventListener('click', async () => {
    if (!await confirmDialog({ title: '実行記録の削除', message: `この実行記録と評価 ${evals.length} 件を削除します(削除前に自動バックアップを作成します)。`, okLabel: '削除する', danger: true })) return;
    try { await api.del(wsPath(`/runs/${r.id}`)); toast('削除しました', 'ok'); location.hash = exp ? `#/experiments/${exp.id}` : '#/runs'; refresh(); } catch (err) { showError(err); }
  });
}
