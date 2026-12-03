import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { createPlanSignup, hasUsedTrial } from '@/lib/subscriptions/plans';
import { createOrder, isConfigured } from '@/lib/razorpay';
import { newSubscription } from '@/lib/billing';
import { buyablePlan, planAmount, termMonths, TRIAL_DAYS } from '@/lib/plans';
import { REFERRAL, findReferrer, normCode } from '@/lib/referrals';
import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

// Public: a shop owner buys a plan from the landing page. Nothing is created until
// Razorpay confirms the payment; the price is set here, never by the browser.
async function handler(req, res) {
  if (!isConfigured()) return res.status(503).json({ error: 'Online payment is not available right now. Please request a free trial instead.' });
  if (!(await rateLimit('buy:' + clientIp(req), 8, 600))) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });

  const b = req.body || {};
  if (b.website) return res.status(200).json({ ok: true });  // honeypot
  const shopName = clean(b.shopName, 80), ownerName = clean(b.ownerName, 80), city = clean(b.city, 60), email = clean(b.email, 120);
  const phone = clean(b.phone, 20).replace(/[\s-]/g, '').replace(/^(\+91|91|0)(?=\d{10}$)/, '');
  const plan = buyablePlan(b.plan), term = b.term === 'yearly' ? 'yearly' : 'monthly';
  if (!plan) return res.status(400).json({ error: 'Choose a plan.' });
  if (shopName.length < 2) return res.status(400).json({ error: 'Enter your shop name.' });
  if (ownerName.length < 2) return res.status(400).json({ error: 'Enter your name.' });
  if (!/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid 10-digit mobile number.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'That email address does not look right.' });

  const trial = !!b.trial;
  // An invite code from another shop: a longer free trial (not for the inviting shop's own number).
  const referrer = b.ref ? await findReferrer(b.ref).catch(() => null) : null;
  const refCode = referrer && String(referrer.phone || '').replace(/\D/g, '').slice(-10) !== phone ? normCode(b.ref) : null;
  const TRIAL = refCode ? REFERRAL.trialDays : TRIAL_DAYS;
  if (trial && (await hasUsedTrial(phone))) return res.status(409).json({ error: 'This mobile number has already used its free trial. Please subscribe to continue.' });
  const amountPaise = planAmount(plan, term) * 100;
  const desc = `${plan.name} plan — ${term === 'yearly' ? 'every year' : 'every month'}`;
  const prefill = { name: ownerName, contact: phone, email };
  try {
    // Preferred: a real recurring subscription (UPI AutoPay / card mandate). The first
    // charge happens now and the plan renews itself each period until cancelled.
    let subId = null;
    const startAt = trial ? Math.floor(Date.now() / 1000) + TRIAL * 86400 + 3600 : null;   // +1h so the trial is a full TRIAL days
    try { subId = await newSubscription(plan, term, { shop: shopName, phone }, startAt); }
    catch (e) { console.error('subscription create failed, falling back to one-time payment:', e?.error?.description || e.message); }
    if (!subId && trial) return res.status(502).json({ error: 'Could not set up the free trial right now. Please try again, or request a callback.' });   // a trial is only ever given with AutoPay
    if (subId) {
      await createPlanSignup({ orderId: subId, shopName, ownerName, phone, email, city, plan: plan.id, months: termMonths(term), amountPaise, trial, refCode });
      return res.status(201).json({ autopay: true, trial, trialDays: TRIAL, razorpayKeyId: settings.razorpayKeyId(), razorpaySubscriptionId: subId, amount: amountPaise, description: trial ? `${TRIAL}-day free trial, then ${desc}` : desc, prefill });
    }
    const { orderId } = await createOrder({ amountPaise, receipt: 'buy-' + Date.now().toString(36) });
    await createPlanSignup({ orderId, shopName, ownerName, phone, email, city, plan: plan.id, months: termMonths(term), amountPaise, refCode });
    return res.status(201).json({ autopay: false, razorpayKeyId: settings.razorpayKeyId(), razorpayOrderId: orderId, amount: amountPaise, description: desc, prefill });
  } catch (e) {
    console.error('buy checkout failed:', e.message);
    return res.status(502).json({ error: 'Payment setup failed. Please try again.' });
  }
}

export default api({ POST: handler });
