export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const bad = (code, msg, details) => new HttpError(400, code, msg, details);
export const forbidden = (msg = 'Not allowed for this account') => new HttpError(403, 'forbidden', msg);
export const notFound = (msg = 'Not found') => new HttpError(404, 'not_found', msg);

export function sendJson(res, status, body) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

export function readBody(req, limitBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new HttpError(413, 'payload_too_large', `Body exceeds ${limitBytes} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readJson(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const v = JSON.parse(buf.toString('utf8'));
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw bad('invalid_json', 'Body must be a JSON object');
  }
}

/** Minimal router with :params. */
export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler, opts = {}) {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:([a-zA-Z_]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
    this.routes.push({ method, rx, keys, handler, opts });
  }
  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = pathname.match(r.rx);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

// ---------- validation helpers ----------
export function str(obj, key, { required = true, min = 1, max = 200, pattern, trim = true } = {}) {
  let v = obj?.[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw bad('validation', `${key} is required`, { field: key });
    return undefined;
  }
  if (typeof v !== 'string') throw bad('validation', `${key} must be a string`, { field: key });
  if (trim) v = v.trim();
  if (v.length < min || v.length > max) throw bad('validation', `${key} length must be ${min}-${max}`, { field: key });
  if (pattern && !pattern.test(v)) throw bad('validation', `${key} has an invalid format`, { field: key });
  return v;
}

export function num(obj, key, { required = true, min = -Infinity, max = Infinity } = {}) {
  const v = obj?.[key];
  if (v === undefined || v === null) {
    if (required) throw bad('validation', `${key} is required`, { field: key });
    return undefined;
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw bad('validation', `${key} must be a number in [${min}, ${max}]`, { field: key });
  }
  return v;
}

export function oneOf(obj, key, values, { required = true } = {}) {
  const v = obj?.[key];
  if (v === undefined || v === null) {
    if (required) throw bad('validation', `${key} is required`, { field: key });
    return undefined;
  }
  if (!values.includes(v)) throw bad('validation', `${key} must be one of ${values.join(', ')}`, { field: key });
  return v;
}

export function bool(obj, key, { required = false } = {}) {
  const v = obj?.[key];
  if (v === undefined) {
    if (required) throw bad('validation', `${key} is required`, { field: key });
    return undefined;
  }
  if (typeof v !== 'boolean') throw bad('validation', `${key} must be true or false`, { field: key });
  return v;
}

export const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const E164_RX = /^\+[1-9]\d{7,14}$/;
export const LANGS = ['ar-EG', 'ar', 'en'];
