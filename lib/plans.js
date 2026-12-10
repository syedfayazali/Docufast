// Software plans offered to shop owners. Edit prices/features here only: the
// landing page, the signup API and the limits enforced on each shop all read
// this file.
export const TRIAL_DAYS = 30;
export const GRACE_DAYS = 3;          // after a plan ends, orders keep flowing this long

// Prices checked against the market (Dec 2026): CopyMitra ₹199/month or ₹1,599/year, QrToPrint
// ₹99–999/year, all with 0% commission and all needing a Windows PC. DocuFast adds phone printing
// (no PC), customers from the DocuFast app, home delivery and instant alerts.
// Plans come in three families, by how the shop prints. Ids 'starter' and 'pro' are the
// PC plans (kept from before, so shops already on them keep their plan and price).
//   modes: where orders may print. A shop can only switch to a mode its plan allows.
//   comingSoon: shown on the website with a waitlist; cannot be bought yet.
export const FAMILIES = [
  { id: 'mobile', name: 'Mobile', blurb: 'Android phone + Wi-Fi printer. No PC needed.' },
  { id: 'pc', name: 'PC', blurb: 'The DocuFast Windows app on your counter PC.' },
  { id: 'box', name: 'Print Box', blurb: 'A small DocuFast box that runs your printers 24×7. No PC or phone.' },
];
export const PLANS = [
  {
    id: 'm_starter', family: 'mobile', name: 'Mobile Starter', price: 149, yearly: 1199, // rupees
    maxPrinters: 1, coupons: false, accounts: false, modes: ['phone'],
    blurb: 'Start taking orders with just a phone and a Wi-Fi printer.',
    features: ['Prints from the DF Shop Android app, no PC needed', '1 Wi-Fi printer', 'Your own customer QR code and link', 'UPI payments and pay-at-counter', 'Live order board with instant alerts', '0% commission on your own customers', 'ID card, passport photo and passport copy sheets'],
  },
  {
    id: 'm_pro', family: 'mobile', name: 'Mobile Pro', price: 299, yearly: 2399, featured: true,
    maxPrinters: 1, coupons: true, accounts: true, modes: ['phone'],
    blurb: 'Phone printing with everything a busy shop needs.',
    features: ['Everything in Mobile Starter', 'Coupon and referral codes for customers', 'Business accounts with monthly billing', 'Priority WhatsApp support'],
  },
  {
    id: 'starter', family: 'pc', name: 'PC Starter', price: 199, yearly: 1499,
    maxPrinters: 1, coupons: false, accounts: false, modes: ['pc'],
    blurb: 'Prints from the DocuFast app on your shop PC.',
    features: ['DocuFast Windows app, prints automatically', '1 printer', 'Your own customer QR code and link', 'UPI payments and pay-at-counter', 'Live order board with instant alerts', '0% commission on your own customers', 'ID card, passport photo and passport copy sheets'],
  },
  {
    id: 'pro', family: 'pc', name: 'PC Pro', price: 399, yearly: 2999, featured: true,
    maxPrinters: 5, coupons: true, accounts: true, modes: ['pc', 'phone'],
    blurb: 'For busy shops: more printers, and a phone as backup.',
    features: ['Everything in PC Starter', 'Up to 5 printers in the shop', 'Phone printing as backup when the PC is off', 'Coupon and referral codes for customers', 'Business accounts with monthly billing', 'Priority WhatsApp support'],
  },
  {
    id: 'box_pro', family: 'box', name: 'Box Pro', price: 599, yearly: 4799, comingSoon: true,
    maxPrinters: 5, coupons: true, accounts: true, modes: ['box'],
    blurb: 'Plug in the DocuFast box once; it prints every order, day and night.',
    features: ['No PC or phone needs to stay on', 'Up to 5 printers', 'Everything in PC Pro', 'Box bought once (price on launch)'],
  },
  {
    id: 'box_premium', family: 'box', name: 'Box Premium', price: 999, yearly: 7999, comingSoon: true, featured: true,
    maxPrinters: 5, coupons: true, accounts: true, modes: ['box'],
    blurb: 'We handle everything: the box, the setup and the visibility.',
    features: ['Everything in Box Pro', 'Box included on rent', 'Free setup visit', 'Featured listing included', 'Box replaced if it fails'],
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
/** A plan a shop can pay for or start a trial on today (not "coming soon"). */
export const buyablePlan = id => { const p = getPlan(id); return p && !p.comingSoon ? p : null; };
/** Several printers in one shop, each for a kind of order (B&W, colour, photos): plans with more than
 *  one printer (PC Pro, Box). Owner/test accounts and shops with no plan may always use it. */
export function canRoutePrinters(shop) {
  if (!shop || ['owner', 'test'].includes(shop.acct_type) || !shop.plan) return true;
  return (getPlan(shop.plan)?.maxPrinters || 1) > 1;
}
/** Where a shop may print. Owner/test accounts and shops with no plan may use every mode. */
export function allowedModes(shop) {
  if (!shop || ['owner', 'test'].includes(shop.acct_type) || !shop.plan) return ['pc', 'phone'];
  return getPlan(shop.plan)?.modes || ['pc', 'phone'];
}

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
