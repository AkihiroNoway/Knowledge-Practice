// サンプルデータ生成(決定的な疑似乱数で毎回同じ内容を生成)
// 出力: sample/sample-data.json  ※内容は操作確認用の架空データであり、実在モデルの性能を示すものではない
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CRITERIA, DEFAULT_SETTINGS, SCHEMA_VERSION } from '../public/js/core/constants.js';
import { renderTemplate, resolveValues } from '../public/js/core/template.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let seed = 20261217;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const clamp = (x) => Math.max(1, Math.min(5, Math.round(x)));
const T0 = Date.parse('2026-12-01T01:00:00Z');
const iso = (minOffset) => new Date(T0 + minOffset * 60000).toISOString();

const crit = structuredClone(DEFAULT_CRITERIA);
const rubric = { id: 'rb_default', name: '標準ルーブリック(7観点・5段階)', description: '正確性・指示遵守・網羅性・論理性・実用性・成果物完成度・再現性を1〜5で評価する。', scaleMin: 1, scaleMax: 5, criteria: crit, createdAt: iso(0), updatedAt: iso(0) };

const prompts = [
  { id: 'p_sample_summary', title: '【サンプル】研修報告書の要約', taskType: '要約', purpose: '研修受講後の報告書を、上長向けに指定字数で要約する。', tags: ['サンプル', '研修'], status: 'active', sensitivity: 'normal', notes: '' },
  { id: 'p_sample_quiz', title: '【サンプル】Python演習問題の作成', taskType: '演習問題作成', purpose: '初学者向けに、指定テーマの演習問題と模範解答・解説を作成する。', tags: ['サンプル', 'Python', '教材'], status: 'active', sensitivity: 'normal', notes: '' },
  { id: 'p_sample_review', title: '【サンプル】コードレビューコメント', taskType: 'コードレビュー', purpose: '受講者の提出コードに、教育的なレビューコメントを付ける。', tags: ['サンプル', 'コードレビュー'], status: 'draft', sensitivity: 'normal', notes: '' },
];
const versions = [
  { id: 'v_sum_1', promptId: 'p_sample_summary', versionNo: 1, systemText: '', body: '次の研修報告書を{{文字数}}字程度で要約してください。\n\n{{報告書}}', variables: [{ name: '文字数', description: '要約の目安字数', defaultValue: '200', required: true }, { name: '報告書', description: '要約対象の本文', defaultValue: '', required: true }], changeNote: '初版', parentVersionId: '', status: 'rejected' },
  { id: 'v_sum_2', promptId: 'p_sample_summary', versionNo: 2, systemText: 'あなたは企業研修の報告書を読む上長のための要約担当です。', body: '次の研修報告書を、{{読者}}向けに{{文字数}}字以内で要約してください。\n\n# 出力形式\n- 結論(1文)\n- 学んだこと(3点、箇条書き)\n- 業務への適用予定(1〜2文)\n\n# 制約\n- 報告書にない内容を推測で補わない\n- 数値・固有名詞は原文どおりに記載する\n\n# 報告書\n{{報告書}}', variables: [{ name: '読者', description: '想定読者', defaultValue: '上長', required: true }, { name: '文字数', description: '上限字数', defaultValue: '300', required: true }, { name: '報告書', description: '要約対象の本文', defaultValue: '', required: true }], changeNote: '出力形式と「推測で補わない」制約を追加。v1で網羅性と指示遵守が低かったため。', parentVersionId: 'v_sum_1', status: 'adopted' },
  { id: 'v_quiz_1', promptId: 'p_sample_quiz', versionNo: 1, systemText: '', body: 'Pythonの{{テーマ}}について、初学者向けの演習問題を{{問題数}}問作成し、模範解答と解説を付けてください。', variables: [{ name: 'テーマ', description: '出題テーマ', defaultValue: 'リスト内包表記', required: true }, { name: '問題数', description: '', defaultValue: '3', required: true }], changeNote: '初版', parentVersionId: '', status: 'candidate' },
  { id: 'v_rev_1', promptId: 'p_sample_review', versionNo: 1, systemText: '', body: '次のコードをレビューし、良い点・改善点・理由を初学者にわかる言葉で示してください。\n\n```python\n{{コード}}\n```', variables: [{ name: 'コード', description: 'レビュー対象', defaultValue: 'nums = [1,2,3]\nfor i in range(len(nums)):\n    print(nums[i])', required: true }], changeNote: '初版', parentVersionId: '', status: 'draft' },
].map((v, i) => ({ ...v, createdAt: iso(10 + i * 30), updatedAt: iso(10 + i * 30) }));

