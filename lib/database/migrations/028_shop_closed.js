// Migration 028: "Delete shop" closes the shop instead of wiping it. Orders, payments, payouts and
// the file-access log are business records the law asks us to keep (at least 1 year, payments up
// to 8 years), so they stay; the shop just disappears from every list and can no longer sign in.
export default {
  id: '028_shop_closed',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ`],
  ],
};
