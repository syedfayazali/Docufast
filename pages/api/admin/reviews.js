import { authStaff } from '@/lib/staff';
import { listShopReviews, listOrderRatings, replyToReview } from '@/lib/reviews/reviews';

// A shop sees its own reviews and can reply. It cannot edit or remove them.
export default async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.status(200).json({ reviews: await listShopReviews(auth.shop.id), orderRatings: await listOrderRatings(auth.shop.id) });
  if (req.method === 'PATCH') {
    const { id, reply } = req.body || {};
    if (!(await replyToReview(auth.shop.id, id, reply))) return res.status(404).json({ error: 'Review not found' });
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}
