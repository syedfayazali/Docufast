// Shop-to-shop referrals (migration 005).
//   Invited shop: 60-day free trial instead of 30.
//   Inviting shop: 30 free days on its own plan once the invited shop has really paid and
//   the payment has stood for HOLD_DAYS (a refunded or cancelled shop earns nothing).
//   Every 3 rewarded referrals also give 30 days of Featured. At most 12 rewards a year.
// Statuses: trial -> paid -> rewarded, or rejected (self-referral, owner decision).
import { randomInt } from 'crypto';
import { query } from '@/lib/core/db';
import { pushToShop } from '@/lib/notify/push';

export const REFERRAL = { trialDays: 60, rewardDays: 30, holdDays: 7, featuredEvery: 3, featuredDays: 30, yearlyCap: 12 };
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';                    // no I or O: easy to read out on a call

export const normCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);

/** The shop's code, made on first use: 4 letters from its name + 3 digits, e.g. SAIX482. */
export async function refCodeFor(shopId) {
  const { rows } = await query(`SELECT ref_code, name FROM shops WHERE id=$1`, [shopId]);
  if (!rows[0]) throw new Error('Shop not found');
  if (rows[0].ref_code) return rows[0].ref_code;
  let base = String(rows[0].name).toUpperCase().replace(/[^A-Z]/g, '').replace(/[IO]/g, '').slice(0, 4);
  while (base.length < 4) base += LETTERS[randomInt(LETTERS.length)];
  for (let i = 0; i < 20; i++) {
    const code = base + randomInt(100, 1000);
    const r = await query(`UPDATE shops SET ref_code=$2 WHERE id=$1 AND ref_code IS NULL AND NOT EXISTS (SELECT 1 FROM shops WHERE ref_code=$2) RETURNING ref_code`, [shopId, code]).catch(() => ({ rows: [] }));
    if (r.rows[0]) return r.rows[0].ref_code;
    const again = (await query(`SELECT ref_code FROM shops WHERE id=$1`, [shopId])).rows[0];
    if (again?.ref_code) return again.ref_code;
  }
  throw new Error('Could not make a referral code');
}

/** Public: who owns this code (name and town only), or null. */
export async function findReferrer(code) {
  const c = normCode(code);
  if (c.length < 4) return null;
  const { rows } = await query(`SELECT id, name, city, phone FROM shops WHERE ref_code=$1 AND active=TRUE`, [c]);
  return rows[0] || null;
}

/** A shop was just created from a sign-up that carried a code. */
export async function recordReferral(referredShopId, code, { phone = null, email = null, paid = false } = {}) {
  const ref = await findReferrer(code);
  if (!ref || ref.id === referredShopId) return null;
  let status = paid ? 'paid' : 'trial', note = null;
  const owner = (await query(`SELECT s.phone, (SELECT lower(email) FROM app_users u WHERE u.shop_id=s.id AND email IS NOT NULL LIMIT 1) AS email FROM shops s WHERE s.id=$1`, [ref.id])).rows[0] || {};
  const digits = v => String(v || '').replace(/\D/g, '').slice(-10);
  if ((phone && digits(phone) === digits(owner.phone)) || (email && owner.email && String(email).toLowerCase() === owner.email)) {
    status = 'rejected'; note = 'Same phone or email as the inviting shop';
  }
  const { rows } = await query(`INSERT INTO referrals (referrer_shop_id, referred_shop_id, status, paid_at, note) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (referred_shop_id) DO NOTHING RETURNING id`, [ref.id, referredShopId, status, status === 'paid' ? new Date() : null, note]);
  return rows[0] ? { id: rows[0].id, status } : null;
}

/** The invited shop made a real payment (called from recordShopPayment). */
export async function markReferralPaid(shopId) {
  await query(`UPDATE referrals SET status='paid', paid_at=now() WHERE referred_shop_id=$1 AND status='trial'`, [shopId]);
}

