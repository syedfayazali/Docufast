import { authStaff } from '@/lib/staff';
import { getShopPayoutStatement, setShopPayoutUpi } from '@/lib/ledger/payouts';

// A shop sees its OWN payout statement and sets where it wants to be paid.
// Keyed to the signed-in shop only; there is no way to name another shop.
export default async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return res.status(200).json(await getShopPayoutStatement(auth.shop.id));
    if (req.method === 'PATCH') { await setShopPayoutUpi(auth.shop.id, req.body?.upi, req.body?.name); return res.status(200).json(await getShopPayoutStatement(auth.shop.id)); }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}
