// POST /api/admin/jobs/<code>/finished — the shop bound / laminated this printed order and it is
// ready. Only the shop's own orders; only printed orders that have finishing. The customer is told
// "ready" once every file of their order is printed and finished.
import { authStaff } from '@/lib/staff';
import { query } from '@/lib/core/db';
import { logStatus } from '@/lib/orders/jobs';
import { customerPrinted } from '@/lib/notify/customer';
import { api } from '@/lib/api';

async function handler(req, res) {
  const auth = await authStaff(req);
  if (!auth.shop) return res.status(auth.status || 401).json({ error: auth.error });
  const code = String(req.query.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const { rows } = await query(
    `UPDATE jobs SET finished_at=now()
     WHERE code=$1 AND shop_id=$2 AND status='printed' AND finished_at IS NULL
       AND COALESCE(finish_spiral_books,0) + COALESCE(finish_laminate_sheets,0) > 0
     RETURNING code`, [code, auth.shop.id]);
  if (!rows.length) return res.status(409).json({ error: 'This order is not waiting for binding or lamination.' });
  await logStatus(code, 'finished', 'shop', 'binding / lamination done');
  await customerPrinted(code);
  return res.status(200).json({ ok: true });
}

export default api({ POST: handler });
