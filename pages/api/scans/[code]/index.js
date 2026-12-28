// GET /api/scans/<code> (X-Scan-Token) — the customer's live view: pages so far, price, and the files once paid.
import { api } from '@/lib/api';
import { scanForCustomer, view } from '@/lib/scans/scans';
import { tokenOf, refOf } from '@/lib/scans/http';

async function get(req) {
  const s = await scanForCustomer(req.query.code, tokenOf(req), refOf(req));
  return view(s);
}
export default api({ GET: get });
