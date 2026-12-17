// 分析: 用途・制約別の適性比較、タスク種別マトリクス、再現性、コスト・工数
import { esc, fmtNum, fmtMoney, options, pageHead, badge, persistedState, toast, openModal, closeModal } from '../ui.js';
import { api } from '../api.js';
import { state, wsPath, settings, getExperiment } from '../state.js';
import { PROVIDERS } from '../core/constants.js';
import { suitability, taskMatrix, reproducibility, costSummary, criteriaLabelMap, collectCriteriaKeys, buildIndex, runTaskType } from '../core/analysis.js';
import { scoreBar, scoreCell } from './common.js';

const st = persistedState('analysis', { tab: 'fit', groupBy: 'model', profileId: 'balanced', taskType: '', provider: '', metric: 'profile', customWeights: null, customConstraints: null, minEvaluated: 3 });

const GROUPS = [
  { id: 'model', label: 'モデル別' },
  { id: 'version', label: 'プロンプト版別' },
  { id: 'model+version', label: 'モデル×プロンプト版' },
  { id: 'provider', label: '提供元別' },
];

export async function render(main, { query }) {
  const d = state.data;
  const exp = getExperiment(query.exp);
  const labels = criteriaLabelMap(d);
  const keys = collectCriteriaKeys(d);
  const profiles = settings().profiles?.length ? settings().profiles : [{ id: 'balanced', name: '均等', weights: Object.fromEntries(keys.map((k) => [k, 1])), constraints: {} }];
  const cur = settings().currency;
  const idx = buildIndex(d);
  const taskTypes = [...new Set(d.runs.map((r) => runTaskType(r, idx)))].sort((a, b) => a.localeCompare(b, 'ja'));

  const profile = () => {
    const base = profiles.find((p) => p.id === st.profileId) || profiles[0];
    return { ...base, weights: st.customWeights || base.weights, constraints: st.customConstraints || base.constraints || {} };
  };
  const scope = () => {
    const runs = d.runs.filter((r) => (!exp || r.experimentId === exp.id) && (!st.provider || r.provider === st.provider) && (!st.taskType || runTaskType(r, idx) === st.taskType));
    return { ...d, runs };
  };

  const draw = () => {
    const data = scope();
    let body = '';
    if (st.tab === 'fit') body = fitHtml(data);
    else if (st.tab === 'matrix') body = matrixHtml(data);
    else if (st.tab === 'repro') body = reproHtml(data);
    else body = costHtml(data);
    main.innerHTML = pageHead('分析', exp ? `<a class="btn" href="#/analysis">全実験を対象にする</a>` : '', exp ? `実験「${esc(exp.title)}」の結果を分析しています。` : 'モデル・プロンプトの適性を、用途や制約ごとに比較します。単一の総合順位は出しません。') + `
      <div class="tabs" role="tablist">
        ${[['fit', '用途・制約別の適性'], ['matrix', 'タスク種別マトリクス'], ['repro', '再現性の検証'], ['cost', 'コスト・時間・修正工数']].map(([id, l]) => `<button role="tab" aria-selected="${st.tab === id}" data-tab="${id}">${l}</button>`).join('')}
      </div>
      <div class="filter-bar">
        <label>集計単位 <select id="g-by">${options(GROUPS, st.groupBy)}</select></label>
        ${st.tab !== 'matrix' ? `<label>タスク種別 <select id="g-task">${options(taskTypes, st.taskType, { empty: 'すべて' })}</select></label>` : ''}
        <label>提供元 <select id="g-prov">${options(PROVIDERS.map((p) => ({ id: p.id, label: p.label })), st.provider, { empty: 'すべて' })}</select></label>
        <span class="count">対象の実行 ${data.runs.length} 件 / 評価 ${d.evaluations.filter((e) => data.runs.some((r) => r.id === e.runId)).length} 件</span>
      </div>
      ${data.runs.length ? body : '<p class="notice">分析対象の実行記録がありません。実行結果を記録し、評価を入力すると表示されます。</p>'}`;
    main.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { st.tab = b.dataset.tab; draw(); }));
    main.querySelector('#g-by').addEventListener('change', (e) => { st.groupBy = e.target.value; draw(); });
    main.querySelector('#g-task')?.addEventListener('change', (e) => { st.taskType = e.target.value; draw(); });
    main.querySelector('#g-prov').addEventListener('change', (e) => { st.provider = e.target.value; draw(); });
    bindFit(main, draw);
    main.querySelector('#m-metric')?.addEventListener('change', (e) => { st.metric = e.target.value; draw(); });
  };

  function fitHtml(data) {
    const p = profile();
    const res = suitability(data, { groupBy: st.groupBy, profile: p, minEvaluated: st.minEvaluated });
    const c = p.constraints || {};
    // 全プロファイルでのスコア比較(用途ごとに順位が変わることを示す)
    const multi = profiles.map((pf) => ({ pf, res: suitability(data, { groupBy: st.groupBy, profile: pf, minEvaluated: st.minEvaluated }) }));
    const groupLabels = res.rows.map((r) => ({ key: r.key, label: r.label }));
    return `
      <div class="panel"><div class="panel-title">用途プロファイル(重み付け)と制約</div>
        <div class="inline"><label>プロファイル <select id="p-select">${options(profiles.map((x) => ({ id: x.id, label: x.name })), st.profileId)}</select></label>
          ${st.customWeights || st.customConstraints ? '<span class="tag warn">一時的に変更中</span><button class="btn btn-small" id="p-reset">プロファイルの値に戻す</button>' : ''}
          <button class="btn btn-small" id="p-save">現在の重みをプロファイルとして保存</button></div>
        <div class="form-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fill,minmax(150px,1fr))">
          ${keys.map((k) => `<label class="field"><span>${esc(labels[k] || k)} の重み</span><input type="number" min="0" max="10" step="0.5" data-w="${esc(k)}" value="${p.weights?.[k] ?? 0}"></label>`).join('')}
        </div>
        <div class="form-grid" style="margin-top:8px;grid-template-columns:repeat(auto-fill,minmax(200px,1fr))">
          <label class="field"><span>上限コスト(平均, ${esc(cur)})</span><input type="number" min="0" step="any" data-c="maxCost" value="${c.maxCost ?? ''}"></label>
          <label class="field"><span>上限所要時間(平均, 秒)</span><input type="number" min="0" step="any" data-c="maxDurationSec" value="${c.maxDurationSec ?? ''}"></label>
          <label class="field"><span>上限修正工数(平均, 分)</span><input type="number" min="0" step="any" data-c="maxFixMinutes" value="${c.maxFixMinutes ?? ''}"></label>
          <label class="field"><span>信頼に必要な評価済み件数</span><input type="number" min="1" max="100" id="min-eval" value="${st.minEvaluated}"></label>
        </div>
        <p class="help">スコアは評価を0〜100に正規化した平均。用途スコアは重み付き平均(未評価の観点は除外し、充足率を表示)。制約を満たす候補を先に並べます。</p>
      </div>
      <h2>「${esc(p.name)}」での適性</h2>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>${esc(GROUPS.find((g) => g.id === st.groupBy)?.label)}</th><th class="num">実行</th><th class="num">評価済</th>
        ${keys.map((k) => `<th class="num">${esc(labels[k] || k)}</th>`).join('')}<th>用途スコア</th><th class="num">平均コスト</th><th class="num">平均時間(秒)</th><th class="num">平均修正(分)</th><th>制約</th></tr></thead><tbody>
        ${res.rows.map((r) => `<tr><td>${esc(r.label)} ${r.lowSample ? badge('参考値', 'warn') : ''}</td><td class="num">${r.n}</td><td class="num">${r.evaluatedN}</td>
          ${keys.map((k) => `<td class="num">${scoreCell(r.scores[k])}</td>`).join('')}
          <td>${scoreBar(r.profileScore)}${r.profileScore !== null && r.profileCoverage < 1 ? `<div class="small muted">充足率 ${(r.profileCoverage * 100).toFixed(0)}%</div>` : ''}</td>
          <td class="num">${fmtMoney(r.cost, cur)}</td><td class="num">${fmtNum(r.duration)}</td><td class="num">${fmtNum(r.fix, 0)}</td>
          <td>${r.constraint.ok ? (r.constraint.unknown.length ? badge(`不明: ${r.constraint.unknown.join('・')}`, 'warn') : badge('適合', 'ok')) : badge(`超過: ${r.constraint.issues.join('・')}`, 'danger')}</td></tr>`).join('') || `<tr><td colspan="${keys.length + 8}" class="empty">データがありません</td></tr>`}
      </tbody></table></div>
      <h2>用途プロファイル別の比較</h2>
      <p class="help">同じ結果でも用途によって適するモデル・プロンプトが変わります。各列で最も高い値を枠で強調しています(制約超過は除外)。</p>
      <div class="table-wrap"><table class="data-table matrix"><thead><tr><th></th>${multi.map((m) => `<th>${esc(m.pf.name)}</th>`).join('')}</tr></thead><tbody>
        ${groupLabels.map((g) => `<tr><th style="text-align:left">${esc(g.label)}</th>${multi.map((m) => {
          const row = m.res.rows.find((x) => x.key === g.key);
          const best = Math.max(...m.res.rows.filter((x) => x.constraint.ok && x.profileScore !== null).map((x) => x.profileScore));
          const isBest = row && row.constraint.ok && row.profileScore !== null && row.profileScore === best;
          return `<td class="${isBest ? 'cell-best' : ''}">${row?.profileScore !== null && row?.profileScore !== undefined ? row.profileScore.toFixed(0) : '—'}${row && !row.constraint.ok ? '<div class="small" style="color:var(--danger)">制約超過</div>' : ''}</td>`;
        }).join('')}</tr>`).join('')}
      </tbody></table></div>`;
  }

  function matrixHtml(data) {
    const metrics = [{ id: 'profile', label: `用途スコア(${profile().name})` }, ...keys.map((k) => ({ id: k, label: labels[k] || k })), { id: 'cost', label: '平均コスト' }, { id: 'duration', label: '平均所要時間' }, { id: 'fix', label: '平均修正工数' }];
    const m = taskMatrix(data, { groupBy: st.groupBy, metric: st.metric, profile: profile() });
    const lowerBetter = ['cost', 'duration', 'fix'].includes(st.metric);
    const fmtV = (v) => (v === null ? '—' : st.metric === 'cost' ? fmtMoney(v, cur) : lowerBetter ? fmtNum(v) : v.toFixed(0));
    return `<div class="inline" style="margin-bottom:8px"><label>指標 <select id="m-metric">${options(metrics, st.metric)}</select></label><span class="help">${lowerBetter ? '小さいほど良い指標' : '0〜100、大きいほど良い'}。各タスク種別(行)で最良の値を枠で強調。括弧内は算出に使った件数。</span></div>
      <div class="table-wrap"><table class="data-table matrix"><thead><tr><th>タスク種別</th>${m.groups.map((g) => `<th>${esc(g.label)}</th>`).join('')}</tr></thead><tbody>
      ${m.taskTypes.map((t) => {
        const vals = m.groups.map((g) => m.cell(t, g.key)?.value).filter((v) => v !== null && v !== undefined);
        const best = vals.length ? (lowerBetter ? Math.min(...vals) : Math.max(...vals)) : null;
        return `<tr><th style="text-align:left">${esc(t)}</th>${m.groups.map((g) => {
          const c = m.cell(t, g.key);
          if (!c) return '<td class="muted">—</td>';
          return `<td class="${c.value !== null && c.value === best && vals.length > 1 ? 'cell-best' : ''}">${fmtV(c.value)}<div class="small muted">(${c.n})</div></td>`;
        }).join('')}</tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function reproHtml(data) {
    const r = reproducibility(data);
    return `<p class="help">同一条件(同じプロンプト版・変数値・提供元・モデル・設定・利用経路)で2回以上実行した記録を自動でまとめ、出力の類似度と評価のばらつきを算出します。類似度 80%以上=高、60%以上=中、それ未満=低(同一条件が41件以上ある場合は先頭40件で算出。表層的な文字列の近さであり、内容の同等性は出力比較とルーブリックの「再現性」観点で確認してください)。</p>
      <div class="kpis"><div class="kpi"><div class="label">検証可能な条件(2回以上)</div><div class="value">${r.testable.length}</div></div><div class="kpi"><div class="label">未検証の条件(1回のみ)</div><div class="value">${r.single.length}</div></div></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>プロンプト版</th><th>提供元 / モデル</th><th>設定</th><th class="num">回数</th><th class="num">平均類似度</th><th class="num">最小類似度</th><th>判定</th><th class="num">評価平均</th><th class="num">評価の標準偏差</th><th class="num">文字数の変動係数</th><th class="num">時間の変動係数</th><th></th></tr></thead><tbody>
      ${r.testable.map((x) => `<tr><td>${esc(x.promptLabel)}${Object.keys(x.variables).length ? `<div class="small muted">${esc(Object.entries(x.variables).map(([k, v]) => `${k}=${String(v).slice(0, 20)}`).join(', '))}</div>` : ''}</td>
        <td>${esc(PROVIDERS.find((p) => p.id === x.provider)?.label || x.provider)} / <span class="mono">${esc(x.model)}</span></td><td class="small">${esc(x.settingsText)}</td>
        <td class="num">${x.n}</td><td class="num">${x.simMean !== null ? (x.simMean * 100).toFixed(0) + '%' : '—'}</td><td class="num">${x.simMin !== null ? (x.simMin * 100).toFixed(0) + '%' : '—'}</td>
        <td>${badge(x.grade, x.grade === '高' ? 'ok' : x.grade === '中' ? 'warn' : 'danger')}</td>
        <td class="num">${x.scoreMean !== null ? x.scoreMean.toFixed(0) : '—'}<span class="small muted">(${x.scoredN})</span></td><td class="num">${x.scoreSD !== null ? x.scoreSD.toFixed(1) : '—'}</td>
        <td class="num">${x.lengthCV !== null ? x.lengthCV.toFixed(2) : '—'}</td><td class="num">${x.durationCV !== null ? x.durationCV.toFixed(2) : '—'}</td>
        <td><a class="btn btn-small" href="#/compare?ids=${x.runIds.join(',')}">比較</a></td></tr>`).join('') || '<tr><td colspan="12" class="empty">同一条件で2回以上実行した記録がありません。実験の反復回数を2以上にして記録してください。</td></tr>'}
      </tbody></table></div>`;
  }

  function costHtml(data) {
    const rows = costSummary(data, st.groupBy);
    return `<div class="table-wrap"><table class="data-table"><thead><tr><th>${esc(GROUPS.find((g) => g.id === st.groupBy)?.label)}</th><th class="num">実行数</th><th class="num">合計コスト</th><th class="num">平均コスト</th><th class="num">平均所要時間(秒)</th><th class="num">平均修正工数(分)</th><th class="num">合計修正工数(分)</th><th class="num">平均入力トークン</th><th class="num">平均出力トークン</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.label)}</td><td class="num">${r.n}</td><td class="num">${fmtMoney(r.costTotal, cur)}</td><td class="num">${fmtMoney(r.costMean, cur)}</td><td class="num">${fmtNum(r.durationMean)}</td><td class="num">${fmtNum(r.fixMean, 1)}</td><td class="num">${fmtNum(r.fixTotal, 0)}</td><td class="num">${fmtNum(r.tokensIn, 0)}</td><td class="num">${fmtNum(r.tokensOut, 0)}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="help">平均は値が記録された実行のみで算出しています。総コストを判断する際は「API・サブスクリプション料金 + 修正工数 × 人件費」の観点で比較してください。</p>`;
  }

  function bindFit(root, rerender) {
    root.querySelector('#p-select')?.addEventListener('change', (e) => { st.profileId = e.target.value; st.customWeights = null; st.customConstraints = null; rerender(); });
    root.querySelector('#p-reset')?.addEventListener('click', () => { st.customWeights = null; st.customConstraints = null; rerender(); });
    root.querySelector('#min-eval')?.addEventListener('change', (e) => { st.minEvaluated = Math.max(1, Number(e.target.value) || 1); rerender(); });
    root.querySelectorAll('[data-w]').forEach((inp) => inp.addEventListener('change', () => {
      const w = { ...profile().weights };
      w[inp.dataset.w] = Math.max(0, Number(inp.value) || 0);
      st.customWeights = w; rerender();
    }));
    root.querySelectorAll('[data-c]').forEach((inp) => inp.addEventListener('change', () => {
      const c = { ...profile().constraints };
      if (inp.value === '') delete c[inp.dataset.c]; else c[inp.dataset.c] = Number(inp.value);
      st.customConstraints = c; rerender();
    }));
    root.querySelector('#p-save')?.addEventListener('click', () => {
      openModal({
        title: 'プロファイルとして保存',
        body: `<form id="pf-form"><label class="field"><span class="req">プロファイル名(既存と同名なら上書き)</span><input type="text" name="name" required value="${esc(profile().name)}"></label>
          <div class="form-actions"><button type="button" class="btn" data-close>キャンセル</button><button type="submit" class="btn btn-primary">保存</button></div></form>`,
        onOpen: (dlg) => dlg.querySelector('#pf-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const name = e.target.name.value.trim();
          if (!name) return;
          const list = structuredClone(settings().profiles || []);
          const existing = list.find((x) => x.name === name);
          const pf = { id: existing?.id || `pf${Date.now().toString(36)}`, name, weights: profile().weights, constraints: profile().constraints };
          if (existing) Object.assign(existing, pf); else list.push(pf);
          try {
            const saved = await api.put(wsPath('/settings'), { ...settings(), profiles: list });
            state.data.settings = saved; st.profileId = pf.id; st.customWeights = null; st.customConstraints = null;
            closeModal(); toast('プロファイルを保存しました', 'ok'); render(main, { query });
          } catch (err) { toast(err.message, 'error'); }
        }),
      });
    });
  }

  draw();
}
