import { bad, num, oneOf, bool, str } from '../lib/http.js';

export function haversineM(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** UTC [start, end) of a calendar day in an IANA time zone. */
export function zonedDayRange(dateStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const offsetAt = (utcMs) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(utcMs)).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - utcMs;
  };
  const guess = Date.UTC(y, m - 1, d);
  const start = guess - offsetAt(guess - offsetAt(guess));
  const nextGuess = Date.UTC(y, m - 1, d + 1);
  const end = nextGuess - offsetAt(nextGuess - offsetAt(nextGuess));
  return [start, end];
}

export function summarize(points) {
  let distance = 0;
  let moving = 0;
  const good = points.filter((p) => p.accuracy_m == null || p.accuracy_m <= 100);
  for (let i = 1; i < good.length; i++) {
    const dm = haversineM(good[i - 1], good[i]);
    const dt = (good[i].recorded_at - good[i - 1].recorded_at) / 1000;
    if (dt <= 0) continue;
    const speed = dm / dt;
    if (speed > 50) continue; // > 180 km/h: GPS jump, ignore
    if (dm > Math.max(5, (good[i].accuracy_m ?? 10) * 0.5)) { distance += dm; moving += dt; }
  }
  return {
    points: points.length,
    first_at: points[0]?.recorded_at ?? null,
    last_at: points.at(-1)?.recorded_at ?? null,
    distance_m: Math.round(distance),
    moving_time_s: Math.round(moving),
  };
}

export function purgeExpiredLocations(db, now = Date.now()) {
  const rows = db.prepare('SELECT blind_id, retention_days FROM privacy').all();
  let removed = 0;
  for (const r of rows) removed += Number(db.prepare('DELETE FROM locations WHERE blind_id = ? AND recorded_at < ?').run(r.blind_id, now - r.retention_days * 86400_000).changes);
  return removed;
}

