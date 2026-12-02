import { listShopReviews, listOrderRatings, replyToReview } from '@/lib/reviews/reviews';
import { api } from '@/lib/api';

// A shop sees its own reviews and can reply. It cannot edit or remove them.
async function handler(req, res, auth) {
  if (req.method === 'GET') return res.status(200).json({ reviews: await listShopReviews(auth.shop.id), orderRatings: await listOrderRatings(auth.shop.id) });
  if (req.method === 'PATCH') {
    const { id, reply } = req.body || {};
    if (!(await replyToReview(auth.shop.id, id, reply))) return res.status(404).json({ error: 'Review not found' });
    return res.status(200).json({ ok: true });
  }
}

export default api({ GET: handler, PATCH: handler }, { auth: 'shop' });
