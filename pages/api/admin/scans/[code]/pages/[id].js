// DELETE /api/admin/scans/<code>/pages/<id> — the shop removes a page it sent (before checkout).
import { api, fail } from '@/lib/api';
import { scanForShop, deletePage, view, getScan } from '@/lib/scans/scans';

async function del(req, res, auth) {
  const s = await scanForShop(req.query.code, auth.shop.id);
  if (!['waiting', 'scanning', 'done'].includes(s.status)) throw fail(409, 'Pages cannot be changed after checkout.');
  await deletePage(s.code, req.query.id);
  return view(await getScan(s.code), { forShop: true });
}
export default api({ DELETE: del }, { auth: 'shop' });
