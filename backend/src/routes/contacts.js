import { HttpError, bad, str, bool, E164_RX } from '../lib/http.js';
import { newId, numericCode, sha256, safeEqualStr } from '../lib/crypto.js';

/**
 * Emergency contacts are managed ONLY by an active guide. The blind person can hear the list
 * (names and relations) so the app can say who will be alerted, but cannot change it.
 */
export default function registerContacts({ db, router, access, twilio, now, cfg, log }) {
  const view = (c, full) => ({
    id: c.id, name: c.name, relation: c.relation, is_primary: !!c.is_primary, verified: !!c.verified,
    ...(full ? { phone: c.phone, notify_sms: !!c.notify_sms, updated_at: c.updated_at } : {}),
  });

  router.add('GET', '/v1/blind/:blindId/contacts', async ({ params, user }) => {
    const who = access.assertCanView(user, params.blindId);
    const rows = db.prepare('SELECT * FROM contacts WHERE blind_id = ? ORDER BY is_primary DESC, name').all(params.blindId);
    return { contacts: rows.map((c) => view(c, who === 'guide')) };
  });

  const setPrimary = (blindId, id) => {
    db.prepare('UPDATE contacts SET is_primary = 0 WHERE blind_id = ?').run(blindId);
    db.prepare('UPDATE contacts SET is_primary = 1 WHERE id = ?').run(id);
  };

  router.add('POST', '/v1/blind/:blindId/contacts', async ({ params, body, user }) => {
    access.assertGuideOf(user, params.blindId);
    const count = db.prepare('SELECT COUNT(*) c FROM contacts WHERE blind_id = ?').get(params.blindId).c;
    if (count >= 10) throw bad('too_many_contacts', 'Up to 10 emergency contacts');
    const c = {
      id: newId(),
      name: str(body, 'name', { max: 80 }),
      phone: str(body, 'phone', { pattern: E164_RX, max: 16 }),
      relation: str(body, 'relation', { required: false, max: 40 }) ?? null,
      notify_sms: bool(body, 'notify_sms') ?? true,
    };
    db.prepare('INSERT INTO contacts (id, blind_id, name, phone, relation, is_primary, verified, notify_sms, created_by, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)')
      .run(c.id, params.blindId, c.name, c.phone, c.relation, cfg.skipCodes ? 1 : 0, +c.notify_sms, user.id, now());
    if (body.is_primary === true || count === 0) setPrimary(params.blindId, c.id);
    return { __status: 201, body: { contact: view(db.prepare('SELECT * FROM contacts WHERE id = ?').get(c.id), true) } };
  }, { role: 'guide' });

  const own = (blindId, id) => {
    const c = db.prepare('SELECT * FROM contacts WHERE id = ? AND blind_id = ?').get(id, blindId);
    if (!c) throw new HttpError(404, 'not_found', 'Contact not found');
    return c;
  };

  router.add('PATCH', '/v1/blind/:blindId/contacts/:id', async ({ params, body, user }) => {
    access.assertGuideOf(user, params.blindId);
    const c = own(params.blindId, params.id);
    const name = str(body, 'name', { required: false, max: 80 }) ?? c.name;
    const phone = str(body, 'phone', { required: false, pattern: E164_RX, max: 16 }) ?? c.phone;
    const relation = body.relation === undefined ? c.relation : str(body, 'relation', { required: false, max: 40 }) ?? null;
    const notify = bool(body, 'notify_sms');
    if(phone!==c.phone)db.prepare('UPDATE contacts SET verify_code_hash=NULL, verify_expires_at=NULL WHERE id=?').run(c.id);
    const verified = phone === c.phone ? c.verified : cfg.skipCodes ? 1 : 0; // a new number must be verified again
    db.prepare('UPDATE contacts SET name = ?, phone = ?, relation = ?, notify_sms = ?, verified = ?, updated_at = ? WHERE id = ?')
      .run(name, phone, relation, notify === undefined ? c.notify_sms : +notify, verified, now(), c.id);
    if (body.is_primary === true) setPrimary(params.blindId, c.id);
    return { contact: view(db.prepare('SELECT * FROM contacts WHERE id = ?').get(c.id), true) };
  }, { role: 'guide' });

  router.add('DELETE', '/v1/blind/:blindId/contacts/:id', async ({ params, user }) => {
    access.assertGuideOf(user, params.blindId);
    const c = own(params.blindId, params.id);
    db.prepare('DELETE FROM contacts WHERE id = ?').run(c.id);
    if (c.is_primary) {
      const next = db.prepare('SELECT id FROM contacts WHERE blind_id = ? ORDER BY updated_at LIMIT 1').get(params.blindId);
      if (next) setPrimary(params.blindId, next.id);
    }
    return { ok: true };
  }, { role: 'guide' });

  /** Verification: an SMS code goes to the contact; the guide types it in after the contact reads it out. */
  router.add('POST', '/v1/blind/:blindId/contacts/:id/verify', async ({ params, user }) => {
    access.assertGuideOf(user, params.blindId);
    const c = own(params.blindId, params.id);
    const code = numericCode(6);
    if(cfg.simulation){
      log.info('[SIMULATED SMS • no delivery] Verification code: '+code);
      db.prepare('UPDATE contacts SET verify_code_hash=?,verify_expires_at=? WHERE id=?').run(sha256(code),now()+900000,c.id);
      return {ok:true,simulation:true,sent_to_provider:false};
    }
    const r = await twilio.sendSms(c.phone, `${user.name} added you as an emergency contact for a smart-glasses user. Verification code: ${code}`);
    if (!r.ok) throw new HttpError(502, 'sms_failed', 'Could not send the verification SMS', { reason: r.error });
    db.prepare('UPDATE contacts SET verify_code_hash = ?, verify_expires_at = ? WHERE id = ? AND phone=?').run(sha256(code), now() + 15 * 60_000, c.id,c.phone);
    return { ok: true, sent_to_provider: true };
  }, { role: 'guide', rateLimit: [5, 3600] });

  router.add('POST', '/v1/blind/:blindId/contacts/:id/verify/confirm', async ({ params, body, user }) => {
    access.assertGuideOf(user, params.blindId);
    const c = own(params.blindId, params.id);
    const code = str(body, 'code', { max: 10 });
    if (!c.verify_code_hash || c.verify_expires_at < now() || !safeEqualStr(c.verify_code_hash, sha256(code))) throw bad('code_invalid', 'The code is wrong or expired');
    db.prepare('UPDATE contacts SET verified = 1, verify_code_hash = NULL, verify_expires_at = NULL, updated_at = ? WHERE id = ?').run(now(), c.id);
    return { contact: view(db.prepare('SELECT * FROM contacts WHERE id = ?').get(c.id), true) };
  }, { role: 'guide', rateLimit: [10, 3600] });
}
