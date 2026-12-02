import { authStaff } from '@/lib/staff';
import { getShopAnalytics } from '@/lib/shops/stats';

// Insights for the signed-in shop only: peak hours, busy days, orders and revenue.
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json(await getShopAnalytics(auth.shop.id, req.query.days));
}
