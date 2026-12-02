// Migration 002: where a shop's orders print. 'pc' = the DocuFast Windows app (as before),
// 'phone' = the DF Shop Android app on a Wi-Fi printer. Only one prints at a time.
export default {
  id: '002_print_mode',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS print_mode TEXT NOT NULL DEFAULT 'pc'`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS print_mode_changed_at TIMESTAMPTZ`],
    [`DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'shops_print_mode_check') THEN
         ALTER TABLE shops ADD CONSTRAINT shops_print_mode_check CHECK (print_mode IN ('pc','phone'));
       END IF;
     END $$`],
    // Which kind of device a printers row is: the Windows app or a phone.
    [`ALTER TABLE printers ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'pc'`],
  ],
};
