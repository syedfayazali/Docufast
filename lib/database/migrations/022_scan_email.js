// Migration 022: why the scan e-mail didn't go (the mail service's answer), so the customer's
// phone and DF Shop can say so instead of "Sending…" for ever, and the shop can send it again.
export default {
  id: '022_scan_email',
  statements: [
    [`ALTER TABLE scans ADD COLUMN IF NOT EXISTS email_error TEXT`],
  ],
};
