import { authStaff } from '@/lib/staff';
import { markCollected } from '@/lib/local';

// Counter handover: staff enter the customer's order code and the order is marked collected.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const r = await markCollected(auth.shop.id, (req.body || {}).code);
  return res.status(r.ok ? 200 : 400).json(r);
}
