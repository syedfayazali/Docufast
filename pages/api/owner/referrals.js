import { linkReferral, listReferrals, rejectReferral, rewardNow } from '@/lib/referrals';
import { api } from '@/lib/api';

// Owner: every shop-to-shop referral, and the decisions on them.
async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ referrals: await listReferrals() });
  const { action, id, shopId, code, note } = req.body || {};
  try {
    if (action === 'reject') { await rejectReferral(Number(id), note); return res.status(200).json({ ok: true }); }
    if (action === 'reward') { const n = await rewardNow(Number(id)); return res.status(200).json({ ok: true, given: n }); }
    if (action === 'link') { const r = await linkReferral(String(shopId || ''), code); return res.status(200).json({ ok: true, ...r }); }
    return res.status(400).json({ error: 'Unknown action' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}
export default api({ GET: handler, POST: handler }, { auth: 'owner' });
