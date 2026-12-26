import { str, num, bool, bad } from '../lib/http.js';

/**
 * Glasses status, relayed by the blind person's phone (the phone is the hub the glasses talk to).
 * Camera frames, microphone audio and AI conversations are NEVER stored or relayed to guides.
 */
export default function registerDevice({ db, router, access, hub, now }) {
  router.add('PUT','/v1/device/register',async({body,user})=>{
    const id=str(body,'device_id',{max:64,pattern:/^[A-Za-z0-9_-]+$/});
    db.prepare('INSERT OR REPLACE INTO registered_devices VALUES (?,?,?)').run(user.id,id,now());
    return {device_id:id};
  },{role:'blind',rateLimit:[20,600]});
  router.add('PUT', '/v1/device/status', async ({ body, user }) => {
    const s = {
      device_id: str(body, 'device_id', { required: false, max: 64 }) ?? null,
      main_online: bool(body, 'main_online') ?? false,
      cam_online: bool(body, 'cam_online') ?? false,
      gps_fix: bool(body, 'gps_fix') ?? false,
      battery_pct: num(body, 'battery_pct', { required: false, min: 0, max: 100 }) ?? null,
      phone_battery_pct: num(body, 'phone_battery_pct', { required: false, min: 0, max: 100 }) ?? null,
      wifi_rssi: num(body, 'wifi_rssi', { required: false, min: -127, max: 0 }) ?? null,
    };
    const sensors = body.sensors && typeof body.sensors === 'object' ? JSON.stringify(body.sensors) : null;
    const fw = body.firmware && typeof body.firmware === 'object' ? JSON.stringify(body.firmware) : null;
    if(sensors?.length>2000 || fw?.length>500) throw bad('validation','Status payload is too large');
    db.prepare(`INSERT INTO devices (blind_id, device_id, main_online, cam_online, gps_fix, battery_pct, phone_battery_pct, wifi_rssi, sensors_json, firmware_json, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(blind_id) DO UPDATE SET device_id = excluded.device_id, main_online = excluded.main_online, cam_online = excluded.cam_online,
        gps_fix = excluded.gps_fix, battery_pct = excluded.battery_pct, phone_battery_pct = excluded.phone_battery_pct, wifi_rssi = excluded.wifi_rssi,
        sensors_json = excluded.sensors_json, firmware_json = excluded.firmware_json, last_seen = excluded.last_seen`)
      .run(user.id, s.device_id, +s.main_online, +s.cam_online, +s.gps_fix, s.battery_pct, s.phone_battery_pct, s.wifi_rssi, sensors, fw, now());
    hub.publish(access.guidesOf(user.id), 'device', { blind_id: user.id, ...s, last_seen: now() });
    return { ok: true };
  }, { role: 'blind' });

  router.add('GET', '/v1/blind/:blindId/device', async ({ params, user }) => {
    access.assertCanView(user, params.blindId);
    const d = db.prepare('SELECT * FROM devices WHERE blind_id = ?').get(params.blindId);
    if (!d) return { device: null, phone_reachable: false };
    const age = now() - d.last_seen;
    // The phone reports every 30 s while running; > 90 s of silence means we do not know the state any more.
    const reachable = age < 90_000;
    return {
      phone_reachable: reachable,
      last_seen: d.last_seen,
      device: {
        device_id: d.device_id,
        main_online: reachable && !!d.main_online,
        cam_online: reachable && !!d.cam_online,
        gps_fix: reachable && !!d.gps_fix,
        battery_pct: d.battery_pct,
        phone_battery_pct: d.phone_battery_pct,
        wifi_rssi: d.wifi_rssi,
        sensors: d.sensors_json ? JSON.parse(d.sensors_json) : null,
        firmware: d.firmware_json ? JSON.parse(d.firmware_json) : null,
        values_are_last_reported: !reachable,
      },
    };
  });

  /** Guide dashboard in one call: who, where, device, emergency. */
  router.add('GET', '/v1/guide/dashboard', async ({ user }) => {
    hub.touch(user.id);
    const blinds = db.prepare(`SELECT u.id, u.name FROM links l JOIN users u ON u.id = l.blind_id WHERE l.guide_id = ? AND l.status = 'active'`).all(user.id);
    return {
      people: blinds.map((b) => {
        const priv = access.privacy(b.id);
        const loc = priv.location_sharing ? db.prepare('SELECT lat, lng, accuracy_m, source, recorded_at FROM locations WHERE blind_id = ? ORDER BY recorded_at DESC LIMIT 1').get(b.id) : null;
        const dev = db.prepare('SELECT * FROM devices WHERE blind_id = ?').get(b.id);
        const active = db.prepare(`SELECT id, type, created_at FROM emergencies WHERE blind_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`).get(b.id);
        const reachable = !!dev && now() - dev.last_seen < 90_000;
        return {
          blind: b,
          sharing_enabled: !!priv.location_sharing,
          location: loc ? { ...loc, state: now() >= loc.recorded_at && now() - loc.recorded_at < 60_000 && (!dev || (reachable && dev.gps_fix)) ? 'live' : 'last_known', age_s: Math.round((now() - loc.recorded_at) / 1000) } : null,
          device: dev ? { phone_reachable: reachable, glasses_online: reachable && !!dev.main_online, camera_online: reachable && !!dev.cam_online, gps_fix: reachable && !!dev.gps_fix, battery_pct: dev.battery_pct, last_seen: dev.last_seen } : null,
          active_emergency: active || null,
        };
      }),
    };
  }, { role: 'guide' });
}
