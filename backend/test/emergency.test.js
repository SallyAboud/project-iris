import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer, json } from './helpers.js';
import { MAX_ATTEMPTS } from '../src/services/notifier.js';

let s;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

async function setup({ withContact = true, withPush = true } = {}) {
  const ctx = await s.linked();
  if (withPush) await s.call('POST', '/v1/me/push-token', { token: ctx.guide.token, body: { token: `fcm-${ctx.guide.id}` } });
  if (withContact) await s.call('POST', `/v1/blind/${ctx.blind.id}/contacts`, { token: ctx.guide.token, body: { name: 'Dad', phone: '+201001234567' } });
  if(withContact)s.db.prepare('UPDATE contacts SET verified=1 WHERE blind_id=?').run(ctx.blind.id);
  await s.call('POST', '/v1/locations', { token: ctx.blind.token, body: { points: [{ lat: 30.05, lng: 31.24, accuracy_m: 7, source: 'glasses_gps', recorded_at: s.clock.t - 3000 }] } });
  return ctx;
}

test('SOS: push to guide + SMS to contact; status is "sent_not_confirmed", never "delivered" without proof', async () => {
  const pushes = [];
  const smses = [];
  s.fetchImpl.on('fcm.googleapis.com', (u, init) => { pushes.push(JSON.parse(init.body)); return json({ name: 'projects/proj/messages/1' }); });
  s.fetchImpl.on('api.twilio.com', (u, init) => { smses.push(new URLSearchParams(init.body.toString())); return json({ sid: 'SM42' }, 201); });
  const { blind, guide } = await setup();
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'k1', device_online: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.queued_notifications, 2);
  assert.equal(r.data.emergency.location.lat, 30.05, 'uses latest stored location');
  await s.app.ctx.notifier.processDue();
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].message.android.priority, 'HIGH');
  assert.equal(pushes[0].message.data.event_type, 'sos');
  assert.match(smses[0].get('Body'), /EMERGENCY: Ahmed activated SOS/);
  assert.match(smses[0].get('Body'), /maps\.google\.com\/\?q=30\.050000,31\.240000/);

  let e = (await s.call('GET', `/v1/emergencies/${r.data.emergency.id}`, { token: blind.token })).data.emergency;
  assert.equal(e.delivery, 'sent_not_confirmed');

  const ack = await s.call('POST', `/v1/emergencies/${e.id}/ack`, { token: guide.token });
  assert.equal(ack.data.emergency.delivery, 'guide_acknowledged');

  // guide history
  const hist = await s.call('GET', `/v1/blind/${blind.id}/emergencies`, { token: guide.token });
  assert.equal(hist.data.emergencies[0].id, e.id);
  const res = await s.call('POST', `/v1/emergencies/${e.id}/resolve`, { token: guide.token });
  assert.equal(res.data.emergency.status, 'resolved');
});

test('duplicate SOS: same idempotency key, and second press within 60 s', async () => {
  s.fetchImpl.on('fcm.googleapis.com', () => json({ name: 'x' }));
  s.fetchImpl.on('api.twilio.com', () => json({ sid: 'SM' }, 201));
  const { blind } = await setup();
  const a = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'same' } });
  const b = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'same' } });
  const c = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'other' } });
  assert.equal(b.data.duplicate, true);
  assert.equal(c.data.duplicate, true);
  assert.equal(b.data.emergency.id, a.data.emergency.id);
  assert.equal(c.data.emergency.id, a.data.emergency.id);
});

test('push failures are retried with backoff and end as failed', async () => {
  let n = 0;
  s.fetchImpl.on('fcm.googleapis.com', () => { n++; return new Response('unavailable', { status: 503 }); });
  const { blind } = await setup({ withContact: false });
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'fall', idempotency_key: 'f1' } });
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) { await s.app.ctx.notifier.processDue(); s.clock.t += 11 * 60_000; }
  assert.equal(n, MAX_ATTEMPTS);
  const e = (await s.call('GET', `/v1/emergencies/${r.data.emergency.id}`, { token: blind.token })).data.emergency;
  assert.equal(e.delivery, 'failed');
  assert.equal(e.notifications[0].status, 'failed');
});

