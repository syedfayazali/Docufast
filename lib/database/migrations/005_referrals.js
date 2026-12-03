// Migration 005: shop-to-shop referrals.
// Each shop has a short ref code. A shop that joins through it gets a 60-day trial; the shop
// that invited it gets 30 free days on its own plan once the new shop has really paid
// (and the payment has stood for 7 days). Every 3 paid referrals also earn 30 days of Featured.
export default {
  id: '005_referrals',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS ref_code TEXT`],
    [`CREATE UNIQUE INDEX IF NOT EXISTS shops_ref_code ON shops (ref_code)`],
    [`ALTER TABLE plan_signups ADD COLUMN IF NOT EXISTS ref_code TEXT`],
    [`ALTER TABLE shop_leads ADD COLUMN IF NOT EXISTS ref_code TEXT`],
    [`CREATE TABLE IF NOT EXISTS referrals (
       id               SERIAL PRIMARY KEY,
       referrer_shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
       referred_shop_id TEXT NOT NULL UNIQUE REFERENCES shops(id) ON DELETE CASCADE,
       status           TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','paid','rewarded','rejected')),
       paid_at          TIMESTAMPTZ,
       rewarded_at      TIMESTAMPTZ,
       reward_days      INT NOT NULL DEFAULT 0,
       note             TEXT,
       created_at       TIMESTAMPTZ NOT NULL DEFAULT now())`],
    [`CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer_shop_id)`],
  ],
};
