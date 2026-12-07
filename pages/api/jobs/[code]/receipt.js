import { rateLimit, rateLimitBlocked, clientIp } from '@/lib/core/rateLimit';
import { getJob, getJobStatusExtras } from '@/lib/orders/jobs';
import { api } from '@/lib/api';

// Customer receipt data. Only for orders that were actually paid. This is a
// payment receipt, NOT a tax invoice (the business has no GSTIN), and the page
// says so. The payment id is shortened to its last 4 characters.
async function handler(req, res) {
  const guessKey = 'guess:' + clientIp(req);
  if (await rateLimitBlocked(guessKey, 30)) return res.status(429).json({ error: 'Too many wrong codes. Please wait a few minutes.' });
  const job = await getJob(String(req.query.code || '').trim().toUpperCase());
  if (job && job.payment_provider === 'counter') {
    return res.status(404).json({ error: 'This order was paid at the shop counter. Please ask the shop for a bill.' });
  }
  if (!job || !['paid', 'printed', 'refunded'].includes(job.status)) {
    await rateLimit(guessKey, 30, 600);
    return res.status(404).json({ error: 'No paid order found with that code' });
  }
  let extras = {};
  try { extras = await getJobStatusExtras(job); } catch { /* receipt still works without shop details */ }
  const fee = job.service_fee || 0;
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    receipt: {
      code: job.code,
      date: job.created_at,
      shopName: extras.shopName || 'DocuFast India',
      shopAddress: [extras.shopAddress, extras.shopCity].filter(Boolean).join(', '),
      filename: job.filename,
      pages: job.pages,
      copies: job.copies,
      colorMode: job.color_mode,
      duplex: !!job.duplex,
      serviceName: job.service_name || null,
      sigStatus: job.sig_status || null,
      sigSigner: job.sig_signer || null,
      serviceFee: fee,
      discount: job.discount || 0,
      couponCode: job.coupon_code || null,
      printCharge: job.amount - fee + (job.discount || 0),
      total: job.amount,
      paymentRef: job.razorpay_payment_id ? '…' + String(job.razorpay_payment_id).slice(-4) : null,
      status: job.status,
      refundedAmount: job.refund_amount || 0,
    },
  });
}

export default api({ GET: handler });
