// Shop software plans: trials, payments, Razorpay subscriptions, sign-up.
import { randomBytes } from 'crypto';
import { query } from '@/lib/core/db';
import { ready } from '@/lib/database';
import { linkEmailToShop, normEmail } from '@/lib/identity/appUsers';
import { TRIAL_DAYS, getExtra, getPlan } from '@/lib/plans';
import { createShop } from '@/lib/shops/shops';
import { setStaffPin } from '@/lib/shops/staffPin';
import { REFERRAL, markReferralPaid, recordReferral } from '@/lib/referrals';

// ---- Shop subscriptions (plans the shop owners pay the platform) ----
export async function setShopTrial(shopId, plan, days) {
  const d = Math.min(90, Math.max(1, Math.round(Number(days) || 14)));
  const { rows } = await query(
    `UPDATE shops SET plan=$2, plan_trial=TRUE, plan_until = now() + ($3 || ' days')::interval WHERE id=$1 RETURNING id`,
    [shopId, plan, String(d)]);
  if (!rows[0]) throw new Error('Shop not found');
}

// Payment received (UPI / cash): extend from the end date if still running, otherwise from today.
export async function recordShopPayment(shopId, plan, months, amountPaise, note, paymentId = null) {
  const m = Math.min(24, Math.max(1, Math.round(Number(months) || 1)));
  const amt = Math.round(Number(amountPaise));
  if (!Number.isFinite(amt) || amt < 0) throw new Error('Enter a valid amount');
  // A Razorpay payment id counts once, however many times it is reported (browser, webhook, retries).
  let rowId = null;
  if (paymentId) {
    const ins = await query(`INSERT INTO shop_payments (shop_id, plan, months, amount, note, paid_until, payment_id) VALUES ($1,$2,$3,$4,$5,now(),$6) ON CONFLICT DO NOTHING RETURNING id`,
      [shopId, plan, m, amt, String(note || '').slice(0, 200) || null, paymentId]);
    if (!ins.rows[0]) return false;
    rowId = ins.rows[0].id;
  }
  const { rows } = await query(
    `UPDATE shops SET plan=$2, plan_trial=FALSE,
       plan_until = GREATEST(COALESCE(plan_until, now()), now()) + ($3 || ' months')::interval
     WHERE id=$1 RETURNING plan_until`, [shopId, plan, String(m)]);
  if (!rows[0]) throw new Error('Shop not found');
  if (rowId) await query(`UPDATE shop_payments SET paid_until=$2 WHERE id=$1`, [rowId, rows[0].plan_until]);
  else await query(`INSERT INTO shop_payments (shop_id, plan, months, amount, note, paid_until) VALUES ($1,$2,$3,$4,$5,$6)`,
    [shopId, plan, m, amt, String(note || '').slice(0, 200) || null, rows[0].plan_until]);
  if (amt > 0) await markReferralPaid(shopId).catch(e => console.error('referral paid:', e.message));
  return true;
}

// Paid extras (lib/plans.js EXTRAS). They never touch the shop's plan.
// featured: 30 more days of the Featured listing, added after any days still left.
// setup:    a one-time phone printing setup visit; it lands in the owner's leads list to book.
export async function recordExtraPayment(shopId, extraId, amountPaise, note, paymentId = null, days = null) {
  const x = getExtra(extraId);
  if (!x) throw new Error('Unknown extra');
  const amt = Math.round(Number(amountPaise));
  if (!Number.isFinite(amt) || amt < 0) throw new Error('Enter a valid amount');
  const ins = await query(`INSERT INTO shop_payments (shop_id, plan, months, amount, note, paid_until, payment_id) VALUES ($1,$2,$3,$4,$5,now(),$6) ON CONFLICT DO NOTHING RETURNING id`,
    [shopId, x.id, x.months || 1, amt, String(note || '').slice(0, 200) || null, paymentId]);
  if (!ins.rows[0]) return false;                     // this Razorpay payment was already counted
  if (x.id === 'featured') {
    const d = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
    const { rows } = await query(`UPDATE shops SET featured_until = GREATEST(COALESCE(featured_until, now()), now()) + ($2 || ' days')::interval WHERE id=$1 RETURNING featured_until`, [shopId, String(d)]);
    if (!rows[0]) throw new Error('Shop not found');
    await query(`UPDATE shop_payments SET paid_until=$2 WHERE id=$1`, [ins.rows[0].id, rows[0].featured_until]);
  } else if (x.id === 'setup') {
    const { rows } = await query(`SELECT s.name, s.slug, s.city, s.phone, s.partner_name, (SELECT email FROM app_users u WHERE u.shop_id=s.id LIMIT 1) AS email FROM shops s WHERE s.id=$1`, [shopId]);
    const sh = rows[0] || {};
    await query(`INSERT INTO shop_leads (shop_name, owner_name, phone, email, city, printers, plan, note, status) VALUES ($1,$2,$3,$4,$5,1,'setup',$6,'paid')`,
      [sh.name || shopId, sh.partner_name || sh.name || '-', sh.phone || '-', sh.email || null, sh.city || null, `Phone printing setup PAID (₹${Math.round(amt / 100)}). Call the shop and book a visit. Shop ${sh.slug || shopId}.`]).catch(e => console.error('setup lead failed:', e.message));
  }
  return true;
}

