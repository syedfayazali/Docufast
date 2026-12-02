import { isOwner } from '@/lib/auth';
import { authStaff } from '@/lib/staff';
import { listShopPhotos, addShopPhoto, deleteShopPhoto } from '@/lib/shops/listing';
export const config = { api: { bodyParser: { sizeLimit: '1.5mb' } } };

// Shop photos: the shop manages its own (code + PIN); the DocuFast owner can manage any shop's.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  let shopId = null;
  if (isOwner(req)) shopId = String(req.query.shopId || (req.body || {}).shopId || '') || null;
  if (!shopId) {
    const auth = await authStaff(req);
    if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
    shopId = auth.shop.id;
  }
  if (req.method === 'GET') return res.status(200).json({ photos: await listShopPhotos(shopId) });
  if (req.method === 'POST') {
    const r = await addShopPhoto(shopId, (req.body || {}).image);
    return res.status(r.ok ? 201 : 400).json(r);
  }
  if (req.method === 'DELETE') {
    const ok = await deleteShopPhoto(shopId, (req.body || {}).id);
    return res.status(ok ? 200 : 404).json({ ok });
  }
  return res.status(405).json({ error: 'Method not allowed' });
}
