import { isLegacyAgentKey } from '@/lib/auth';
// Each shop's agent calls this on startup and periodically thereafter.
// It identifies itself with the shop's api_key (x-agent-key header),
// registers its printer by name, and gets back a printerId to stamp on jobs.
//
// It also enforces one-shop-key-one-computer: the agent sends a stable
// x-machine-id header with every call (heartbeat AND pending, see
// pending.js). The FIRST computer to call in with a given shop key claims
// it; any OTHER computer using the same key gets rejected with 409 instead
// of silently running alongside the original and racing it for jobs.
import { registerPrinter, heartbeatPrinter, checkAndBindMachine, recordAgentInfo, printerSlotFree } from '@/lib/printing/printers';
import { countWaitingJobs } from '@/lib/printing/queue';
import { getShopByApiKey } from '@/lib/shops/shops';
import { getPlan } from '@/lib/plans';
import { api } from '@/lib/api';
import { query } from '@/lib/core/db';
import { cleanCaps } from '@/lib/shops/abilities';

async function handler(req, res) {

  const agentKey = req.headers['x-agent-key'];
  const machineId = req.headers['x-machine-id'] || null;
  const machineName = req.headers['x-machine-name'] || null;
  const { printerName, printerId } = req.body || {};
  // What the PC's printer(s) can do, from Windows (PC app 2.2+). Saved so customers only see what it can print.
  const caps = cleanCaps((req.body || {}).caps);
  const saveCaps = (id) => (caps && id ? query(`UPDATE printers SET caps=$2 WHERE id=$1`, [id, JSON.stringify(caps)]).catch(() => {}) : null);

  // Support both old AGENT_KEY (single-shop) and per-shop api_key
  let shopId = null, shopPlan = null;
  if (isLegacyAgentKey(agentKey)) {
    // Legacy single-shop mode — no shopId, so no machine-binding to check.
  } else {
    const shop = await getShopByApiKey(agentKey);
    if (!shop) return res.status(401).json({ error: 'Invalid agent key' });
    shopId = shop.id;
    shopPlan = getPlan(shop.plan);

    const bind = await checkAndBindMachine(shopId, machineId, machineName, shopPlan ? shopPlan.maxPrinters : 1);
    if (!bind.ok) {
      return res.status(409).json({
        error: 'duplicate_key',
        message: 'This shop key is already active on another computer. If you\'ve moved to a new PC, ask the platform owner to reset it for this shop.',
      });
    }
  }

  if (shopId && printerName) {
    if (shopPlan && !(await printerSlotFree(shopId, printerId, printerName, shopPlan.maxPrinters))) {
      return res.status(403).json({ error: 'printer_limit', message: `Your ${shopPlan.name} plan covers ${shopPlan.maxPrinters} printer${shopPlan.maxPrinters > 1 ? 's' : ''}. Upgrade to add more.` });
    }
    const printer = await registerPrinter({ shopId, printerId, name: printerName });
    await recordAgentInfo(printer.id, { push: req.headers['x-push-state'], version: req.headers['x-agent-version'], reason: req.headers['x-push-reason'], printerState: req.headers['x-printer-state'] }).catch(() => {});
    await saveCaps(printer.id);
    const waiting = await countWaitingJobs(shopId).catch(() => 0);
    return res.status(200).json({ ok: true, printerId: printer.id, shopId, waiting });
  }

  if (printerId) {
    await heartbeatPrinter(printerId).catch(() => {});
    await saveCaps(printerId);
    await recordAgentInfo(printerId, { push: req.headers['x-push-state'], version: req.headers['x-agent-version'], reason: req.headers['x-push-reason'], printerState: req.headers['x-printer-state'] }).catch(() => {});
  }

  const waiting = shopId ? await countWaitingJobs(shopId).catch(() => 0) : 0;
  return res.status(200).json({ ok: true, ts: Date.now(), waiting });
}

export default api({ POST: handler });
