import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('blind','guide')),
  password_hash TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'ar-EG',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS email_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pairing_codes (
  id TEXT PRIMARY KEY,
  blind_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS links (
  id TEXT PRIMARY KEY,
  blind_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guide_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','active','revoked')),
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_links_blind ON links(blind_id, status);
CREATE INDEX IF NOT EXISTS idx_links_guide ON links(guide_id, status);

CREATE TABLE IF NOT EXISTS privacy (
  blind_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  location_sharing INTEGER NOT NULL DEFAULT 1,
  share_history INTEGER NOT NULL DEFAULT 1,
  retention_days INTEGER NOT NULL DEFAULT 30
);

CREATE TABLE IF NOT EXISTS devices (
  blind_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT,
  main_online INTEGER NOT NULL DEFAULT 0,
  cam_online INTEGER NOT NULL DEFAULT 0,
  gps_fix INTEGER NOT NULL DEFAULT 0,
  battery_pct INTEGER,
  phone_battery_pct INTEGER,
  wifi_rssi INTEGER,
  sensors_json TEXT,
  firmware_json TEXT,
  last_seen INTEGER
);

CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  blind_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy_m REAL,
  source TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loc_blind_time ON locations(blind_id, recorded_at);

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  blind_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  relation TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  verify_code_hash TEXT,
  verify_expires_at INTEGER,
  notify_sms INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS emergencies (
  id TEXT PRIMARY KEY,
  blind_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('sos','fall')),
  status TEXT NOT NULL CHECK (status IN ('active','cancelled','resolved')),
  idempotency_key TEXT NOT NULL,
  lat REAL, lng REAL, accuracy_m REAL,
  location_recorded_at INTEGER,
  device_online INTEGER,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_by TEXT,
  UNIQUE (blind_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_em_blind ON emergencies(blind_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  emergency_id TEXT NOT NULL REFERENCES emergencies(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('push','sms')),
  recipient_kind TEXT NOT NULL CHECK (recipient_kind IN ('guide','contact')),
  recipient_id TEXT NOT NULL,
  target TEXT,
  kind TEXT NOT NULL DEFAULT 'alert',
  status TEXT NOT NULL CHECK (status IN ('pending','sent_to_provider','delivered','acknowledged','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  provider_ref TEXT,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notif_due ON notifications(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS push_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  json TEXT NOT NULL
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  if (db.prepare('PRAGMA user_version').get().user_version < 2)
    tx(db, () => db.exec(fs.readFileSync(new URL('../migrations/002.sql', import.meta.url),'utf8')));
  return db;
}

/** Small helper: run fn inside a transaction. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
