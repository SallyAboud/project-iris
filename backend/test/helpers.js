import http from 'node:http';
import crypto from 'node:crypto';
import { buildConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

/** Fake outside world: every outbound HTTP call is answered by a stub and recorded. */
export function fakeFetch() {
  const calls = [];
  const stubs = [];
  const f = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    const s = stubs.find((x) => x.match(u));
    if (!s) return new Response('no stub', { status: 599 });
    return s.reply(u, init);
  };
  f.calls = calls;
  f.on = (match, reply) => { stubs.unshift({ match: typeof match === 'string' ? (u) => u.includes(match) : match, reply }); };
  return f;
}

export const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export async function startTestServer(envOverrides = {}) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cfg = buildConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-12345',
    PUBLIC_BASE_URL: 'https://api.test',
    ANTHROPIC_API_KEY: 'test-ant',
    AZURE_SPEECH_KEY: 'test-az',
    FCM_PROJECT_ID: 'proj',
    FCM_CLIENT_EMAIL: 'svc@proj.iam.gserviceaccount.com',
    FCM_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    TWILIO_ACCOUNT_SID: 'AC123',
    TWILIO_AUTH_TOKEN: 'twilio-token',
    TWILIO_FROM_NUMBER: '+15550001111',
    ...envOverrides,
  });
  const db = openDb(':memory:');
  const fetchImpl = fakeFetch();
  fetchImpl.on('oauth2.googleapis.com/token', () => json({ access_token: 'g-token', expires_in: 3600 }));
  const clock = { t: Date.UTC(2026, 11, 21, 10, 0, 0) };
  const emails = [];
  const log = { info: (m) => emails.push(m), warn: () => {}, error: (...a) => console.error(...a) };
  const app = createApp({ db, cfg, fetchImpl, log, now: () => clock.t });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { token, body, raw, headers = {} } = {}) {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    let payload;
    if (raw) payload = raw;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + path, { method, headers: h, body: payload });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }

  /** Last emailed 6-digit code for an address (dev email log). */
  const lastCode = (email) => {
    const m = [...emails].reverse().find((e) => e.includes(`to=${email}`));
    return m?.match(/code is ([\d ]+)\./)?.[1].replace(/ /g, '');
  };

  async function user(role, email, { verify = true, name } = {}) {
    const r = await call('POST', '/v1/auth/register', { body: { email, password: 'correct horse battery', name: name || role, role } });
    if (r.status !== 201) throw new Error(JSON.stringify(r.data));
    if (verify) await call('POST', '/v1/auth/verify-email', { token: r.data.access_token, body: { code: lastCode(email) } });
    return { token: r.data.access_token, refresh: r.data.refresh_token, id: r.data.user.id };
  }

  async function linked() {
    const blind = await user('blind', `b${Math.random()}@t.io`, { name: 'Ahmed' });
    const guide = await user('guide', `g${Math.random()}@t.io`, { name: 'Mona' });
    const code = (await call('POST', '/v1/pairing/codes', { token: blind.token })).data.code;
    const link = (await call('POST', '/v1/pairing/redeem', { token: guide.token, body: { code } })).data.link;
    await call('POST', `/v1/links/${link.id}/confirm`, { token: blind.token, body: { accept: true } });
    return { blind, guide, linkId: link.id };
  }

  return { base, call, db, cfg, fetchImpl, clock, app, emails, lastCode, user, linked, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
