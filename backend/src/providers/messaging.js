import crypto from 'node:crypto';
import { signRs256 } from '../lib/crypto.js';

/**
 * Outbound messaging providers. Each send returns
 *   { ok: true, ref }                      accepted by the provider (NOT proof of delivery)
 *   { ok: false, error, permanent: bool }  failed; permanent errors are not retried
 */

// ---------------- Firebase Cloud Messaging (HTTP v1) ----------------
export function createFcm(cfg, fetchImpl = fetch) {
  let cached = { token: null, exp: 0 };
  const configured = () => !!(cfg.fcm.projectId && cfg.fcm.clientEmail && cfg.fcm.privateKey);

  async function accessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (cached.token && cached.exp - 60 > now) return cached.token;
    const assertion = signRs256({
      iss: cfg.fcm.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }, cfg.fcm.privateKey);
    const res = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!res.ok) throw new Error(`FCM auth failed ${res.status}`);
    const d = await res.json();
    cached = { token: d.access_token, exp: now + (d.expires_in || 3600) };
    return cached.token;
  }

  /** Data-only, high-priority message: the app itself shows the full-screen alarm. */
  async function send(deviceToken, data) {
    if (!configured()) return { ok: false, error: 'fcm_not_configured', permanent: false };
    try {
      const token = await accessToken();
      const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${cfg.fcm.projectId}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v ?? '')])),
            android: { priority: 'HIGH', ttl: '3600s' },
          },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const d = await res.json();
        return { ok: true, ref: d.name };
      }
      const body = await res.text();
      const permanent = res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(body);
      return { ok: false, error: `fcm_${res.status}`, permanent, unregistered: /UNREGISTERED/.test(body) || res.status === 404 };
    } catch (e) {
      return { ok: false, error: `fcm_network: ${e.message}`, permanent: false };
    }
  }

  return { send, configured };
}

// ---------------- Twilio SMS ----------------
export function createTwilio(cfg, fetchImpl = fetch) {
  const configured = () => !!(cfg.twilio.sid && cfg.twilio.token && cfg.twilio.from);

  async function sendSms(to, body, statusCallback) {
    if (!configured()) return { ok: false, error: 'sms_not_configured', permanent: false };
    try {
      const params = new URLSearchParams({ To: to, From: cfg.twilio.from, Body: body });
      if (statusCallback) params.set('StatusCallback', statusCallback);
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${cfg.twilio.sid}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${cfg.twilio.sid}:${cfg.twilio.token}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
        signal: AbortSignal.timeout(10000),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, ref: d.sid };
      return { ok: false, error: `sms_${res.status}: ${d.message || ''}`, permanent: res.status === 400 };
    } catch (e) {
      return { ok: false, error: `sms_network: ${e.message}`, permanent: false };
    }
  }

  /** X-Twilio-Signature check: base64(HMAC-SHA1(authToken, url + sorted(key+value))). */
  function validSignature(url, params, signature) {
    if (!cfg.twilio.token || !signature) return false;
    const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
    const expected = crypto.createHmac('sha1', cfg.twilio.token).update(data).digest('base64');
    const a = Buffer.from(expected);
    const b = Buffer.from(String(signature));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  return { sendSms, validSignature, configured };
}

// ---------------- Email (SendGrid) ----------------
export function createEmail(cfg, fetchImpl = fetch, log = console) {
  async function send(to, subject, text) {
    if (!cfg.email.sendgridKey) {
      if (!cfg.isProd) {
        log.info?.(`[email:dev] to=${to} subject="${subject}" text="${text}"`);
        return { ok: true, ref: 'dev-log' };
      }
      return { ok: false, error: 'email_not_configured' };
    }
    const res = await fetchImpl('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.email.sendgridKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: { email: cfg.email.from },
        subject,
        content: [{ type: 'text/plain', value: text }],
      }),
    }).catch(() => null);
    return res && res.ok ? { ok: true } : { ok: false, error: `email_${res?.status ?? 'network'}` };
  }
  return { send };
}