export default function registerLocation({ db, cfg, router, access, hub, now }) {
  /** Batch upload from the blind person's phone (GPS from glasses, phone GPS as fallback). */
  router.add('POST', '/v1/locations', async ({ body, user }) => {
    if (!Array.isArray(body.points) || !body.points.length || body.points.length > 500) throw bad('validation', 'points must be an array of 1-500 items');
    const t = now();
    const ins = db.prepare('INSERT INTO locations (blind_id, lat, lng, accuracy_m, source, recorded_at, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    let stored = 0;
    let latest = null;
    for (const p of body.points) {
      const lat = num(p, 'lat', { min: -90, max: 90 });
      const lng = num(p, 'lng', { min: -180, max: 180 });
      const acc = num(p, 'accuracy_m', { required: false, min: 0, max: 100000 });
      const src = oneOf(p, 'source', ['glasses_gps', 'phone_gps', 'phone_network']);
      const rec = num(p, 'recorded_at', { min: t - 7 * 86400_000, max: t + 120_000 });
      if (lat === 0 && lng === 0) continue; // NEO-6M without fix sometimes reports 0,0
      ins.run(user.id, lat, lng, acc ?? null, src, rec, t);
      stored++;
      if (!latest || rec > latest.recorded_at) latest = { lat, lng, accuracy_m: acc ?? null, source: src, recorded_at: rec };
    }
    if (latest && access.privacy(user.id).location_sharing) {
      hub.publish(access.guidesOf(user.id), 'location', { blind_id: user.id, ...latest, received_at: t });
    }
    return { stored };
  }, { role: 'blind', limit: 300_000 });

  /** Current / last known location. "live" only if recent AND the glasses or phone reported recently. */
  router.add('GET', '/v1/blind/:blindId/location', async ({ params, user }) => {
    const who = access.assertCanView(user, params.blindId);
    const priv = access.privacy(params.blindId);
    if (who === 'guide' && !priv.location_sharing) return { sharing_enabled: false, location: null };
    const row = db.prepare('SELECT lat, lng, accuracy_m, source, recorded_at, received_at FROM locations WHERE blind_id = ? ORDER BY recorded_at DESC LIMIT 1').get(params.blindId);
    if (!row) return { sharing_enabled: !!priv.location_sharing, location: null, state: 'never_received' };
    const ageS = Math.round((now() - row.recorded_at) / 1000);
    const device=db.prepare('SELECT last_seen,gps_fix FROM devices WHERE blind_id=?').get(params.blindId);
    const live = row.recorded_at<=now() && now()-row.recorded_at<cfg.liveWindowS*1000 && (!device || (!!device.gps_fix && now()-device.last_seen<90000));
    return { sharing_enabled: !!priv.location_sharing, location: row, age_s: ageS, state: live ? 'live' : 'last_known' };
  });

  router.add('GET', '/v1/blind/:blindId/history', async ({ params, query, user }) => {
    const who = access.assertCanView(user, params.blindId);
    const priv = access.privacy(params.blindId);
    if (who === 'guide' && (!priv.location_sharing || !priv.share_history)) return { sharing_enabled: false, points: [], summary: null };
    const date = str(query, 'date', { pattern: /^\d{4}-\d{2}-\d{2}$/, max: 10 });
    const tz = query.tz || 'Africa/Cairo';
    let range;
    try { range = zonedDayRange(date, tz); } catch { throw bad('validation', 'Unknown time zone'); }
    let points = db.prepare('SELECT lat, lng, accuracy_m, source, recorded_at FROM locations WHERE blind_id = ? AND recorded_at >= ? AND recorded_at < ? ORDER BY recorded_at').all(params.blindId, range[0], range[1]);
    const summary = summarize(points);
    if (points.length > 2000) { const step = Math.ceil(points.length / 2000); points = points.filter((_, i) => i % step === 0 || i === points.length - 1); }
    return { sharing_enabled: true, date, tz, points, summary, retention_days: priv.retention_days };
  });

  /** Days that have data (for the date picker). */
  router.add('GET', '/v1/blind/:blindId/history/days', async ({ params, query, user }) => {
    const who = access.assertCanView(user, params.blindId);
    const priv = access.privacy(params.blindId);
    if (who === 'guide' && (!priv.location_sharing || !priv.share_history)) return { days: [] };
    const tz = query.tz || 'Africa/Cairo';
    const rows = db.prepare('SELECT recorded_at FROM locations WHERE blind_id = ? ORDER BY recorded_at').all(params.blindId);
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    return { days: [...new Set(rows.map((r) => fmt.format(new Date(r.recorded_at))))].reverse() };
  });

  // ---- privacy controls (blind person only) ----
  router.add('GET', '/v1/me/privacy', async ({ user }) => access.privacy(user.id), { role: 'blind' });

  router.add('PUT', '/v1/me/privacy', async ({ body, user }) => {
    const sharing = bool(body, 'location_sharing');
    const history = bool(body, 'share_history');
    const days = num(body, 'retention_days', { required: false, min: 1, max: 365 });
    const cur = access.privacy(user.id);
    db.prepare(`INSERT INTO privacy (blind_id, location_sharing, share_history, retention_days) VALUES (?, ?, ?, ?)
      ON CONFLICT(blind_id) DO UPDATE SET location_sharing = excluded.location_sharing, share_history = excluded.share_history, retention_days = excluded.retention_days`)
      .run(user.id, sharing === undefined ? cur.location_sharing : +sharing, history === undefined ? cur.share_history : +history, days ?? cur.retention_days);
    const p = access.privacy(user.id);
    hub.publish(access.guidesOf(user.id), 'privacy', { blind_id: user.id, location_sharing: !!p.location_sharing, share_history: !!p.share_history });
    return p;
  }, { role: 'blind' });

  router.add('DELETE', '/v1/me/history', async ({ query, user }) => {
    const before = query.before ? Number(query.before) : now() + 1;
    const r = db.prepare('DELETE FROM locations WHERE blind_id = ? AND recorded_at < ?').run(user.id, before);
    return { deleted: Number(r.changes) };
  }, { role: 'blind' });

  /** Live stream (SSE). Guides receive location/emergency/device events for linked blind users; blind users receive link requests. */
  router.add('GET', '/v1/stream', async ({ res, user }) => {
    hub.subscribe(user.id, res);
    const expiry=setInterval(()=>{
      if(!db.prepare('SELECT 1 FROM refresh_tokens WHERE id=? AND revoked=0').get(user.sessionId)) res.end();
    },5000);
    const deadline=setTimeout(()=>res.end(),cfg.accessTtlS*1000);
    res.on('close',()=>{clearInterval(expiry);clearTimeout(deadline);});
    return undefined;
  });
}
