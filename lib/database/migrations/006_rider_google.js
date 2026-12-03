// Migration 006: riders sign in with Google. The office adds each rider's Gmail; the PIN is no longer used.
export default {
  id: '006_rider_google',
  statements: [
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS google_email TEXT`],
    [`CREATE UNIQUE INDEX IF NOT EXISTS delivery_executives_google_email ON delivery_executives (lower(google_email))`],
    [`ALTER TABLE delivery_executives ALTER COLUMN pin_hash DROP NOT NULL`],
  ],
};
