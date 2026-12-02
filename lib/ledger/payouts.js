// Money owed to shops: online sales minus fees and commission, minus counter commission, minus payouts.
import { ensureSchema, query } from '@/lib/core/db';

// ---- Shop payouts (weekly, paid by hand over UPI) ----
// Money for online orders lands in DocuFast's Razorpay account. Each printed,
// online-paid order earns the shop: amount - gateway fee - DocuFast commission
// (commission is a % capped per order). Due = everything earned - everything paid.
// It is a running ledger, so an order refunded after a payout simply lowers the
// next one, and nothing is ever double counted.
const PAYOUT_JOB = `j.shop_id = s.id AND j.status = 'printed' AND j.payment_provider = 'razorpay' AND j.account_id IS NULL
  AND s.payouts_from IS NOT NULL AND j.created_at >= s.payouts_from`;

const COUNTER_JOB = `j.shop_id = s.id AND j.status = 'printed' AND j.payment_provider = 'counter'
  AND s.payouts_from IS NOT NULL AND j.created_at >= s.payouts_from`;

const CCOMM = `LEAST(ROUND(j.amount * s.payout_counter_pct / 100), s.payout_comm_cap)`;

const FEE = `ROUND(j.amount * s.payout_fee_pct / 100)`;

const COMM = `LEAST(ROUND(j.amount * s.payout_comm_pct / 100), s.payout_comm_cap)`;

export const UPI_RE = /^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,63}$/i;

async function payoutSums(shopFilter, params) {
  const { rows } = await query(`SELECT s.id, s.name, s.slug, s.partner_name, s.payouts_on, s.payouts_from, s.payout_upi, s.payout_name,
      s.payout_upi_changed_at, s.payout_comm_pct, s.payout_comm_cap, s.payout_fee_pct,
      lp.created_at AS last_paid_at, lp.amount AS last_paid_amount,
      COALESCE((SELECT SUM(amount) FROM payouts p WHERE p.shop_id = s.id), 0) AS paid_out,
      t.orders, t.gross, t.fees, t.comm, n.orders AS new_orders, n.gross AS new_gross, n.fees AS new_fees, n.comm AS new_comm,
      s.payout_counter_pct, c.orders AS c_orders, c.gross AS c_gross, c.comm AS c_comm, cn.orders AS cn_orders, cn.gross AS cn_gross, cn.comm AS cn_comm
    FROM shops s
    LEFT JOIN LATERAL (SELECT created_at, amount FROM payouts p WHERE p.shop_id = s.id ORDER BY created_at DESC LIMIT 1) lp ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${FEE}),0) AS fees, COALESCE(SUM(${COMM}),0) AS comm
      FROM jobs j WHERE ${PAYOUT_JOB}) t ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${FEE}),0) AS fees, COALESCE(SUM(${COMM}),0) AS comm
      FROM jobs j WHERE ${PAYOUT_JOB} AND (lp.created_at IS NULL OR j.printed_at > lp.created_at)) n ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${CCOMM}),0) AS comm
      FROM jobs j WHERE ${COUNTER_JOB}) c ON TRUE
    LEFT JOIN LATERAL (SELECT COUNT(*) AS orders, COALESCE(SUM(j.amount),0) AS gross, COALESCE(SUM(${CCOMM}),0) AS comm
      FROM jobs j WHERE ${COUNTER_JOB} AND (lp.created_at IS NULL OR j.printed_at > lp.created_at)) cn ON TRUE
    ${shopFilter} ORDER BY s.payouts_on DESC NULLS LAST, s.created_at ASC`, params);
  return rows.map(r => {
    const n = v => parseInt(v || 0);
    const earned = n(r.gross) - n(r.fees) - n(r.comm) - n(r.c_comm), paid = n(r.paid_out);
    const online = n(r.new_gross) - n(r.new_fees) - n(r.new_comm);
    return {
      id: r.id, name: r.name, slug: r.slug, partnerName: r.partner_name, payoutsOn: !!r.payouts_on, payoutsFrom: r.payouts_from,
      upi: r.payout_upi, upiName: r.payout_name, upiChangedAt: r.payout_upi_changed_at,
      commPct: Number(r.payout_comm_pct), commCap: n(r.payout_comm_cap), feePct: Number(r.payout_fee_pct),
      earned, paidOut: paid, due: earned - paid, lastPaidAt: r.last_paid_at, lastPaidAmount: r.last_paid_amount === null ? null : n(r.last_paid_amount),
      counterPct: Number(r.payout_counter_pct),
      sinceLast: { orders: n(r.new_orders), gross: n(r.new_gross), fees: n(r.new_fees), comm: n(r.new_comm),
        counterOrders: n(r.cn_orders), counterGross: n(r.cn_gross), counterComm: n(r.cn_comm), net: online - n(r.cn_comm) },
      total: { orders: n(r.orders), gross: n(r.gross), fees: n(r.fees), comm: n(r.comm) + n(r.c_comm),
        counterOrders: n(r.c_orders), counterGross: n(r.c_gross), counterComm: n(r.c_comm) },
    };
  });
}

