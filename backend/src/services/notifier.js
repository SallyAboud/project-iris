import { newId } from '../lib/crypto.js';

const BACKOFF_S = [5, 15, 45, 120, 300, 600];
export const MAX_ATTEMPTS = BACKOFF_S.length;

export function mapsLink(lat, lng) {
  return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

/**
 * Emergency notification fan-out with retries.
 * Status meaning (never overstated):
 *   pending           queued, not yet handed to a provider
 *   sent_to_provider  FCM/Twilio accepted it — NOT proof the person got it
 *   delivered         Twilio delivery receipt for SMS
 *   acknowledged      the guide's app confirmed it showed the alarm / guide pressed "I'm on it"
 *   failed            gave up after retries or permanent error
 */
export function createNotifier({ db, fcm, twilio, cfg, hub, log = console, now = () => Date.now() }) {
  let timer = null;
  let running = false;

  function activeGuides(blindId) {
    return db.prepare(`SELECT u.id, u.name FROM links l JOIN users u ON u.id = l.guide_id WHERE l.blind_id = ? AND l.status = 'active'`).all(blindId);
  }

  function enqueue(emergency, kind = 'alert') {
    const t = now();
    const ins = db.prepare(`INSERT INTO notifications (id, emergency_id, channel, recipient_kind, recipient_id, target, kind, status, attempts, next_attempt_at, last_error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`);
    let count = 0;
    for (const g of activeGuides(emergency.blind_id)) {
      const tokens = db.prepare('SELECT token FROM push_tokens WHERE user_id = ?').all(g.id);
      if (!tokens.length) {
        ins.run(newId(), emergency.id, 'push', 'guide', g.id, null, kind, 'failed', t, 'guide has no registered device', t);
      }
      for (const { token } of tokens) { ins.run(newId(), emergency.id, 'push', 'guide', g.id, token, kind, 'pending', t, null, t); count++; }
    }
    const contacts = db.prepare('SELECT id, phone FROM contacts WHERE blind_id = ? AND notify_sms = 1 AND verified=1').all(emergency.blind_id);
    for (const c of contacts) { ins.run(newId(), emergency.id, 'sms', 'contact', c.id, c.phone, kind, 'pending', t, null, t); count++; }

    // Live stream to guides whose app is open right now (in addition to push).
    hub?.publish(activeGuides(emergency.blind_id).map((g) => g.id), 'emergency', { kind, emergency: publicEmergency(db, emergency.id) });
    return count;
  }

  function smsText(e, blindName, kind) {
    const when = new Date(e.created_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    if (kind === 'cancelled') return `Update: ${blindName}'s ${e.type === 'fall' ? 'fall alert' : 'SOS'} was cancelled by them. No action needed.`;
    if (kind === 'resolved') return `Update: ${blindName}'s emergency was marked resolved by their guide.`;
    const what = e.type === 'fall' ? 'may have fallen (possible fall alert)' : 'activated SOS';
    let loc = 'Location unavailable.';
    if (e.lat != null) {
      const ageMin = Math.max(0, Math.round((e.created_at - e.location_recorded_at) / 60000));
      loc = `Location: ${mapsLink(e.lat, e.lng)} (${e.accuracy_m==null?'accuracy unknown':'accuracy ~'+Math.round(e.accuracy_m)+' m'}${ageMin > 1 ? `, recorded ${ageMin} min before the alert` : ''})`;
    }
    return `EMERGENCY: ${blindName} ${what} at ${when}. ${loc}`;
  }

  async function sendOne(n) {
    const e = db.prepare('SELECT * FROM emergencies WHERE id = ?').get(n.emergency_id);
    if (!e) return { ok: false, error: 'emergency missing', permanent: true };
    if(n.channel==='push' && (!activeGuides(e.blind_id).some(g=>g.id===n.recipient_id) ||
      !db.prepare('SELECT 1 FROM push_tokens WHERE user_id=? AND token=?').get(n.recipient_id,n.target)))
      return {ok:false,permanent:true,error:'guide or device removed'};
    if(n.channel==='sms'&&!db.prepare('SELECT 1 FROM contacts WHERE id=? AND phone=? AND verified=1 AND notify_sms=1').get(n.recipient_id,n.target))
      return {ok:false,permanent:true,error:'contact changed'};
    if(!db.prepare('SELECT location_sharing FROM privacy WHERE blind_id=?').get(e.blind_id)?.location_sharing)e.lat=e.lng=null;
    const blind = db.prepare('SELECT name FROM users WHERE id = ?').get(e.blind_id);
    if (n.channel === 'push') {
      const r = await fcm.send(n.target, {
        type: 'emergency',
        kind: n.kind,
        emergency_id: e.id,
        event_type: e.type,
        blind_id: e.blind_id,
        blind_name: blind?.name,
        lat: e.lat, lng: e.lng, accuracy_m: e.accuracy_m,
        location_recorded_at: e.location_recorded_at,
        created_at: e.created_at,
        device_online: e.device_online,
      });
      if (r.unregistered) db.prepare('DELETE FROM push_tokens WHERE token = ?').run(n.target);
      return r;
    }
    const cb = `${cfg.publicBaseUrl}/v1/webhooks/twilio/status?n=${n.id}`;
    return twilio.sendSms(n.target, smsText(e, blind?.name || 'The person you assist', n.kind), cb);
  }

  async function processDue() {
    if (running) return 0;
    running = true;
    try {
      const due = db.prepare(`SELECT * FROM notifications WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY kind = 'alert' DESC, next_attempt_at LIMIT 50`).all(now());
      await Promise.all(due.map(async (n) => {
        const r = await sendOne(n);
        const attempts = n.attempts + 1;
        const t = now();
        if (r.ok) {
          db.prepare(`UPDATE notifications SET status = 'sent_to_provider', attempts = ?, provider_ref = ?, last_error = NULL, updated_at = ? WHERE id = ? AND status = 'pending'`).run(attempts, r.ref ?? null, t, n.id);
        } else if (r.permanent || attempts >= MAX_ATTEMPTS) {
          db.prepare(`UPDATE notifications SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ? AND status='pending'`).run(attempts, r.error, t, n.id);
          log.warn?.(`[notify] gave up ${n.channel} ${n.id}: ${r.error}`);
        } else {
          db.prepare(`UPDATE notifications SET attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status='pending'`).run(attempts, r.error, t + BACKOFF_S[attempts - 1] * 1000, t, n.id);
        }
      }));
      return due.length;
    } finally {
      running = false;
    }
  }

  function start(intervalMs = 2000) {
    if (timer) return;
    timer = setInterval(() => processDue().catch((e) => log.error?.('[notify]', e)), intervalMs);
    timer.unref?.();
  }
  function stop() { clearInterval(timer); timer = null; }

  return { enqueue, processDue, start, stop, smsText };
}

/** Emergency + honest delivery summary, as returned by the API. */
export function publicEmergency(db, id) {
  const e = db.prepare('SELECT * FROM emergencies WHERE id = ?').get(id);
  if (!e) return null;
  const notes = db.prepare('SELECT id, channel, recipient_kind, recipient_id, kind, status, attempts, last_error, updated_at FROM notifications WHERE emergency_id = ? ORDER BY updated_at').all(id);
  const alerts = notes.filter((n) => n.kind === 'alert');
  const guideAck = alerts.some((n) => n.recipient_kind === 'guide' && n.status === 'acknowledged');
  const anyAccepted = alerts.some((n) => ['sent_to_provider', 'delivered', 'acknowledged'].includes(n.status));
  const anyPending = alerts.some((n) => n.status === 'pending');
  let delivery;
  if (guideAck) delivery = 'guide_acknowledged';
  else if (alerts.some((n) => n.status === 'delivered')) delivery = 'sms_delivered';
  else if (anyAccepted) delivery = 'sent_not_confirmed';
  else if (anyPending) delivery = 'sending';
  else if (alerts.length) delivery = 'failed';
  else delivery = 'no_recipients';
  return {
    id: e.id,
    blind_id: e.blind_id,
    type: e.type,
    status: e.status,
    created_at: e.created_at,
    closed_at: e.closed_at,
    location: e.lat != null ? { lat: e.lat, lng: e.lng, accuracy_m: e.accuracy_m, recorded_at: e.location_recorded_at, maps_url: mapsLink(e.lat, e.lng) } : null,
    device_online: e.device_online === null ? null : !!e.device_online,
    delivery,
    notifications: notes,
  };
}
