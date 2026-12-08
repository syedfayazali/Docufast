// Migration 008: DocuFast customer app notifications.
// - push_tokens may now hold customer phones (owner_id = the customer's private print reference,
//   the same app_ref their orders carry), so order updates arrive as DocuFast's own notifications.
// - push_campaigns: offer / news notifications the owner sends (now or at a set time).
export default {
  id: '008_customer_push',
  statements: [
    [`ALTER TABLE push_tokens DROP CONSTRAINT IF EXISTS push_tokens_kind_check`],
    [`ALTER TABLE push_tokens ADD CONSTRAINT push_tokens_kind_check CHECK (kind IN ('shop','rider','customer'))`],
    [`CREATE TABLE IF NOT EXISTS push_campaigns (
       id          BIGSERIAL PRIMARY KEY,
       title       TEXT NOT NULL,
       body        TEXT NOT NULL,
       url         TEXT,
       audience    TEXT NOT NULL DEFAULT 'all',
       image       BYTEA,
       image_type  TEXT,
       send_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
       status      TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sending','sent','cancelled','failed')),
       phones      INTEGER,
       sent        INTEGER,
       created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
       sent_at     TIMESTAMPTZ)`],
    [`CREATE INDEX IF NOT EXISTS push_campaigns_due ON push_campaigns (status, send_at)`],
    [`ALTER TABLE push_campaigns ENABLE ROW LEVEL SECURITY`],   // server-only table, like the others
  ],
};
