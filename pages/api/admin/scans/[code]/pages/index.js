// POST /api/admin/scans/<code>/pages — one scanned page, the raw JPEG as the body (Content-Type: image/jpeg).
// From the shop scanner (DF Shop app / PC app) or the phone camera. Max 4 MB.
import { scanForShop, addPage, view, getScan } from '@/lib/scans/scans';
import { readRaw } from '@/lib/scans/http';
import { api, fail } from '@/lib/api';

export const config = { api: { bodyParser: false } };

async function post(req, res, auth) {
  const s = await scanForShop(req.query.code, auth.shop.id);
  let buf;
  try { buf = await readRaw(req, 4 * 1024 * 1024); }
  catch (e) { throw fail(e.tooLarge ? 413 : 400, e.tooLarge ? 'The page image is too large (max 4 MB).' : 'Upload failed.'); }
  const id = await addPage(s, buf);
  return { id: String(id), scan: await view(await getScan(s.code), { forShop: true }) };
}
export default api({ POST: post }, { auth: 'shop' });
