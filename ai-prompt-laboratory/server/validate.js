// 入力検証(ホワイトリスト方式)。未知のフィールドは破棄する。
import { PROVIDER_IDS, CHANNELS, PROMPT_STATUS, VERSION_STATUS, EXPERIMENT_STATUS, SENSITIVITY, LIMITS } from '../public/js/core/constants.js';

const ids = (list) => list.map((x) => x.id);

export class ValidationError extends Error {
  constructor(errors) { super(errors.join(' / ')); this.errors = errors; this.status = 400; }
}

const isBlank = (v) => v === undefined || v === null || v === '';

function str(v, name, errs, { required = false, max = LIMITS.shortText } = {}) {
  if (isBlank(v)) { if (required) errs.push(`${name}は必須です`); return ''; }
  if (typeof v !== 'string') { errs.push(`${name}は文字列で指定してください`); return ''; }
  if (required && !v.trim()) { errs.push(`${name}は必須です`); return ''; }
  if (v.length > max) errs.push(`${name}は${max}文字以内にしてください(現在${v.length}文字)`);
  return v;
}

function num(v, name, errs, { required = false, min = 0, max = 1e12, int = false } = {}) {
  if (isBlank(v)) { if (required) errs.push(`${name}は必須です`); return null; }
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) { errs.push(`${name}は数値で指定してください`); return null; }
  if (int && !Number.isInteger(n)) { errs.push(`${name}は整数で指定してください`); return null; }
  if (n < min || n > max) { errs.push(`${name}は${min}〜${max}の範囲で指定してください`); return null; }
  return n;
}

function enm(v, name, errs, allowed, { required = false, def } = {}) {
  if (isBlank(v)) { if (required && def === undefined) errs.push(`${name}は必須です`); return def ?? ''; }
  if (!allowed.includes(v)) { errs.push(`${name}の値が不正です: ${String(v).slice(0, 40)}`); return def ?? ''; }
  return v;
}

function date(v, name, errs, { required = false } = {}) {
  if (isBlank(v)) { if (required) errs.push(`${name}は必須です`); return ''; }
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) { errs.push(`${name}は日時形式で指定してください`); return ''; }
  return new Date(v).toISOString();
}

function tags(v, errs) {
  if (isBlank(v)) return [];
  const arr = Array.isArray(v) ? v : String(v).split(/[,、]/);
  const out = [...new Set(arr.map((t) => String(t).trim()).filter(Boolean))];
  if (out.length > LIMITS.tags) errs.push(`タグは${LIMITS.tags}個以内にしてください`);
  if (out.some((t) => t.length > LIMITS.tagLength)) errs.push(`タグは各${LIMITS.tagLength}文字以内にしてください`);
  return out.slice(0, LIMITS.tags);
}

function plainValues(v, name, errs) {
  if (isBlank(v)) return {};
  if (typeof v !== 'object' || Array.isArray(v)) { errs.push(`${name}の形式が不正です`); return {}; }
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (k.length > 100) { errs.push(`${name}の変数名が長すぎます`); continue; }
    out[k] = str(typeof val === 'number' ? String(val) : val, `${name}「${k}」`, errs, { max: LIMITS.longText });
  }
  return out;
}

function settings(v, errs) {
  if (isBlank(v)) return {};
  if (typeof v !== 'object' || Array.isArray(v)) { errs.push('設定の形式が不正です'); return {}; }
  const out = {};
  const t = num(v.temperature, 'temperature', errs, { min: 0, max: 2 }); if (t !== null) out.temperature = t;
  const p = num(v.topP, 'top_p', errs, { min: 0, max: 1 }); if (p !== null) out.topP = p;
  const m = num(v.maxTokens, '最大出力トークン', errs, { min: 1, max: 1_000_000, int: true }); if (m !== null) out.maxTokens = m;
  const e = enm(v.effort, 'effort', errs, ['low', 'medium', 'high', 'xhigh', 'max']); if (e) out.effort = e;
  const mode = str(v.mode, 'モード', errs, { max: 200 }); if (mode) out.mode = mode;
  const other = str(v.other, 'その他設定', errs, { max: 1000 }); if (other) out.other = other;
  return out;
}

