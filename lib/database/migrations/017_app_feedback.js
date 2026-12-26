// Migration 017: feedback sent from inside the apps (DF Shop, DF Rider, DocuFast) and the WhatsApp bot.
// The owner reads it on the owner page. Kept short: who sent it, from where, and the message.
export default {
  id: '017_app_feedback',
  statements: [
    [`CREATE TABLE IF NOT EXISTS app_feedback (
        id BIGSERIAL PRIMARY KEY,
        source TEXT NOT NULL,              -- shop | rider | customer | whatsapp
        shop_id TEXT,
        rider_id TEXT,
        name TEXT,
        contact TEXT,                      -- phone or email the sender chose to give
        rating SMALLINT,                   -- 1-5, optional
        message TEXT NOT NULL,
        app_version TEXT,
        seen BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`],
    [`CREATE INDEX IF NOT EXISTS app_feedback_created ON app_feedback (created_at DESC)`],
    [`ALTER TABLE app_feedback ENABLE ROW LEVEL SECURITY`],
  ],
};
