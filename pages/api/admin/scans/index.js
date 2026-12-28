// GET /api/admin/scans — this shop's open scan requests (waiting, scanning, or waiting for cash).
import { api } from '@/lib/api';
import { listOpenForShop } from '@/lib/scans/scans';

async function list(req, res, auth) { return { scans: await listOpenForShop(auth.shop.id) }; }
export default api({ GET: list }, { auth: 'shop' });