function variablesDef(v, errs) {
  if (isBlank(v)) return [];
  if (!Array.isArray(v)) { errs.push('変数定義の形式が不正です'); return []; }
  if (v.length > LIMITS.variables) errs.push(`変数は${LIMITS.variables}個以内にしてください`);
  const names = new Set();
  return v.slice(0, LIMITS.variables).map((x, i) => {
    const name = str(x?.name, `変数${i + 1}の名前`, errs, { required: true, max: 100 });
    if (name && !/^[A-Za-z0-9_\-\u3040-\u30ff\u3400-\u9fff]+$/.test(name)) errs.push(`変数名「${name}」に使用できない文字があります`);
    if (names.has(name)) errs.push(`変数名「${name}」が重複しています`);
    names.add(name);
    return {
      name,
      description: str(x?.description, `変数「${name}」の説明`, errs, { max: 1000 }),
      defaultValue: str(x?.defaultValue, `変数「${name}」の既定値`, errs, { max: LIMITS.longText }),
      required: x?.required !== false,
    };
  });
}

function shortId(v, name, errs, { required = false } = {}) {
  const s = str(v, name, errs, { required, max: 80 });
  if (s && !/^[A-Za-z0-9_\-]+$/.test(s)) errs.push(`${name}の形式が不正です`);
  return s;
}

