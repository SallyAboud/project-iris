import { HttpError, bad, str, oneOf, num, LANGS } from '../lib/http.js';

const MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_B64 = 1_400_000; // ~1 MB JPEG; the phone sends ~640x480 q75 (~40-80 KB)

function imageFrom(body, required) {
  const b64 = str(body, 'image_b64', { required, max: MAX_IMAGE_B64, min: 100 });
  if (!b64) return {};
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64.slice(0, 200))) throw bad('validation', 'image_b64 must be base64');
  return { imageB64: b64.replace(/\s/g, ''), mime: oneOf(body, 'mime', MIMES, { required: false }) || 'image/jpeg' };
}

function sensorsFrom(body) {
  const s = body.sensors;
  if (!s || typeof s !== 'object') return undefined;
  return {
    ultrasonic_cm: num(s, 'ultrasonic_cm', { required: false, min: 0, max: 1000 }),
    ir_cm: num(s, 'ir_cm', { required: false, min: 0, max: 200 }),
  };
}

export default function registerAi({ router, ai, speech, geo }) {
  const opts = { role: 'blind', limit: 1_600_000, rateLimit: [120, 600] };

  router.add('POST', '/v1/ai/vision', async ({ body, user }) => {
    const task = oneOf(body, 'task', ['describe', 'detect', 'find', 'color', 'ask']);
    const language = oneOf(body, 'language', LANGS, { required: false }) || user.language;
    const query = str(body, 'query', { required: task === 'find' || task === 'ask', max: 500 });
    return ai.vision({ userId: user.id, task, language, query, sensors: sensorsFrom(body), sessionId: body.session_id ? String(body.session_id).slice(0, 64) : null, ...imageFrom(body, true) });
  }, opts);

  router.add('POST', '/v1/ai/read', async ({ body, user }) => {
    const language = oneOf(body, 'language', LANGS, { required: false }) || user.language;
    const mode = oneOf(body, 'mode', ['full', 'summary'], { required: false }) || 'full';
    return ai.read({ language, mode, ...imageFrom(body, true) });
  }, { ...opts, rateLimit: [60, 600] });

  router.add('POST', '/v1/ai/explain', async ({ body, user }) => {
    const language = oneOf(body, 'language', LANGS, { required: false }) || user.language;
    const words = Array.isArray(body.words) ? body.words.slice(0, 5).map((w) => String(w).slice(0, 40)) : undefined;
    return ai.explain({ text: str(body, 'text', { max: 8000 }), language, words });
  }, opts);

  router.add('POST', '/v1/ai/assistant', async ({ body, user }) => {
    const language = oneOf(body, 'language', LANGS, { required: false }) || user.language;
    const place = body.place && typeof body.place === 'object' ? body.place : undefined;
    return ai.assistant({
      userId: user.id,
      sessionId: body.session_id ? String(body.session_id).slice(0, 64) : null,
      text: str(body, 'text', { max: 1000 }),
      language,
      sensors: sensorsFrom(body),
      place,
      ...imageFrom(body, false),
    });
  }, opts);

  router.add('POST', '/v1/ai/session/end', async ({ body, user }) => {
    if (body.session_id) ai.clearContext(user.id, String(body.session_id));
    return { ok: true };
  }, { role: 'blind' });

  /** Speech-to-text. Body: raw PCM16 LE mono 16 kHz (max ~30 s). ?language=ar-EG|ar|en|auto */
  router.add('POST', '/v1/ai/stt', async ({ raw, query, user }) => {
    const language = ['ar-EG', 'ar', 'en', 'auto'].includes(query.language) ? query.language : 'auto';
    if (!raw?.length) throw bad('validation', 'audio body is empty');
    if (raw.length % 2) throw bad('validation', 'PCM16 audio must have an even number of bytes');
    return speech.stt(raw, language);
  }, { role: 'blind', raw: true, limit: 1_000_000, rateLimit: [200, 600] });

  /** Text-to-speech. Returns audio/L16 PCM16 LE mono 16 kHz, ready to stream to the glasses. */
  router.add('POST', '/v1/ai/tts', async ({ body, res, user }) => {
    const text = str(body, 'text', { max: 3000 });
    const language = oneOf(body, 'language', LANGS, { required: false }) || user.language;
    const rate = oneOf(body, 'rate', ['-20%', '-10%', '0%', '+10%', '+20%', '+30%'], { required: false }) || '0%';
    const pcm = await speech.tts(text, language, { rate });
    res.writeHead(200, { 'Content-Type': 'audio/L16; rate=16000; channels=1', 'Content-Length': pcm.length, 'Cache-Control': 'no-store' });
    res.end(pcm);
    return undefined;
  }, { role: 'blind', rateLimit: [300, 600] });

  /** "Where am I?" — never invents names; drops street level when accuracy is poor. */
  router.add('GET', '/v1/geo/reverse', async ({ query, user }) => {
    const lat = Number(query.lat);
    const lng = Number(query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw bad('validation', 'lat/lng invalid');
    const accuracyM = query.accuracy_m !== undefined ? Number(query.accuracy_m) : undefined;
    const language = query.language === 'en' ? 'en' : 'ar';
    return geo.reverse(lat, lng, { language, accuracyM: Number.isFinite(accuracyM) ? accuracyM : undefined });
  }, { rateLimit: [60, 600] });
}
