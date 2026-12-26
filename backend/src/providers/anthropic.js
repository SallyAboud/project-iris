import { HttpError } from '../lib/http.js';

/**
 * Claude Messages API client. One multimodal model family serves scene understanding,
 * object detection, OCR and the conversational assistant (no separate model per feature).
 */
export function createClaude(cfg, fetchImpl = fetch) {
  async function call({ model, system, messages, maxTokens = 700, timeoutMs = 20000 }) {
    if (!cfg.ai.anthropicKey) throw new HttpError(503, 'ai_not_configured', 'AI service is not configured on the server');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': cfg.ai.anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model, system, messages, max_tokens: maxTokens, temperature: 0.2 }),
      });
    } catch (e) {
      throw new HttpError(504, 'ai_timeout', 'AI service did not respond in time');
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const status = res.status === 429 || res.status >= 500 ? 503 : 502;
      throw new HttpError(status, 'ai_upstream_error', `AI service error ${res.status}`, { upstream: body.slice(0, 300) });
    }
    const data = await res.json();
    return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }

  /** Call and parse a JSON object from the model's reply. */
  async function callJson(opts) {
    const text = await call(opts);
    return parseJsonLoose(text);
  }

  return { call, callJson };
}

export function parseJsonLoose(text) {
  const s = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new HttpError(502, 'ai_bad_output', 'AI returned an unexpected format');
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    throw new HttpError(502, 'ai_bad_output', 'AI returned an unexpected format');
  }
}

export function imageBlock(b64, mime = 'image/jpeg') {
  return { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } };
}
