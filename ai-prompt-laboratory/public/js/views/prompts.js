// プロンプト管理・バージョン管理・テンプレート変数・テンプレート出力
import { esc, fmtDate, table, bindSort, persistedState, matches, options, openModal, closeModal, formValues, toast, showError, confirmDialog, download, copyText, pageHead, badge, debounce } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getPrompt, getVersion, versionsOf, versionLabel } from '../state.js';
import { PROMPT_STATUS, VERSION_STATUS, SENSITIVITY, labelOf } from '../core/constants.js';
import { renderTemplate, resolveValues } from '../core/template.js';
import { diffLines, diffStats } from '../core/diff.js';
import { buildIndex, runScores, weightedScore, suitability, collectCriteriaKeys, criteriaLabelMap } from '../core/analysis.js';
import { buildTemplateMarkdown } from '../core/export-md.js';
import { mean } from '../core/stats.js';
import { openVersionEditor, sensitiveWarning, scoreCell } from './common.js';

const listState = persistedState('prompts', { q: '', taskType: '', status: '', tag: '', sortKey: 'updatedAt', sortDir: 'desc' });

const statusKind = { draft: '', active: 'ok', archived: '' };
const vStatusKind = { draft: '', candidate: 'accent', adopted: 'ok', rejected: 'danger' };

function promptStats(promptId) {
  const d = state.data;
  const vids = new Set(d.versions.filter((v) => v.promptId === promptId).map((v) => v.id));
  const runs = d.runs.filter((r) => vids.has(r.promptVersionId) || r.promptId === promptId);
  const idx = buildIndex(d);
  const keys = collectCriteriaKeys(d);
  const overall = runs.map((r) => mean(keys.map((k) => runScores(r, idx).scores[k]))).filter((x) => x !== null);
  return { versions: vids.size, runs: runs.length, score: overall.length ? mean(overall) : null };
}

export async function renderList(main) {
  const d = state.data;
  const tagsAll = [...new Set(d.prompts.flatMap((p) => p.tags || []))].sort((a, b) => a.localeCompare(b, 'ja'));
  const draw = () => {
    const rows = d.prompts.filter((p) =>
      matches(listState.q, p.title, p.purpose, p.tags, p.taskType, p.notes) &&
      (!listState.taskType || p.taskType === listState.taskType) &&
      (!listState.status || p.status === listState.status) &&
      (!listState.tag || (p.tags || []).includes(listState.tag)),
    ).map((p) => ({ ...p, _s: promptStats(p.id) }));
    const taskTypes = [...new Set([...(settings().taskTypes || []), ...d.prompts.map((p) => p.taskType).filter(Boolean)])];
    main.innerHTML = pageHead('プロンプト', `<button class="btn btn-primary" data-shortcut="new" id="new-prompt">新規プロンプト(N)</button>`, 'プロンプトを登録し、版(バージョン)ごとに本文・変数・変更意図を管理します。') + `
      <div class="filter-bar" role="search">
        <input type="search" id="f-q" data-shortcut="filter" placeholder="タイトル・目的・タグで絞り込み(F)" value="${esc(listState.q)}" aria-label="絞り込み">
        <select id="f-task" aria-label="タスク種別">${options(taskTypes, listState.taskType, { empty: 'タスク種別: すべて' })}</select>
        <select id="f-status" aria-label="状態">${options(PROMPT_STATUS, listState.status, { empty: '状態: すべて' })}</select>
        <select id="f-tag" aria-label="タグ">${options(tagsAll, listState.tag, { empty: 'タグ: すべて' })}</select>
        <span class="count">${rows.length} / ${d.prompts.length} 件</span>
      </div>
      ${table({
        state: listState, rows,
        empty: d.prompts.length ? '条件に一致するプロンプトはありません' : 'プロンプトがまだありません。「新規プロンプト」から登録してください。',
        columns: [
          { key: 'title', label: 'タイトル', sort: (r) => r.title, render: (r) => `<a href="#/prompts/${r.id}">${esc(r.title)}</a>${r.sensitivity === 'confidential' ? ' ' + badge('機密', 'danger') : ''}<div class="small muted">${(r.tags || []).map((t) => badge(t)).join('')}</div>` },
          { key: 'taskType', label: 'タスク種別', sort: (r) => r.taskType, render: (r) => esc(r.taskType || '—') },
          { key: 'status', label: '状態', sort: (r) => r.status, render: (r) => badge(labelOf(PROMPT_STATUS, r.status), statusKind[r.status]) },
          { key: 'versions', label: '版数', cls: 'num', sort: (r) => r._s.versions, render: (r) => r._s.versions },
          { key: 'runs', label: '実行数', cls: 'num', sort: (r) => r._s.runs, render: (r) => r._s.runs },
          { key: 'score', label: '平均評価', cls: 'num', sort: (r) => r._s.score, render: (r) => scoreCell(r._s.score) },
          { key: 'updatedAt', label: '更新日時', cls: 'nowrap', sort: (r) => r.updatedAt, render: (r) => fmtDate(r.updatedAt) },
        ],
      })}`;
    const q = main.querySelector('#f-q');
    q.addEventListener('input', debounce(() => { if (!q.isConnected) return; listState.q = q.value; draw(); main.querySelector('#f-q').focus(); const el = main.querySelector('#f-q'); el.setSelectionRange(el.value.length, el.value.length); }, 250));
    main.querySelector('#f-task').addEventListener('change', (e) => { listState.taskType = e.target.value; draw(); });
    main.querySelector('#f-status').addEventListener('change', (e) => { listState.status = e.target.value; draw(); });
    main.querySelector('#f-tag').addEventListener('change', (e) => { listState.tag = e.target.value; draw(); });
    main.querySelector('#new-prompt').addEventListener('click', () => openPromptForm(null));
    bindSort(main, listState, draw);
  };
  draw();
}

