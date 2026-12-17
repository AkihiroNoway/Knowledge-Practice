// 出力結果の比較(並列表示・差分・類似度)
import { esc, fmtDate, fmtNum, fmtMoney, options, pageHead, badge, persistedState, truncate } from '../ui.js';
import { state, settings, getRun, getExperiment, versionLabel } from '../state.js';
import { providerLabel } from '../core/constants.js';
import { settingsSummary } from '../core/condition.js';
import { diffLines, diffStats } from '../core/diff.js';
import { diceSimilarity } from '../core/similarity.js';
import { buildIndex, runScores, collectCriteriaKeys, criteriaLabelMap } from '../core/analysis.js';
import { scoreCell } from './common.js';

const viewState = persistedState('compare', { mode: 'side', hideModel: false, maxCols: 3 });

export async function render(main, { query }) {
  const d = state.data;
  const exp = getExperiment(query.exp);
  let pool = exp ? d.runs.filter((r) => r.experimentId === exp.id) : (query.ids || '').split(',').map(getRun).filter(Boolean);
  if (!exp && !pool.length) pool = [...d.runs].sort((a, b) => b.executedAt.localeCompare(a.executedAt)).slice(0, 30);
  pool = pool.filter((r) => r.status !== 'error' || r.output);
  let selected = (query.ids ? query.ids.split(',') : pool.slice(0, 3).map((r) => r.id)).filter((id) => pool.some((r) => r.id === id));
  if (!selected.length) selected = pool.slice(0, 3).map((r) => r.id);
  const idx = buildIndex(d);
  const keys = collectCriteriaKeys(d);
  const labels = criteriaLabelMap(d);
  const cur = settings().currency;
  const name = (r, i) => (viewState.hideModel ? `回答 ${String.fromCharCode(65 + i)}` : `${providerLabel(r.provider)} / ${r.model}`);

  const draw = () => {
    const runs = selected.map(getRun).filter(Boolean);
    let content = '';
    if (runs.length === 0) content = '<p class="muted">比較する実行を選択してください。</p>';
    else if (viewState.mode === 'side') {
      const cols = Math.min(runs.length, Number(viewState.maxCols) || 3);
      content = `<div class="compare-grid" style="grid-template-columns:repeat(${cols}, minmax(0,1fr))">${runs.map((r, i) => {
        const s = runScores(r, idx).scores;
        return `<section class="compare-col"><header><strong>${esc(name(r, i))}</strong>
          <div class="meta">${viewState.hideModel ? '' : `${esc(versionLabel(r.promptVersionId))}・${esc(settingsSummary(r.settings))}<br>`}${fmtDate(r.executedAt)}・${fmtNum(r.durationSec)}秒・${fmtMoney(r.cost, cur)}・修正${fmtNum(r.fixMinutes, 0)}分・${(r.output || '').length.toLocaleString()}字</div>
          <div class="meta">${keys.map((k) => `${esc(labels[k] || k)} ${scoreCell(s[k])}`).join(' / ')}</div>
          ${viewState.hideModel ? '' : `<a class="small" href="#/runs/${r.id}">詳細</a>`}</header>
          <div class="body">${esc(r.output || r.errorMessage || '')}</div></section>`;
      }).join('')}</div>`;
    } else {
      const [a, b] = runs;
      if (!b) content = '<p class="muted">差分表示には2件を選択してください。</p>';
      else {
        const parts = diffLines(a.output, b.output);
        const st = diffStats(parts);
        content = `<p><strong>${esc(name(a, 0))}</strong>(-)と <strong>${esc(name(b, 1))}</strong>(+)の行単位差分。追加 ${st.add} 行 / 削除 ${st.del} 行 / 共通 ${st.same} 行。文字バイグラム類似度 ${(diceSimilarity(a.output, b.output) * 100).toFixed(0)}%</p>
          <div class="diff">${parts.map((x) => `<div class="${x.type}">${esc(x.text) || '&nbsp;'}</div>`).join('')}</div>`;
      }
    }
    const simTable = runs.length >= 2 ? `<h2>出力の類似度(文字バイグラム Dice 係数, %)</h2><div class="table-wrap"><table class="data-table matrix"><thead><tr><th></th>${runs.map((r, i) => `<th>${esc(viewState.hideModel ? `回答 ${String.fromCharCode(65 + i)}` : truncate(name(r, i), 24))}</th>`).join('')}</tr></thead><tbody>
      ${runs.map((r, i) => `<tr><th>${esc(viewState.hideModel ? `回答 ${String.fromCharCode(65 + i)}` : truncate(name(r, i), 24))}</th>${runs.map((s, j) => `<td>${i === j ? '—' : (diceSimilarity(r.output, s.output) * 100).toFixed(0)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="small muted">表層的な文字列の近さの指標です。言い換えが多いと内容が同等でも低くなります。</p>` : '';

    main.innerHTML = pageHead('出力比較', exp ? `<a class="btn" href="#/experiments/${exp.id}">実験へ戻る</a>` : '', exp ? `実験「${esc(exp.title)}」の出力を比較します。` : '比較する実行を選んで、出力を並べて確認します。') + `
      <div class="filter-bar">
        <div class="tabs" role="tablist" style="margin:0;border:none">
          <button role="tab" aria-selected="${viewState.mode === 'side'}" data-mode="side">並列表示</button>
          <button role="tab" aria-selected="${viewState.mode === 'diff'}" data-mode="diff">差分(先頭2件)</button>
        </div>
        <label class="check"><input type="checkbox" id="hide-model" ${viewState.hideModel ? 'checked' : ''}> モデル名を隠す(先入観の排除)</label>
        <label>列数 <select id="max-cols">${options(['1', '2', '3', '4'], String(viewState.maxCols))}</select></label>
        <span class="count">選択 ${selected.length} / 候補 ${pool.length}</span>
      </div>
      <details ${runs.length ? '' : 'open'} class="panel"><summary>比較対象の選択(候補 ${pool.length} 件)</summary>
        <div class="table-wrap" style="max-height:260px;overflow:auto;margin-top:8px"><table class="data-table"><tbody>
        ${pool.map((r) => `<tr><td><input type="checkbox" data-pick="${r.id}" ${selected.includes(r.id) ? 'checked' : ''} aria-label="選択"></td><td class="nowrap">${fmtDate(r.executedAt)}</td><td>${esc(providerLabel(r.provider))} / <span class="mono">${esc(r.model)}</span></td><td>${esc(versionLabel(r.promptVersionId))}</td><td class="small">${esc(truncate(r.output, 60))}</td></tr>`).join('')}
        </tbody></table></div></details>
      ${content}${simTable}`;

    main.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { viewState.mode = b.dataset.mode; draw(); }));
    main.querySelector('#hide-model').addEventListener('change', (e) => { viewState.hideModel = e.target.checked; draw(); });
    main.querySelector('#max-cols').addEventListener('change', (e) => { viewState.maxCols = Number(e.target.value); draw(); });
    main.querySelectorAll('[data-pick]').forEach((cb) => cb.addEventListener('change', () => {
      if (cb.checked) selected.push(cb.dataset.pick); else selected = selected.filter((x) => x !== cb.dataset.pick);
      draw();
      main.querySelector('details').open = true;
    }));
  };
  draw();
}
