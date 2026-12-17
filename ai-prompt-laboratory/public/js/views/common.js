// 複数画面で共有する部品
import { esc, openModal, closeModal, formValues, toast, showError, options } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getRubric } from '../state.js';
import { reconcileVariables } from '../core/template.js';
import { detectSensitive } from '../core/sensitive.js';
import { VERSION_STATUS } from '../core/constants.js';

export function sensitiveWarning(...texts) {
  if (settings().hideSensitiveWarnings) return '';
  const hits = detectSensitive(texts.join('\n'));
  if (!hits.length) return '';
  return `<div class="notice warn" role="alert"><strong>機密・個人情報らしき文字列を検出しました。</strong>保存・外部送信の前に確認してください。<br>${hits.map((h) => `${esc(h.type)}(${h.count}件、例: ${esc(h.sample)})`).join('、')}</div>`;
}

/** 変数定義テーブル(編集可能) */
function variablesTable(vars) {
  if (!vars.length) return '<p class="muted small">本文に <code>{{変数名}}</code> を書くと変数として自動検出されます。</p>';
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>変数</th><th>説明</th><th>既定値</th><th>必須</th></tr></thead><tbody>
    ${vars.map((v, i) => `<tr>
      <td class="mono nowrap">{{${esc(v.name)}}}<input type="hidden" name="var_name_${i}" value="${esc(v.name)}"></td>
      <td><input type="text" name="var_desc_${i}" value="${esc(v.description)}" aria-label="${esc(v.name)}の説明" style="width:100%"></td>
      <td><input type="text" name="var_def_${i}" value="${esc(v.defaultValue)}" aria-label="${esc(v.name)}の既定値" style="width:100%"></td>
      <td><input type="checkbox" name="var_req_${i}" ${v.required ? 'checked' : ''} aria-label="${esc(v.name)}は必須"></td></tr>`).join('')}
  </tbody></table></div>`;
}

function collectVariables(form, count) {
  const fv = formValues(form);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (!fv[`var_name_${i}`]) continue;
    out.push({ name: fv[`var_name_${i}`], description: fv[`var_desc_${i}`] || '', defaultValue: fv[`var_def_${i}`] || '', required: Boolean(fv[`var_req_${i}`]) });
  }
  return out;
}

/**
 * 新しい版の作成モーダル。base を渡すとその内容から派生する。
 * @returns {Promise<object|null>} 作成された版
 */
export function openVersionEditor({ promptId, base = null, title = '新しい版を作成' }) {
  return new Promise((resolve) => {
    let vars = base?.variables ? structuredClone(base.variables) : [];
    let resolved = false;
    const finish = (v) => { if (!resolved) { resolved = true; resolve(v); } };
    openModal({
      title, wide: true,
      body: `<form id="version-form">
        ${base ? `<p class="muted small">派生元: v${base.versionNo}(作成済みの版は変更できないため、新しい版として保存します)</p>` : ''}
        <div class="field wide"><span>システムプロンプト(任意)</span><textarea name="systemText" rows="4" class="code">${esc(base?.systemText || '')}</textarea></div>
        <div class="field wide"><span class="req">プロンプト本文</span><textarea name="body" rows="14" class="code" required>${esc(base?.body || '')}</textarea>
          <span class="help">変数は <code>{{変数名}}</code> で記述します(英数字・_・-・日本語)。</span></div>
        <div id="sens-warn"></div>
        <h3>変数</h3><div id="vars-box">${variablesTable(vars)}</div>
        <div class="form-grid" style="margin-top:12px">
          <div class="field wide"><span>変更内容・意図</span><textarea name="changeNote" rows="2">${base ? '' : '初版'}</textarea></div>
          <label class="field"><span>状態</span><select name="status">${options(VERSION_STATUS, 'draft')}</select></label>
        </div>
        <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button></div>
      </form>`,
      onOpen: (dlg) => {
        const form = dlg.querySelector('#version-form');
        const update = () => {
          const fv = formValues(form);
          const current = collectVariables(form, vars.length);
          const rec = reconcileVariables(current.length ? current : vars, fv.body, fv.systemText);
          vars = rec.variables;
          dlg.querySelector('#vars-box').innerHTML = variablesTable(vars) + (rec.unused.length ? `<p class="small muted">本文から削除された変数: ${esc(rec.unused.join('、'))}</p>` : '');
          dlg.querySelector('#sens-warn').innerHTML = sensitiveWarning(fv.body, fv.systemText);
        };
        let t;
        form.body.addEventListener('input', () => { clearTimeout(t); t = setTimeout(update, 300); });
        form.systemText.addEventListener('input', () => { clearTimeout(t); t = setTimeout(update, 300); });
        update();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          vars = collectVariables(form, vars.length);
          const fv = formValues(form);
          const rec = reconcileVariables(vars, fv.body, fv.systemText);
          try {
            const created = await api.post(wsPath('/versions'), { promptId, systemText: fv.systemText, body: fv.body, variables: rec.variables, changeNote: fv.changeNote, status: fv.status, parentVersionId: base?.id || '' });
            toast(`v${created.versionNo} を作成しました`, 'ok');
            finish(created); closeModal();
          } catch (err) { showError(err, '保存できません'); }
        });
        dlg.addEventListener('close', () => finish(null), { once: true });
      },
    });
  });
}

/** 評価入力フォーム(ブラインド評価・通常評価で共通) */
export function scoreFormHtml(rubric, existing = null, { idPrefix = 'sc' } = {}) {
  const vals = [];
  for (let v = rubric.scaleMin; v <= rubric.scaleMax; v++) vals.push(v);
  return rubric.criteria.map((c, ci) => {
    const cur = existing?.scores?.[c.key];
    return `<div class="score-row" data-crit="${esc(c.key)}">
      <div><strong>${esc(c.label)}</strong><div class="crit-desc">${esc(c.description)}</div></div>
      <div>
        <div class="score-opts" role="radiogroup" aria-label="${esc(c.label)}">
          ${vals.map((v) => `<label title="${esc(c.anchors?.[v] || '')}"><input type="radio" name="${idPrefix}_${esc(c.key)}" value="${v}" ${cur === v ? 'checked' : ''} data-ci="${ci}"><span>${v}</span></label>`).join('')}
          <label title="評価できない・該当なし"><input type="radio" name="${idPrefix}_${esc(c.key)}" value="" ${cur === null || cur === undefined ? 'checked' : ''}><span>—</span></label>
        </div>
        <div class="anchor-text">${esc(cur ? c.anchors?.[cur] || '' : '')}</div>
      </div></div>`;
  }).join('');
}

export function bindScoreForm(root, rubric) {
  root.querySelectorAll('.score-row').forEach((row) => {
    const crit = rubric.criteria.find((c) => c.key === row.dataset.crit);
    row.addEventListener('change', (e) => {
      const v = e.target.value;
      row.querySelector('.anchor-text').textContent = v ? crit?.anchors?.[v] || '' : '評価なし';
    });
    // 数字キーで点数入力
    row.addEventListener('keydown', (e) => {
      if (/^[0-9]$/.test(e.key)) {
        const input = row.querySelector(`input[value="${e.key}"]`);
        if (input) { e.preventDefault(); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); input.focus(); }
      }
    });
  });
}

export function readScores(form, rubric, idPrefix = 'sc') {
  const fv = formValues(form);
  const scores = {};
  for (const c of rubric.criteria) {
    const v = fv[`${idPrefix}_${c.key}`];
    scores[c.key] = v === '' || v === undefined ? null : Number(v);
  }
  return scores;
}

/** 通常(非ブラインド)評価のモーダル */
export function openEvaluationModal(run, existing = null) {
  const rubricOptions = state.data.rubrics.map((r) => ({ id: r.id, label: r.name }));
  let rubric = existing ? getRubric(existing.rubricId) : state.data.rubrics.find((r) => r.id === 'rb_default') || state.data.rubrics[0];
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (v) => { if (!resolved) { resolved = true; resolve(v); } };
    const body = () => `<form id="eval-form">
      <div class="form-grid">
        <label class="field"><span>ルーブリック</span><select name="rubricId" ${existing ? 'disabled' : ''}>${options(rubricOptions, rubric.id)}</select></label>
        <label class="field"><span>評価者</span><input type="text" name="evaluator" value="${esc(existing?.evaluator ?? settings().evaluatorName ?? '')}"></label>
      </div>
      <p class="notice small">この評価はモデル名が見える状態での評価(非ブラインド)として記録されます。先入観を避けたい場合は「評価」画面のブラインド評価を使用してください。</p>
      <div id="score-box">${scoreFormHtml(rubric, existing)}</div>
      <div class="field wide" style="margin-top:8px"><span>コメント(良い点・修正点)</span><textarea name="comment" rows="3">${esc(existing?.comment || '')}</textarea></div>
      <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存(Ctrl+Enter)</button></div>
    </form>`;
    openModal({
      title: existing ? '評価を編集' : '評価を登録', wide: true, body: body(),
      onOpen: (dlg) => {
        const form = dlg.querySelector('#eval-form');
        bindScoreForm(dlg, rubric);
        form.rubricId.addEventListener('change', () => {
          rubric = getRubric(form.rubricId.value);
          dlg.querySelector('#score-box').innerHTML = scoreFormHtml(rubric, null);
          bindScoreForm(dlg, rubric);
        });
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fv = formValues(form);
          const payload = { runId: run.id, rubricId: rubric.id, evaluator: fv.evaluator, blind: false, scores: readScores(form, rubric), comment: fv.comment };
          try {
            const saved = existing ? await api.put(wsPath(`/evaluations/${existing.id}`), payload) : await api.post(wsPath('/evaluations'), payload);
            toast('評価を保存しました', 'ok'); finish(saved); closeModal();
          } catch (err) { showError(err, '保存できません'); }
        });
        dlg.addEventListener('close', () => finish(null), { once: true });
      },
    });
  });
}

/** スコア(0〜100)の表示 */
export function scoreCell(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="muted">—</span>';
  return `<span title="0〜100に正規化">${v.toFixed(0)}</span>`;
}

export function scoreBar(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="muted">—</span>';
  return `<div class="inline"><div class="bar" style="width:80px"><span style="width:${Math.max(0, Math.min(100, v)).toFixed(0)}%"></span></div><span class="num">${v.toFixed(0)}</span></div>`;
}