function promptFormHtml(p) {
  const taskTypes = [...new Set([...(settings().taskTypes || []), p?.taskType].filter(Boolean))];
  return `<form id="prompt-form" class="form-grid">
    <label class="field wide"><span class="req">タイトル</span><input type="text" name="title" required maxlength="200" value="${esc(p?.title || '')}"></label>
    <label class="field"><span>タスク種別</span><input type="text" name="taskType" list="task-types" value="${esc(p?.taskType || '')}" placeholder="例: 要約"><datalist id="task-types">${taskTypes.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>
    <label class="field"><span>状態</span><select name="status">${options(PROMPT_STATUS, p?.status || 'draft')}</select></label>
    <label class="field"><span>機密区分</span><select name="sensitivity">${options(SENSITIVITY, p?.sensitivity || 'normal')}</select></label>
    <label class="field wide"><span>タグ(カンマ区切り)</span><input type="text" name="tags" value="${esc((p?.tags || []).join(', '))}"></label>
    <label class="field wide"><span>目的・用途・前提</span><textarea name="purpose" rows="3">${esc(p?.purpose || '')}</textarea></label>
    <label class="field wide"><span>メモ</span><textarea name="notes" rows="2">${esc(p?.notes || '')}</textarea></label>
    ${p ? '' : `<div class="field wide"><span class="req">初版のプロンプト本文</span><textarea name="body" rows="10" class="code" required placeholder="例: 次の文章を{{対象読者}}向けに{{文字数}}字で要約してください。&#10;&#10;{{本文}}"></textarea><span class="help">変数は {{変数名}} で記述。詳細(システムプロンプト・変数の説明)は作成後に版を追加して設定できます。</span></div><div id="sens-warn" class="field wide"></div>`}
    <div class="form-actions field wide"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button></div>
  </form>`;
}

function openPromptForm(p) {
  openModal({
    title: p ? 'プロンプトを編集' : '新規プロンプト', wide: !p, body: promptFormHtml(p),
    onOpen: (dlg) => {
      const form = dlg.querySelector('#prompt-form');
      form.body?.addEventListener('input', debounce(() => { dlg.querySelector('#sens-warn').innerHTML = sensitiveWarning(form.body.value); }, 300));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fv = formValues(form);
        const payload = { title: fv.title, taskType: fv.taskType, status: fv.status, sensitivity: fv.sensitivity, tags: fv.tags, purpose: fv.purpose, notes: fv.notes };
        try {
          if (p) {
            await api.put(wsPath(`/prompts/${p.id}`), payload);
            toast('保存しました', 'ok'); closeModal();
            const { refresh } = await import('../app.js'); refresh();
          } else {
            const created = await api.post(wsPath('/prompts'), payload);
            try {
              const { reconcileVariables } = await import('../core/template.js');
              const vars = reconcileVariables([], fv.body, '').variables;
              await api.post(wsPath('/versions'), { promptId: created.id, body: fv.body, variables: vars, changeNote: '初版', status: 'draft' });
            } catch (err) { showError(err, '初版を保存できませんでした(プロンプトは作成済み)'); }
            toast('プロンプトを作成しました', 'ok'); closeModal();
            const { refresh } = await import('../app.js');
            location.hash = `#/prompts/${created.id}`;
            await refresh();
          }
        } catch (err) { showError(err, '保存できません'); }
      });
    },
  });
}

