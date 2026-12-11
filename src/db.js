/** SQLite storage (node:sqlite, no native module): settings, devices, readings. */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'lite.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      map_id TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER NOT NULL DEFAULT 502,
      unit_id INTEGER NOT NULL DEFAULT 1,
      framing TEXT NOT NULL DEFAULT 'tcp',
      rated_kw REAL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS readings (
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      ts INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (device_id, ts)
    ) WITHOUT ROWID;
  `);
  return db;
}

const getSetting = (db, key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
const setSetting = (db, key, value) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));

module.exports = { open, getSetting, setSetting };
