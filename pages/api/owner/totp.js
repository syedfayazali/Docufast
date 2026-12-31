// Owner two-step sign-in set-up. GET -> { on }. POST { action: 'start' } -> { secret, uri } (a new key,
// not active until confirmed); { action: 'confirm', code }; { action: 'off', code } (needs a current code).
import { ownerTotpOn, startOwnerTotp, confirmOwnerTotp, disableOwnerTotp } from '@/lib/owner/owner';
import { clientIp } from '@/lib/core/rateLimit';
import { writeAudit } from '@/lib/audit';
import { api } from '@/lib/api';

async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ on: await ownerTotpOn() });
  const { action, code } = req.body || {};
  let r;
  if (action === 'start') r = { ok: true, ...(await startOwnerTotp()) };
  else if (action === 'confirm') r = await confirmOwnerTotp(code);
  else if (action === 'off') r = await disableOwnerTotp(code, clientIp(req));
  else return res.status(400).json({ error: 'Unknown action' });
  await writeAudit(req, { actor: 'owner', status: r.ok ? 200 : (r.status || 400), detail: { twoStep: action } });
  if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
  return res.status(200).json(r);
}

export default api({ GET: handler, POST: handler }, { auth: 'owner' });