export async function renderDetail(main, { params, query, refresh }) {
  const p = getPrompt(params[0]);
  if (!p) { main.innerHTML = '<p>プロンプトが見つかりません。<a href="#/prompts">一覧へ</a></p>'; return; }
  const versions = versionsOf(p.id);
  const d = state.data;
  const idx = buildIndex(d);
  const keys = collectCriteriaKeys(d);
  const sel = versions.find((v) => v.id === query.v) || versions[0] || null;
  const versionRows = versions.map((v) => {
    const runs = d.runs.filter((r) => r.promptVersionId === v.id);
    const overall = runs.map((r) => mean(keys.map((k) => runScores(r, idx).scores[k]))).filter((x) => x !== null);
    return { ...v, _runs: runs.length, _score: overall.length ? mean(overall) : null, _evaluated: overall.length };
  });
  const vstate = { sortKey: 'versionNo', sortDir: 'desc' };

  main.innerHTML = `<div class="breadcrumb"><a href="#/prompts">プロンプト</a> / ${esc(p.title)}</div>` +
    pageHead(p.title, `
      <button class="btn" id="edit-prompt">基本情報を編集</button>
      <button class="btn btn-primary" id="new-version">新しい版を作成</button>
      <button class="btn btn-danger" id="del-prompt">削除</button>`,
      `${badge(labelOf(PROMPT_STATUS, p.status), statusKind[p.status])} ${p.taskType ? badge(p.taskType, 'accent') : ''} ${p.sensitivity === 'confidential' ? badge('機密: 外部API送信禁止', 'danger') : ''} ${(p.tags || []).map((t) => badge(t)).join('')}`) + `
    ${p.purpose ? `<div class="panel"><div class="panel-title">目的・用途</div><div class="pre">${esc(p.purpose)}</div></div>` : ''}
    <h2>版の一覧</h2>
    ${table({
      state: vstate, rows: versionRows, empty: '版がありません。「新しい版を作成」から追加してください。',
      rowAttr: (r) => (sel && r.id === sel.id ? 'class="selected"' : ''),
      columns: [
        { key: 'versionNo', label: '版', cls: 'nowrap', render: (r) => `<a href="#/prompts/${p.id}?v=${r.id}">v${r.versionNo}</a>` },
        { key: 'status', label: '状態', render: (r) => badge(labelOf(VERSION_STATUS, r.status), vStatusKind[r.status]) },
        { key: 'changeNote', label: '変更内容', render: (r) => esc(r.changeNote || '—') },
        { key: 'vars', label: '変数', render: (r) => (r.variables || []).map((v) => `<code>${esc(v.name)}</code>`).join(' ') || '—' },
        { key: 'runs', label: '実行数', cls: 'num', render: (r) => r._runs },
        { key: 'score', label: '平均評価', cls: 'num', render: (r) => `${scoreCell(r._score)}<span class="small muted">(${r._evaluated})</span>` },
        { key: 'createdAt', label: '作成日時', cls: 'nowrap', render: (r) => fmtDate(r.createdAt) },
      ],
    })}
    ${sel ? versionDetailHtml(p, sel, versions) : ''}`;

  main.querySelector('#edit-prompt').addEventListener('click', () => openPromptForm(p));
  main.querySelector('#new-version').addEventListener('click', async () => {
    const v = await openVersionEditor({ promptId: p.id, base: versions[0] || null });
    if (v) { location.hash = `#/prompts/${p.id}?v=${v.id}`; await refresh(); }
  });
  main.querySelector('#del-prompt').addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'プロンプトの削除', message: `「${p.title}」と全ての版を削除します。\n実行記録や実験から参照されている場合は削除できません(アーカイブを推奨)。\n削除前に自動バックアップを作成します。`, okLabel: '削除する', danger: true })) return;
    try { await api.del(wsPath(`/prompts/${p.id}`)); toast('削除しました', 'ok'); location.hash = '#/prompts'; await refresh(); }
    catch (err) { showError(err, '削除できません'); }
  });
  if (sel) bindVersionDetail(main, p, sel, versions, refresh);
}