// Owner: set or clear a shop's Featured days by hand (days = 0 ends it now).
export async function setShopFeatured(shopId, days) {
  const d = Math.max(0, Math.min(365, Math.round(Number(days) || 0)));
  const { rows } = await query(`UPDATE shops SET featured_until = CASE WHEN $2::int = 0 THEN NULL ELSE now() + ($2 || ' days')::interval END WHERE id=$1 RETURNING featured_until`, [shopId, d]);
  if (!rows[0]) throw new Error('Shop not found');
  return rows[0].featured_until;
}

export async function clearShopPlan(shopId) {
  await query(`UPDATE shops SET plan=NULL, plan_until=NULL, plan_trial=FALSE WHERE id=$1`, [shopId]);
}

export async function listSubscriptions() {
  const shops = (await query(`SELECT id,name,slug,active,plan,plan_until,plan_trial,featured_until FROM shops WHERE closed_at IS NULL ORDER BY created_at`)).rows;
  const pays = (await query(`SELECT shop_id, plan, months, amount, note, created_at FROM shop_payments ORDER BY created_at DESC LIMIT 300`)).rows;
  return { shops, payments: pays };
}

// ---- Shops paying for their plan through Razorpay ----
export async function createPlanOrder({ orderId, shopId, plan, months, amountPaise, kind = 'order' }) {
  await query(`INSERT INTO plan_orders (order_id, shop_id, plan, months, amount, kind) VALUES ($1,$2,$3,$4,$5,$6)`, [orderId, shopId, plan, months, amountPaise, kind]);
}

// Called by both the browser confirmation and Razorpay's webhook. Only the first call
// moves the shop's end date; the other finds the order already paid and does nothing.
export async function finalizePlanOrder(orderId, paymentId, onlyShopId) {
  const { rows } = await query(
    `UPDATE plan_orders SET status='paid', payment_id=$2 WHERE order_id=$1 AND status='created' AND ($3::text IS NULL OR shop_id=$3) RETURNING *`,
    [orderId, paymentId, onlyShopId || null]);
  if (!rows[0]) {
    const { rows: ex } = await query(`SELECT shop_id, status FROM plan_orders WHERE order_id=$1`, [orderId]);
    return { found: !!ex[0] && (!onlyShopId || ex[0].shop_id === onlyShopId), already: !!ex[0] && ex[0].status === 'paid' };
  }
  const o = rows[0];
  if (getExtra(o.plan)) { await recordExtraPayment(o.shop_id, o.plan, o.amount, 'Razorpay ' + paymentId, paymentId); return { found: true, done: true }; }
  await recordShopPayment(o.shop_id, o.plan, o.months, o.amount, 'Razorpay ' + paymentId, paymentId);
  if (o.kind === 'sub') await linkShopSubscription(o.shop_id, orderId, o.months === 12 ? 'yearly' : 'monthly');
  return { found: true, done: true };
}

export async function getShopPlanRow(shopId) {
  return (await query(`SELECT id,name,plan,plan_until,plan_trial,rzp_sub_id,sub_status,sub_term,featured_until FROM shops WHERE id=$1`, [shopId])).rows[0] || null;
}

