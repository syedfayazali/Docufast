import { PLANS, TRIAL_DAYS, yearlyPrice } from '@/lib/plans';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

// Public: plans and trial length for the landing page.
export default api({
  GET: (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return { plans: PLANS.map(p => ({ ...p, yearly: yearlyPrice(p) })), trialDays: TRIAL_DAYS, whatsapp: (settings.supportWhatsapp() || '').replace(/\D/g, '') || null };
  },
});