function versionDetailHtml(p, v, versions) {
  const others = versions.filter((x) => x.id !== v.id);
  return `<h2>v${v.versionNo} の内容</h2>
    <div class="actions" style="margin-bottom:8px">
      <button class="btn" id="v-derive">この版から新しい版を作成</button>
      <button class="btn" id="v-status">状態・変更内容を編集</button>
      <button class="btn" id="v-try">変数を入れて試す・コピー</button>
      <a class="btn" href="#/runs/new?version=${v.id}">実行結果を記録</a>
      <a class="btn" href="#/experiments?newWithVersion=${v.id}">この版で実験を作成</a>
      <button class="btn btn-primary" id="v-export">Markdownテンプレートを出力</button>
      <button class="btn btn-danger" id="v-delete">版を削除</button>
    </div>
    <dl class="dl"><dt>状態</dt><dd>${badge(labelOf(VERSION_STATUS, v.status), vStatusKind[v.status])}</dd>
      <dt>変更内容</dt><dd class="pre">${esc(v.changeNote || '—')}</dd>
      <dt>派生元</dt><dd>${v.parentVersionId ? esc(versionLabel(v.parentVersionId)) : '—'}</dd>
      <dt>作成日時</dt><dd>${fmtDate(v.createdAt)}</dd></dl>
    ${v.systemText ? `<h3>システムプロンプト</h3><div class="textbox">${esc(v.systemText)}</div>` : ''}
    <h3>プロンプト本文</h3><div class="textbox">${esc(v.body)}</div>
    <h3>変数</h3>
    ${(v.variables || []).length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>変数</th><th>説明</th><th>既定値</th><th>必須</th></tr></thead><tbody>
      ${v.variables.map((x) => `<tr><td class="mono">{{${esc(x.name)}}}</td><td>${esc(x.description || '—')}</td><td class="pre">${esc(x.defaultValue || '—')}</td><td>${x.required ? '必須' : '任意'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">変数なし</p>'}
    <h3>版の差分</h3>
    ${others.length ? `<div class="inline"><label>比較対象 <select id="diff-target">${options(others.map((x) => ({ id: x.id, label: `v${x.versionNo}` })), others[0].id)}</select></label><span class="muted small">左: 比較対象 → 右: v${v.versionNo}</span></div><div id="diff-box" style="margin-top:8px"></div>` : '<p class="muted">比較できる他の版がありません。</p>'}`;
}

function bindVersionDetail(main, p, v, versions, refresh) {
  main.querySelector('#v-derive').addEventListener('click', async () => {
    const nv = await openVersionEditor({ promptId: p.id, base: v });
    if (nv) { location.hash = `#/prompts/${p.id}?v=${nv.id}`; await refresh(); }
  });
  main.querySelector('#v-status').addEventListener('click', () => {
    openModal({
      title: `v${v.versionNo} の状態・変更内容`,
      body: `<form id="vs-form" class="form-grid">
        <label class="field"><span>状態</span><select name="status">${options(VERSION_STATUS, v.status)}</select></label>
        <label class="field wide"><span>変更内容・意図</span><textarea name="changeNote" rows="3">${esc(v.changeNote || '')}</textarea></label>
        <p class="help field wide">本文・システムプロンプト・変数構成は版の再現性を保つため変更できません。</p>
        <div class="form-actions field wide"><button type="button" class="btn" data-close>キャンセル</button><button class="btn btn-primary" type="submit">保存</button></div></form>`,
      onOpen: (dlg) => dlg.querySelector('#vs-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fv = formValues(e.target);
        try { await api.put(wsPath(`/versions/${v.id}`), { ...v, status: fv.status, changeNote: fv.changeNote }); toast('保存しました', 'ok'); closeModal(); refresh(); }
        catch (err) { showError(err, '保存できません'); }
      }),
    });
  });
  main.querySelector('#v-try').addEventListener('click', () => openTryModal(v));
  main.querySelector('#v-export').addEventListener('click', () => exportTemplate(p, v));
  main.querySelector('#v-delete').addEventListener('click', async () => {
    if (!await confirmDialog({ title: '版の削除', message: `v${v.versionNo} を削除します。実行記録・実験・派生版から参照されている場合は削除できません。`, okLabel: '削除する', danger: true })) return;
    try { await api.del(wsPath(`/versions/${v.id}`)); toast('削除しました', 'ok'); location.hash = `#/prompts/${p.id}`; refresh(); }
    catch (err) { showError(err, '削除できません'); }
  });
  const sel = main.querySelector('#diff-target');
  if (sel) {
    const draw = () => {
      const other = getVersion(sel.value);
      const a = `${other.systemText ? '[システム]\n' + other.systemText + '\n\n[本文]\n' : ''}${other.body}`;
      const b = `${v.systemText ? '[システム]\n' + v.systemText + '\n\n[本文]\n' : ''}${v.body}`;
      const parts = diffLines(a, b);
      const st = diffStats(parts);
      main.querySelector('#diff-box').innerHTML = `<p class="small muted">追加 ${st.add} 行 / 削除 ${st.del} 行 / 共通 ${st.same} 行</p><div class="diff">${parts.map((x) => `<div class="${x.type}">${esc(x.text) || '&nbsp;'}</div>`).join('')}</div>`;
    };
    sel.addEventListener('change', draw);
    draw();
  }
}

