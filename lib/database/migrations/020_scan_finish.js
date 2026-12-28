// Migration 020: scans the shop finishes, and scans linked to a DocuFast app customer.
// - done_by: who said "all pages done" ('shop' taps Finish, or 'customer' on their phone).
// - app_ref: the app customer's private reference, so the scan can show under their orders.
export default {
  id: '020_scan_finish',
  statements: [
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS done_by TEXT`],
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS app_ref TEXT`],
    [`CREATE INDEX IF NOT EXISTS scans_app_ref ON scans (app_ref, created_at DESC) WHERE app_ref IS NOT NULL`],
  ],
};
