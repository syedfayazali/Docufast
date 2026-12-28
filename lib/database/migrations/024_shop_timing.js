// Shop timing: hours for each day, breaks, holidays, "pause new orders", and what happens to
// orders placed while the shop is closed. jobs.hold_until keeps such an order from printing
// before the shop opens (the shop can still press Print now).
export default {
  id: '024_shop_timing',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS timing JSONB`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS paused_until TIMESTAMPTZ`],
    [`ALTER TABLE jobs ADD COLUMN IF NOT EXISTS hold_until TIMESTAMPTZ`],
  ],
};
