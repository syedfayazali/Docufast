import { authStaff } from '@/lib/staff';
import { getShopProfile, setShopName, setShopLogo, removeShopLogo } from '@/lib/shops/profile';
export const config = { api: { bodyParser: { sizeLimit: '600kb' } } };

// A shop sets its OWN display name and logo. Keyed to the signed-in shop only.
export default async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const id = auth.shop.id;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET') return res.status(200).json(await getShopProfile(id));
    if (req.method === 'PATCH') { await setShopName(id, (req.body || {}).name); return res.status(200).json(await getShopProfile(id)); }
    if (req.method === 'POST') { await setShopLogo(id, (req.body || {}).logo); return res.status(200).json(await getShopProfile(id)); }
    if (req.method === 'DELETE') { await removeShopLogo(id); return res.status(200).json(await getShopProfile(id)); }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}