/** 変数を入力してプロンプトを組み立て、コピーする */
export function openTryModal(v) {
  const vars = v.variables || [];
  openModal({
    title: `変数を入れて試す(v${v.versionNo})`, wide: true,
    body: `<form id="try-form">
      ${vars.length ? `<div class="form-grid">${vars.map((x) => `<label class="field ${x.defaultValue?.length > 60 ? 'wide' : ''}"><span class="${x.required ? 'req' : ''}">${esc(x.name)}</span><textarea name="${esc(x.name)}" rows="${x.defaultValue?.length > 60 ? 4 : 1}" placeholder="${esc(x.description)}">${esc(x.defaultValue || '')}</textarea></label>`).join('')}</div>` : '<p class="muted">変数はありません。</p>'}
      <h3>組み立て結果</h3><div id="try-missing"></div>
      ${v.systemText ? '<div class="field-label">システムプロンプト</div><div class="textbox" id="try-system"></div>' : ''}
      <div class="field-label">プロンプト</div><div class="textbox" id="try-out"></div>
      <div class="form-actions">${v.systemText ? '<button type="button" class="btn" id="copy-system">システムをコピー</button>' : ''}<button type="button" class="btn btn-primary" id="copy-out">プロンプトをコピー</button></div>
    </form>`,
    onOpen: (dlg) => {
      const form = dlg.querySelector('#try-form');
      let current = { text: '', system: '' };
      const update = () => {
        const values = resolveValues(vars, formValues(form));
        const r = renderTemplate(v.body, values);
        const s = renderTemplate(v.systemText || '', values);
        current = { text: r.text, system: s.text };
        dlg.querySelector('#try-out').textContent = r.text;
        if (dlg.querySelector('#try-system')) dlg.querySelector('#try-system').textContent = s.text;
        const missing = [...new Set([...r.missing, ...s.missing])];
        dlg.querySelector('#try-missing').innerHTML = missing.length ? `<div class="notice warn">未入力の変数: ${esc(missing.join('、'))}</div>` : '';
      };
      form.addEventListener('input', update);
      update();
      dlg.querySelector('#copy-out').addEventListener('click', () => copyText(current.text));
      dlg.querySelector('#copy-system')?.addEventListener('click', () => copyText(current.system));
    },
  });
}

function exportTemplate(p, v) {
  const d = state.data;
  const sub = { ...d, runs: d.runs.filter((r) => r.promptVersionId === v.id) };
  const res = suitability(sub, { groupBy: 'model', profile: { weights: {} } });
  const md = buildTemplateMarkdown({
    prompt: p, version: v, workspaceKind: d.kind,
    evidence: { rows: res.rows, criteriaKeys: res.criteriaKeys, criteriaLabels: criteriaLabelMap(d) },
  });
  if (v.status !== 'adopted') toast('この版は「採用」状態ではありません。検証結果を確認のうえ利用してください。', 'info', 5000);
  const safe = p.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
  openModal({
    title: 'Markdownテンプレート', wide: true,
    body: `<p class="muted small">プロンプト本文・変数定義・モデル別の検証結果を含む再利用可能なテンプレートです。</p><textarea class="code" rows="22" readonly id="md-out">${esc(md)}</textarea>`,
    footer: `<button class="btn" id="md-copy">コピー</button><button class="btn btn-primary" id="md-dl">.md をダウンロード</button>`,
    onOpen: (dlg) => {
      dlg.querySelector('#md-copy').addEventListener('click', () => copyText(md));
      dlg.querySelector('#md-dl').addEventListener('click', () => download(`${safe}_v${v.versionNo}.md`, md, 'text/markdown'));
    },
  });
}