test('no guide device and no contacts -> honest "failed"/"no_recipients"', async () => {
  const { blind } = await setup({ withContact: false, withPush: false });
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'np' } });
  assert.equal(r.data.emergency.delivery, 'failed');
  assert.match(r.data.emergency.notifications[0].last_error, /no registered device/);
  const lonely = await s.user('blind', 'lonely@x.io');
  const r2 = await s.call('POST', '/v1/emergencies', { token: lonely.token, body: { type: 'sos', idempotency_key: 'lonely' } });
  assert.equal(r2.data.emergency.delivery, 'no_recipients');
  assert.equal(r2.data.emergency.location, null);
});

test('location sent with the SOS is used; invalid GPS (0,0) falls back to stored point', async () => {
  s.fetchImpl.on('fcm.googleapis.com', () => json({ name: 'x' }));
  s.fetchImpl.on('api.twilio.com', () => json({ sid: 'SM' }, 201));
  const { blind } = await setup();
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'loc1', location: { lat: 30.1, lng: 31.3, accuracy_m: 4, recorded_at: s.clock.t, source: 'glasses_gps' } } });
  assert.equal(r.data.emergency.location.lat, 30.1);
  s.clock.t += 2 * 60_000;
  const r2 = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'fall', idempotency_key: 'loc2', location: { lat: 0, lng: 0, recorded_at: s.clock.t } } });
  assert.equal(r2.data.emergency.location.lat, 30.1);
});

test('cancel stops pending retries and sends a cancellation', async () => {
  const sent = [];
  s.fetchImpl.on('fcm.googleapis.com', (u, init) => { sent.push(JSON.parse(init.body).message.data.kind); return json({ name: 'x' }); });
  s.fetchImpl.on('api.twilio.com', () => json({ sid: 'SM' }, 201));
  const { blind, guide } = await setup();
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'fall', idempotency_key: 'c1' } });
  await s.app.ctx.notifier.processDue();
  assert.equal((await s.call('POST', `/v1/emergencies/${r.data.emergency.id}/cancel`, { token: guide.token })).status, 403);
  const c = await s.call('POST', `/v1/emergencies/${r.data.emergency.id}/cancel`, { token: blind.token });
  assert.equal(c.data.emergency.status, 'cancelled');
  await s.app.ctx.notifier.processDue();
  assert.deepEqual(sent, ['alert', 'cancelled']);
});

test('guides only see emergencies of their own blind person', async () => {
  const { blind } = await setup({ withContact: false, withPush: false });
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'priv' } });
  const other = await s.linked();
  assert.equal((await s.call('GET', `/v1/emergencies/${r.data.emergency.id}`, { token: other.guide.token })).status, 404);
  assert.equal((await s.call('POST', `/v1/emergencies/${r.data.emergency.id}/ack`, { token: other.guide.token })).status, 404);
});

test('Twilio delivery webhook requires a valid signature and marks SMS delivered', async () => {
  s.fetchImpl.on('api.twilio.com', () => json({ sid: 'SM9' }, 201));
  s.fetchImpl.on('fcm.googleapis.com', () => json({ name: 'x' }));
  const { blind } = await setup();
  const r = await s.call('POST', '/v1/emergencies', { token: blind.token, body: { type: 'sos', idempotency_key: 'tw' } });
  await s.app.ctx.notifier.processDue();
  const sms = s.db.prepare(`SELECT id FROM notifications WHERE emergency_id = ? AND channel = 'sms'`).get(r.data.emergency.id);
  const path = `/v1/webhooks/twilio/status?n=${sms.id}`;
  const params = { MessageStatus: 'delivered', MessageSid: 'SM9' };
  const body = new URLSearchParams(params).toString();
  const bad = await s.call('POST', path, { raw: body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': 'nope' } });
  assert.equal(bad.status, 403);
  const sig = crypto.createHmac('sha1', 'twilio-token').update(`https://api.test${path}` + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');
  const ok = await s.call('POST', path, { raw: body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sig } });
  assert.equal(ok.status, 200);
  const e = (await s.call('GET', `/v1/emergencies/${r.data.emergency.id}`, { token: blind.token })).data.emergency;
  assert.equal(e.delivery, 'sms_delivered');
});
