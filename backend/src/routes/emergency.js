import { HttpError, bad, str, oneOf, num, bool } from '../lib/http.js';
import { newId } from '../lib/crypto.js';
import { publicEmergency } from '../services/notifier.js';

const DUPLICATE_WINDOW_MS = 60_000;
const LOCATION_MAX_AGE_MS = 30 * 60_000; // older than this is reported but flagged

export default function registerEmergency({ db, cfg, router, access, notifier, hub, twilio, now }) {
  /**
   * Raised by the blind person's phone after a double press (SOS) or an un-cancelled fall countdown.
   * Idempotent: the phone retries with the same idempotency_key until it gets an answer.
   */
  router.add('POST', '/v1/emergencies', async ({ body, user }) => {
    const type = oneOf(body, 'type', ['sos', 'fall']);
    const key = str(body, 'idempotency_key', { max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
    const deviceOnline = bool(body, 'device_online');

    const same = db.prepare('SELECT id FROM emergencies WHERE blind_id = ? AND idempotency_key = ?').get(user.id, key);
    if (same) return { emergency: publicEmergency(db, same.id), duplicate: true };

    const recent = db.prepare(`SELECT id FROM emergencies WHERE blind_id = ? AND type = ? AND status = 'active' AND created_at > ? ORDER BY created_at DESC LIMIT 1`)
      .get(user.id, type, now() - DUPLICATE_WINDOW_MS);
    if (recent) return { emergency: publicEmergency(db, recent.id), duplicate: true };

    // Location: the one sent with the event if valid, else the latest stored point.
    let loc = null;
    const sharing=access.privacy(user.id).location_sharing;
    if (sharing && body.location && typeof body.location === 'object') {
      const l = body.location;
      const lat = num(l, 'lat', { min: -90, max: 90 });
      const lng = num(l, 'lng', { min: -180, max: 180 });
      if (!(lat === 0 && lng === 0)) {
        loc = { lat, lng, accuracy_m: num(l, 'accuracy_m', { required: false, min: 0, max: 100000 }) ?? null, recorded_at: num(l, 'recorded_at', { min: 0 }) };
        db.prepare('INSERT INTO locations (blind_id, lat, lng, accuracy_m, source, recorded_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(user.id, loc.lat, loc.lng, loc.accuracy_m, oneOf(l, 'source', ['glasses_gps', 'phone_gps', 'phone_network'], { required: false }) || 'phone_gps', loc.recorded_at, now());
      }
    }
    if (sharing && !loc) {
      const r = db.prepare('SELECT lat, lng, accuracy_m, recorded_at FROM locations WHERE blind_id = ? ORDER BY recorded_at DESC LIMIT 1').get(user.id);
      if (r) loc = r;
    }

    const id = newId();
    db.prepare(`INSERT INTO emergencies (id, blind_id, type, status, idempotency_key, lat, lng, accuracy_m, location_recorded_at, device_online, created_at)
      VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, user.id, type, key, loc?.lat ?? null, loc?.lng ?? null, loc?.accuracy_m ?? null, loc?.recorded_at ?? null, deviceOnline === undefined ? null : +deviceOnline, now());
    const e = db.prepare('SELECT * FROM emergencies WHERE id = ?').get(id);
    const queued = notifier.enqueue(e, 'alert');
    notifier.processDue().catch(() => {}); // first attempt immediately, retries on the timer
    const out = publicEmergency(db, id);
    out.location_stale = !!(loc && now() - loc.recorded_at > LOCATION_MAX_AGE_MS);
    return { __status: 201, body: { emergency: out, queued_notifications: queued, duplicate: false } };
  }, { role: 'blind' });

  router.add('GET', '/v1/emergencies/:id', async ({ params, user }) => {
    const e = db.prepare('SELECT blind_id FROM emergencies WHERE id = ?').get(params.id);
    if (!e) throw new HttpError(404, 'not_found', 'Not found');
    access.assertCanView(user, e.blind_id);
    return { emergency: publicEmergency(db, params.id) };
  });

  router.add('GET', '/v1/blind/:blindId/emergencies', async ({ params, query, user }) => {
    access.assertCanView(user, params.blindId);
    const limit = Math.min(Number(query.limit) || 50, 200);
    const before = Number(query.before) || now() + 1;
    const rows = db.prepare('SELECT id FROM emergencies WHERE blind_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?').all(params.blindId, before, limit);
    return { emergencies: rows.map((r) => publicEmergency(db, r.id)) };
  });

  /** Guide's app calls this when the alarm screen is shown (seen=false) or the guide taps "I'm on it" (seen=true). */
  router.add('POST', '/v1/emergencies/:id/ack', async ({ params, user }) => {
    const e = db.prepare('SELECT * FROM emergencies WHERE id = ?').get(params.id);
    if (!e) throw new HttpError(404, 'not_found', 'Not found');
    access.assertGuideOf(user, e.blind_id);
    db.prepare(`UPDATE notifications SET status = 'acknowledged', updated_at = ? WHERE emergency_id = ? AND recipient_kind = 'guide' AND recipient_id = ? AND kind = 'alert' AND status != 'acknowledged'`).run(now(), e.id, user.id);
    // Ensure an acknowledgement is recorded even if the alert arrived via the live stream only.
    if (!db.prepare(`SELECT 1 FROM notifications WHERE emergency_id = ? AND recipient_id = ? AND status = 'acknowledged'`).get(e.id, user.id)) {
      db.prepare(`INSERT INTO notifications (id, emergency_id, channel, recipient_kind, recipient_id, target, kind, status, attempts, next_attempt_at, updated_at) VALUES (?, ?, 'push', 'guide', ?, NULL, 'alert', 'acknowledged', 0, ?, ?)`).run(newId(), e.id, user.id, now(), now());
    }
    hub.publish([e.blind_id], 'emergency_ack', { emergency_id: e.id, guide_name: user.name });
    return { emergency: publicEmergency(db, e.id) };
  }, { role: 'guide' });

  router.add('POST', '/v1/emergencies/:id/cancel', async ({ params, user }) => {
    const e = db.prepare('SELECT * FROM emergencies WHERE id = ? AND blind_id = ?').get(params.id, user.id);
    if (!e) throw new HttpError(404, 'not_found', 'Not found');
    if (e.status !== 'active') return { emergency: publicEmergency(db, e.id) };
    db.prepare(`UPDATE emergencies SET status = 'cancelled', closed_at = ?, closed_by = ? WHERE id = ?`).run(now(), user.id, e.id);
    // Stop retries of unsent alerts, and tell everyone who may have received one.
    db.prepare(`UPDATE notifications SET status = 'failed', last_error = 'cancelled before sending', updated_at = ? WHERE emergency_id = ? AND status = 'pending'`).run(now(), e.id);
    notifier.enqueue({ ...e, status: 'cancelled' }, 'cancelled');
    notifier.processDue().catch(() => {});
    return { emergency: publicEmergency(db, e.id) };
  }, { role: 'blind' });

  router.add('POST', '/v1/emergencies/:id/resolve', async ({ params, user }) => {
    const e = db.prepare('SELECT * FROM emergencies WHERE id = ?').get(params.id);
    if (!e) throw new HttpError(404, 'not_found', 'Not found');
    access.assertGuideOf(user, e.blind_id);
    if (e.status === 'active') {
      db.prepare("UPDATE notifications SET status='failed',last_error='resolved',updated_at=? WHERE emergency_id=? AND status='pending'").run(now(),e.id);
      db.prepare(`UPDATE emergencies SET status = 'resolved', closed_at = ?, closed_by = ? WHERE id = ?`).run(now(), user.id, e.id);
      hub.publish([e.blind_id, ...access.guidesOf(e.blind_id)], 'emergency_resolved', { emergency_id: e.id, by: user.name });
    }
    return { emergency: publicEmergency(db, e.id) };
  }, { role: 'guide' });

  /** Twilio delivery receipts. Signature-checked; only moves status forward to delivered/failed. */
  router.add('POST', '/v1/webhooks/twilio/status', async ({ req, body, query }) => {
    const url = `${cfg.publicBaseUrl}${req.url}`;
    if (!twilio.validSignature(url, body, req.headers['x-twilio-signature'])) throw new HttpError(403, 'bad_signature', 'Invalid signature');
    const n = db.prepare('SELECT * FROM notifications WHERE id = ?').get(String(query.n || ''));
    if (!n || n.channel !== 'sms') return { ok: true };
    const s = body.MessageStatus;
    if (s === 'delivered') db.prepare(`UPDATE notifications SET status = 'delivered', updated_at = ? WHERE id = ?`).run(now(), n.id);
    else if (s === 'undelivered' || s === 'failed') db.prepare(`UPDATE notifications SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`).run(`twilio: ${s} ${body.ErrorCode || ''}`.trim(), now(), n.id);
    return { ok: true };
  }, { auth: false, form: true });
}
