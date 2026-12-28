// POST /api/scans/<code>/paid {razorpay_order_id, razorpay_payment_id, razorpay_signature} (X-Scan-Token)
// The payment's signature is checked here before anything is marked paid. Then the PDF is made
// and e-mailed if the customer asked.
import { api, fail } from '@/lib/api';
import { scanForCustomer, markScanPaid, view } from '@/lib/scans/scans';
import { tokenOf, refOf } from '@/lib/scans/http';
import { verifySignature } from '@/lib/razorpay';

async function post(req) {
  const s = await scanForCustomer(req.query.code, tokenOf(req), refOf(req));
  const b = req.body || {};
  if (!s.razorpay_order_id || b.razorpay_order_id !== s.razorpay_order_id) throw fail(400, 'This payment is not for this scan.');
  if (!verifySignature(b)) throw fail(400, 'Payment could not be verified.');
  return view(await markScanPaid(s.code, { provider: 'razorpay', paymentId: String(b.razorpay_payment_id).slice(0, 64) }));
}
export default api({ POST: post });