const SCHEMAS = {
  prompts(b, errs) {
    return {
      title: str(b.title, 'タイトル', errs, { required: true, max: LIMITS.title }),
      taskType: str(b.taskType, 'タスク種別', errs, { max: 100 }),
      purpose: str(b.purpose, '目的・用途', errs, { max: LIMITS.shortText * 5 }),
      tags: tags(b.tags, errs),
      status: enm(b.status, '状態', errs, ids(PROMPT_STATUS), { def: 'draft' }),
      sensitivity: enm(b.sensitivity, '機密区分', errs, ids(SENSITIVITY), { def: 'normal' }),
      notes: str(b.notes, 'メモ', errs, { max: LIMITS.shortText * 5 }),
    };
  },
  versions(b, errs) {
    return {
      promptId: shortId(b.promptId, 'プロンプトID', errs, { required: true }),
      systemText: str(b.systemText, 'システムプロンプト', errs, { max: LIMITS.longText }),
      body: str(b.body, 'プロンプト本文', errs, { required: true, max: LIMITS.longText }),
      variables: variablesDef(b.variables, errs),
      changeNote: str(b.changeNote, '変更内容', errs, { max: LIMITS.shortText * 2 }),
      parentVersionId: shortId(b.parentVersionId, '派生元バージョン', errs),
      status: enm(b.status, '版の状態', errs, ids(VERSION_STATUS), { def: 'draft' }),
    };
  },
  experiments(b, errs) {
    const versionIds = Array.isArray(b.promptVersionIds) ? [...new Set(b.promptVersionIds.map(String))] : [];
    if (!versionIds.length) errs.push('比較するプロンプト版を1つ以上選択してください');
    versionIds.forEach((v) => shortId(v, 'プロンプト版ID', errs));
    const sets = Array.isArray(b.variableSets) ? b.variableSets : [];
    if (sets.length > LIMITS.variableSets) errs.push(`変数セットは${LIMITS.variableSets}個以内にしてください`);
    const targets = Array.isArray(b.targets) ? b.targets : [];
    if (!targets.length) errs.push('対象モデルを1つ以上指定してください');
    if (targets.length > LIMITS.targets) errs.push(`対象モデルは${LIMITS.targets}個以内にしてください`);
    return {
      title: str(b.title, '実験名', errs, { required: true, max: LIMITS.title }),
      objective: str(b.objective, '目的', errs, { max: LIMITS.shortText * 2 }),
      hypothesis: str(b.hypothesis, '仮説', errs, { max: LIMITS.shortText * 2 }),
      taskType: str(b.taskType, 'タスク種別', errs, { max: 100 }),
      promptVersionIds: versionIds,
      variableSets: sets.slice(0, LIMITS.variableSets).map((s, i) => ({
        id: shortId(s?.id, `変数セット${i + 1}のID`, errs, { required: true }),
        label: str(s?.label, `変数セット${i + 1}の名前`, errs, { required: true, max: 200 }),
        values: plainValues(s?.values, `変数セット「${s?.label ?? i + 1}」`, errs),
      })),
      targets: targets.slice(0, LIMITS.targets).map((t, i) => ({
        id: shortId(t?.id, `対象${i + 1}のID`, errs, { required: true }),
        provider: enm(t?.provider, `対象${i + 1}の提供元`, errs, PROVIDER_IDS, { required: true }),
        model: str(t?.model, `対象${i + 1}のモデル`, errs, { required: true, max: 200 }),
        channel: enm(t?.channel, `対象${i + 1}の利用経路`, errs, ids(CHANNELS), { def: 'web' }),
        settings: settings(t?.settings, errs),
      })),
      repetitions: num(b.repetitions ?? 1, '反復回数', errs, { min: 1, max: LIMITS.repetitions, int: true }) ?? 1,
      rubricId: shortId(b.rubricId, '評価ルーブリック', errs),
      constraints: str(b.constraints, '制約条件', errs, { max: LIMITS.shortText * 2 }),
      status: enm(b.status, '状態', errs, ids(EXPERIMENT_STATUS), { def: 'planned' }),
      notes: str(b.notes, 'メモ', errs, { max: LIMITS.shortText * 5 }),
    };
  },
  runs(b, errs) {
    const status = enm(b.status, '実行結果', errs, ['ok', 'error'], { def: 'ok' });
    const out = {
      experimentId: shortId(b.experimentId, '実験ID', errs),
      targetId: shortId(b.targetId, '対象ID', errs),
      variableSetId: shortId(b.variableSetId, '変数セットID', errs),
      promptId: shortId(b.promptId, 'プロンプトID', errs),
      promptVersionId: shortId(b.promptVersionId, 'プロンプト版ID', errs),
      variables: plainValues(b.variables, '変数値', errs),
      systemText: str(b.systemText, 'システムプロンプト', errs, { max: LIMITS.longText }),
      inputText: str(b.inputText, '投入プロンプト', errs, { required: true, max: LIMITS.longText }),
      provider: enm(b.provider, '提供元', errs, PROVIDER_IDS, { required: true }),
      model: str(b.model, 'モデル', errs, { required: true, max: 200 }),
      channel: enm(b.channel, '利用経路', errs, ids(CHANNELS), { def: 'web' }),
      settings: settings(b.settings, errs),
      executedAt: date(b.executedAt, '実行日時', errs, { required: true }),
      output: str(b.output, '出力結果', errs, { required: status === 'ok', max: LIMITS.longText }),
      status,
      errorMessage: str(b.errorMessage, 'エラー内容', errs, { max: LIMITS.shortText }),
      durationSec: num(b.durationSec, '所要時間(秒)', errs, { min: 0, max: 86400 * 7 }),
      inputTokens: num(b.inputTokens, '入力トークン', errs, { min: 0, max: 1e9, int: true }),
      outputTokens: num(b.outputTokens, '出力トークン', errs, { min: 0, max: 1e9, int: true }),
      cost: num(b.cost, 'コスト', errs, { min: 0, max: 1e9 }),
      costSource: enm(b.costSource, 'コスト算出方法', errs, ['manual', 'estimated', ''], { def: '' }),
      fixMinutes: num(b.fixMinutes, '修正工数(分)', errs, { min: 0, max: 100000 }),
      source: enm(b.source, '記録方法', errs, ['manual', 'api'], { def: 'manual' }),
      replicateNo: num(b.replicateNo, '反復番号', errs, { min: 1, max: 1000, int: true }),
      tags: tags(b.tags, errs),
      notes: str(b.notes, 'メモ', errs, { max: LIMITS.shortText * 5 }),
    };
    if (out.executedAt && Date.parse(out.executedAt) > Date.now() + 24 * 3600 * 1000) errs.push('実行日時が未来になっています');
    return out;
  },
  rubrics(b, errs) {
    const scaleMin = num(b.scaleMin ?? 1, '尺度の最小値', errs, { min: 0, max: 100, int: true }) ?? 1;
    const scaleMax = num(b.scaleMax ?? 5, '尺度の最大値', errs, { min: 1, max: 100, int: true }) ?? 5;
    if (scaleMax <= scaleMin) errs.push('尺度の最大値は最小値より大きくしてください');
    if (scaleMax - scaleMin > 20) errs.push('尺度の段階は21段階以内にしてください');
    const criteria = Array.isArray(b.criteria) ? b.criteria : [];
    if (!criteria.length) errs.push('評価観点を1つ以上指定してください');
    if (criteria.length > LIMITS.criteria) errs.push(`評価観点は${LIMITS.criteria}個以内にしてください`);
    const keys = new Set();
    return {
      name: str(b.name, 'ルーブリック名', errs, { required: true, max: LIMITS.title }),
      description: str(b.description, '説明', errs, { max: LIMITS.shortText * 2 }),
      scaleMin, scaleMax,
      criteria: criteria.slice(0, LIMITS.criteria).map((c, i) => {
        const key = str(c?.key, `観点${i + 1}のキー`, errs, { required: true, max: 50 });
        if (key && !/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) errs.push(`観点キー「${key}」は英字で始まる英数字・_で指定してください`);
        if (keys.has(key)) errs.push(`観点キー「${key}」が重複しています`);
        keys.add(key);
        const anchors = {};
        if (c?.anchors && typeof c.anchors === 'object') {
          for (const [k, v] of Object.entries(c.anchors)) {
            const n = Number(k);
            if (Number.isInteger(n) && n >= scaleMin && n <= scaleMax) anchors[n] = str(v, `観点「${key}」の基準`, errs, { max: 500 });
          }
        }
        return {
          key,
          label: str(c?.label, `観点${i + 1}の名前`, errs, { required: true, max: 100 }),
          description: str(c?.description, `観点${i + 1}の説明`, errs, { max: 1000 }),
          weight: num(c?.weight ?? 1, `観点${i + 1}の重み`, errs, { min: 0, max: 100 }) ?? 1,
          anchors,
        };
      }),
    };
  },
  evaluations(b, errs) {
    const scores = {};
    if (b.scores && typeof b.scores === 'object' && !Array.isArray(b.scores)) {
      for (const [k, v] of Object.entries(b.scores)) {
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(k)) { errs.push('評価観点キーが不正です'); continue; }
        if (isBlank(v)) { scores[k] = null; continue; }
        scores[k] = num(v, `評価「${k}」`, errs, { min: 0, max: 100 });
      }
    } else errs.push('評価スコアを指定してください');
    return {
      runId: shortId(b.runId, '実行ID', errs, { required: true }),
      rubricId: shortId(b.rubricId, 'ルーブリックID', errs, { required: true }),
      sessionId: shortId(b.sessionId, 'ブラインド評価セッションID', errs),
      evaluator: str(b.evaluator, '評価者', errs, { max: 100 }),
      blind: b.blind === true,
      scores,
      comment: str(b.comment, 'コメント', errs, { max: LIMITS.shortText * 5 }),
    };
  },
  blindSessions(b, errs, opts) {
    const runIds = Array.isArray(b.runIds) ? [...new Set(b.runIds.map(String))] : [];
    // 対象の実行が削除されたセッションも取り込めるよう、インポート時は件数下限を検査しない
    if (runIds.length < 2 && !opts.importing) errs.push('ブラインド評価には2件以上の実行を選択してください');
    if (runIds.length > 200) errs.push('ブラインド評価の対象は200件以内にしてください');
    runIds.forEach((r) => shortId(r, '実行ID', errs));
    return {
      title: str(b.title, 'セッション名', errs, { required: true, max: LIMITS.title }),
      experimentId: shortId(b.experimentId, '実験ID', errs),
      rubricId: shortId(b.rubricId, 'ルーブリックID', errs, { required: true }),
      evaluator: str(b.evaluator, '評価者', errs, { max: 100 }),
      runIds,
      showPrompt: b.showPrompt !== false,
      status: enm(b.status, '状態', errs, ['open', 'completed'], { def: 'open' }),
      revealed: b.revealed === true,
    };
  },
};

