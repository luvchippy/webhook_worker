-- v1 → v2 升级脚本（已有数据时执行一次）
ALTER TABLE channels ADD COLUMN storage_type TEXT NOT NULL DEFAULT 'disabled';
ALTER TABLE channels ADD COLUMN storage_config TEXT NOT NULL DEFAULT '{}';
ALTER TABLE attachments ADD COLUMN url TEXT NOT NULL DEFAULT '';
ALTER TABLE attachments ADD COLUMN provider TEXT NOT NULL DEFAULT 'r2';
CREATE TABLE IF NOT EXISTS users (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  username     TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT DEFAULT '',
  role         TEXT NOT NULL DEFAULT 'viewer',
  permissions  TEXT NOT NULL DEFAULT '[]',
  disabled     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL DEFAULT 0
);
