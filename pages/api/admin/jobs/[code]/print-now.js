// POST /api/admin/jobs/<code>/print-now — the order came in while the shop was closed, on a break or
// paused, so it waits until the shop opens. The shop is here now: print it straight away.
// Used by DF Shop (PIN or session) and the PC app (shop key). A shop can only release its own orders.
import { authStaff } from '@/lib/staff';
import { releaseHeld } from '@/lib/printing/queue';
import { api } from '@/lib/api';

async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const ok = await releaseHeld(auth.shop.id, String(req.query.code || ''));
  if (!ok) return res.status(409).json({ error: 'This order is not waiting for the shop to open.' });
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
