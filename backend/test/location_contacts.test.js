import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { zonedDayRange, summarize, haversineM, purgeExpiredLocations } from '../src/routes/location.js';

let s;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

test('zonedDayRange handles Cairo (UTC+2 in winter)', () => {
  const [a, b] = zonedDayRange('2026-12-21', 'Africa/Cairo');
  assert.equal(new Date(a).toISOString(), '2026-12-20T22:00:00.000Z');
  assert.equal(new Date(b).toISOString(), '2026-12-21T22:00:00.000Z');
});

test('summarize ignores GPS jumps and jitter', () => {
  const t = 0;
  const pts = [
    { lat: 30.0444, lng: 31.2357, accuracy_m: 5, recorded_at: t },
    { lat: 30.0453, lng: 31.2357, accuracy_m: 5, recorded_at: t + 60_000 }, // ~100 m
    { lat: 31.0, lng: 31.2357, accuracy_m: 5, recorded_at: t + 61_000 },   // jump, ignored
    { lat: 30.0453, lng: 31.23571, accuracy_m: 5, recorded_at: t + 120_000 }, // jitter
  ];
  const r = summarize(pts);
  assert.ok(r.distance_m > 90 && r.distance_m < 115, String(r.distance_m));
  assert.equal(r.points, 4);
  assert.ok(Math.abs(haversineM(pts[0], pts[1]) - 100) < 2);
});

test('location upload; live vs last known; guide sees it', async () => {
  const { blind, guide } = await s.linked();
  const t = s.clock.t;
  const up = await s.call('POST', '/v1/locations', { token: blind.token, body: { points: [
    { lat: 30.0444, lng: 31.2357, accuracy_m: 8, source: 'glasses_gps', recorded_at: t - 5000 },
    { lat: 0, lng: 0, source: 'glasses_gps', recorded_at: t }, // no-fix placeholder dropped
  ] } });
  assert.equal(up.data.stored, 1);
  let r = await s.call('GET', `/v1/blind/${blind.id}/location`, { token: guide.token });
  assert.equal(r.data.state, 'live');
  assert.equal(r.data.location.lat, 30.0444);
  s.clock.t += 5 * 60_000;
  r = await s.call('GET', `/v1/blind/${blind.id}/location`, { token: guide.token });
  assert.equal(r.data.state, 'last_known', 'an old point must never be shown as live');
  assert.ok(r.data.age_s >= 300);
});

test('guide cannot upload locations; invalid coordinates rejected', async () => {
  const { blind, guide } = await s.linked();
  assert.equal((await s.call('POST', '/v1/locations', { token: guide.token, body: { points: [{ lat: 1, lng: 1, source: 'phone_gps', recorded_at: s.clock.t }] } })).status, 403);
  assert.equal((await s.call('POST', '/v1/locations', { token: blind.token, body: { points: [{ lat: 99, lng: 1, source: 'phone_gps', recorded_at: s.clock.t }] } })).status, 400);
});

test('history by date, privacy switch hides it from the guide, blind can delete', async () => {
  const { blind, guide } = await s.linked();
  const [dayStart] = zonedDayRange('2026-12-21', 'Africa/Cairo');
  const pts = Array.from({ length: 5 }, (_, i) => ({ lat: 30.04 + i * 0.001, lng: 31.23, accuracy_m: 6, source: 'glasses_gps', recorded_at: dayStart + 3600_000 + i * 60_000 }));
  await s.call('POST', '/v1/locations', { token: blind.token, body: { points: pts } });
  let h = await s.call('GET', `/v1/blind/${blind.id}/history?date=2026-12-21&tz=Africa/Cairo`, { token: guide.token });
  assert.equal(h.data.points.length, 5);
  assert.ok(h.data.summary.distance_m > 400);
  const days = await s.call('GET', `/v1/blind/${blind.id}/history/days?tz=Africa/Cairo`, { token: guide.token });
  assert.ok(days.data.days.includes('2026-12-21'));

  await s.call('PUT', '/v1/me/privacy', { token: blind.token, body: { location_sharing: false } });
  h = await s.call('GET', `/v1/blind/${blind.id}/history?date=2026-12-21`, { token: guide.token });
  assert.equal(h.data.sharing_enabled, false);
  assert.equal(h.data.points.length, 0);
  const live = await s.call('GET', `/v1/blind/${blind.id}/location`, { token: guide.token });
  assert.equal(live.data.location, null);
  // the blind person still sees their own history
  assert.equal((await s.call('GET', `/v1/blind/${blind.id}/history?date=2026-12-21`, { token: blind.token })).data.points.length, 5);
  // guide cannot change privacy
  assert.equal((await s.call('PUT', '/v1/me/privacy', { token: guide.token, body: { location_sharing: true } })).status, 403);
  const del = await s.call('DELETE', '/v1/me/history', { token: blind.token });
  assert.equal(del.data.deleted, 5);
});

