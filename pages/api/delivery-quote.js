import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { resolveShop } from '@/lib/shops/shops';
import { deliveryQuote } from '@/lib/nearby';

// Checkout: the doorstep-delivery fee for this shop and the customer's location. The order API works it out again.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!(await rateLimit('dquote:' + clientIp(req), 60, 600))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const { shopSlug, lat, lng } = req.body || {};
  const shop = await resolveShop(typeof shopSlug === 'string' ? shopSlug : null);
  const q = deliveryQuote(shop, { lat, lng });
  res.setHeader('Cache-Control', 'no-store');
  return q.ok ? res.status(200).json({ km: q.km, fee: q.feePaise }) : res.status(400).json({ error: q.error });
}
