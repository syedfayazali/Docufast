import { findReferrer, REFERRAL } from '@/lib/referrals';
import { api } from '@/lib/api';

// Public: the pricing page shows "<shop> invited you" for an invite code. Name and town only.
async function handler(req, res) {
  const r = await findReferrer(req.query.code);
  if (!r) return res.status(404).json({ error: 'Unknown invite code' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json({ name: r.name, city: r.city || null, trialDays: REFERRAL.trialDays });
}
export default api({ GET: handler });
