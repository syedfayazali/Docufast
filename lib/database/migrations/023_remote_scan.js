// Migration 020: DF Shop on the phone can scan with the shop PC's scanner (PC app 2.3.1+).
// The phone asks (remote_req: {id, source: glass|feeder, color, dpi}); the PC app picks it up on its next
// check (woken at once), scans and sends the pages into the scan, then reports done or the error.
export default {
  id: '023_remote_scan',
  statements: [
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS remote_req JSONB`],
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS remote_state TEXT`],      // asked | scanning | done | failed
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS remote_error TEXT`],
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS remote_at TIMESTAMPTZ`],
    [`CREATE INDEX IF NOT EXISTS scans_remote ON scans (shop_id, remote_state) WHERE remote_state IS NOT NULL`],
  ],
};
