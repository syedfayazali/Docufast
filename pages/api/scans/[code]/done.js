// POST /api/scans/<code>/done (X-Scan-Token) — "All pages done": the shop can't add more pages.
import { api } from '@/lib/api';
import { scanForCustomer, markDone, view, getScan } from '@/lib/scans/scans';
import { tokenOf, refOf } from '@/lib/scans/http';

async function done(req) {
  const s = await scanForCustomer(req.query.code, tokenOf(req), refOf(req));
  await markDone(s);
  return view(await getScan(s.code));
}
export default api({ POST: done });