// ---- Buying a plan from the landing page: pay first, the shop is created on payment ----
export async function createPlanSignup(o) {
  await query(`INSERT INTO plan_signups (order_id, shop_name, owner_name, phone, email, city, plan, months, amount, trial, user_id, ref_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [o.orderId, o.shopName, o.ownerName, o.phone, o.email || null, o.city || null, o.plan, o.months, o.amountPaise, !!o.trial, o.userId || null, o.refCode || null]);
}

export const slugBase = n => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'shop';

// Idempotent: the browser confirmation and Razorpay's webhook may both call this. Only the
// first call creates the shop; the rest return what is stored.
// One free trial per phone number.
export async function hasUsedTrial(phone, email = null) {
  const { rows } = await query(`SELECT 1 FROM plan_signups WHERE trial=TRUE AND status='paid' AND (phone=$1 OR ($2::text IS NOT NULL AND lower(email)=lower($2))) LIMIT 1`, [phone, email]);
  return !!rows[0];
}

export async function completeSignup(orderId, paymentId, opts = {}) {
  const { rows } = await query(`UPDATE plan_signups SET status='paid', payment_id=$2 WHERE order_id=$1 AND status='created' ${opts.onlyTrial ? 'AND trial=TRUE' : ''} RETURNING *`, [orderId, paymentId]);
  if (rows[0]) {
    const o = rows[0];
    let shop = null;
    for (let i = 0; i < 6 && !shop; i++) {
      try { shop = await createShop({ name: o.shop_name, slug: slugBase(o.shop_name) + '-' + randomBytes(2).toString('hex'), city: o.city, address: null }); }
      catch (e) { if (!/unique|duplicate/i.test(e.message)) throw e; }
    }
    if (!shop) throw new Error('Could not create the shop');
    if (String(orderId).startsWith('sub_')) await linkShopSubscription(shop.id, orderId, o.months === 12 ? 'yearly' : 'monthly');
    if (getPlan(o.plan)?.family === 'mobile') await query(`UPDATE shops SET print_mode='phone' WHERE id=$1`, [shop.id]);   // Mobile plans print from the DF Shop app
    const ref = o.ref_code ? await recordReferral(shop.id, o.ref_code, { phone: o.phone, email: o.email, paid: !o.trial }).catch(e => { console.error('referral:', e.message); return null; }) : null;
    const trialDays = ref && ref.status !== 'rejected' ? REFERRAL.trialDays : TRIAL_DAYS;   // invited shops get a longer trial
    if (o.trial) await setShopTrial(shop.id, o.plan, trialDays);   // no money yet: the first AutoPay charge comes when the trial ends
    else await recordShopPayment(shop.id, o.plan, o.months, o.amount, 'Razorpay signup ' + paymentId, paymentId);
    if (o.user_id) await query(`UPDATE app_users SET shop_id=$2 WHERE id=$1 AND shop_id IS NULL`, [o.user_id, shop.id]);
    else if (o.email) await linkEmailToShop(normEmail(o.email), shop.id).catch(() => {});   // web buyers sign in to the app with this email
    const { pin } = await setStaffPin(shop.id);
    await query(`UPDATE plan_signups SET shop_id=$2, shop_code=$3, agent_key=$4, pin_once=$5 WHERE order_id=$1`, [orderId, shop.id, shop.slug, shop.api_key, pin]);
    await query(`INSERT INTO shop_leads (shop_name, owner_name, phone, email, city, printers, plan, note, status) VALUES ($1,$2,$3,$4,$5,1,$6,$7,'paid')`,
      [o.shop_name, o.owner_name, o.phone, o.email, o.city, o.plan, `${o.ref_code ? 'Referred by ' + o.ref_code + '. ' : ''}${o.trial ? trialDays + '-day free trial started' : 'Paid online'} (${o.months === 12 ? 'yearly' : 'monthly'}). Shop ${shop.slug} created automatically.`]).catch(() => {});
    return { found: true, created: true };
  }
  const { rows: ex } = await query(`SELECT status, shop_id FROM plan_signups WHERE order_id=$1`, [orderId]);
  return { found: !!ex[0], created: false, ready: !!(ex[0] && ex[0].shop_id) };
}

// Shown to the buyer ONCE (the PIN is wiped after this).
export async function takeSignupCredentials(orderId) {
  const { rows } = await query(
    `WITH o AS (SELECT order_id, pin_once, shop_code, agent_key, shop_name, plan, months, trial FROM plan_signups
                WHERE order_id=$1 AND status='paid' AND pin_once IS NOT NULL FOR UPDATE),
          u AS (UPDATE plan_signups SET pin_once=NULL WHERE order_id IN (SELECT order_id FROM o) RETURNING 1)
     SELECT * FROM o`, [orderId]);
  return rows[0] || null;
}

// ---- Recurring subscriptions ----
export async function getOrCreateRzpPlanId(key, create) {
  const ex = (await query(`SELECT plan_id FROM rzp_plans WHERE key=$1`, [key])).rows[0];
  if (ex) return ex.plan_id;
  const id = await create();
  await query(`INSERT INTO rzp_plans (key, plan_id) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, [key, id]);
  return (await query(`SELECT plan_id FROM rzp_plans WHERE key=$1`, [key])).rows[0].plan_id;
}

export async function linkShopSubscription(shopId, subId, term) {
  await query(`UPDATE shops SET rzp_sub_id=$2, sub_term=$3, sub_status='active' WHERE id=$1`, [shopId, subId, term]);
}

export async function setSubscriptionStatus(subId, status) {
  await query(`UPDATE shops SET sub_status=$2 WHERE rzp_sub_id=$1`, [subId, status]);
}

export async function getShopBySubscription(subId) {
  return (await query(`SELECT id, plan, sub_term FROM shops WHERE rzp_sub_id=$1`, [subId])).rows[0] || null;
}

// A recurring charge went through: extend the plan by one period (counted once per payment id).
export async function applySubscriptionCharge(subId, paymentId, amountPaise) {
  const shop = await getShopBySubscription(subId);
  if (!shop) return { found: false };
  const applied = await recordShopPayment(shop.id, shop.plan, shop.sub_term === 'yearly' ? 12 : 1, amountPaise, 'Auto-renew ' + paymentId, paymentId);
  await query(`UPDATE shops SET sub_status='active' WHERE id=$1`, [shop.id]);
  return { found: true, applied };
}
