import { HttpError, bad, forbidden, str, bool } from '../lib/http.js';
import { pairingCode, normalizePairingCode, sha256, newId } from '../lib/crypto.js';

const CODE_TTL_MS = 10 * 60_000;
const MAX_GUIDES = 5;

/**
 * Pairing = combined method (Option C):
 *  1. Blind person (verified email) asks for an 8-character code; the app reads it aloud.
 *  2. Guide (verified email) types the code -> link becomes "pending".
 *  3. Blind person hears "<guide name> wants to become your guide. Accept?" and confirms -> "active".
 * The code is single-use, expires in 10 minutes, is stored hashed, and guide attempts are rate limited.
 * Step 3 stops someone who overheard the code from silently linking.
 */
export default function registerPairing({ db, router, now, hub, access }) {
  const requireVerified = (user) => {
    if (!user.email_verified) throw new HttpError(403, 'email_not_verified', 'Verify your email before linking accounts');
  };

  router.add('POST', '/v1/pairing/codes', async ({ user }) => {
    requireVerified(user);
    const activeCount = db.prepare(`SELECT COUNT(*) c FROM links WHERE blind_id = ? AND status IN ('active','pending')`).get(user.id).c;
    if (activeCount >= MAX_GUIDES) throw bad('too_many_guides', `You can have up to ${MAX_GUIDES} guides`);
    db.prepare('UPDATE pairing_codes SET used_at = ? WHERE blind_id = ? AND used_at IS NULL').run(now(), user.id);
    const code = pairingCode();
    const expires = now() + CODE_TTL_MS;
    db.prepare('INSERT INTO pairing_codes (id, blind_id, code_hash, expires_at) VALUES (?, ?, ?, ?)').run(newId(), user.id, sha256(normalizePairingCode(code)), expires);
    return { code, expires_at: expires, spoken: code.replace('-', '').split('').join(' ') };
  }, { role: 'blind', rateLimit: [10, 3600] });

  router.add('POST', '/v1/pairing/redeem', async ({ body, user }) => {
    requireVerified(user);
    const code = normalizePairingCode(str(body, 'code', { max: 20 }));
    if (code.length !== 8) throw bad('code_invalid', 'The code is wrong or expired');
    const row = db.prepare('SELECT * FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL').get(sha256(code));
    if (!row || row.expires_at < now()) throw bad('code_invalid', 'The code is wrong or expired');
    const existing = db.prepare(`SELECT * FROM links WHERE blind_id = ? AND guide_id = ? AND status IN ('active','pending')`).get(row.blind_id, user.id);
    if (existing) throw new HttpError(409, 'already_linked', existing.status === 'active' ? 'You are already this person\'s guide' : 'Waiting for the blind person to accept');
    db.prepare('UPDATE pairing_codes SET used_at = ? WHERE id = ?').run(now(), row.id);
    const link = { id: newId(), blind_id: row.blind_id, guide_id: user.id, status: 'pending', created_at: now() };
    db.prepare('INSERT INTO links (id, blind_id, guide_id, status, created_at) VALUES (?, ?, ?, ?, ?)').run(link.id, link.blind_id, link.guide_id, 'pending', link.created_at);
    hub.publish([row.blind_id], 'link_request', { link_id: link.id, guide_name: user.name });
    return { __status: 201, body: { link: { ...link, blind_name: null } } };
  }, { role: 'guide', rateLimit: [5, 600] });

  router.add('POST', '/v1/links/:id/confirm', async ({ params, body, user }) => {
    const accept = bool(body, 'accept', { required: true });
    const link = db.prepare('SELECT * FROM links WHERE id = ?').get(params.id);
    if (!link || link.blind_id !== user.id) throw new HttpError(404, 'not_found', 'Not found');
    if (link.status !== 'pending') throw bad('not_pending', 'This request was already answered');
    if (accept) db.prepare(`UPDATE links SET status = 'active', activated_at = ? WHERE id = ?`).run(now(), link.id);
    else db.prepare(`UPDATE links SET status = 'revoked', revoked_at = ? WHERE id = ?`).run(now(), link.id);
    hub.publish([link.guide_id], 'link_update', { link_id: link.id, status: accept ? 'active' : 'revoked' });
    return { link: linkView(db, link.id) };
  }, { role: 'blind' });

  router.add('GET', '/v1/links', async ({ user }) => {
    const col = user.role === 'blind' ? 'blind_id' : 'guide_id';
    const rows = db.prepare(`SELECT id FROM links WHERE ${col} = ? AND status IN ('active','pending') ORDER BY created_at`).all(user.id);
    return { links: rows.map((r) => linkView(db, r.id)) };
  });

  router.add('DELETE', '/v1/links/:id', async ({ params, user }) => {
    const link = db.prepare('SELECT * FROM links WHERE id = ?').get(params.id);
    if (!link || (link.blind_id !== user.id && link.guide_id !== user.id)) throw new HttpError(404, 'not_found', 'Not found');
    if (link.status === 'revoked') return { ok: true };
    db.prepare(`UPDATE links SET status = 'revoked', revoked_at = ? WHERE id = ?`).run(now(), link.id);
    hub.publish([link.blind_id, link.guide_id], 'link_update', { link_id: link.id, status: 'revoked' });
    return { ok: true };
  });

  // Used by the voice command "Is my guide connected?"
  router.add('GET', '/v1/me/guides/status', async ({ user }) => {
    const guides = db.prepare(`SELECT u.id, u.name FROM links l JOIN users u ON u.id = l.guide_id WHERE l.blind_id = ? AND l.status = 'active'`).all(user.id);
    return {
      guides: guides.map((g) => ({
        id: g.id,
        name: g.name,
        app_open_now: hub.isOnline(g.id),
        has_push_device: !!db.prepare('SELECT 1 FROM push_tokens WHERE user_id = ?').get(g.id),
      })),
    };
  }, { role: 'blind' });
}

export function linkView(db, id) {
  const l = db.prepare('SELECT * FROM links WHERE id = ?').get(id);
  const b = db.prepare('SELECT id, name FROM users WHERE id = ?').get(l.blind_id);
  const g = db.prepare('SELECT id, name FROM users WHERE id = ?').get(l.guide_id);
  return { id: l.id, status: l.status, created_at: l.created_at, activated_at: l.activated_at, blind: b, guide: g };
}
