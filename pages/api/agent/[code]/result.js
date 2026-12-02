import { getPlan } from '@/lib/plans';
import { isLegacyAgentKey } from '@/lib/auth';
import { getJob } from '@/lib/orders/jobs';
import { checkAndBindMachine } from '@/lib/printing/printers';
import { reportPrintResult } from '@/lib/printing/queue';
import { getShopByApiKey } from '@/lib/shops/shops';
import { api } from '@/lib/api';

async function handler(req, res) {

  const agentKey = req.headers['x-agent-key'];
  const isLegacy = isLegacyAgentKey(agentKey);
  let shop = null;
  if (!isLegacy) {
    shop = await getShopByApiKey(agentKey);
    if (!shop) return res.status(401).json({ error: 'Invalid agent key' });
    // The key only works on the computer(s) it is bound to.
    const mid = req.headers['x-machine-id'];
    const p = getPlan(shop.plan);
    const bind = await checkAndBindMachine(shop.id, mid ? String(mid).slice(0, 100) : null, null, p ? p.maxPrinters : 1);
    if (!bind.ok) return res.status(409).json({ error: 'duplicate_key', message: 'This shop key is active on another computer.' });
  }

  const { code } = req.query;
  const { success, error } = req.body || {};

  const job = await getJob(code);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  // A shop key may only report on its own jobs.
  if (shop && job.shop_id && job.shop_id !== shop.id) return res.status(404).json({ error: 'Job not found' });

  return res.status(200).json(await reportPrintResult(job, { success, error }));
}

export default api({ POST: handler });
