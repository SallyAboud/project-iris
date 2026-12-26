import {createGemini} from './providers/gemini.js';
import { Router, HttpError, sendJson, readJson, readBody, forbidden } from './lib/http.js';
import { verifyJwt } from './lib/crypto.js';
import { createClaude } from './providers/anthropic.js';
import { createAzureSpeech } from './providers/azureSpeech.js';
import { createGeocoder } from './providers/geocode.js';
import { createFcm, createTwilio, createEmail } from './providers/messaging.js';
import { createAiService } from './services/ai.js';
import { createEventHub } from './services/events.js';
import { createNotifier } from './services/notifier.js';
import registerAuth from './routes/auth.js';
import registerPairing from './routes/pairing.js';
import registerLocation from './routes/location.js';
import registerContacts from './routes/contacts.js';
import registerEmergency from './routes/emergency.js';
import registerAi from './routes/ai.js';
import registerDevice from './routes/device.js';

/**
 * Build the application. Everything external (fetch, clock) is injectable so tests can
 * run the real HTTP stack against fake providers.
 */
export function createApp({ db, cfg, fetchImpl = fetch, log = console, now = () => Date.now() }) {
  const claude = cfg.ai.geminiKey ? createGemini(cfg, fetchImpl) : createClaude(cfg, fetchImpl);
  const speech = createAzureSpeech(cfg, fetchImpl);
  const geo = createGeocoder(cfg, fetchImpl);
  const fcm = createFcm(cfg, fetchImpl);
  const twilio = createTwilio(cfg, fetchImpl);
  const email = createEmail(cfg, fetchImpl, log);
  const hub = createEventHub();
  const notifier = createNotifier({ db, fcm, twilio, cfg, hub, log, now });
  const ai = createAiService({ claude, cfg });

  const router = new Router();
  const rate = createRateLimiter(now);

  // ---- access helpers shared by routes ----
  const access = {
    /** Active guide ids linked to a blind user. */
    guidesOf: (blindId) => db.prepare(`SELECT guide_id FROM links WHERE blind_id = ? AND status = 'active'`).all(blindId).map((r) => r.guide_id),
    isActiveGuide: (guideId, blindId) => !!db.prepare(`SELECT 1 FROM links WHERE guide_id = ? AND blind_id = ? AND status = 'active'`).get(guideId, blindId),
    /** Blind user themself, or an actively linked guide. Throws otherwise (404 to avoid leaking existence). */
    assertCanView(user, blindId) {
      if (user.role === 'blind' && user.id === blindId) return 'self';
      if (user.role === 'guide' && access.isActiveGuide(user.id, blindId)) return 'guide';
      throw new HttpError(404, 'not_found', 'Not found');
    },
    assertGuideOf(user, blindId) {
      if (user.role !== 'guide') throw forbidden('Only the guide can do this');
      if (!access.isActiveGuide(user.id, blindId)) throw new HttpError(404, 'not_found', 'Not found');
    },
    privacy(blindId) {
      return db.prepare('SELECT * FROM privacy WHERE blind_id = ?').get(blindId) || { location_sharing: 1, share_history: 1, retention_days: cfg.defaultRetentionDays };
    },
  };

  const ctx = { db, cfg, router, access, ai, speech, geo, email, twilio, hub, notifier, rate, now, log };
  router.add('GET','/v1/mode',async()=>({simulation:cfg.simulation}),{auth:false});
  registerAuth(ctx);
  registerPairing(ctx);
  registerLocation(ctx);
  registerContacts(ctx);
  registerEmergency(ctx);
  registerAi(ctx);
  registerDevice(ctx);
  router.add('GET', '/health', async () => ({ ok: true, time: now() }), { auth: false });

  async function handler(req, res) {
    const url = new URL(req.url, 'http://local');
    try {
      const m = router.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, 'not_found', 'No such endpoint');
      if (m.methodNotAllowed) throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      const { route, params } = m;
      const opts = route.opts;
      let user = null;
      if (opts.auth !== false) {
        const h = req.headers.authorization || '';
        const claims = h.startsWith('Bearer ') ? verifyJwt(h.slice(7), cfg.jwtSecret) : null;
        if (!claims || claims.typ !== 'access') throw new HttpError(401, 'unauthorized', 'Sign in required');
        user = db.prepare('SELECT id, email, name, role, email_verified, language, phone FROM users WHERE id = ?').get(claims.sub);
        if (!user || !claims.sid || !db.prepare('SELECT 1 FROM refresh_tokens WHERE id=? AND user_id=? AND revoked=0 AND expires_at>?').get(claims.sid,user.id,now())) throw new HttpError(401, 'unauthorized', 'Sign in required');
        user.sessionId=claims.sid;
        if (opts.role && user.role !== opts.role) throw forbidden(`This action is for the ${opts.role === 'blind' ? 'blind person' : 'guide'} account`);
      }
      if (opts.rateLimit && !(cfg.isTest && !user)) { // tests share one IP; per-user limits stay on
        const [limit, windowS] = opts.rateLimit;
        const key = `${url.pathname.split('/').slice(0, 4).join('/')}:${user?.id || req.socket.remoteAddress}`;
        if (!rate.hit(key, limit, windowS)) throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait and try again.');
      }
      let body;
      let raw;
      if (opts.raw) raw = await readBody(req, opts.limit || 2_000_000);
      else if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        if (opts.form) body = Object.fromEntries(new URLSearchParams((await readBody(req, 100_000)).toString()));
        else body = await readJson(req, opts.limit || 200_000);
      }
      const query = Object.fromEntries(url.searchParams);
      const out = await route.handler({ req, res, params, query, user, body, raw, url });
      if (out === undefined) return; // handler wrote the response itself (SSE, binary)
      if (out && out.__status) return sendJson(res, out.__status, out.body);
      sendJson(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
      } else {
        log.error?.('[unhandled]', e);
        if (!res.headersSent) sendJson(res, 500, { error: { code: 'server_error', message: 'Something went wrong on the server' } });
        else res.end();
      }
    }
  }

  return { handler, ctx };
}

function createRateLimiter(now) {
  const buckets = new Map();
  return {
    hit(key, limit, windowS) {
      const t = now();
      const b = buckets.get(key);
      if (!b || t > b.reset) { buckets.set(key, { count: 1, reset: t + windowS * 1000 }); return true; }
      b.count++;
      if (buckets.size > 50_000) buckets.clear();
      return b.count <= limit;
    },
  };
}