export async function getPartnerReport() {
  await ensureSchema();
  const shops = await payoutSums('', []);
  const pays = (await query(`SELECT p.id, p.shop_id, s.name AS shop_name, p.amount, p.utr, p.upi, p.note, p.created_at
    FROM payouts p JOIN shops s ON s.id = p.shop_id ORDER BY p.created_at DESC LIMIT 200`)).rows;
  return { shops, payouts: pays };
}

// Owner: switch payouts on/off for a shop and set its rates.
export async function setPartner(shopId, b = {}) {
  await ensureSchema();
  const sets = [], vals = [shopId];
  const add = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.partnerName !== undefined) add('partner_name', String(b.partnerName || '').trim().slice(0, 80) || null);
  if (b.payoutsOn !== undefined) {
    const on = b.payoutsOn === true || b.payoutsOn === 'true';
    add('payouts_on', on);
    if (on) sets.push('payouts_from = COALESCE(payouts_from, now())');
  }
  const pct = (v, label) => { const x = Number(v); if (!(x >= 0 && x <= 50)) throw new Error(label + ' must be between 0 and 50%'); return x; };
  if (b.commPct !== undefined && b.commPct !== '') add('payout_comm_pct', pct(b.commPct, 'Commission'));
  if (b.feePct !== undefined && b.feePct !== '') add('payout_fee_pct', pct(b.feePct, 'Gateway fee'));
  if (b.counterPct !== undefined && b.counterPct !== '') add('payout_counter_pct', pct(b.counterPct, 'Counter commission'));
  if (b.commCap !== undefined && b.commCap !== '') {
    const c = Math.round(Number(b.commCap) * 100); if (!(c >= 0 && c <= 100000)) throw new Error('Commission cap must be between ₹0 and ₹1,000');
    add('payout_comm_cap', c);
  }
  if (!sets.length) throw new Error('Nothing to change');
  await query(`UPDATE shops SET ${sets.join(', ')} WHERE id = $1`, vals);
}

// Owner: record a UPI payment already sent to the shop.
export async function recordPayout(shopId, amountRupees, note, utr) {
  await ensureSchema();
  const amt = Math.round(Number(amountRupees) * 100);
  if (!(amt > 0)) throw new Error('Enter an amount greater than zero');
  const ref = String(utr || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,22}$/.test(ref)) throw new Error('Enter the UTR / UPI reference number from your payment app (12 digits for UPI)');
  const { rows: sh } = await query(`SELECT payout_upi FROM shops WHERE id = $1`, [shopId]);
  if (!sh[0]) throw new Error('Shop not found');
  try {
    await query(`INSERT INTO payouts (shop_id, amount, note, utr, upi) VALUES ($1,$2,$3,$4,$5)`,
      [shopId, amt, String(note || '').slice(0, 120) || null, ref, sh[0].payout_upi || null]);
  } catch (e) {
    if (e.code === '23505') throw new Error('This UTR is already recorded. Check the payout history.');
    throw e;
  }
}

// Shop: its own statement — amount due, what made it up, and every payout with its UTR.
export async function getShopPayoutStatement(shopId) {
  await ensureSchema();
  const [s] = await payoutSums('WHERE s.id = $1', [shopId]);
  if (!s) return null;
  const pays = (await query(`SELECT amount, utr, upi, created_at FROM payouts WHERE shop_id = $1 ORDER BY created_at DESC LIMIT 52`, [shopId])).rows;
  return { ...s, payouts: pays.map(p => ({ amount: parseInt(p.amount), utr: p.utr, upi: p.upi, at: p.created_at })) };
}

// Shop: where it wants to be paid. A change is timestamped so the owner sees it before paying.
export async function setShopPayoutUpi(shopId, upi, name) {
  await ensureSchema();
  const u = String(upi || '').trim().toLowerCase();
  if (!UPI_RE.test(u)) throw new Error('Enter a valid UPI ID, like 9876543210@ybl or shopname@okaxis');
  const nm = String(name || '').trim().slice(0, 80) || null;
  await query(`UPDATE shops SET payout_upi = $2, payout_name = $3,
      payout_upi_changed_at = CASE WHEN payout_upi IS DISTINCT FROM $2 THEN now() ELSE payout_upi_changed_at END WHERE id = $1`, [shopId, u, nm]);
}