const REPORT = '2日間のGit/GitHub研修を受講した。1日目はコミット・ブランチ・マージの基本操作、2日目はプルリクエストによるレビューの流れを実習した。演習では5人のチームで架空の教材リポジトリを共同編集し、コンフリクトを3回解消した。今後は部内の教材管理をGitHubに移行し、変更履歴を残す運用を提案する。';

const targets = [
  { id: 't_gpt', provider: 'openai', model: 'ChatGPT(Web・既定モデル)', channel: 'web', settings: {} },
  { id: 't_claude', provider: 'anthropic', model: 'claude-sonnet-5-5', channel: 'web', settings: {} },
  { id: 't_gemini', provider: 'google', model: 'gemini-3.8-flash', channel: 'web', settings: {} },
];
const experiments = [
  { id: 'x_sample_summary', title: '【サンプル】報告書要約: v1とv2のモデル比較', objective: '上長向け要約で、出力形式の指定が品質と修正工数に与える影響を確認する。', hypothesis: '形式と制約を明示したv2は、全モデルで指示遵守と成果物完成度が上がる。', taskType: '要約', promptVersionIds: ['v_sum_1', 'v_sum_2'], variableSets: [{ id: 's_report', label: 'Git研修報告', values: { 読者: '上長', 文字数: '300', 報告書: REPORT } }], targets, repetitions: 2, rubricId: 'rb_default', constraints: '300字以内。推測で内容を補わない。', status: 'done', notes: '' },
  { id: 'x_sample_quiz', title: '【サンプル】演習問題作成のモデル比較', objective: '演習問題の正確性と解説の実用性をモデル間で比較する。', hypothesis: '', taskType: '演習問題作成', promptVersionIds: ['v_quiz_1'], variableSets: [{ id: 's_comp', label: 'リスト内包表記', values: { テーマ: 'リスト内包表記', 問題数: '3' } }], targets, repetitions: 2, rubricId: 'rb_default', constraints: '', status: 'running', notes: '' },
].map((x, i) => ({ ...x, createdAt: iso(200 + i * 60), updatedAt: iso(200 + i * 60) }));

// 架空の出力テキスト
const OUT = {
  v_sum_1: [
    'Git/GitHub研修(2日間)を受講しました。基本操作とプルリクエストを学び、チーム演習でコンフリクト解消も経験しました。今後は教材管理への活用を検討します。',
    '2日間の研修でGitの基本とGitHubでのレビューを学習した。演習を通じて共同編集の流れを理解した。部内での活用を進めたい。',
  ],
  v_sum_2: [
    '- 結論: Git/GitHub研修で、教材の共同管理に必要な基本操作とレビュー手順を習得した。\n- 学んだこと:\n  - コミット・ブランチ・マージの基本操作\n  - プルリクエストによるレビューの流れ\n  - 5人チームでの共同編集とコンフリクト解消(3回)\n- 業務への適用予定: 部内の教材管理をGitHubへ移行し、変更履歴を残す運用を提案する。',
    '- 結論: 2日間の研修により、GitHubを用いた教材の共同編集を実践できる水準に達した。\n- 学んだこと:\n  - 基本操作(コミット、ブランチ、マージ)\n  - プルリクエストでのレビュー\n  - コンフリクトの解消手順\n- 業務への適用予定: 教材管理のGitHub移行と変更履歴の運用を提案する。',
  ],
  v_quiz_1: [
    '問題1: 1〜10の2乗のリストを作成せよ。\n模範解答: [x**2 for x in range(1, 11)]\n解説: range(1, 11) は1〜10を生成する。\n\n問題2: 偶数だけを取り出せ。\n模範解答: [x for x in nums if x % 2 == 0]\n解説: if 句で条件を指定する。\n\n問題3: 文字列リストを大文字化せよ。\n模範解答: [s.upper() for s in words]\n解説: 各要素にメソッドを適用する。',
    '問題1: 0〜9の数値を3倍したリストを作る。\n解答: [i * 3 for i in range(10)]\n解説: 内包表記は「式 for 変数 in 反復可能」の形。\n\n問題2: 負の数を除外する。\n解答: [n for n in data if n >= 0]\n\n問題3: 2重ループで九九の表を作る。\n解答: [[i * j for j in range(1, 10)] for i in range(1, 10)]\n解説: 内側から読むと理解しやすい。',
  ],
};
// 架空の傾向(モデル×版の基準点)。実在モデルの性能とは無関係
const BASE = {
  v_sum_1: { t_gpt: 3.0, t_claude: 3.2, t_gemini: 2.8 },
  v_sum_2: { t_gpt: 4.2, t_claude: 4.4, t_gemini: 4.0 },
  v_quiz_1: { t_gpt: 4.0, t_claude: 3.8, t_gemini: 3.9 },
};
const PROFILE = { t_gpt: { dur: 14, fix: 6 }, t_claude: { dur: 18, fix: 4 }, t_gemini: { dur: 9, fix: 8 } };