/** Give rewards that are due. Safe to call often (cron, portal, owner page). */
export async function processReferralRewards({ force = null } = {}) {
  const { rows } = await query(`
    SELECT r.id, r.referrer_shop_id, s.name AS referred_name FROM referrals r JOIN shops s ON s.id = r.referred_shop_id
    WHERE r.status='paid' AND ${force ? 'r.id = $1' : `r.paid_at < now() - ($1 || ' days')::interval
      AND s.active = TRUE AND s.plan_trial = FALSE AND s.plan_until > now()`}`, [force ? force : String(REFERRAL.holdDays)]);
  let given = 0;
  for (const r of rows) {
    const yearCount = Number((await query(`SELECT COUNT(*) AS n FROM referrals WHERE referrer_shop_id=$1 AND status='rewarded' AND reward_days > 0 AND rewarded_at > now() - interval '365 days'`, [r.referrer_shop_id])).rows[0].n);
    const days = yearCount < REFERRAL.yearlyCap ? REFERRAL.rewardDays : 0;
    const done = await query(`UPDATE referrals SET status='rewarded', rewarded_at=now(), reward_days=$2, note=COALESCE(note, $3) WHERE id=$1 AND status='paid' RETURNING id`,
      [r.id, days, days ? null : 'Yearly limit of free months reached']);
    if (!done.rows[0] || !days) continue;
    await query(`UPDATE shops SET plan_until = GREATEST(COALESCE(plan_until, now()), now()) + ($2 || ' days')::interval WHERE id=$1`, [r.referrer_shop_id, String(days)]);
    const total = Number((await query(`SELECT COUNT(*) AS n FROM referrals WHERE referrer_shop_id=$1 AND status='rewarded' AND reward_days > 0`, [r.referrer_shop_id])).rows[0].n);
    let extra = '';
    if (total % REFERRAL.featuredEvery === 0) {
      await query(`UPDATE shops SET featured_until = GREATEST(COALESCE(featured_until, now()), now()) + ($2 || ' days')::interval WHERE id=$1`, [r.referrer_shop_id, String(REFERRAL.featuredDays)]);
      extra = ` And ${total} paid referrals: your shop is Featured for ${REFERRAL.featuredDays} days!`;
    }
    pushToShop(r.referrer_shop_id, { channel: 'done', title: `+${days} free days`, body: `${r.referred_name} joined DocuFast through your link.${extra}` });
    given++;
  }
  return given;
}

/** For the shop portal card. */
export async function shopReferralSummary(shopId) {
  await processReferralRewards().catch(() => 0);
  const code = await refCodeFor(shopId);
  const { rows } = await query(`SELECT s.name, r.status, r.reward_days, r.created_at FROM referrals r JOIN shops s ON s.id = r.referred_shop_id
    WHERE r.referrer_shop_id=$1 ORDER BY r.created_at DESC LIMIT 50`, [shopId]);
  const leads = (await query(`SELECT shop_name AS name, created_at FROM shop_leads WHERE ref_code=$1 AND status <> 'paid' ORDER BY created_at DESC LIMIT 20`, [code])).rows;
  const freeDays = rows.reduce((a, r) => a + (r.status === 'rewarded' ? r.reward_days : 0), 0);
  return {
    code, ...REFERRAL, freeDays,
    invited: rows.length + leads.length,
    list: [...rows.map(r => ({ name: r.name, status: r.status, days: r.reward_days, at: r.created_at })), ...leads.map(l => ({ name: l.name, status: 'asked', at: l.created_at }))]
      .sort((a, b) => new Date(b.at) - new Date(a.at)),
  };
}

/** Owner page. */
export async function listReferrals() {
  await processReferralRewards().catch(() => 0);
  const { rows } = await query(`SELECT r.*, a.name AS referrer_name, a.ref_code, b.name AS referred_name
    FROM referrals r JOIN shops a ON a.id=r.referrer_shop_id JOIN shops b ON b.id=r.referred_shop_id ORDER BY r.created_at DESC LIMIT 300`);
  return rows;
}
export async function rejectReferral(id, note) {
  const { rows } = await query(`UPDATE referrals SET status='rejected', note=$2 WHERE id=$1 AND status IN ('trial','paid') RETURNING id`, [id, String(note || 'Rejected by owner').slice(0, 200)]);
  if (!rows[0]) throw new Error('Only a referral that is not rewarded yet can be rejected');
}
export async function rewardNow(id) {
  await query(`UPDATE referrals SET status='paid', paid_at=COALESCE(paid_at, now()) WHERE id=$1 AND status IN ('trial','paid')`, [id]);
  return processReferralRewards({ force: id });
}
/** Owner: link a shop to the shop that brought it (sign-ups done over the phone). */
export async function linkReferral(shopId, code) {
  const r = await recordReferral(shopId, code);
  if (!r) throw new Error('Unknown code, or that shop already has a referral');
  const paid = (await query(`SELECT 1 FROM shop_payments WHERE shop_id=$1 AND amount > 0 LIMIT 1`, [shopId])).rows[0];
  if (paid && r.status === 'trial') await query(`UPDATE referrals SET status='paid', paid_at=now() WHERE id=$1`, [r.id]);
  return r;
}
