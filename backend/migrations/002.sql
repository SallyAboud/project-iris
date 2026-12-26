CREATE TABLE IF NOT EXISTS registered_devices (
 owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL,
 registered_at INTEGER NOT NULL,
 PRIMARY KEY(owner,device_id)
);
PRAGMA user_version=2;