const runs = [], evaluations = [];
let t = 300, rc = 0, ec = 0;
for (const exp of experiments) {
  for (const vid of exp.promptVersionIds) {
    const v = versions.find((x) => x.id === vid);
    const vs = exp.variableSets[0];
    const values = resolveValues(v.variables, vs.values);
    for (const tg of exp.targets) {
      for (let rep = 1; rep <= exp.repetitions; rep++) {
        if (exp.id === 'x_sample_quiz' && tg.id === 't_gemini' && rep === 2) continue; // 実施中の実験: 未完了セルを残す
        rc++; t += 7;
        const base = BASE[vid][tg.id];
        const pf = PROFILE[tg.id];
        const output = OUT[vid][(rep - 1) % 2] + (tg.id === 't_gemini' && rep === 2 ? '\n(補足: 研修資料はチーム内で共有予定です。)' : '');
        const run = {
          id: `r_sample_${String(rc).padStart(3, '0')}`, experimentId: exp.id, targetId: tg.id, variableSetId: vs.id,
          promptId: v.promptId, promptVersionId: vid, variables: values,
          systemText: renderTemplate(v.systemText, values).text, inputText: renderTemplate(v.body, values).text,
          provider: tg.provider, model: tg.model, channel: tg.channel, settings: tg.settings,
          executedAt: iso(t), output, status: 'ok', errorMessage: '',
          durationSec: Math.round((pf.dur + rnd() * 6) * 10) / 10, inputTokens: null, outputTokens: null,
          cost: null, costSource: '', fixMinutes: Math.max(0, Math.round(pf.fix * (vid === 'v_sum_1' ? 2 : 1) + (rnd() * 4 - 2))),
          source: 'manual', replicateNo: rep, tags: ['サンプル'], notes: '', createdAt: iso(t), updatedAt: iso(t),
        };
        runs.push(run);
        const scores = {};
        for (const c of crit) {
          let s = base + (rnd() - 0.5) * 1.2;
          if (c.key === 'instruction' && vid === 'v_sum_1') s -= 0.8;
          if (c.key === 'accuracy' && tg.id === 't_gemini' && rep === 2) s -= 1; // 推測による補足
          if (c.key === 'reproducibility') s = base + (tg.id === 't_gemini' ? -0.6 : 0.2);
          scores[c.key] = clamp(s);
        }
        ec++;
        evaluations.push({ id: `ev_sample_${String(ec).padStart(3, '0')}`, runId: run.id, rubricId: 'rb_default', sessionId: exp.id === 'x_sample_summary' ? 'bs_sample' : '', evaluator: '評価者A(サンプル)', blind: exp.id === 'x_sample_summary', scores, comment: '', createdAt: iso(t + 600), updatedAt: iso(t + 600) });
      }
    }
  }
}
const summaryRuns = runs.filter((r) => r.experimentId === 'x_sample_summary').map((r) => r.id);
const blindSessions = [{ id: 'bs_sample', title: '【サンプル】報告書要約のブラインド評価', experimentId: 'x_sample_summary', rubricId: 'rb_default', evaluator: '評価者A(サンプル)', runIds: [...summaryRuns].sort(() => rnd() - 0.5), showPrompt: true, status: 'completed', revealed: true, createdAt: iso(900), updatedAt: iso(1000) }];

const settings = DEFAULT_SETTINGS();
settings.evaluatorName = '評価者A(サンプル)';
settings.modelCandidates.openai = ['ChatGPT(Web・既定モデル)'];

const data = {
  schemaVersion: SCHEMA_VERSION, workspace: 'sample', kind: 'sample', createdAt: iso(0), updatedAt: iso(1000),
  notice: 'このファイルは操作確認用の架空データです。出力・評価・所要時間はすべて作例であり、実在するAIモデルの性能を示すものではありません。',
  settings,
  prompts: prompts.map((p) => ({ ...p, createdAt: iso(5), updatedAt: iso(100) })),
  versions, experiments, runs, rubrics: [rubric], evaluations, blindSessions,
};
fs.mkdirSync(path.join(ROOT, 'sample'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'sample', 'sample-data.json'), JSON.stringify(data, null, 2) + '\n');
console.log(`sample/sample-data.json: prompts ${prompts.length}, versions ${versions.length}, experiments ${experiments.length}, runs ${runs.length}, evaluations ${evaluations.length}`);
