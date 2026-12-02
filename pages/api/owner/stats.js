import { isLegacyAgentKey } from '@/lib/auth';
import { browserPush, ownerChannel } from '@/lib/wake';
import { getOwnerStats } from '@/lib/owner/owner';
import { listPrinters } from '@/lib/printing/printers';
import { api } from '@/lib/api';

async function handler(req, res) {

  const [stats, printers] = await Promise.all([getOwnerStats(), listPrinters()]);
  return res.status(200).json({ ...stats, printers, push: browserPush(ownerChannel()) });
}

export default api({ GET: handler }, { auth: 'owner' });