test('retention purge removes points older than retention_days', async () => {
  const { blind } = await s.linked();
  await s.call('PUT', '/v1/me/privacy', { token: blind.token, body: { retention_days: 7 } });
  await s.call('POST', '/v1/locations', { token: blind.token, body: { points: [
    { lat: 30, lng: 31, source: 'phone_gps', recorded_at: s.clock.t - 6 * 86400_000 },
    { lat: 30, lng: 31, source: 'phone_gps', recorded_at: s.clock.t - 1000 },
  ] } });
  purgeExpiredLocations(s.db, s.clock.t + 2 * 86400_000);
  const n = s.db.prepare('SELECT COUNT(*) c FROM locations WHERE blind_id = ?').get(blind.id).c;
  assert.equal(n, 1);
});

test('emergency contacts: guide manages, blind reads names only and cannot edit', async () => {
  const { blind, guide } = await s.linked();
  const add = await s.call('POST', `/v1/blind/${blind.id}/contacts`, { token: guide.token, body: { name: 'Dad', phone: '+201001234567', relation: 'father' } });
  assert.equal(add.status, 201);
  assert.equal(add.data.contact.is_primary, true, 'first contact becomes primary');
  const add2 = await s.call('POST', `/v1/blind/${blind.id}/contacts`, { token: guide.token, body: { name: 'Sister', phone: '+201009999999', is_primary: true } });
  const list = await s.call('GET', `/v1/blind/${blind.id}/contacts`, { token: guide.token });
  assert.equal(list.data.contacts[0].name, 'Sister');
  assert.equal(list.data.contacts.filter((c) => c.is_primary).length, 1);

  const blindView = await s.call('GET', `/v1/blind/${blind.id}/contacts`, { token: blind.token });
  assert.equal(blindView.data.contacts.length, 2);
  assert.equal(blindView.data.contacts[0].phone, undefined, 'blind view has no phone numbers');
  assert.equal((await s.call('POST', `/v1/blind/${blind.id}/contacts`, { token: blind.token, body: { name: 'X', phone: '+201000000000' } })).status, 403);
  assert.equal((await s.call('DELETE', `/v1/blind/${blind.id}/contacts/${add.data.contact.id}`, { token: blind.token })).status, 403);

  assert.equal((await s.call('POST', `/v1/blind/${blind.id}/contacts`, { token: guide.token, body: { name: 'Bad', phone: '0100123' } })).status, 400);
  const edit = await s.call('PATCH', `/v1/blind/${blind.id}/contacts/${add.data.contact.id}`, { token: guide.token, body: { phone: '+201002222222' } });
  assert.equal(edit.data.contact.phone, '+201002222222');
  assert.equal((await s.call('DELETE', `/v1/blind/${blind.id}/contacts/${add2.data.contact.id}`, { token: guide.token })).status, 200);
  const after = await s.call('GET', `/v1/blind/${blind.id}/contacts`, { token: guide.token });
  assert.equal(after.data.contacts.length, 1);
  assert.equal(after.data.contacts[0].is_primary, true, 'primary moves to the remaining contact');
});

test('contact verification by SMS code', async () => {
  const { blind, guide } = await s.linked();
  let sentBody = '';
  s.fetchImpl.on('api.twilio.com', (u, init) => { sentBody = init.body.toString(); return new Response(JSON.stringify({ sid: 'SM1' }), { status: 201 }); });
  const c = (await s.call('POST', `/v1/blind/${blind.id}/contacts`, { token: guide.token, body: { name: 'Mom', phone: '+201001112223' } })).data.contact;
  const v = await s.call('POST', `/v1/blind/${blind.id}/contacts/${c.id}/verify`, { token: guide.token });
  assert.equal(v.status, 200);
  const code = new URLSearchParams(sentBody).get('Body').match(/code: (\d{6})/)[1];
  assert.equal((await s.call('POST', `/v1/blind/${blind.id}/contacts/${c.id}/verify/confirm`, { token: guide.token, body: { code: '111111' } })).status, 400);
  const ok = await s.call('POST', `/v1/blind/${blind.id}/contacts/${c.id}/verify/confirm`, { token: guide.token, body: { code } });
  assert.equal(ok.data.contact.verified, true);
});
