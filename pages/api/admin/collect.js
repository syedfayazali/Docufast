import { authStaff } from '@/lib/staff';
import { markCollected } from '@/lib/orders/counter';
import { releaseCounterJob } from '@/lib/orders/counter';

// Counter: staff enter the customer's order code.
// - A "Pay at counter" order on hold is sent to the printer now (collect the money).
// - A printed order is marked collected (handed over).
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const code = (req.body || {}).code;
  const rel = await releaseCounterJob(auth.shop.id, code);
  if (rel.ok) return res.status(200).json(rel);
  const r = await markCollected(auth.shop.id, code);
  return res.status(r.ok ? 200 : 400).json(r);
}
