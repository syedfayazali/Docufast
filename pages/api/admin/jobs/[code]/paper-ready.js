// POST /api/admin/jobs/<code>/paper-ready — the shop loaded the order's paper (glossy, bond, Legal, A3); this order
// may print now. Used by the shop portal / DF Shop app (PIN or session) and the PC app (shop key).
// A shop can only release its own orders.
import { authStaff } from '@/lib/staff';
import { markPaperReady } from '@/lib/printing/queue';
import { api } from '@/lib/api';

async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const ok = await markPaperReady(auth.shop.id, String(req.query.code || ''));
  if (!ok) return res.status(409).json({ error: 'This order is not waiting for paper to be loaded.' });
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
