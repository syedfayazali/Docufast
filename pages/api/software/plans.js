import { FAMILIES, PLANS, TRIAL_DAYS, EXTRAS, yearlyPrice, yearlySavePct } from '@/lib/plans';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

// Public: plans and trial length for the landing page.
export default api({
  GET: (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return { families: FAMILIES, plans: PLANS.map(p => ({ ...p, yearly: yearlyPrice(p), savePct: yearlySavePct(p) })), extras: Object.values(EXTRAS), trialDays: TRIAL_DAYS, whatsapp: (settings.supportWhatsapp() || '').replace(/\D/g, '') || null };
  },
});
