// ホーム: 全体状況と次の行動
import { esc, fmtDate, pageHead, badge, truncate } from '../ui.js';
import { state, versionLabel } from '../state.js';
import { providerLabel } from '../core/constants.js';
import { experimentPlan, reproducibility } from '../core/analysis.js';

export async function render(main) {
  const d = state.data;
  const evaluatedRuns = new Set(d.evaluations.map((e) => e.runId));
  const unevaluated = d.runs.filter((r) => r.status !== 'error' && !evaluatedRuns.has(r.id));
  const openSessions = d.blindSessions.filter((s) => !s.revealed);
  const running = d.experiments.filter((x) => x.status !== 'done').map((x) => ({ x, plan: experimentPlan(x, d.runs) }));
  const repro = reproducibility(d);
  const recent = [...d.runs].sort((a, b) => b.executedAt.localeCompare(a.executedAt)).slice(0, 8);
  const adopted = d.versions.filter((v) => v.status === 'adopted');

  main.innerHTML = pageHead('ホーム', `<a class="btn btn-primary" href="#/prompts">プロンプトを登録</a><a class="btn" href="#/runs/new">実行結果を記録</a>`,
    'プロンプトの開発 → 実験 → 記録 → ブラインド評価 → 分析 → テンプレート化 の流れで使います。') + `
    ${d.kind === 'sample' ? '<p class="notice warn">サンプルデータを表示しています。実際の記録はヘッダーで「実データ」に切り替えてから行ってください。</p>' : ''}
    ${!d.prompts.length ? `<div class="panel"><div class="panel-title">はじめに</div><ol>
      <li><a href="#/prompts">プロンプト</a>を登録し、本文に <code>{{変数}}</code> を書いて版を作成します。</li>
      <li><a href="#/experiments">実験</a>で比較する版・変数セット・モデル(ChatGPT/Claude/Gemini)・反復回数を決めます。</li>
      <li>各AIの画面にプロンプトを貼り付け、回答を<a href="#/runs">実行記録</a>に貼り付けます(API設定は不要)。</li>
      <li><a href="#/evaluation">ブラインド評価</a>で7観点を採点し、<a href="#/analysis">分析</a>で用途別の適性を確認します。</li>
      <li>成功した版を「採用」にして Markdown テンプレートとして出力します。</li></ol>
      <p class="small muted">操作に慣れるにはヘッダーのワークスペースを「サンプル」に切り替えてください。</p></div>` : ''}
    <div class="kpis">
      <div class="kpi"><div class="label">プロンプト / 版</div><div class="value">${d.prompts.length} / ${d.versions.length}</div></div>
      <div class="kpi"><div class="label">採用済みの版</div><div class="value">${adopted.length}</div></div>
      <div class="kpi"><div class="label">実験</div><div class="value">${d.experiments.length}</div></div>
      <div class="kpi"><div class="label">実行記録</div><div class="value">${d.runs.length}</div></div>
      <div class="kpi"><div class="label">未評価の実行</div><div class="value">${unevaluated.length}</div></div>
      <div class="kpi"><div class="label">再現性検証済みの条件</div><div class="value">${repro.testable.length}</div></div>
    </div>
    <div class="two-col">
      <div><h2>進行中の実験</h2>
        ${running.length ? `<div class="table-wrap"><table class="data-table"><tbody>${running.map(({ x, plan }) => `<tr><td><a href="#/experiments/${x.id}">${esc(x.title)}</a></td><td class="num">${plan.done} / ${plan.planned}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">なし</p>'}
        <h2>評価待ち</h2>
        ${openSessions.length ? `<ul>${openSessions.map((s) => `<li><a href="#/blind/${s.id}">${esc(s.title)}</a></li>`).join('')}</ul>` : ''}
        ${unevaluated.length ? `<p>未評価の実行が ${unevaluated.length} 件あります。<a href="#/runs">実行記録</a>で選択してブラインド評価を開始できます。</p>` : '<p class="muted">未評価の実行はありません。</p>'}
      </div>
      <div><h2>最近の実行</h2>
        ${recent.length ? `<div class="table-wrap"><table class="data-table"><tbody>${recent.map((r) => `<tr><td class="nowrap"><a href="#/runs/${r.id}">${fmtDate(r.executedAt)}</a></td><td>${esc(providerLabel(r.provider))} / <span class="mono">${esc(r.model)}</span>${r.status === 'error' ? ' ' + badge('エラー', 'danger') : ''}<div class="small muted">${esc(versionLabel(r.promptVersionId))}・${esc(truncate(r.output, 40))}</div></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">なし</p>'}
        <h2>採用済みテンプレート</h2>
        ${adopted.length ? `<ul>${adopted.map((v) => `<li><a href="#/prompts/${v.promptId}?v=${v.id}">${esc(versionLabel(v.id))}</a></li>`).join('')}</ul>` : '<p class="muted">なし</p>'}
      </div>
    </div>`;
}
