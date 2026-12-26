import crypto from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  const [alg, n, saltB64, hashB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64url');
  const got = crypto.scryptSync(password, Buffer.from(saltB64, 'base64url'), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(expected, got);
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newId = () => crypto.randomUUID();
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/** Numeric code like "482913" */
export function numericCode(digits = 6) {
  let s = '';
  for (let i = 0; i < digits; i++) s += crypto.randomInt(10);
  return s;
}

// Crockford-like alphabet without easily confused characters (0/O, 1/I/L, U)
const PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export function pairingCode() {
  let s = '';
  for (let i = 0; i < 8; i++) s += PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const normalizePairingCode = (c) => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');

// ---------- JWT (HS256) ----------
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

export function signJwt(payload, secret, ttlS) {
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + ttlS };
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const data = `${head}.${b64(body)}`;
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyJwt(token, secret) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  try {
    const head = JSON.parse(Buffer.from(h, 'base64url').toString());
    if (head.alg !== 'HS256') return null;
    const body = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (typeof body.exp !== 'number' || body.exp < Math.floor(Date.now() / 1000)) return null;
    return body;
  } catch {
    return null;
  }
}

/** RS256 JWT for Google service-account OAuth (FCM). */
export function signRs256(payload, privateKeyPem) {
  const head = b64({ alg: 'RS256', typ: 'JWT' });
  const data = `${head}.${b64(payload)}`;
  const sig = crypto.createSign('RSA-SHA256').update(data).sign(privateKeyPem).toString('base64url');
  return `${data}.${sig}`;
}

export function safeEqualStr(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
