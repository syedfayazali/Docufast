// Migration 015: a log of every change made from the owner page and the shop dashboard
// (prices, settings, PINs, refunds, payouts, shops, riders...). Written by the server only.
// Secrets (PINs, passwords, keys) are never stored, only that they changed.
export default {
  id: '015_admin_audit',
  statements: [
    [`CREATE TABLE IF NOT EXISTS admin_audit (
      id BIGSERIAL PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT now(),
      actor TEXT NOT NULL,
      shop_id TEXT,
      method TEXT,
      path TEXT,
      status INT,
      ip TEXT,
      detail JSONB NOT NULL DEFAULT '{}'::jsonb
    )`],
    [`ALTER TABLE admin_audit ENABLE ROW LEVEL SECURITY`],
    [`CREATE INDEX IF NOT EXISTS admin_audit_at ON admin_audit (at DESC)`],
  ],
};
