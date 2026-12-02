import { PLANS, TRIAL_DAYS, yearlyPrice } from '@/lib/plans';
import { settings } from '@/lib/settings';

// Public: plans and trial length for the landing page.
export default function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  return res.status(200).json({ plans: PLANS.map(p => ({ ...p, yearly: yearlyPrice(p) })), trialDays: TRIAL_DAYS, whatsapp: (settings.supportWhatsapp() || '').replace(/\D/g, '') || null });
}
