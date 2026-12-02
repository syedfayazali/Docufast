import { isOwner, isLegacyAgentKey } from '@/lib/auth';
import { listRecentJobs, publicView } from '@/lib/orders/jobs';
import { getShopToday } from '@/lib/shops/stats';
import { authStaff } from '@/lib/staff';
import { browserPush, shopChannel, ownerChannel } from '@/lib/wake';
import { deliveryFlags } from '@/lib/delivery/deliveries';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  // Shop dashboard: authenticate with shop's own API key
  const shopKey = req.headers['x-shop-key'];

  let shopId = null;
  let shopName = null;
  let shopSlug = null;
  let shopApiKey = null;

  const hasStaffCreds = (req.headers['x-staff-slug'] && req.headers['x-staff-pin']) || shopKey || /^Bearer /.test(req.headers.authorization || '');   // PIN, shop key, or the desktop app's signed-in session
  if (hasStaffCreds) {
    // Shop-scoped view — only show this shop's jobs
    const auth = await authStaff(req);
    if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
    shopId = auth.shop.id;
    shopName = auth.shop.name;
    shopSlug = auth.shop.slug;
    shopApiKey = auth.shop.api_key;
  } else if (!isOwner(req)) {
    // Neither staff login nor owner key — unauthorized
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const jobs = (await listRecentJobs({ shopId, limit: 100 })).map(publicView);
  // Orders going out with a DocuFast delivery executive (the board shows a badge so staff keep them aside).
  try { const f = await deliveryFlags(jobs.map(j => j.code)); jobs.forEach(j => { if (f[j.code]) j.delivery = f[j.code]; }); } catch { /* board works without it */ }
  const revenue = jobs.filter(j => j.status === 'printed').reduce((s, j) => s + j.amount, 0);

  const today = shopId ? await getShopToday(shopId).catch(() => null) : null;
  const push = browserPush(shopApiKey ? shopChannel(shopApiKey) : ownerChannel());
  return res.status(200).json({ jobs, revenueToday: revenue, shopName, shopSlug, today, push });
}
