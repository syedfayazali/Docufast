import { createPlanOrder, getShopPlanRow, setSubscriptionStatus } from '@/lib/subscriptions/plans';
import { createOrder, isConfigured, cancelRzpSubscription } from '@/lib/razorpay';
import { newSubscription } from '@/lib/billing';
import { EXTRAS, PLANS, billingState, buyablePlan, getExtra, planAmount, termMonths, yearlyPrice } from '@/lib/plans';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

// A shop pays for its own plan. GET shows where it stands; POST starts a payment for the
// plan and term chosen (price is set here, never by the browser): mode "auto" (default) is a
// recurring AutoPay subscription, mode "once" is a single payment. DELETE stops auto-renew.
async function handler(req, res, auth) {
  const shop = await getShopPlanRow(auth.shop.id);
  const featuredUntil = shop.featured_until && new Date(shop.featured_until) > new Date() ? shop.featured_until : null;
  res.setHeader('Cache-Control', 'no-store');
  const autoOn = !!shop.rzp_sub_id && shop.sub_status === 'active';

  if (req.method === 'GET') {
    return res.status(200).json({
      billing: billingState(shop), payEnabled: isConfigured(),
      auto: { on: autoOn, status: shop.sub_status || null, term: shop.sub_term || null },
      plans: PLANS.filter(p => !p.comingSoon).map(p => ({ id: p.id, family: p.family, name: p.name, monthly: p.price, yearly: yearlyPrice(p), maxPrinters: p.maxPrinters, blurb: p.blurb, features: p.features })),
      extras: Object.values(EXTRAS), featuredUntil,
    });
  }
  if (req.method === 'POST') {
    if (!isConfigured()) return res.status(503).json({ error: 'Online payment is not available right now. Please contact DocuFast India.' });
    const { plan, term, mode, extra } = req.body || {};
    // A paid extra (Featured listing / phone printing setup): always a single payment.
    const x = extra ? getExtra(extra) : null;
    if (extra) {
      if (!x) return res.status(400).json({ error: 'Unknown item.' });
      const amountPaise = x.price * 100;
      try {
        const { orderId } = await createOrder({ amountPaise, receipt: x.id + '-' + Date.now().toString(36) });
        await createPlanOrder({ orderId, shopId: shop.id, plan: x.id, months: x.months || 1, amountPaise });
        return res.status(201).json({ autopay: false, razorpayKeyId: settings.razorpayKeyId(), razorpayOrderId: orderId, amount: amountPaise, description: x.name, shopName: shop.name });
      } catch (e) {
        console.error('extra payment failed:', e?.error?.description || e.message);
        return res.status(502).json({ error: 'Payment setup failed. Please try again.' });
      }
    }
    const p = buyablePlan(plan);
    if (!p || !['monthly', 'yearly'].includes(term)) return res.status(400).json({ error: 'Choose a plan and monthly or yearly.' });
    const amountPaise = planAmount(p, term) * 100;
    const description = `${p.name} plan — ${term === 'yearly' ? '12 months' : '1 month'}`;
    try {
      if (mode !== 'once') {
        if (autoOn) return res.status(409).json({ error: 'Auto-renew is already on. Stop it first if you want to change plan.' });
        const subId = await newSubscription(p, term, { shop: shop.name });
        await createPlanOrder({ orderId: subId, shopId: shop.id, plan: p.id, months: termMonths(term), amountPaise, kind: 'sub' });
        return res.status(201).json({ autopay: true, razorpayKeyId: settings.razorpayKeyId(), razorpaySubscriptionId: subId, amount: amountPaise, description, shopName: shop.name });
      }
      const { orderId } = await createOrder({ amountPaise, receipt: 'plan-' + Date.now().toString(36) });
      await createPlanOrder({ orderId, shopId: shop.id, plan: p.id, months: termMonths(term), amountPaise });
      return res.status(201).json({ autopay: false, razorpayKeyId: settings.razorpayKeyId(), razorpayOrderId: orderId, amount: amountPaise, description, shopName: shop.name });
    } catch (e) {
      console.error('plan payment failed:', e?.error?.description || e.message);
      return res.status(502).json({ error: mode !== 'once' ? 'Auto-renew could not be started. You can pay once instead, or contact DocuFast India.' : 'Payment setup failed. Please try again.' });
    }
  }
  if (req.method === 'DELETE') {
    if (!shop.rzp_sub_id || !autoOn) return res.status(400).json({ error: 'Auto-renew is not on.' });
    try {
      await cancelRzpSubscription(shop.rzp_sub_id);
      await setSubscriptionStatus(shop.rzp_sub_id, 'cancelled');
      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error('cancel subscription failed:', e?.error?.description || e.message);
      return res.status(502).json({ error: 'Could not stop auto-renew right now. Please try again or contact DocuFast India.' });
    }
  }
}

export default api({ DELETE: handler, GET: handler, POST: handler }, { auth: 'shop' });
