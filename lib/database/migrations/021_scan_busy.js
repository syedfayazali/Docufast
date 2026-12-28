// Migration 021: the shop is scanning a page right now (busy_at), so the customer's phone can show
// "Scanning page 3…" while the scanner works. Cleared when the page arrives or the shop stops.
export default {
  id: '021_scan_busy',
  statements: [
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS busy_at TIMESTAMPTZ`],
  ],
};
