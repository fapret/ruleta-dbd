CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,              -- "twitch:123" o "kick:456"
  provider TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  login TEXT NOT NULL,              -- login de Twitch o slug de Kick
  display_name TEXT,
  avatar TEXT,
  overlay_key TEXT NOT NULL UNIQUE,
  config TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  verifier TEXT,
  created_at INTEGER NOT NULL
);

-- Eventos de Kick (webhooks) que el overlay consulta por polling.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT UNIQUE,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_user ON events(user_id, id);

-- Build actual del overlay, para sincronizar las fuentes separadas de OBS.
CREATE TABLE IF NOT EXISTS overlay_state (
  user_id TEXT PRIMARY KEY,
  build TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
