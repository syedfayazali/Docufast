import { getShopAnalytics } from '@/lib/shops/stats';
import { api } from '@/lib/api';

// Insights for the signed-in shop only: peak hours, busy days, orders and revenue.
async function handler(req, res, auth) {
  return res.status(200).json(await getShopAnalytics(auth.shop.id, req.query.days));
}

export default api({ GET: handler }, { auth: 'shop' });
