// Migration 004: December 2026 pricing.
// - Razorpay's fee is 2% + 18% GST = 2.36%. Shops still on the old 2% default move to 2.36%.
// - Commission is now only taken on orders that came through the DocuFast app.
// Shops that already exist remember when they switched (pricing_v2_from) and their old fee
// rate, so orders placed before the switch keep exactly the money they were settled with.
// - Featured shop listing: featured_until (paid, ₹299 per 30 days).
export default {
  id: '004_pricing',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS payout_fee_pct_old NUMERIC(5,2)`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS pricing_v2_from TIMESTAMPTZ`],
    [`UPDATE shops SET payout_fee_pct_old = payout_fee_pct, pricing_v2_from = now() WHERE pricing_v2_from IS NULL`],
    [`UPDATE shops SET payout_fee_pct = 2.36 WHERE payout_fee_pct = 2`],
    [`ALTER TABLE shops ALTER COLUMN payout_fee_pct SET DEFAULT 2.36`],
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS featured_until TIMESTAMPTZ`],
  ],
};
