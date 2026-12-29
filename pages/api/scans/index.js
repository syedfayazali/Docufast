// POST /api/scans {shop, consent} — a customer starts a scan at a shop. Answers the short code to show
// at the counter and the secret only this phone keeps (it sees the pages and pays with it).
import { api, fail } from '@/lib/api';
import { getShopBySlug } from '@/lib/shops/shops';
import { startScan } from '@/lib/scans/scans';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { requireHuman } from '@/lib/core/human';

async function start(req) {
  requireHuman(req);
  if (!(await rateLimit('scan:' + clientIp(req), 12, 600))) throw fail(429, 'Too many scans from this connection. Please wait a few minutes.');
  const b = req.body || {};
  const shop = await getShopBySlug(String(b.shop || '').slice(0, 80));
  if (!shop) throw fail(404, 'Shop not found.');
  return startScan(shop, { consent: !!b.consent, appRef: b.appRef });
}
export default api({ POST: start });
