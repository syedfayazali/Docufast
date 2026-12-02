import { listSubscriptions, setShopTrial, recordShopPayment, clearShopPlan, setShopFeatured } from '@/lib/subscriptions/plans';
import { PLANS, TRIAL_DAYS, billingState, getPlan } from '@/lib/plans';
import { api } from '@/lib/api';

// Owner-only: every shop's plan, trial / paid-until date, and the payments recorded.
async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const { shops, payments } = await listSubscriptions();
      return res.status(200).json({
        plans: PLANS.map(p => ({ id: p.id, name: p.name, price: p.price, yearly: p.yearly })), trialDays: TRIAL_DAYS,
        shops: shops.map(s => ({ id: s.id, name: s.name, active: s.active, ...billingState(s), trial: !!s.plan_trial,
          featuredUntil: s.featured_until && new Date(s.featured_until) > new Date() ? s.featured_until : null,
          payments: payments.filter(p => p.shop_id === s.id).slice(0, 5) })),
      });
    }
    if (req.method === 'POST') {
      const { shopId, action, plan, days, months, amount, note } = req.body || {};
      if (action === 'clear') { await clearShopPlan(shopId); return res.status(200).json({ ok: true }); }
      if (action === 'featured') { const until = await setShopFeatured(shopId, days); return res.status(200).json({ ok: true, until }); }
      if (!getPlan(plan)) return res.status(400).json({ error: 'Plan must be one of: ' + PLANS.map(p => p.id).join(', ') });
      if (action === 'trial') { await setShopTrial(shopId, plan, days); return res.status(200).json({ ok: true }); }
      if (action === 'payment') { await recordShopPayment(shopId, plan, months, Math.round(Number(amount) * 100), note); return res.status(200).json({ ok: true }); }
      return res.status(400).json({ error: 'Unknown action' });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) { return res.status(400).json({ error: e.message }); }
}

export default api({ ANY: handler }, { auth: 'owner' });
