// POST /api/admin/jobs/<code>/turned — both sides by hand: the front sides of this order have printed,
// staff turned the stack and put it back in the tray, so the back sides (this job) may print now.
// Used by the shop portal / DF Shop app (PIN or session) and the PC app (shop key). A shop can only
// release its own orders.
import { authStaff } from '@/lib/staff';
import { markTurned } from '@/lib/printing/queue';
import { api } from '@/lib/api';

async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const r = await markTurned(auth.shop.id, String(req.query.code || ''));
  if (r.error) return res.status(409).json({ error: r.error });
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
