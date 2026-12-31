// The DocuFast owner: password, dashboard numbers, reports, shop leads, free accounts.
import { newSecret, checkCode, otpauthUri } from '@/lib/owner/totp';
import { randomBytes } from 'crypto';
import { safeEqual } from '@/lib/auth';
import { IST, query } from '@/lib/core/db';
import { rateLimit, rateLimitBlocked } from '@/lib/core/rateLimit';
import { checkPin, hashPin } from '@/lib/core/secrets';
import { ready } from '@/lib/database';
import { linkEmailToShop, normEmail } from '@/lib/identity/appUsers';
import { countStuckJobsByShop } from '@/lib/printing/queue';
import { settings } from '@/lib/settings';
import { createShop } from '@/lib/shops/shops';
import { slugBase } from '@/lib/subscriptions/plans';

export async function getOwnerReport(days = 14) {
  days = Math.min(90, Math.max(1, parseInt(days, 10) || 14));
  const [daily, hours, perShop, ready] = await Promise.all([
    query(`SELECT (printed_at ${IST})::date AS d, COALESCE(SUM(amount),0) AS revenue, COUNT(*) AS jobs, COALESCE(SUM(pages*copies),0) AS pages
           FROM jobs WHERE status='printed' AND printed_at >= now() - ($1 || ' days')::interval
           GROUP BY 1 ORDER BY 1`, [String(days)]),
    query(`SELECT EXTRACT(hour FROM created_at ${IST})::int AS h, COUNT(*) AS c
           FROM jobs WHERE status IN ('paid','printed') AND created_at >= now() - interval '30 days' GROUP BY 1`),
    query(`SELECT s.name, COUNT(j.code) AS jobs, COALESCE(SUM(j.amount),0) AS revenue
           FROM shops s LEFT JOIN jobs j ON j.shop_id=s.id AND j.status='printed' AND j.printed_at >= now() - ($1 || ' days')::interval
           GROUP BY s.id, s.name ORDER BY revenue DESC`, [String(days)]),
    query(`SELECT s.id, s.name, s.slug, s.active,
             (s.prices IS NOT NULL) AS has_prices,
             (s.staff_pin_hash IS NOT NULL) AS has_pin,
             (s.bound_machine_id IS NOT NULL) AS agent_linked,
             (SELECT MAX(last_seen) FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode) AS last_seen,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='printed') AS printed_total,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='paid' AND j.print_error IS NOT NULL) AS failed_now,
             (SELECT COUNT(*) FROM jobs j WHERE j.shop_id=s.id AND j.status='paid' AND j.print_error IS NULL AND j.created_at < now() - interval '15 minutes') AS stuck
           FROM shops s WHERE s.closed_at IS NULL ORDER BY s.created_at ASC`),
  ]);

  // Fill days with no jobs so the chart has no gaps (India dates).
  const byDay = new Map(daily.rows.map(r => [new Date(r.d).toISOString().slice(0, 10), r]));
  const out = [];
  const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(nowIst.getTime() - i * 86400000).toISOString().slice(0, 10);
    const r = byDay.get(d);
    out.push({ date: d, revenue: r ? parseInt(r.revenue) : 0, jobs: r ? parseInt(r.jobs) : 0, pages: r ? parseInt(r.pages) : 0 });
  }
  const hrs = Array.from({ length: 24 }, (_, h) => ({ hour: h, jobs: 0 }));
  hours.rows.forEach(r => { hrs[r.h].jobs = parseInt(r.c); });

  const now = Date.now();
  const readiness = ready.rows.map(r => {
    const online = r.last_seen && now - new Date(r.last_seen).getTime() < 6 * 60000;
    const gates = [
      { key: 'prices', label: 'Price list set', ok: !!r.has_prices },
      { key: 'pin', label: 'Staff PIN issued', ok: !!r.has_pin },
      { key: 'agent', label: 'Print agent linked and online now', ok: !!(r.agent_linked && online) },
      { key: 'printed', label: 'At least 5 orders printed', ok: parseInt(r.printed_total) >= 5 },
      { key: 'clean', label: 'No failed or stuck orders right now', ok: parseInt(r.failed_now) + parseInt(r.stuck) === 0 },
    ];
    return { shopId: r.id, name: r.name, slug: r.slug, active: r.active, gates, ready: gates.every(g => g.ok), lastSeen: r.last_seen };
  });

  return {
    daily: out,
    hours: hrs,
    perShop: perShop.rows.map(r => ({ name: r.name, jobs: parseInt(r.jobs), revenue: parseInt(r.revenue) })),
    readiness,
  };
}

