// Migration 016: demo accounts for Play Store testers.
// A shared demo shop and a shared demo rider. Anyone who signs in to DF Shop or DF Rider with a Google account that
// is not linked yet lands in these, so testers can try the apps. The demo shop is never listed and takes no
// customer orders; the demo rider gets only free test deliveries (paid 0) and never real ones.
export default {
  id: '016_demo_accounts',
  statements: [
    [`ALTER TABLE shops ADD COLUMN IF NOT EXISTS demo BOOLEAN NOT NULL DEFAULT FALSE`],
    [`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS demo BOOLEAN NOT NULL DEFAULT FALSE`],
  ],
};
