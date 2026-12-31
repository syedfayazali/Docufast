// Migration 029: two-step sign-in for the owner panel (security audit H4, 31 Dec 2026).
// totp_secret: the authenticator key; totp_pending: a key being set up, until its first code is
// confirmed; totp_last_step: the last code used, so the same code cannot be used twice.
export default {
  id: '029_owner_totp',
  statements: [
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS totp_secret TEXT`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS totp_pending TEXT`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS totp_last_step BIGINT NOT NULL DEFAULT 0`],
  ],
};
