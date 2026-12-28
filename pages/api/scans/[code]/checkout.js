// POST /api/scans/<code>/checkout (X-Scan-Token) {format, fileName, email, whatsapp, mode: online|counter}
// Online: answers a Razorpay order to pay. Counter: the shop takes the money and taps "Got cash".
import { api, fail } from '@/lib/api';
import { scanForCustomer, checkout, view, getScan } from '@/lib/scans/scans';
import { tokenOf, refOf } from '@/lib/scans/http';
import { createOrder, isConfigured } from '@/lib/razorpay';
import { getShopById } from '@/lib/shops/shops';
import { settings } from '@/lib/settings';

async function post(req) {
  const s = await scanForCustomer(req.query.code, tokenOf(req), refOf(req));
  const b = req.body || {};
  const mode = b.mode === 'counter' ? 'counter' : 'online';
  if (mode === 'counter') {
    const shop = await getShopById(s.shop_id);
    if (!shop?.counter_on) throw fail(400, 'This shop takes online payment only.');
  } else if (!isConfigured()) throw fail(503, 'Online payment is not available right now. Please pay at the counter.');
  const r = await checkout(s, { format: b.format, fileName: b.fileName, email: b.email, whatsapp: !!b.whatsapp, mode }, createOrder);
  const out = { ...r, scan: await view(await getScan(s.code)) };
  if (r.order) out.razorpayKeyId = settings.razorpayKeyId();
  return out;
}
export default api({ POST: post });
