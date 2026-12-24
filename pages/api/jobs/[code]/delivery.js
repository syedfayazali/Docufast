import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { getJob, canDeleteJob } from '@/lib/orders/jobs';
import { createOrder, isConfigured, verifySignature } from '@/lib/razorpay';
import { quoteForJob, upsertDelivery, getDeliveryForJob, customerDelivery, markDeliveryPaid } from '@/lib/delivery/deliveries';
import { DELIVERY, TOWN, deliveryCityNames } from '@/lib/nearby';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

// Home delivery for a paid print order. Only the payer (secret token from order time,
// or the full payment id) can see the handover code or book delivery.
async function handler(req, res) {
  if (!(await rateLimit('delivery:' + clientIp(req), 40, 600))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const job = await getJob(String(req.query.code || '').trim().toUpperCase());
  if (!job) return res.status(404).json({ error: 'No order found' });
  const b = req.body || {};
  const owner = canDeleteJob(job, { token: b.token, paymentId: b.paymentId });
  res.setHeader('Cache-Control', 'no-store');

  if (b.action === 'get') {
    const d = await getDeliveryForJob(job);
    return res.status(200).json({ delivery: customerDelivery(d && d.status !== 'pending_payment' ? d : null, { withOtp: owner }), canBook: owner && !!job.shop_id && ['paid', 'printed'].includes(job.status), rules: { ...DELIVERY, town: deliveryCityNames() || TOWN.name } });
  }
  if (!owner) return res.status(403).json({ error: 'Open this page on the phone you ordered from.' });

  if (b.action === 'quote') {
    const q = await quoteForJob(job, { lat: b.lat, lng: b.lng });
    return res.status(q.ok ? 200 : 400).json(q.ok ? { km: q.km, fee: q.feePaise } : { error: q.error });
  }
  if (b.action === 'book') {
    const pre = await quoteForJob(job, { lat: b.lat, lng: b.lng });
    if (!pre.ok) return res.status(400).json({ error: pre.error });
    if (!isConfigured()) {
      if (!settings.mockPaymentsAllowed()) return res.status(503).json({ error: 'Payments are not set up.' });
      const mockId = 'mock_dlv_' + job.code + '_' + Date.now();
      const r = await upsertDelivery(job, b, mockId);
      if (!r.ok) return res.status(400).json({ error: r.error });
      await markDeliveryPaid(mockId, 'mock_payment');
      return res.status(201).json({ mock: true });
    }
    let orderId;
    try { ({ orderId } = await createOrder({ amountPaise: pre.feePaise, receipt: 'DLV-' + job.code })); }
    catch (e) { console.error('delivery order failed:', e.message); return res.status(502).json({ error: 'Payment setup failed. Please try again.' }); }
    const r = await upsertDelivery(job, b, orderId);
    if (!r.ok) return res.status(400).json({ error: r.error });
    return res.status(201).json({ razorpayOrderId: orderId, razorpayKeyId: settings.razorpayKeyId(), amount: r.delivery.fee, km: Number(r.delivery.km) });
  }
  if (b.action === 'verify') {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = b;
    if (!verifySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature })) return res.status(400).json({ error: 'Payment could not be verified.' });
    const d = await getDeliveryForJob(job);
    if (!d || d.razorpay_order_id !== razorpay_order_id) return res.status(400).json({ error: 'This payment is not for this order.' });
    await markDeliveryPaid(razorpay_order_id, razorpay_payment_id);
    return res.status(200).json({ ok: true });
  }
  return res.status(400).json({ error: 'Unknown action' });
}

export default api({ POST: handler });
