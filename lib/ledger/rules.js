// Every money rule in one place. Amounts are in paise (₹1 = 100). Percentages may have
// two decimals (e.g. 2.5). Each rule exists twice: a JavaScript function and the same
// formula as SQL (for totals the database adds up). tests/ledger.test.mjs proves the two
// give the same paise for thousands of amounts, so screens and payouts can never disagree.
// This file has no imports on purpose: plain node tests load it directly.

// Starting rates for a shop or rider (the owner can change each shop's/rider's rates).
// The database column defaults (migration 001) use these same numbers.
export const DEFAULT_RATES = {
  gatewayFeePct: 2.36,       // Razorpay's cut of an online payment (2% + 18% GST), charged to the shop
  commissionPct: 5,          // DocuFast's cut of an order that came through the DocuFast app ...
  commissionCapPaise: 1000,  // ... never more than ₹10 per order
  counterPct: 5,             // DocuFast's cut of a pay-at-counter app order (same ₹10 cap)
  riderSharePct: 80,         // the rider's part of the delivery fee
};

// x% of an amount, rounded to the nearest paisa (halves round up), computed exactly
// in whole numbers so it matches PostgreSQL's ROUND() for every amount.
export function pctOf(amountPaise, pct) {
  const a = Math.round(Number(amountPaise) || 0), p = Math.round(Number(pct) * 100);
  const x = a * p;                                   // amount × pct × 100
  return x >= 0 ? Math.floor((x + 5000) / 10000) : -Math.floor((-x + 5000) / 10000);
}

// Commission is only taken on orders DocuFast brought in (placed through the DocuFast
// app). The shop's own customers, who scan the shop's QR, cost the shop no commission.
// One online-paid printed order: what the shop earns.
export function onlineOrderSplit(amountPaise, { feePct, commPct, commCapPaise, fromApp = true }) {
  const fee = pctOf(amountPaise, feePct);
  const comm = fromApp ? Math.min(pctOf(amountPaise, commPct), commCapPaise) : 0;
  return { fee, comm, shop: amountPaise - fee - comm };
}
// One pay-at-counter order: the shop already has the cash, so DocuFast's commission is owed back.
export function counterCommission(amountPaise, { counterPct, commCapPaise, fromApp = true }) {
  return fromApp ? Math.min(pctOf(amountPaise, counterPct), commCapPaise) : 0;
}
// A delivery: the rider's pay. Owner test orders pay nothing.
export function riderPay(feePaise, sharePct, isTest = false) {
  return isTest ? 0 : pctOf(feePaise, sharePct);
}

// Orders placed before a shop moved to the current rules (shops.pricing_v2_from, set by
// migration 004 for shops that already existed) keep the old rules: commission on every
// order and the fee rate the shop had then (payout_fee_pct_old). Payouts are a running
// total, so without this a rule change would quietly rewrite money already settled.
const OLD = (j, s) => `(${s}.pricing_v2_from IS NOT NULL AND ${j}.created_at < ${s}.pricing_v2_from)`;

// The same rules as SQL. Arguments are SQL expressions (column names or $n parameters).
export const sql = {
  pctOf: (amount, pct) => `ROUND(${amount} * ${pct} / 100)`,
  // shops s, jobs j
  gatewayFee: (j = 'j', s = 's') => `ROUND(${j}.amount * (CASE WHEN ${OLD(j, s)} THEN ${s}.payout_fee_pct_old ELSE ${s}.payout_fee_pct END) / 100)`,
  commission: (j = 'j', s = 's') => `(CASE WHEN ${j}.app_ref IS NOT NULL OR ${OLD(j, s)} THEN LEAST(ROUND(${j}.amount * ${s}.payout_comm_pct / 100), ${s}.payout_comm_cap) ELSE 0 END)`,
  counterCommission: (j = 'j', s = 's') => `(CASE WHEN ${j}.app_ref IS NOT NULL OR ${OLD(j, s)} THEN LEAST(ROUND(${j}.amount * ${s}.payout_counter_pct / 100), ${s}.payout_comm_cap) ELSE 0 END)`,
  // deliveries d; share is an SQL expression for the rider's share %
  riderPay: (share, d = 'd') => `CASE WHEN ${d}.razorpay_payment_id = 'test_free' THEN 0 ELSE ROUND(${d}.fee * ${share} / 100) END`,
};