// ---- Owner login ----
// The owner's password lives hashed in owner_auth. Until the owner sets one,
// the OWNER_KEY environment variable works as the password. OWNER_KEY keeps
// working afterwards as an emergency way in (delete it in Vercel to switch
// that off; add it back to recover a forgotten password).
// Wrong passwords are counted per device (IP): 5 misses lock that IP for 10 minutes,
// so a stranger can no longer lock the real owner out. A shared safety net still locks
// sign-in for everyone after 100 misses in a row from all IPs together.
const OWNER_MAX_FAILS = 100;
const OWNER_IP_MAX_FAILS = 5;

const OWNER_LOCK_MINUTES = 10;

export async function ownerPasswordIsSet() {
  const { rows } = await query('SELECT password_hash FROM owner_auth WHERE id=1');
  return !!(rows[0] && rows[0].password_hash);
}

// -> { ok: true } | { error, status }
export async function verifyOwnerPassword(password, ip = 'unknown') {
  const ipKey = 'ownerfail:' + ip;
  if (await rateLimitBlocked(ipKey, OWNER_IP_MAX_FAILS - 1)) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  await query('INSERT INTO owner_auth (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  const { rows } = await query('SELECT * FROM owner_auth WHERE id=1');
  const row = rows[0];
  if (row.locked_until && new Date(row.locked_until) > new Date()) {
    return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  }
  const pw = String(password || '');
  const good = !!pw && ((row.password_hash && checkPin(pw, row.password_hash)) || safeEqual(pw, settings.ownerKey()));
  if (good) {
    if (row.fail_count) await query('UPDATE owner_auth SET fail_count=0, locked_until=NULL WHERE id=1');
    return { ok: true };
  }
  await query(
    `UPDATE owner_auth SET fail_count = fail_count + 1,
       locked_until = CASE WHEN fail_count + 1 >= $1 THEN now() + ($2 || ' minutes')::interval ELSE locked_until END
     WHERE id=1`, [OWNER_MAX_FAILS, String(OWNER_LOCK_MINUTES)]);
  await rateLimit(ipKey, OWNER_IP_MAX_FAILS, OWNER_LOCK_MINUTES * 60);
  return { error: 'Wrong password', status: 401 };
}

export async function setOwnerPassword(newPassword) {
  await query(
    `INSERT INTO owner_auth (id, password_hash) VALUES (1, $1)
     ON CONFLICT (id) DO UPDATE SET password_hash=$1, fail_count=0, locked_until=NULL, updated_at=now()`,
    [hashPin(newPassword)]);
}


// ---- Two-step sign-in (authenticator code) ----
// On once the owner confirms a first code. Emergency way back in if the phone is lost: set
// OWNER_TOTP_OFF=1 in the server's settings file and restart (needs the server's SSH key).
const totpEmergencyOff = () => String(process.env.OWNER_TOTP_OFF || '') === '1';
export async function ownerTotpOn() {
  const { rows } = await query('SELECT totp_secret FROM owner_auth WHERE id=1');
  return !!(rows[0] && rows[0].totp_secret) && !totpEmergencyOff();
}
// -> { ok: true } | { error, status }
export async function verifyOwnerCode(code, ip = 'unknown') {
  const ipKey = 'ownerfail:' + ip;
  if (await rateLimitBlocked(ipKey, OWNER_IP_MAX_FAILS - 1)) return { error: 'Too many wrong attempts. Try again in a few minutes.', status: 429 };
  const { rows } = await query('SELECT totp_secret, totp_last_step FROM owner_auth WHERE id=1');
  const row = rows[0] || {};
  const step = checkCode(row.totp_secret, code, Number(row.totp_last_step || 0));
  if (step === null) { await rateLimit(ipKey, OWNER_IP_MAX_FAILS, OWNER_LOCK_MINUTES * 60); return { error: 'Wrong or expired code. Use the newest code in your authenticator app.', status: 401 }; }
  await query('UPDATE owner_auth SET totp_last_step=$1 WHERE id=1', [step]);
  return { ok: true };
}
export async function startOwnerTotp() {
  const secret = newSecret();
  await query('INSERT INTO owner_auth (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  await query('UPDATE owner_auth SET totp_pending=$1 WHERE id=1', [secret]);
  return { secret, uri: otpauthUri(secret, 'Owner') };
}
export async function confirmOwnerTotp(code) {
  const { rows } = await query('SELECT totp_pending FROM owner_auth WHERE id=1');
  const pending = rows[0] && rows[0].totp_pending;
  if (!pending) return { error: 'Start the set-up again.', status: 400 };
  const step = checkCode(pending, code);
  if (step === null) return { error: 'That code does not match. Type the 6-digit code your app shows now.', status: 400 };
  await query('UPDATE owner_auth SET totp_secret=totp_pending, totp_pending=NULL, totp_last_step=$1, updated_at=now() WHERE id=1', [step]);
  return { ok: true };
}
export async function disableOwnerTotp(code, ip) {
  const r = await verifyOwnerCode(code, ip);
  if (!r.ok) return r;
  await query('UPDATE owner_auth SET totp_secret=NULL, totp_pending=NULL, totp_last_step=0, updated_at=now() WHERE id=1');
  return { ok: true };
}

// ---- Analytics for owner dashboard ----
export async function getOwnerStats() {
  // "Today" and "this month" start at midnight India time (the server runs in UTC, where midnight is 5:30 AM here).
  const IST_MS = 330 * 60000;
  const nowIst = new Date(Date.now() + IST_MS);
  const today = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate()) - IST_MS);
  const firstOfMonth = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), 1) - IST_MS);

  const [todayRev, monthRev, todayJobs, printerStats, shopStats, stuckByShop] = await Promise.all([
    query(`SELECT COALESCE(SUM(amount),0) as total FROM jobs WHERE status='printed' AND printed_at>=$1`, [today]),
    query(`SELECT COALESCE(SUM(amount),0) as total FROM jobs WHERE status='printed' AND printed_at>=$1`, [firstOfMonth]),
    query(`SELECT COUNT(*) as count FROM jobs WHERE created_at>=$1`, [today]),
    query(`SELECT COUNT(*) FILTER (WHERE last_seen > now() - interval '6 minutes') as online, COUNT(*) as total FROM printers`),
    query(`
      SELECT s.id,s.name,s.slug,s.city,s.active,s.prices,s.verified_at,s.listed,s.area,s.lat,s.lng,s.open_time,s.close_time,s.phone,
        COALESCE(SUM(j.amount) FILTER (WHERE j.status='printed' AND j.printed_at>=$1),0) as today_revenue,
        COALESCE(SUM(j.amount) FILTER (WHERE j.status='printed' AND j.printed_at>=$2),0) as month_revenue,
        COUNT(j.code) FILTER (WHERE j.created_at>=$1) as today_jobs,
        COUNT(j.code) FILTER (WHERE j.status='printed') as total_jobs
      FROM shops s
      LEFT JOIN jobs j ON j.shop_id=s.id
      WHERE s.closed_at IS NULL
      GROUP BY s.id ORDER BY month_revenue DESC
    `, [today, firstOfMonth]),
    countStuckJobsByShop(15), // paid but unprinted for 15+ min — almost always means the shop's agent is offline
  ]);

  return {
    todayRevenue: parseInt(todayRev.rows[0].total),
    monthRevenue: parseInt(monthRev.rows[0].total),
    todayJobs: parseInt(todayJobs.rows[0].count),
    printersOnline: parseInt(printerStats.rows[0].online),
    printersTotal: parseInt(printerStats.rows[0].total),
    shops: shopStats.rows.map(s => ({ ...s, stuckJobs: stuckByShop[s.id] || 0 })),
  };
}

