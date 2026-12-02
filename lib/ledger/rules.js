// Every money rule in one place. Amounts are in paise (₹1 = 100). Percentages may have
// two decimals (e.g. 2.5). Each rule exists twice: a JavaScript function and the same
// formula as SQL (for totals the database adds up). tests/ledger.test.mjs proves the two
// give the same paise for thousands of amounts, so screens and payouts can never disagree.
// This file has no imports on purpose: plain node tests load it directly.

// Starting rates for a shop or rider (the owner can change each shop's/rider's rates).
// The database column defaults (migration 001) use these same numbers.
export const DEFAULT_RATES = {
  gatewayFeePct: 2,          // Razorpay's cut of an online payment, charged to the shop
  commissionPct: 5,          // DocuFast's cut of an online order ...
  commissionCapPaise: 1000,  // ... never more than ₹10 per order
  counterPct: 5,             // DocuFast's cut of a pay-at-counter order (same ₹10 cap)
  riderSharePct: 80,         // the rider's part of the delivery fee
};

// x% of an amount, rounded to the nearest paisa (halves round up), computed exactly
// in whole numbers so it matches PostgreSQL's ROUND() for every amount.
export function pctOf(amountPaise, pct) {
  const a = Math.round(Number(amountPaise) || 0), p = Math.round(Number(pct) * 100);
  const x = a * p;                                   // amount × pct × 100
  return x >= 0 ? Math.floor((x + 5000) / 10000) : -Math.floor((-x + 5000) / 10000);
}

// One online-paid printed order: what the shop earns.
export function onlineOrderSplit(amountPaise, { feePct, commPct, commCapPaise }) {
  const fee = pctOf(amountPaise, feePct);
  const comm = Math.min(pctOf(amountPaise, commPct), commCapPaise);
  return { fee, comm, shop: amountPaise - fee - comm };
}
// One pay-at-counter order: the shop already has the cash, so DocuFast's commission is owed back.
export function counterCommission(amountPaise, { counterPct, commCapPaise }) {
  return Math.min(pctOf(amountPaise, counterPct), commCapPaise);
}
// A delivery: the rider's pay. Owner test orders pay nothing.
export function riderPay(feePaise, sharePct, isTest = false) {
  return isTest ? 0 : pctOf(feePaise, sharePct);
}

// The same rules as SQL. Arguments are SQL expressions (column names or $n parameters).
export const sql = {
  pctOf: (amount, pct) => `ROUND(${amount} * ${pct} / 100)`,
  // shops s, jobs j
  gatewayFee: (j = 'j', s = 's') => `ROUND(${j}.amount * ${s}.payout_fee_pct / 100)`,
  commission: (j = 'j', s = 's') => `LEAST(ROUND(${j}.amount * ${s}.payout_comm_pct / 100), ${s}.payout_comm_cap)`,
  counterCommission: (j = 'j', s = 's') => `LEAST(ROUND(${j}.amount * ${s}.payout_counter_pct / 100), ${s}.payout_comm_cap)`,
  // deliveries d; share is an SQL expression for the rider's share %
  riderPay: (share, d = 'd') => `CASE WHEN ${d}.razorpay_payment_id = 'test_free' THEN 0 ELSE ROUND(${d}.fee * ${share} / 100) END`,
};