export const COLLECTIONS = Object.keys(SCHEMAS);

export function validate(collection, body, opts = {}) {
  const fn = SCHEMAS[collection];
  if (!fn) throw new ValidationError([`不明なデータ種別です: ${collection}`]);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError(['リクエスト本文の形式が不正です']);
  const errs = [];
  const value = fn(body, errs, opts);
  if (errs.length) throw new ValidationError(errs);
  return value;
}

export function validateSettings(b) {
  const errs = [];
  if (!b || typeof b !== 'object') throw new ValidationError(['設定の形式が不正です']);
  const out = {};
  out.currency = enm(b.currency, '通貨', errs, ['JPY', 'USD'], { def: 'JPY' });
  out.evaluatorName = str(b.evaluatorName, '評価者名', errs, { max: 100 });
  out.taskTypes = Array.isArray(b.taskTypes) ? [...new Set(b.taskTypes.map((t) => String(t).trim()).filter(Boolean))].slice(0, 100) : [];
  if (out.taskTypes.some((t) => t.length > 100)) errs.push('タスク種別は100文字以内にしてください');
  out.modelCandidates = {};
  for (const p of PROVIDER_IDS) {
    const arr = Array.isArray(b.modelCandidates?.[p]) ? b.modelCandidates[p] : [];
    out.modelCandidates[p] = [...new Set(arr.map((m) => String(m).trim()).filter(Boolean))].slice(0, 100);
  }
  out.prices = (Array.isArray(b.prices) ? b.prices : []).slice(0, 300).map((p, i) => ({
    provider: enm(p?.provider, `単価${i + 1}の提供元`, errs, PROVIDER_IDS, { required: true }),
    model: str(p?.model, `単価${i + 1}のモデル`, errs, { required: true, max: 200 }),
    inputPer1M: num(p?.inputPer1M, `単価${i + 1}の入力単価`, errs, { min: 0, max: 1e6 }) ?? 0,
    outputPer1M: num(p?.outputPer1M, `単価${i + 1}の出力単価`, errs, { min: 0, max: 1e6 }) ?? 0,
    note: str(p?.note, `単価${i + 1}の備考`, errs, { max: 300 }),
  }));
  out.profiles = (Array.isArray(b.profiles) ? b.profiles : []).slice(0, 50).map((p, i) => {
    const weights = {};
    for (const [k, v] of Object.entries(p?.weights || {})) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(k)) continue;
      const n = num(v, `プロファイル${i + 1}の重み`, errs, { min: 0, max: 100 });
      if (n !== null) weights[k] = n;
    }
    const c = p?.constraints || {};
    const constraints = {};
    const mc = num(c.maxCost, '上限コスト', errs, { min: 0 }); if (mc !== null) constraints.maxCost = mc;
    const md = num(c.maxDurationSec, '上限所要時間', errs, { min: 0 }); if (md !== null) constraints.maxDurationSec = md;
    const mf = num(c.maxFixMinutes, '上限修正工数', errs, { min: 0 }); if (mf !== null) constraints.maxFixMinutes = mf;
    return {
      id: shortId(p?.id, `プロファイル${i + 1}のID`, errs, { required: true }),
      name: str(p?.name, `プロファイル${i + 1}の名前`, errs, { required: true, max: 100 }),
      weights, constraints,
    };
  });
  out.hideSensitiveWarnings = b.hideSensitiveWarnings === true;
  if (errs.length) throw new ValidationError(errs);
  return out;
}
