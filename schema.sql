CREATE TABLE IF NOT EXISTS users (
  telegram_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
