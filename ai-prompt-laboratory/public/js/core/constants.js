// 共通定数(ブラウザ・Node 共通)
export const SCHEMA_VERSION = 1;

export const PROVIDERS = [
  { id: 'openai', label: 'ChatGPT', vendor: 'OpenAI' },
  { id: 'anthropic', label: 'Claude', vendor: 'Anthropic' },
  { id: 'google', label: 'Gemini', vendor: 'Google' },
  { id: 'other', label: 'その他', vendor: '' },
];
export const PROVIDER_IDS = PROVIDERS.map((p) => p.id);
export const providerLabel = (id) => PROVIDERS.find((p) => p.id === id)?.label ?? id ?? '';

export const CHANNELS = [
  { id: 'web', label: 'Web/アプリ画面(手動)' },
  { id: 'api', label: 'API' },
  { id: 'other', label: 'その他' },
];
export const channelLabel = (id) => CHANNELS.find((c) => c.id === id)?.label ?? id ?? '';

export const PROMPT_STATUS = [
  { id: 'draft', label: '下書き' },
  { id: 'active', label: '運用中' },
  { id: 'archived', label: 'アーカイブ' },
];
export const VERSION_STATUS = [
  { id: 'draft', label: '検証前' },
  { id: 'candidate', label: '検証中' },
  { id: 'adopted', label: '採用' },
  { id: 'rejected', label: '不採用' },
];
export const EXPERIMENT_STATUS = [
  { id: 'planned', label: '計画' },
  { id: 'running', label: '実施中' },
  { id: 'done', label: '完了' },
];
export const SENSITIVITY = [
  { id: 'normal', label: '通常' },
  { id: 'confidential', label: '機密(外部API送信禁止)' },
];
export const labelOf = (list, id) => list.find((x) => x.id === id)?.label ?? id ?? '';

/** 既定の評価観点(要件で必須の7観点) */
export const DEFAULT_CRITERIA = [
  { key: 'accuracy', label: '正確性', description: '事実・計算・技術的内容に誤りがないか', weight: 1 },
  { key: 'instruction', label: '指示遵守', description: '形式・分量・制約・禁止事項など指示に従っているか', weight: 1 },
  { key: 'coverage', label: '網羅性', description: '必要な論点・要素を漏れなく扱っているか', weight: 1 },
  { key: 'logic', label: '論理性', description: '構成・因果・根拠のつながりが妥当か', weight: 1 },
  { key: 'practicality', label: '実用性', description: 'そのまま業務・学習で使えるか、具体的か', weight: 1 },
  { key: 'completeness', label: '成果物完成度', description: '修正なしで提出・配布できる完成度か', weight: 1 },
  { key: 'reproducibility', label: '再現性', description: '同条件で再実行したとき同等品質が得られるか(複数回の出力を見て判断)', weight: 1 },
].map((c) => ({
  ...c,
  anchors: {
    1: '不可:重大な欠陥があり使えない',
    2: '要大幅修正:主要部分の修正が必要',
    3: '要修正:部分的な修正で使える',
    4: '良好:軽微な修正で使える',
    5: '優秀:修正不要でそのまま使える',
  },
}));

export const DEFAULT_TASK_TYPES = [
  '要約', '文章作成', 'コード生成', 'コードレビュー', '調査・分析', '教材作成', '演習問題作成',
  '翻訳', '分類・抽出', 'アイデア出し', '添削・推敲', 'データ整形',
];

/** 用途プロファイル(観点の重み付けと制約)。単一の総合順位ではなく用途ごとに比較するための既定値 */
export const DEFAULT_PROFILES = [
  { id: 'balanced', name: '均等(参考)', weights: { accuracy: 1, instruction: 1, coverage: 1, logic: 1, practicality: 1, completeness: 1, reproducibility: 1 }, constraints: {} },
  { id: 'accuracy', name: '正確性最優先(技術・教材)', weights: { accuracy: 3, instruction: 1, coverage: 1, logic: 2, practicality: 1, completeness: 1, reproducibility: 1 }, constraints: {} },
  { id: 'deliverable', name: '成果物の即納品(修正工数を抑える)', weights: { accuracy: 2, instruction: 2, coverage: 1, logic: 1, practicality: 2, completeness: 3, reproducibility: 1 }, constraints: { maxFixMinutes: 15 } },
  { id: 'operation', name: '定型業務の自動化(再現性・低コスト)', weights: { accuracy: 2, instruction: 2, coverage: 1, logic: 1, practicality: 1, completeness: 1, reproducibility: 3 }, constraints: {} },
];

export const DEFAULT_SETTINGS = () => ({
  currency: 'JPY',
  evaluatorName: '',
  taskTypes: [...DEFAULT_TASK_TYPES],
  modelCandidates: {
    openai: [],
    anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    google: ['gemini-4-argon', 'gemini-3.8-flash'],
    other: [],
  },
  prices: [], // {provider, model, inputPer1M, outputPer1M}(通貨は currency)
  profiles: DEFAULT_PROFILES.map((p) => structuredClone(p)),
  hideSensitiveWarnings: false,
});

export const LIMITS = {
  title: 200,
  shortText: 2000,
  longText: 500_000,
  tags: 30,
  tagLength: 50,
  variables: 50,
  variableSets: 50,
  targets: 30,
  repetitions: 20,
  criteria: 20,
};