// ---- software signups from the landing page ----
export const LEAD_STATUSES = ['new', 'contacted', 'trial', 'paid', 'lost'];

export async function createShopLead({ shopName, ownerName, phone, email, city, printers, plan, note, refCode = null }) {
  // Same phone number can't flood the list: 3 requests per day, repeats within an hour are ignored.
  const { rows: recent } = await query(`SELECT count(*)::int AS n, max(created_at) AS last FROM shop_leads WHERE phone=$1 AND created_at > now() - interval '24 hours'`, [phone]);
  if (recent[0].n >= 3) return { limited: true };
  if (recent[0].last && Date.now() - new Date(recent[0].last).getTime() < 3600000) return { duplicate: true };
  const { rows } = await query(
    `INSERT INTO shop_leads (shop_name, owner_name, phone, email, city, printers, plan, note, ref_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [shopName, ownerName, phone, email || null, city || null, printers, plan, note || null, refCode]);
  return { id: rows[0].id };
}

export async function listShopLeads() {
  return (await query('SELECT * FROM shop_leads ORDER BY created_at DESC LIMIT 200')).rows;
}

export async function setLeadStatus(id, status) {
  if (!LEAD_STATUSES.includes(status)) throw new Error('Unknown status');
  const { rows } = await query('UPDATE shop_leads SET status=$2 WHERE id=$1 RETURNING *', [id, status]);
  return rows[0] || null;
}

// Owner-made accounts that need no subscription: 'owner' (Pro, never expires) and 'test' (Pro for N days).
export async function createFreeAccount({ email, shopName, type, days }) {
  const e = normEmail(email);
  const ex = (await query(`SELECT shop_id FROM app_users WHERE email=$1`, [e])).rows[0];
  if (ex && ex.shop_id) throw new Error('That email already has a shop. Use a different email.');
  let shop = null;
  for (let i = 0; i < 6 && !shop; i++) {
    try { shop = await createShop({ name: shopName, slug: slugBase(shopName) + '-' + randomBytes(2).toString('hex'), city: null, address: null }); }
    catch (err) { if (!/unique|duplicate/i.test(err.message)) throw err; }
  }
  if (!shop) throw new Error('Could not create the shop');
  const d = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
  if (type === 'owner') await query(`UPDATE shops SET plan='pro', plan_trial=FALSE, plan_until='2099-12-31', acct_type='owner' WHERE id=$1`, [shop.id]);
  else await query(`UPDATE shops SET plan='pro', plan_trial=TRUE, plan_until=now() + ($2 || ' days')::interval, acct_type='test' WHERE id=$1`, [shop.id, String(d)]);
  await linkEmailToShop(e, shop.id);
  return { id: shop.id, slug: shop.slug, name: shop.name, email: e, type };
}

export async function listFreeAccounts() {
  return (await query(`SELECT s.id, s.name, s.slug, s.acct_type, s.plan_until, s.active, (SELECT email FROM app_users u WHERE u.shop_id=s.id LIMIT 1) AS email FROM shops s WHERE s.acct_type IS NOT NULL AND s.closed_at IS NULL ORDER BY s.created_at DESC`)).rows;
}
