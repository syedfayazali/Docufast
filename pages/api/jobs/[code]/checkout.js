// GET /api/jobs/<code>/checkout?t=<signature> — what the WhatsApp pay page (public/wa-pay.html) needs
// to open Razorpay for one print order. Only with the signature from the pay link (lib/whatsapp/payLink.js).
// No file name or file is ever returned.
import { getJob } from '@/lib/orders/jobs';
import { checkPaySig } from '@/lib/whatsapp/payLink';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { query } from '@/lib/core/db';
import { settings } from '@/lib/settings';
import { api, fail } from '@/lib/api';

async function handler(req) {
  if (!(await rateLimit('wapay:' + clientIp(req), 60, 600))) throw fail(429, 'Too many tries. Please wait a few minutes.');
  const code = String(req.query.code || '').toUpperCase();
  if (!checkPaySig(code, req.query.t)) throw fail(404, 'This payment link is not valid.');
  const job = await getJob(code);
  if (!job) throw fail(404, 'This order was not found. It may have expired; send your file again on WhatsApp.');
  const { rows } = await query(`SELECT name FROM shops WHERE id=$1`, [job.shop_id]);
  // Doorstep delivery booked with the order: its fee is in the same Razorpay order, so show it and the full total.
  const dl = await query(`SELECT fee, address FROM deliveries WHERE order_ref=$1 AND status <> 'cancelled' LIMIT 1`, [job.razorpay_order_id || job.code]).catch(() => ({ rows: [] }));
  const deliveryFee = Number(dl.rows[0]?.fee || 0);
  // Several files sent together share one Razorpay order: show and charge them together.
  const all = job.razorpay_order_id
    ? (await query(`SELECT amount, pages FROM jobs WHERE razorpay_order_id=$1`, [job.razorpay_order_id]).catch(() => ({ rows: [] }))).rows
    : [];
  const files = all.length > 1 ? all.length : 1;
  const printAmount = files > 1 ? all.reduce((t, r) => t + r.amount, 0) : job.amount;
  const view = { code: job.code, shop: rows[0]?.name || 'DocuFast shop', pages: files > 1 ? all.reduce((t, r) => t + (r.pages || 0), 0) : job.pages, copies: job.copies, colorMode: job.color_mode, duplex: job.duplex,
    files, amount: printAmount + deliveryFee, printAmount, deliveryFee, ...(deliveryFee ? { deliveryTo: String(dl.rows[0].address || '').slice(0, 120) } : {}) };
  if (job.status !== 'pending_payment') return { ...view, paid: !['expired', 'refunded'].includes(job.status), status: job.status };
  if (job.payment_provider !== 'razorpay' || !job.razorpay_order_id) throw fail(409, 'This order cannot be paid online.');
  return { ...view, paid: false, razorpayOrderId: job.razorpay_order_id, razorpayKeyId: settings.razorpayKeyId() };
}

export default api({ GET: handler });
