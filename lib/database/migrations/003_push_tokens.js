// Migration 003: phones that get push alerts (DF Shop: a shop's staff phones; DF Rider: a rider's phone).
// One row per Firebase token; a token moves to whoever signs in on that phone last.
export default {
  id: '003_push_tokens',
  statements: [
    [`CREATE TABLE IF NOT EXISTS push_tokens (
       token      TEXT PRIMARY KEY,
       kind       TEXT NOT NULL CHECK (kind IN ('shop','rider')),
       owner_id   TEXT NOT NULL,
       app        TEXT,
       created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
       updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`],
    [`CREATE INDEX IF NOT EXISTS push_tokens_owner ON push_tokens (kind, owner_id)`],
  ],
};
