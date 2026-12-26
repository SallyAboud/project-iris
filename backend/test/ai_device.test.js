import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, json } from './helpers.js';
import { chunkBlocks } from '../src/services/ai.js';
import { pcmToWav } from '../src/providers/azureSpeech.js';
import { parseJsonLoose } from '../src/providers/anthropic.js';

let s;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

const IMG = Buffer.alloc(300, 7).toString('base64');
const claudeReply = (obj) => json({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(obj) + '\n```' }] });

test('vision: request carries image + sensor distance; output is normalized', async () => {
  let sent;
  s.fetchImpl.on('api.anthropic.com', (u, init) => {
    sent = JSON.parse(init.body);
    return claudeReply({ speech: 'There is a chair in front of you.', objects: [{ label: 'Chair', position: 'center', importance: 'high', moving: false }, { label: 'x', position: 'up' }], hazards: ['chair in path'], found: null });
  });
  const b = await s.user('blind', 'v1@x.io');
  const r = await s.call('POST', '/v1/ai/vision', { token: b.token, body: { task: 'describe', image_b64: IMG, language: 'en', sensors: { ultrasonic_cm: 87 }, session_id: 's1' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.speech, 'There is a chair in front of you.');
  assert.equal(r.data.objects[0].label, 'chair');
  assert.equal(r.data.objects[1].position, 'center', 'invalid positions are coerced');
  assert.equal(sent.messages[0].content[0].type, 'image');
  assert.match(sent.messages[0].content[1].text, /ultrasonic sensor \(straight ahead\): 87 cm/);
  assert.match(sent.system, /NEVER estimate physical distances/);
});

test('assistant follow-up carries conversation context ("what color is it?")', async () => {
  const b = await s.user('blind', 'v2@x.io');
  s.fetchImpl.on('api.anthropic.com', () => claudeReply({ intent: 'describe_scene', reply: 'There is a chair in front of you.', target: null, language: 'en' }));
  await s.call('POST', '/v1/ai/assistant', { token: b.token, body: { text: 'What is in front of me?', image_b64: IMG, session_id: 'chat1', language: 'en' } });
  let sent;
  s.fetchImpl.on('api.anthropic.com', (u, init) => { sent = JSON.parse(init.body); return claudeReply({ intent: 'color', reply: 'It appears to be brown.', target: 'chair', language: 'en' }); });
  const r = await s.call('POST', '/v1/ai/assistant', { token: b.token, body: { text: 'What color is it?', image_b64: IMG, session_id: 'chat1', language: 'en' } });
  assert.equal(r.data.intent, 'color');
  assert.equal(sent.messages[0].content, 'What is in front of me?');
  assert.equal(sent.messages[1].content, 'There is a chair in front of you.');
  // a different user never sees that context
  const other = await s.user('blind', 'v3@x.io');
  await s.call('POST', '/v1/ai/assistant', { token: other.token, body: { text: 'hi', session_id: 'chat1' } });
  assert.equal(sent.messages.length, 1, 'no turns from the other user leak in');
});

test('reading: blocks are split into sections; unclear words are kept as [unclear]', async () => {
  const long = 'word '.repeat(300).trim();
  s.fetchImpl.on('api.anthropic.com', () => claudeReply({ status: 'ok', language: 'ar', kind: 'document', blocks: [{ type: 'heading', text: 'عنوان' }, { type: 'paragraph', text: 'نص [unclear] هنا' }, { type: 'paragraph', text: long }], unclear_count: 1, camera_hint: null }));
  const b = await s.user('blind', 'v4@x.io');
  const r = await s.call('POST', '/v1/ai/read', { token: b.token, body: { image_b64: IMG } });
  assert.equal(r.data.status, 'ok');
  assert.equal(r.data.unclear_count, 1);
  assert.match(r.data.blocks[1].text, /\[unclear\]/);
  assert.ok(r.data.sections.length >= 3);
  assert.ok(r.data.sections.every((x) => x.length <= 600));
});

test('guides cannot use the blind person AI endpoints (no access to camera/AI)', async () => {
  const g = await s.user('guide', 'v5@x.io');
  assert.equal((await s.call('POST', '/v1/ai/vision', { token: g.token, body: { task: 'describe', image_b64: IMG } })).status, 403);
  assert.equal((await s.call('POST', '/v1/ai/assistant', { token: g.token, body: { text: 'x' } })).status, 403);
});

test('AI not configured -> 503, not a fake answer', async () => {
  const s2 = await startTestServer({ ANTHROPIC_API_KEY: '', AZURE_SPEECH_KEY: '' });
  try {
    const b = await s2.user('blind', 'nokey@x.io');
    const r = await s2.call('POST', '/v1/ai/vision', { token: b.token, body: { task: 'describe', image_b64: IMG } });
    assert.equal(r.status, 503);
    assert.equal(r.data.error.code, 'ai_not_configured');
    const t = await s2.call('POST', '/v1/ai/tts', { token: b.token, body: { text: 'hello' } });
    assert.equal(t.status, 503);
  } finally { await s2.close(); }
});

test('upstream AI error / garbage is reported as an error', async () => {
  const b = await s.user('blind', 'v6@x.io');
  s.fetchImpl.on('api.anthropic.com', () => new Response('overloaded', { status: 529 }));
  assert.equal((await s.call('POST', '/v1/ai/vision', { token: b.token, body: { task: 'describe', image_b64: IMG } })).status, 503);
  s.fetchImpl.on('api.anthropic.com', () => json({ content: [{ type: 'text', text: 'sorry I cannot' }] }));
  assert.equal((await s.call('POST', '/v1/ai/vision', { token: b.token, body: { task: 'describe', image_b64: IMG } })).status, 502);
});

test('STT auto language picks the more confident of ar-EG / en-US', async () => {
  s.fetchImpl.on('stt.speech.microsoft.com', (u) => json(u.includes('ar-EG')
    ? { RecognitionStatus: 'Success', NBest: [{ Display: 'إيه اللي قدامي؟', Confidence: 0.91 }] }
    : { RecognitionStatus: 'Success', NBest: [{ Display: 'A lead dummy', Confidence: 0.32 }] }));
  const b = await s.user('blind', 'v7@x.io');
  const r = await s.call('POST', '/v1/ai/stt?language=auto', { token: b.token, raw: Buffer.alloc(32000), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.language, 'ar-EG');
  assert.equal(r.data.text, 'إيه اللي قدامي؟');
});

test('TTS returns raw PCM16 16 kHz and escapes SSML', async () => {
  let ssml;
  s.fetchImpl.on('tts.speech.microsoft.com', (u, init) => { ssml = init.body; return new Response(Buffer.alloc(3200, 1)); });
  const b = await s.user('blind', 'v8@x.io');
  const r = await s.call('POST', '/v1/ai/tts', { token: b.token, body: { text: 'Tom & <Jerry>', language: 'ar-EG' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/L16; rate=16000; channels=1');
  assert.equal(r.data.length, 3200);
  assert.match(ssml, /Tom &amp; &lt;Jerry&gt;/);
  assert.match(ssml, /ar-EG-SalmaNeural/);
});

test('reverse geocode drops street names when GPS accuracy is poor', async () => {
  s.fetchImpl.on('nominatim.openstreetmap.org', () => json({ display_name: 'x', address: { road: 'شارع التحرير', suburb: 'الدقي', city: 'الجيزة', country: 'مصر' } }));
  const b = await s.user('blind', 'v9@x.io');
  const good = await s.call('GET', '/v1/geo/reverse?lat=30.04&lng=31.21&accuracy_m=10', { token: b.token });
  assert.equal(good.data.street, 'شارع التحرير');
  const poor = await s.call('GET', '/v1/geo/reverse?lat=30.04&lng=31.21&accuracy_m=200', { token: b.token });
  assert.equal(poor.data.street, null);
  assert.equal(poor.data.area, 'الدقي');
  assert.equal(poor.data.precision, 'area');
});

test('device status: guide sees it, and it goes stale honestly', async () => {
  const { blind, guide } = await s.linked();
  await s.call('PUT', '/v1/device/status', { token: blind.token, body: { main_online: true, cam_online: true, gps_fix: true, battery_pct: 76 } });
  let d = await s.call('GET', `/v1/blind/${blind.id}/device`, { token: guide.token });
  assert.equal(d.data.device.cam_online, true);
  s.clock.t += 120_000;
  d = await s.call('GET', `/v1/blind/${blind.id}/device`, { token: guide.token });
  assert.equal(d.data.phone_reachable, false);
  assert.equal(d.data.device.cam_online, false);
  assert.equal(d.data.device.values_are_last_reported, true);
  const dash = await s.call('GET', '/v1/guide/dashboard', { token: guide.token });
  assert.equal(dash.data.people[0].blind.name, 'Ahmed');
});

test('helpers: chunkBlocks, pcmToWav, parseJsonLoose', () => {
  assert.deepEqual(chunkBlocks([{ text: 'a' }, { text: 'b' }]), ['a\nb']);
  const wav = pcmToWav(Buffer.alloc(100));
  assert.equal(wav.length, 144);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.deepEqual(parseJsonLoose('Here: {"a":1} done'), { a: 1 });
});
