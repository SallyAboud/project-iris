import { HttpError, bad, str, oneOf, EMAIL_RX, E164_RX, LANGS } from '../lib/http.js';
import { hashPassword, verifyPassword, sha256, newId, randomToken, numericCode, signJwt, safeEqualStr } from '../lib/crypto.js';

/**
 * Accounts. Voice registration is a client-side experience (the app speaks every step and the
 * user dictates); the server sees the same register call. Voice is never used as a credential.
 */
export default function registerAuth({ db, cfg, router, email, now, access }) {
  const issueTokens = (user) => {
    const refresh = randomToken(32), sessionId=newId();
    db.prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(sessionId, user.id, sha256(refresh), now() + cfg.refreshTtlDays * 86400_000, now());
    return {
      access_token: signJwt({ sub: user.id, sid:sessionId, role: user.role, typ: 'access' }, cfg.jwtSecret, cfg.accessTtlS),
      refresh_token: refresh,
      expires_in: cfg.accessTtlS,
      user: publicUser(user),
    };
  };

  const sendCode = async (user, purpose) => {
    const code = numericCode(6);
    db.prepare(`UPDATE email_codes SET used = 1 WHERE user_id = ? AND purpose = ? AND used = 0`).run(user.id, purpose);
    db.prepare('INSERT INTO email_codes (id, user_id, purpose, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(newId(), user.id, purpose, sha256(code), now() + 15 * 60_000);
    const subject = purpose === 'verify' ? 'Your verification code' : 'Your password reset code';
    await email.send(user.email, subject, `Your code is ${code.split('').join(' ')}. It expires in 15 minutes. If you did not request this, ignore this message.`);
  };

  const checkCode = (userId, purpose, code) => {
    const row = db.prepare(`SELECT * FROM email_codes WHERE user_id = ? AND purpose = ? AND used = 0 ORDER BY expires_at DESC LIMIT 1`).get(userId, purpose);
    if (!row || row.expires_at < now()) throw bad('code_invalid', 'The code is wrong or expired');
    if (row.attempts >= 5) throw bad('code_locked', 'Too many wrong attempts. Request a new code.');
    if (!safeEqualStr(row.code_hash, sha256(String(code).replace(/\D/g, '')))) {
      db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      throw bad('code_invalid', 'The code is wrong or expired');
    }
    db.prepare('UPDATE email_codes SET used = 1 WHERE id = ?').run(row.id);
  };

  // Keep one-time challenges separate from password resets and registration.
  const voiceCodes=new Map();
  router.add('POST','/v1/auth/voice-code',async({body})=>{
    const address=str(body,'email',{max:254,pattern:EMAIL_RX}).toLowerCase();
    const id=newId(),code=numericCode(6);
    for(const [key,row] of voiceCodes)
      if(row.expires<=now()||row.address===address)voiceCodes.delete(key);
    if(voiceCodes.size>=1000)throw new HttpError(429,'busy','Try later');
    voiceCodes.set(id,{address,hash:sha256(code),expires:now()+300000,tries:0});
    const sent=await email.send(address,'Nour Voice sign-in','Your code is '+code.split('').join(' ')+'. Only use this on your own phone. Expires in five minutes.');
    if(!sent.ok){voiceCodes.delete(id);throw new HttpError(503,'mail','Email delivery unavailable');}
    // Demo server only (SKIP_CODES + simulation, bound to this computer): no code to say.
    return cfg.skipCodes?{challenge:id,demo_code:code}:{challenge:id};
  },{auth:false,rateLimit:[5,600]});
  router.add('POST','/v1/auth/voice-login',async({body})=>{
    const id=str(body,'challenge',{max:80}),code=str(body,'code',{pattern:/^[0-9]{6}$/});
    const row=voiceCodes.get(id);
    if(!row||row.expires<=now()||++row.tries>5||!safeEqualStr(sha256(code),row.hash))
      throw bad('code_invalid','Incorrect or expired code. Say start over to restart.');
    voiceCodes.delete(id);
    let user=db.prepare('SELECT * FROM users WHERE email=?').get(row.address);
    if(user&&user.role!=='blind')throw new HttpError(403,'role','Use the guide app for this account');
    if(!user){
      const uid=newId();
      db.prepare("INSERT INTO users (id,email,name,role,password_hash,email_verified,language,created_at) VALUES (?,?,?,'blind',?,1,?,?)")
        .run(uid,row.address,str(body,'name',{max:80}),hashPassword(randomToken(36)),body.language==='ar-EG'?'ar-EG':'en',now());
      db.prepare('INSERT INTO privacy(blind_id,location_sharing,share_history,retention_days) VALUES (?,0,0,?)').run(uid,cfg.defaultRetentionDays);
    }else db.prepare('UPDATE users SET email_verified=1 WHERE id=?').run(user.id);
    return issueTokens(db.prepare('SELECT * FROM users WHERE email=?').get(row.address));
  },{auth:false,rateLimit:[15,600]});
  const passwordRule = (p) => {
    if (typeof p !== 'string' || p.length < 8 || p.length > 200) throw bad('weak_password', 'Password must be at least 8 characters');
    if (/^\d+$/.test(p) && p.length < 10) throw bad('weak_password', 'Use at least 10 digits, or add words');
    return p;
  };

  router.add('POST', '/v1/auth/register', async ({ body }) => {
    const mail = str(body, 'email', { max: 254, pattern: EMAIL_RX }).toLowerCase();
    const password = passwordRule(body.password);
    const name = str(body, 'name', { max: 80 });
    const role = oneOf(body, 'role', ['blind', 'guide']);
    const phone = str(body, 'phone', { required: false, pattern: E164_RX, max: 16 });
    const language = oneOf(body, 'language', LANGS, { required: false }) || 'ar-EG';
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(mail)) throw new HttpError(409, 'email_taken', 'An account with this email already exists');
    const user = { id: newId(), email: mail, name, role, phone: phone || null, language, email_verified: cfg.skipCodes ? 1 : 0 };
    db.prepare('INSERT INTO users (id, email, phone, name, role, password_hash, email_verified, language, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, mail, user.phone, name, role, hashPassword(password), user.email_verified, language, now());
    if (role === 'blind') db.prepare('INSERT INTO privacy (blind_id, retention_days) VALUES (?, ?)').run(user.id, cfg.defaultRetentionDays);
    if (!cfg.skipCodes) await sendCode(user, 'verify');
    return { __status: 201, body: issueTokens(user) };
  }, { auth: false, rateLimit: [20, 3600] });

  router.add('POST', '/v1/auth/login', async ({ body }) => {
    const mail = str(body, 'email', { max: 254 }).toLowerCase();
    const password = str(body, 'password', { max: 200, trim: false });
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(mail);
    const ok = row ? verifyPassword(password, row.password_hash) : (hashPasswordDummy(password), false);
    if (!ok) throw new HttpError(401, 'invalid_credentials', 'Email or password is incorrect');
    return issueTokens(row);
  }, { auth: false, rateLimit: [10, 600] });

  router.add('POST', '/v1/auth/refresh', async ({ body }) => {
    const token = str(body, 'refresh_token', { max: 100 });
    const row = db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(sha256(token));
    if (!row || row.expires_at < now()) throw new HttpError(401, 'invalid_refresh', 'Please sign in again');
    if (row.revoked) {
      // Reuse of a rotated token = likely theft. Revoke the whole family.
      db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?').run(row.user_id);
      throw new HttpError(401, 'invalid_refresh', 'Please sign in again');
    }
    db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE id = ?').run(row.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    return issueTokens(user);
  }, { auth: false, rateLimit: [30, 600] });

  router.add('POST', '/v1/auth/logout', async ({ body, user }) => {
    db.prepare('UPDATE refresh_tokens SET revoked=1 WHERE id=?').run(user.sessionId);
    if (body.refresh_token) db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ? AND user_id = ?').run(sha256(String(body.refresh_token)), user.id);
    if (body.push_token) db.prepare('DELETE FROM push_tokens WHERE token = ? AND user_id = ?').run(String(body.push_token), user.id);
    return { ok: true };
  });

  router.add('POST', '/v1/auth/verify-email', async ({ body, user }) => {
    checkCode(user.id, 'verify', str(body, 'code', { max: 12 }));
    db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(user.id);
    return { ok: true, email_verified: true };
  }, { rateLimit: [10, 600] });

  router.add('POST', '/v1/auth/resend-verification', async ({ user }) => {
    if (user.email_verified) return { ok: true, already_verified: true };
    await sendCode(user, 'verify');
    return { ok: true };
  }, { rateLimit: [5, 3600] });

  router.add('POST', '/v1/auth/password/forgot', async ({ body }) => {
    const mail = str(body, 'email', { max: 254 }).toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(mail);
    if (user) await sendCode(user, 'reset');
    return { ok: true }; // same answer either way: no account enumeration
  }, { auth: false, rateLimit: [5, 3600] });

  router.add('POST', '/v1/auth/password/reset', async ({ body }) => {
    const mail = str(body, 'email', { max: 254 }).toLowerCase();
    const password = passwordRule(body.new_password);
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(mail);
    if (!user) throw bad('code_invalid', 'The code is wrong or expired');
    checkCode(user.id, 'reset', str(body, 'code', { max: 12 }));
    db.prepare('UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?').run(hashPassword(password), user.id);
    db.prepare('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?').run(user.id);
    return { ok: true };
  }, { auth: false, rateLimit: [10, 3600] });

  router.add('GET', '/v1/me', async ({ user }) => {
    const out = { user: publicUser(user) };
    if (user.role === 'blind') out.privacy = access.privacy(user.id);
    const s = db.prepare('SELECT json FROM user_settings WHERE user_id = ?').get(user.id);
    out.settings = s ? JSON.parse(s.json) : {};
    return out;
  });

  router.add('PATCH', '/v1/me', async ({ body, user }) => {
    const name = str(body, 'name', { required: false, max: 80 });
    const phone = str(body, 'phone', { required: false, pattern: E164_RX, max: 16 });
    const language = oneOf(body, 'language', LANGS, { required: false });
    if (name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, user.id);
    if (phone) db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, user.id);
    if (language) db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, user.id);
    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) };
  });

  /** App settings blob (voice speed, vibration patterns, alarm sound, update interval...). Max 16 KB. */
  router.add('PUT', '/v1/me/settings', async ({ body, user }) => {
    const json = JSON.stringify(body);
    if (json.length > 16_000) throw bad('validation', 'Settings too large');
    db.prepare('INSERT INTO user_settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(user.id, json);
    return { settings: body };
  });

  router.add('POST', '/v1/me/push-token', async ({ body, user }) => {
    const token = str(body, 'token', { max: 4096 });
    db.prepare('INSERT INTO push_tokens (token, user_id, updated_at) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, updated_at = excluded.updated_at').run(token, user.id, now());
    return { ok: true };
  });

  router.add('POST', '/v1/me/delete-account', async ({ body, user }) => {
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(str(body, 'password', { max: 200, trim: false }), row.password_hash)) throw new HttpError(401, 'invalid_credentials', 'Password is incorrect');
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id); // cascades to links, locations, contacts, events
    return { ok: true };
  }, { rateLimit: [5, 3600] });
}

let dummyHash;
function hashPasswordDummy(p) {
  // Equalise timing for unknown emails.
  dummyHash ??= hashPassword('timing-equaliser');
  verifyPassword(p, dummyHash);
}

export function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, phone: u.phone ?? null, language: u.language, email_verified: !!u.email_verified };
}
