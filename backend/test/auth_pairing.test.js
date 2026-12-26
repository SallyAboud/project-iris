import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

let s;
before(async () => { s = await startTestServer(); });
after(async () => { await s.close(); });

test('register, duplicate email, login, wrong password', async () => {
  const r = await s.call('POST', '/v1/auth/register', { body: { email: 'A@x.io', password: 'correct horse battery', name: 'A', role: 'blind' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.user.email, 'a@x.io');
  assert.equal(r.data.user.email_verified, false);
  const dup = await s.call('POST', '/v1/auth/register', { body: { email: 'a@x.io', password: 'correct horse battery', name: 'A', role: 'guide' } });
  assert.equal(dup.status, 409);
  const bad = await s.call('POST', '/v1/auth/login', { body: { email: 'a@x.io', password: 'nope-nope' } });
  assert.equal(bad.status, 401);
  const ok = await s.call('POST', '/v1/auth/login', { body: { email: 'a@x.io', password: 'correct horse battery' } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.access_token);
});

test('weak password and bad role are rejected', async () => {
  assert.equal((await s.call('POST', '/v1/auth/register', { body: { email: 'w@x.io', password: '1234', name: 'W', role: 'blind' } })).status, 400);
  assert.equal((await s.call('POST', '/v1/auth/register', { body: { email: 'w@x.io', password: 'longenough pass', name: 'W', role: 'admin' } })).status, 400);
});

test('email verification code: wrong code counted, right code verifies', async () => {
  const r = await s.call('POST', '/v1/auth/register', { body: { email: 'v@x.io', password: 'correct horse battery', name: 'V', role: 'guide' } });
  const token = r.data.access_token;
  assert.equal((await s.call('POST', '/v1/auth/verify-email', { token, body: { code: '000000' } })).status, 400);
  const ok = await s.call('POST', '/v1/auth/verify-email', { token, body: { code: s.lastCode('v@x.io') } });
  assert.equal(ok.status, 200);
  assert.equal((await s.call('GET', '/v1/me', { token })).data.user.email_verified, true);
});

test('refresh tokens rotate and reuse revokes the family', async () => {
  const u = await s.user('guide', 'r@x.io');
  const r1 = await s.call('POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } });
  assert.equal(r1.status, 200);
  const reuse = await s.call('POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } });
  assert.equal(reuse.status, 401);
  const r2 = await s.call('POST', '/v1/auth/refresh', { body: { refresh_token: r1.data.refresh_token } });
  assert.equal(r2.status, 401, 'new token also revoked after reuse was detected');
});

test('password reset flow does not reveal accounts and revokes sessions', async () => {
  const u = await s.user('blind', 'p@x.io');
  assert.equal((await s.call('POST', '/v1/auth/password/forgot', { body: { email: 'nobody@x.io' } })).status, 200);
  assert.equal((await s.call('POST', '/v1/auth/password/forgot', { body: { email: 'p@x.io' } })).status, 200);
  const code = s.lastCode('p@x.io');
  const r = await s.call('POST', '/v1/auth/password/reset', { body: { email: 'p@x.io', code, new_password: 'a brand new password' } });
  assert.equal(r.status, 200);
  assert.equal((await s.call('POST', '/v1/auth/refresh', { body: { refresh_token: u.refresh } })).status, 401);
  assert.equal((await s.call('POST', '/v1/auth/login', { body: { email: 'p@x.io', password: 'a brand new password' } })).status, 200);
});

test('no token / bad token -> 401', async () => {
  assert.equal((await s.call('GET', '/v1/me')).status, 401);
  assert.equal((await s.call('GET', '/v1/me', { token: 'x.y.z' })).status, 401);
});

test('pairing requires verified email on both sides', async () => {
  const b = await s.user('blind', 'ub@x.io', { verify: false });
  assert.equal((await s.call('POST', '/v1/pairing/codes', { token: b.token })).status, 403);
});

test('roles: guide cannot create pairing codes, blind cannot redeem', async () => {
  const b = await s.user('blind', 'rb@x.io');
  const g = await s.user('guide', 'rg@x.io');
  assert.equal((await s.call('POST', '/v1/pairing/codes', { token: g.token })).status, 403);
  const code = (await s.call('POST', '/v1/pairing/codes', { token: b.token })).data.code;
  assert.equal((await s.call('POST', '/v1/pairing/redeem', { token: b.token, body: { code } })).status, 403);
});

test('full pairing: code -> pending -> blind accepts -> active; code is single use', async () => {
  const b = await s.user('blind', 'pb@x.io');
  const g = await s.user('guide', 'pg@x.io');
  const g2 = await s.user('guide', 'pg2@x.io');
  const c = await s.call('POST', '/v1/pairing/codes', { token: b.token });
  assert.equal(c.status, 200);
  assert.match(c.data.code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  const red = await s.call('POST', '/v1/pairing/redeem', { token: g.token, body: { code: c.data.code.toLowerCase().replace('-', ' ') } });
  assert.equal(red.status, 201);
  assert.equal(red.data.link.status, 'pending');
  // pending guide cannot see anything yet
  assert.equal((await s.call('GET', `/v1/blind/${b.id}/location`, { token: g.token })).status, 404);
  // code already used
  assert.equal((await s.call('POST', '/v1/pairing/redeem', { token: g2.token, body: { code: c.data.code } })).status, 400);
  const conf = await s.call('POST', `/v1/links/${red.data.link.id}/confirm`, { token: b.token, body: { accept: true } });
  assert.equal(conf.data.link.status, 'active');
  assert.equal((await s.call('GET', `/v1/blind/${b.id}/location`, { token: g.token })).status, 200);
});

test('blind can reject a pairing request', async () => {
  const b = await s.user('blind', 'jb@x.io');
  const g = await s.user('guide', 'jg@x.io');
  const code = (await s.call('POST', '/v1/pairing/codes', { token: b.token })).data.code;
  const link = (await s.call('POST', '/v1/pairing/redeem', { token: g.token, body: { code } })).data.link;
  const r = await s.call('POST', `/v1/links/${link.id}/confirm`, { token: b.token, body: { accept: false } });
  assert.equal(r.data.link.status, 'revoked');
  assert.equal((await s.call('GET', `/v1/blind/${b.id}/location`, { token: g.token })).status, 404);
});

test('expired pairing code is rejected', async () => {
  const b = await s.user('blind', 'eb@x.io');
  const g = await s.user('guide', 'eg@x.io');
  const code = (await s.call('POST', '/v1/pairing/codes', { token: b.token })).data.code;
  s.clock.t += 11 * 60_000;
  assert.equal((await s.call('POST', '/v1/pairing/redeem', { token: g.token, body: { code } })).status, 400);
});

test('guessing codes is rate limited', async () => {
  const g = await s.user('guide', 'brute@x.io');
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await s.call('POST', '/v1/pairing/redeem', { token: g.token, body: { code: 'AAAA-AAAA' } })).status);
  assert.ok(statuses.includes(429));
});

test('unrelated guide gets 404, unlink removes access, reconnect works', async () => {
  const { blind, guide, linkId } = await s.linked();
  const stranger = await s.user('guide', 'stranger@x.io');
  assert.equal((await s.call('GET', `/v1/blind/${blind.id}/location`, { token: stranger.token })).status, 404);
  assert.equal((await s.call('GET', `/v1/blind/${blind.id}/contacts`, { token: stranger.token })).status, 404);
  assert.equal((await s.call('DELETE', `/v1/links/${linkId}`, { token: guide.token })).status, 200);
  assert.equal((await s.call('GET', `/v1/blind/${blind.id}/location`, { token: guide.token })).status, 404);
  const code = (await s.call('POST', '/v1/pairing/codes', { token: blind.token })).data.code;
  const link = (await s.call('POST', '/v1/pairing/redeem', { token: guide.token, body: { code } })).data.link;
  await s.call('POST', `/v1/links/${link.id}/confirm`, { token: blind.token, body: { accept: true } });
  assert.equal((await s.call('GET', `/v1/blind/${blind.id}/location`, { token: guide.token })).status, 200);
});
