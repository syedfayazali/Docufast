import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { getJob, canDeleteJob } from '@/lib/orders/jobs';
import { addReview, addOrderRating, getReviewForJob } from '@/lib/reviews/reviews';

// Reviews come only from the person who paid: they prove it with the secret kept on
// their phone at order time, or with the full Razorpay payment id.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!(await rateLimit('review:' + clientIp(req), 20, 600))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const job = await getJob(String(req.query.code || '').trim().toUpperCase());
  if (!job) return res.status(404).json({ error: 'No order found' });
  const { token, paymentId, rating, body, name, check, kind } = req.body || {};
  if (!canDeleteJob(job, { token, paymentId })) return res.status(403).json({ error: 'Only the person who paid can review this order.' });
  if (check) return res.status(200).json(await getReviewForJob(job));
  const r = kind === 'order' ? await addOrderRating(job, { rating, body }) : await addReview(job, { rating, body, name });
  if (r.error) return res.status(400).json({ error: r.error, shopReviewed: !!r.shopReviewed });
  return res.status(201).json({ ok: true });
}
