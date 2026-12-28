// DELETE /api/scans/<code>/pages/<id> (X-Scan-Token) — the customer removes an unclear page.
import { api } from '@/lib/api';
import { scanForCustomer, customerDeletePage, view } from '@/lib/scans/scans';
import { tokenOf, refOf } from '@/lib/scans/http';

async function del(req) {
  const s = await scanForCustomer(req.query.code, tokenOf(req), refOf(req));
  await customerDeletePage(s, req.query.id);
  return view(s);
}
export default api({ DELETE: del });
