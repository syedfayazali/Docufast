// Migration 016: optional second sign-in step for the owner page. When mfa_email is set, the owner
// password (or OWNER_KEY) is not enough on its own: a 6-digit code is emailed there and must be typed too.
export default {
  id: '016_owner_signin_code',
  statements: [
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS mfa_email TEXT`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS mfa_pending_email TEXT`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS mfa_code_hash TEXT`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS mfa_expires TIMESTAMPTZ`],
    [`ALTER TABLE owner_auth ADD COLUMN IF NOT EXISTS mfa_tries INT NOT NULL DEFAULT 0`],
  ],
};
