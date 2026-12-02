// Shop reviews (one per customer per shop) and private order ratings.
import { run } from '@/lib/core/db';

// ---------------------------------------------------------------- reviews
// Only the person who paid for a printed order can review it. A customer reviews a shop once
// (app users are matched by their app reference); after that each order gets a private rating.
async function shopReviewedBy(job) {
  if (!job.app_ref) return false;
  const { rows } = await run(`SELECT 1 FROM shop_reviews WHERE shop_id=$1 AND app_ref=$2 LIMIT 1`, [job.shop_id, job.app_ref]);
  return !!rows[0];
}

const clean = (v, n) => String(v || '').replace(/<[^>]*>/g, '').trim().slice(0, n) || null;

export async function addReview(job, { rating, body, name }) {
  if (!job.shop_id) return { error: 'This order is not linked to a shop.' };
  if (job.status !== 'printed') return { error: 'You can review once your order has been printed.' };
  const n = parseInt(rating, 10);
  if (!(n >= 1 && n <= 5)) return { error: 'Choose 1 to 5 stars.' };
  if (await shopReviewedBy(job)) return { error: 'You have already reviewed this shop. You can rate this order instead.', shopReviewed: true };
  const ref = job.razorpay_order_id || job.code; // one review per paid order, even with several files
  const { rows } = await run(
    `INSERT INTO shop_reviews (shop_id, job_code, rating, body, name, app_ref) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (job_code) DO NOTHING RETURNING id`, [job.shop_id, ref, n, clean(body, 500), clean(name, 40), job.app_ref || null]);
  if (!rows[0]) return { error: 'You have already reviewed this order.' };
  return { ok: true };
}

// Private rating of one order (seen by the shop, not shown on its public page).
export async function addOrderRating(job, { rating, body }) {
  if (!job.shop_id) return { error: 'This order is not linked to a shop.' };
  if (job.status !== 'printed') return { error: 'You can rate once your order has been printed.' };
  const n = parseInt(rating, 10);
  if (!(n >= 1 && n <= 5)) return { error: 'Choose 1 to 5 stars.' };
  const ref = job.razorpay_order_id || job.code;
  const { rows: rv } = await run(`SELECT 1 FROM shop_reviews WHERE job_code=$1`, [ref]);
  if (rv[0]) return { error: 'You have already reviewed this order.' };
  const { rows } = await run(
    `INSERT INTO order_ratings (job_code, shop_id, rating, body) VALUES ($1,$2,$3,$4) ON CONFLICT (job_code) DO NOTHING RETURNING job_code`,
    [ref, job.shop_id, n, clean(body, 300)]);
  if (!rows[0]) return { error: 'You have already rated this order.' };
  return { ok: true };
}

export async function getReviewForJob(job) {
  const ref = job.razorpay_order_id || job.code;
  const [{ rows: r }, { rows: o }] = await Promise.all([
    run(`SELECT rating, body FROM shop_reviews WHERE job_code=$1`, [ref]),
    run(`SELECT rating, body FROM order_ratings WHERE job_code=$1`, [ref]),
  ]);
  return { review: r[0] || null, orderRating: o[0] || null, shopReviewed: !r[0] && await shopReviewedBy(job) };
}

export async function listOrderRatings(shopId) {
  const { rows } = await run(`SELECT o.rating, o.body, o.created_at, o.job_code FROM order_ratings o WHERE o.shop_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [shopId]);
  return rows.map(r => ({ rating: r.rating, body: r.body, at: r.created_at, order: r.job_code }));
}

export async function listShopReviews(shopId) {
  const { rows } = await run(`SELECT id, rating, body, name, reply, created_at FROM shop_reviews WHERE shop_id=$1 ORDER BY created_at DESC LIMIT 100`, [shopId]);
  return rows;
}

// The shop may answer a review; it can never edit or delete it.
export async function replyToReview(shopId, id, reply) {
  const text = String(reply || '').replace(/<[^>]*>/g, '').trim().slice(0, 500) || null;
  const { rows } = await run(`UPDATE shop_reviews SET reply=$3, reply_at=CASE WHEN $3::text IS NULL THEN NULL ELSE now() END WHERE id=$2 AND shop_id=$1 RETURNING id`, [shopId, parseInt(id, 10), text]);
  return !!rows[0];
}
