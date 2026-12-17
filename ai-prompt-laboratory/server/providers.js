// 外部AI APIへの送信(任意機能)。APIキーは環境変数からのみ読み、クライアントやデータファイルには一切渡さない。
// 依存ゼロ方針のため各社SDKは使わず、Node.js 標準の fetch で公式 REST API を呼び出す。

const TIMEOUT_MS = Number(process.env.LAB_API_TIMEOUT_MS || 600_000);

export function providerStatus(env = process.env) {
  return {
    openai: Boolean(env.OPENAI_API_KEY),
    anthropic: Boolean(env.ANTHROPIC_API_KEY),
    google: Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY),
    mock: env.LAB_ENABLE_MOCK === '1',
  };
}

export class ProviderError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

async function postJson(url, headers, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* 非JSON */ }
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || text.slice(0, 300);
      throw new ProviderError(`APIエラー(HTTP ${res.status}): ${msg}`, res.status === 429 ? 429 : 502);
    }
    if (!json) throw new ProviderError('APIの応答を解釈できません');
    return json;
  } catch (e) {
    if (e.name === 'AbortError') throw new ProviderError('APIの応答がタイムアウトしました', 504);
    if (e instanceof ProviderError) throw e;
    throw new ProviderError(`API接続に失敗しました: ${e.message}`);
  } finally { clearTimeout(timer); }
}

const has = (v) => v !== undefined && v !== null && v !== '';

async function callOpenAI({ model, system, prompt, settings }, env) {
  // Responses API
  const body = { model, input: prompt };
  if (system) body.instructions = system;
  if (has(settings.maxTokens)) body.max_output_tokens = settings.maxTokens;
  if (has(settings.temperature)) body.temperature = settings.temperature;
  if (has(settings.topP)) body.top_p = settings.topP;
  if (has(settings.effort)) body.reasoning = { effort: settings.effort === 'xhigh' || settings.effort === 'max' ? 'high' : settings.effort };
  const json = await postJson('https://api.openai.com/v1/responses', { authorization: `Bearer ${env.OPENAI_API_KEY}` }, body);
  const texts = [];
  for (const item of json.output || []) for (const c of item.content || []) if (c.type === 'output_text' && c.text) texts.push(c.text);
  return { output: texts.join('\n'), inputTokens: json.usage?.input_tokens ?? null, outputTokens: json.usage?.output_tokens ?? null, stopReason: json.status ?? null };
}

async function callAnthropic({ model, system, prompt, settings }, env) {
  // Messages API (anthropic-version 2026-10-21: temperature/top_p は送信不可のため送らない)
  const body = { model, max_tokens: settings.maxTokens || 16000, messages: [{ role: 'user', content: prompt }] };
  if (system) body.system = system;
  if (has(settings.effort)) body.output_config = { effort: settings.effort };
  const json = await postJson('https://api.anthropic.com/v1/messages', { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2026-10-21' }, body);
  if (json.stop_reason === 'refusal') throw new ProviderError('モデルが応答を拒否しました(stop_reason=refusal)', 422);
  const output = (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return { output, inputTokens: json.usage?.input_tokens ?? null, outputTokens: json.usage?.output_tokens ?? null, stopReason: json.stop_reason ?? null };
}

async function callGemini({ model, system, prompt, settings }, env) {
  const key = env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
  const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  const gc = {};
  if (has(settings.temperature)) gc.temperature = settings.temperature;
  if (has(settings.topP)) gc.topP = settings.topP;
  if (has(settings.maxTokens)) gc.maxOutputTokens = settings.maxTokens;
  if (Object.keys(gc).length) body.generationConfig = gc;
  if (!/^[A-Za-z0-9._\-]+$/.test(model)) throw new ProviderError('モデル名に使用できない文字があります', 400);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const json = await postJson(url, { 'x-goog-api-key': key }, body);
  const cand = json.candidates?.[0];
  const output = (cand?.content?.parts || []).map((p) => p.text || '').join('');
  if (!output && cand?.finishReason) throw new ProviderError(`出力がありません(finishReason=${cand.finishReason})`, 422);
  return { output, inputTokens: json.usageMetadata?.promptTokenCount ?? null, outputTokens: json.usageMetadata?.candidatesTokenCount ?? null, stopReason: cand?.finishReason ?? null };
}

/** テスト用の疑似プロバイダー(LAB_ENABLE_MOCK=1 のときのみ) */
async function callMock({ model, prompt }) {
  await new Promise((r) => setTimeout(r, 30));
  return { output: `【疑似応答 ${model}】\n${prompt.slice(0, 200)}`, inputTokens: prompt.length, outputTokens: 50, stopReason: 'end_turn' };
}

export async function complete(req, env = process.env) {
  const st = providerStatus(env);
  const provider = req.provider;
  const useMock = st.mock && String(req.model || '').startsWith('mock');
  if (!useMock && !st[provider]) throw new ProviderError('このプロバイダーのAPIキーが設定されていません(手動記録を利用してください)', 400);
  const started = performance.now();
  let r;
  if (useMock) r = await callMock(req);
  else if (provider === 'openai') r = await callOpenAI(req, env);
  else if (provider === 'anthropic') r = await callAnthropic(req, env);
  else if (provider === 'google') r = await callGemini(req, env);
  else throw new ProviderError('このプロバイダーはAPI実行に対応していません', 400);
  return { ...r, durationSec: Math.round((performance.now() - started) / 100) / 10 };
}
