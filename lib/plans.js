// Software plans offered to shop owners. Edit prices/features here only: the
// landing page, the signup API and the limits enforced on each shop all read
// this file.
export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 3;          // after a plan ends, orders keep flowing this long

// Prices checked against the market (Dec 2026): CopyMitra ₹199/month or ₹1,599/year, QrToPrint
// ₹99–999/year, all with 0% commission and all needing a Windows PC. DocuFast adds phone printing
// (no PC), customers from the DocuFast app, home delivery and instant alerts.
export const PLANS = [
  {
    id: 'starter', name: 'Print', price: 199, yearly: 1499, // rupees
    maxPrinters: 1, coupons: false, accounts: false, bothModes: false,
    blurb: 'Print from your shop PC or from a phone. Your choice.',
    features: ['Print from your Windows PC, or from an Android phone with a Wi-Fi printer (no PC needed)', 'Your own customer QR code and link', 'UPI payments and pay-at-counter', 'Live order board with instant alerts', '0% commission on your own customers', 'Your own prices and reports', 'ID card, passport photo and passport copy sheets'],
  },
  {
    id: 'pro', name: 'Pro', price: 399, yearly: 2999, featured: true,
    maxPrinters: 5, coupons: true, accounts: true, bothModes: true,
    blurb: 'For busy shops: PC and phone, more printers.',
    features: ['Everything in Print', 'PC and phone printing both (one backs up the other)', 'Up to 5 printers in the shop', 'Coupon and referral codes for customers', 'Business accounts with monthly billing', 'Priority WhatsApp support'],
  },
];

// One-off extras a shop can buy (rupees).
export const EXTRAS = {
  featured: { id: 'featured', name: 'Featured shop', price: 299, months: 1,
    blurb: 'Shown at the top of the DocuFast app, marked Featured, to customers within 3 km while your shop is online. 30 days.' },
  setup: { id: 'setup', name: 'Phone printing setup', price: 999, months: 0,
    blurb: 'We come to your shop, connect your Wi-Fi printer and phone, set your prices and train your staff. One time.' },
};
export const getExtra = id => EXTRAS[id] || null;

export const planIds = PLANS.map(p => p.id);
export const getPlan = id => PLANS.find(p => p.id === id) || null;

// Where a shop stands. A shop with no plan set (your own shops, or shops from
// before plans existed) is never limited.
//   free     no plan set
//   trial    free trial running
//   active   paid up
//   grace    plan ended in the last GRACE_DAYS: still working, please renew
//   expired  new customer orders are paused (paid jobs still print)
export function billingState(shop, now = Date.now()) {
  if (!shop || !shop.plan) return { state: 'free', plan: null };
  const until = shop.plan_until ? new Date(shop.plan_until).getTime() : 0;
  const daysLeft = Math.ceil((until - now) / 86400000);
  let state;
  if (now <= until) state = shop.plan_trial ? 'trial' : 'active';
  else if (now <= until + GRACE_DAYS * 86400000) state = 'grace';
  else state = 'expired';
  return { state, plan: shop.plan, until: shop.plan_until || null, daysLeft };
}

// Price in rupees for a plan and billing term ('monthly' | 'yearly').
export const yearlyPrice = plan => plan.yearly;
/** How much the yearly price saves against 12 monthly payments, in %. */
export const yearlySavePct = plan => Math.round((1 - plan.yearly / (plan.price * 12)) * 100);
export function planAmount(plan, term) { return term === 'yearly' ? yearlyPrice(plan) : plan.price; }
export const termMonths = term => (term === 'yearly' ? 12 : 1);

// Razorpay recurring plan for a term: how often it charges and how many times at most.
export const rzpPeriod = term => (term === 'yearly' ? 'yearly' : 'monthly');
export const rzpTotalCount = term => (term === 'yearly' ? 10 : 120);   // 10 years either way
