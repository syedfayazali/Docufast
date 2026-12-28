// Pay at counter (orders on hold until paid at the shop) and handing orders over.
import { query, run } from '@/lib/core/db';
import { canDeleteJob, logStatus, wakeShopForJob } from '@/lib/orders/jobs';
import { alertNewOrder, alertCounterOrder } from '@/lib/notify/events';
import { customerCounterPaid } from '@/lib/notify/customer';

// ---- Pay at counter ----
// The customer chose to pay at the shop. Their order was created like any other (with a
// Razorpay order, so they can still pay online later); here it moves to 'on_hold', which the
// shop PC never prints. Proof of ownership: the secret token given when the order was made.
// codes: one order, or every file of one multi-file order.
export async function holdForCounter(codes, tokens) {
  const list = [...new Set((codes || []).map(c => String(c || '').trim().toUpperCase()))].filter(Boolean).slice(0, 20);
  if (!list.length) return { ok: false, error: 'Missing order code' };
  const { rows: jobs } = await query(`SELECT j.*, s.counter_on, s.counter_max, s.counter_auto FROM jobs j LEFT JOIN shops s ON s.id = j.shop_id WHERE j.code = ANY($1)`, [list]);
  if (jobs.length !== list.length) return { ok: false, error: 'Order not found' };
  for (const j of jobs) {
    if (!canDeleteJob(j, { token: (tokens || {})[j.code] })) return { ok: false, error: 'This order was made on another device' };
    if (j.status !== 'pending_payment') return { ok: false, error: `Order ${j.code} is already ${j.status}` };
    if (!j.shop_id || !j.counter_on) return { ok: false, error: 'This shop takes online payment only' };
    if (j.account_id) return { ok: false, error: 'Business account orders are billed to the account' };
  }
  if (new Set(jobs.map(j => j.shop_id)).size !== 1) return { ok: false, error: 'All files must be for one shop' };
  const total = jobs.reduce((a, j) => a + j.amount, 0), max = jobs[0].counter_max;
  if (total > max) return { ok: false, error: `Pay at counter is for orders up to ₹${max / 100}. Please pay online for this one.` };
  const ref = jobs[0].razorpay_order_id || jobs[0].code;
  const dl = await query(`SELECT 1 FROM deliveries WHERE order_ref=$1 AND status <> 'cancelled' LIMIT 1`, [ref]).catch(() => ({ rows: [] }));
  if (dl.rows[0]) return { ok: false, error: 'Home delivery needs online payment' };
  // Small orders the shop is happy to print straight away (its own setting; 0 = never).
  const auto = jobs[0].counter_auto > 0 && total <= jobs[0].counter_auto;
  const upd = await query(
    `UPDATE jobs SET status = $2, payment_provider = 'counter', razorpay_payment_id = CASE WHEN $2 = 'paid' THEN 'counter' ELSE NULL END
     WHERE code = ANY($1) AND status = 'pending_payment' RETURNING code`, [list, auto ? 'paid' : 'on_hold']);
  for (const r of upd.rows) await logStatus(r.code, auto ? 'paid' : 'on_hold', 'customer', auto ? 'pay at counter (prints now)' : 'pay at counter');
  if (auto) await wakeShopForJob(list[0]);
  // ring the shop's DF Shop app: a counter order waits for the customer; a small one prints now
  if (upd.rows.length) await (auto ? alertNewOrder(list[0]) : alertCounterOrder(list[0]));
  return { ok: true, autoPrint: auto, jobs: (await query(`SELECT * FROM jobs WHERE code = ANY($1) ORDER BY created_at, code`, [list])).rows };
}

// The customer is at the counter: print their on-hold order (all files of it) now.
export async function releaseCounterJob(shopId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const { rows } = await query(`SELECT code, razorpay_order_id, status FROM jobs WHERE code=$1 AND shop_id=$2`, [code, shopId]);
  const j = rows[0];
  if (!j || j.status !== 'on_hold') return { ok: false };
  const upd = await query(
    `UPDATE jobs SET status='paid', razorpay_payment_id='counter', hold_until=NULL WHERE shop_id=$1 AND status='on_hold'
       AND (code=$2 OR ($3::text IS NOT NULL AND razorpay_order_id=$3)) RETURNING code, filename, amount`,
    [shopId, code, j.razorpay_order_id || null]);
  for (const r of upd.rows) await logStatus(r.code, 'paid', 'shop', 'customer at counter');
  await wakeShopForJob(code);
  if (upd.rows.length) await customerCounterPaid(code, 'release');   // WhatsApp customers: the receipt
  return { ok: true, released: true, files: upd.rows, amount: upd.rows.reduce((a, r) => a + r.amount, 0) };
}

// Shop owner: Pay at counter on/off, the biggest order allowed, and an optional
// "print straight away under ₹X" for small jobs. Amounts in rupees.
export async function setShopCounter(shopId, { on, max, auto } = {}) {
  const m = Math.round(Number(max) * 100), a = Math.round(Number(auto || 0) * 100);
  if (!(m >= 1000 && m <= 500000)) throw new Error('Keep the limit between ₹10 and ₹5,000');
  if (!(a >= 0 && a <= m)) throw new Error('"Print straight away" must be ₹0 (off) or up to the limit');
  await query(`UPDATE shops SET counter_on=$2, counter_max=$3, counter_auto=$4 WHERE id=$1`, [shopId, on === true || on === 'true', m, a]);
}

// ---------------------------------------------------------------- handover at the counter
// The shop enters the customer's code: every printed file of that order is marked collected.
export async function markCollected(shopId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  if (code.length < 4) return { ok: false, error: 'Enter the order code from the customer.' };
  const { rows } = await run(`SELECT * FROM jobs WHERE code=$1 AND shop_id=$2`, [code, shopId]);
  const job = rows[0];
  if (!job) return { ok: false, error: `No order ${code} at this shop. Check the code.` };
  if (job.collected_at) return { ok: false, error: `${code} was already handed over at ${new Date(job.collected_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}.` };
  if (job.status === 'pending_payment') return { ok: false, error: `${code} is not paid. Do not hand it over.` };
  if (job.status === 'paid') return { ok: false, error: `${code} has not printed yet.` };
  if (job.status !== 'printed') return { ok: false, error: `${code} cannot be handed over (${job.status}).` };
  if ((job.finish_spiral_books || job.finish_laminate_sheets) && !job.finished_at) return { ok: false, error: `${code} still needs ${[job.finish_spiral_books ? 'spiral binding' : '', job.finish_laminate_sheets ? 'lamination' : ''].filter(Boolean).join(' and ')}. Finish it and tap Ready first.` };
  const dl = await run(`SELECT status FROM deliveries WHERE order_ref=$1 AND status NOT IN ('pending_payment','cancelled')`, [job.razorpay_order_id || job.code]);
  if (dl.rows[0]) return { ok: false, error: `${code} goes by home delivery. Give it only to the DocuFast executive.` };
  const upd = await run(
    `UPDATE jobs SET collected_at=now() WHERE shop_id=$1 AND status='printed' AND collected_at IS NULL
       AND (code=$2 OR ($3::text IS NOT NULL AND razorpay_order_id=$3)) RETURNING code, filename, pages, copies`,
    [shopId, code, job.razorpay_order_id || null]);
  for (const r of upd.rows) await logStatus(r.code, 'collected', 'shop');
  if (upd.rows.length && job.payment_provider === 'counter') await customerCounterPaid(code, 'collected');
  return { ok: true, files: upd.rows };
}
