import { listCoupons, createCoupon, setCouponActive } from '@/lib/catalog/coupons';
import { api } from '@/lib/api';

// Owner-only coupon / referral code management.
async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ coupons: await listCoupons() });
  if (req.method === 'POST') {
    try { return res.status(201).json({ coupon: await createCoupon(req.body || {}) }); }
    catch (e) { return res.status(e.code === '23505' ? 409 : 400).json({ error: e.code === '23505' ? 'That code already exists' : e.message }); }
  }
  if (req.method === 'PATCH') {
    const c = await setCouponActive(req.body?.code, !!req.body?.active);
    return c ? res.status(200).json({ coupon: c }) : res.status(404).json({ error: 'Code not found' });
  }
}

export default api({ GET: handler, PATCH: handler, POST: handler }, { auth: 'owner' });
