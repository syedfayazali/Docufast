import { markCollected } from '@/lib/orders/counter';
import { releaseCounterJob } from '@/lib/orders/counter';
import { api } from '@/lib/api';

// Counter: staff enter the customer's order code.
// - A "Pay at counter" order on hold is sent to the printer now (collect the money).
// - A printed order is marked collected (handed over).
async function handler(req, res, auth) {
  const code = (req.body || {}).code;
  const rel = await releaseCounterJob(auth.shop.id, code);
  if (rel.ok) return res.status(200).json(rel);
  const r = await markCollected(auth.shop.id, code);
  return res.status(r.ok ? 200 : 400).json(r);
}

export default api({ POST: handler }, { auth: 'shop' });
