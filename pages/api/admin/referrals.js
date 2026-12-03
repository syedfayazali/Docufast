import { shopReferralSummary } from '@/lib/referrals';
import { api } from '@/lib/api';

// Shop portal: the shop's invite code, link and the shops it brought in.
async function handler(req, res, auth) {
  const s = await shopReferralSummary(auth.shop.id);
  return res.status(200).json({ ...s, link: `https://software.docufastindia.com/r/${s.code}` });
}
export default api({ GET: handler }, { auth: 'shop' });
