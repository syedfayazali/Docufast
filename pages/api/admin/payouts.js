import { getShopPayoutStatement, setShopPayoutUpi } from '@/lib/ledger/payouts';
import { api } from '@/lib/api';

// A shop sees its OWN payout statement and sets where it wants to be paid.
// Keyed to the signed-in shop only; there is no way to name another shop.
async function handler(req, res, auth) {
  try {
    if (req.method === 'GET') return res.status(200).json(await getShopPayoutStatement(auth.shop.id));
    if (req.method === 'PATCH') { await setShopPayoutUpi(auth.shop.id, req.body?.upi, req.body?.name); return res.status(200).json(await getShopPayoutStatement(auth.shop.id)); }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}

export default api({ ANY: handler }, { auth: 'shop' });
