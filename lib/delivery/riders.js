// Riders: sign-in, duty, offers, accept, pick up, deliver with the code, location, earnings.
import { IST, run } from '@/lib/core/db';
import { checkPin, hashPin } from '@/lib/core/secrets';
import { sql } from '@/lib/ledger/rules';
import { ping } from '@/lib/delivery/deliveries';
import { customerDeliveryAlert } from '@/lib/notify/customer';
import { alertOfferGone } from '@/lib/notify/events';
import { haversineKm, validPoint } from '@/lib/nearby';
import { jobChannel, sendBroadcast } from '@/lib/wake';

// ---------------------------------------------------------------- executives
export async function listExecutives() {
  const { rows } = await run(`SELECT id, name, phone, active, on_duty, share_pct, upi, upi_name, vehicle,
      (SELECT count(*) FROM deliveries d WHERE d.executive_id=e.id AND d.status IN ('assigned','picked_up'))::int AS open,
      (SELECT COALESCE(SUM(rider_pay),0) FROM deliveries d WHERE d.executive_id=e.id AND d.status='delivered')::int
        - (SELECT COALESCE(SUM(amount),0) FROM rider_payouts p WHERE p.executive_id=e.id)::int AS due
    FROM delivery_executives e ORDER BY active DESC, name`);
  return rows;
}

export async function addExecutive({ name, phone, pin }) {
  const nm = String(name || '').trim().slice(0, 60), ph = String(phone || '').replace(/\D/g, '').slice(-10);
  if (nm.length < 2) throw new Error('Enter the name.');
  if (ph.length !== 10) throw new Error('Enter a 10-digit mobile number.');
  const { rows } = await run(
    `INSERT INTO delivery_executives (name, phone, pin_hash) VALUES ($1,$2,$3)
     ON CONFLICT (phone) DO UPDATE SET name=$1, pin_hash=$3, active=true, fail_count=0, locked_until=NULL RETURNING id`, [nm, ph, hashPin(pin)]);
  return rows[0];
}

export async function setExecutiveActive(id, active) {
  const { rows } = await run(`UPDATE delivery_executives SET active=$2 WHERE id=$1 RETURNING id`, [id, !!active]);
  return !!rows[0];
}

// -> executive row | { locked:true } | null
export async function checkExecutiveLogin(phone, pin) {
  const ph = String(phone || '').replace(/\D/g, '').slice(-10);
  const { rows } = await run(`SELECT * FROM delivery_executives WHERE phone=$1 AND active`, [ph]);
  const e = rows[0];
  if (!e) return null;
  if (e.locked_until && new Date(e.locked_until) > new Date()) return { locked: true };
  if (!checkPin(pin, e.pin_hash)) {
    await run(`UPDATE delivery_executives SET fail_count=fail_count+1, locked_until=CASE WHEN fail_count+1>=5 THEN now()+interval '15 minutes' ELSE NULL END WHERE id=$1`, [e.id]);
    return null;
  }
  await run(`UPDATE delivery_executives SET fail_count=0, locked_until=NULL WHERE id=$1`, [e.id]);
  return e;
}

export async function getExecutive(id) {
  const { rows } = await run(`SELECT id, name, phone, active, on_duty, vehicle, upi, upi_name, share_pct, loc_lat, loc_lng FROM delivery_executives WHERE id=$1 AND active`, [id]);
  return rows[0] || null;
}

export async function listExecutiveJobs(execId) {
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.name, d.phone, d.address, d.lat, d.lng, d.km, d.status, d.assigned_at, d.picked_at, d.delivered_at, d.rider_pay,
            ${sql.riderPay('(SELECT share_pct FROM delivery_executives WHERE id=$1)')}::int AS pay,
            (d.razorpay_payment_id = 'test_free') AS is_test,
            (SELECT count(*) FROM jobs jj WHERE COALESCE(jj.razorpay_order_id, jj.code) = d.order_ref)::int AS files,
            s.name AS shop_name, s.address AS shop_address, s.area AS shop_area, s.lat AS shop_lat, s.lng AS shop_lng, s.phone AS shop_phone,
            j.status AS print_status
     FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id LEFT JOIN jobs j ON j.code=d.job_code
     WHERE d.executive_id=$1 AND (d.status IN ('assigned','picked_up') OR d.delivered_at > (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'))
     ORDER BY (d.status='delivered'), d.assigned_at`, [execId]);
  return rows;
}

export async function markPickedUp(execId, id) {
  const { rows } = await run(
    `UPDATE deliveries d SET status='picked_up', picked_at=now() FROM jobs j
     WHERE d.id=$2 AND d.executive_id=$1 AND d.status='assigned' AND j.code=d.job_code AND j.status='printed' RETURNING d.job_code`, [execId, id]);
  if (rows[0]) { await ping(rows[0].job_code); await customerDeliveryAlert(rows[0].job_code); }
  return rows[0] ? { ok: true } : { ok: false, error: 'Collect it only after the shop has printed it.' };
}

// The customer tells the code at the door. Five wrong tries lock the delivery for the owner to check.
export async function completeDelivery(execId, id, otp) {
  const { rows } = await run(`SELECT * FROM deliveries WHERE id=$1 AND executive_id=$2 AND status='picked_up'`, [id, execId]);
  const d = rows[0];
  if (!d) return { ok: false, error: 'This delivery is not with you.' };
  if (d.otp_fails >= 5) return { ok: false, error: 'Too many wrong codes. Call the office.' };
  if (String(otp || '').trim() !== d.otp) {
    await run(`UPDATE deliveries SET otp_fails=otp_fails+1 WHERE id=$1`, [id]);
    return { ok: false, error: 'That code is wrong. Ask the customer to check the tracking page.' };
  }
  await run(`UPDATE deliveries d SET status='delivered', delivered_at=now(),
      rider_pay = ${sql.riderPay('e.share_pct')} FROM delivery_executives e WHERE d.id=$1 AND e.id=d.executive_id`, [id]);
  await ping(d.job_code);
  await customerDeliveryAlert(d.job_code);
  return { ok: true };
}

// ---------------------------------------------------------------- rider app
const RIDER_MAX_OPEN = 3;

// Paid deliveries nobody has taken yet. Shown only to riders on duty, nearest shop first.
export async function listOpenOffers(exec) {
  if (!exec.on_duty) return [];
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.km, d.fee, d.address, d.lat, d.lng, d.paid_at,
            ${sql.riderPay('$1::numeric')}::int AS pay,
            (d.razorpay_payment_id = 'test_free') AS is_test, s.name AS shop_name, s.area AS shop_area, s.lat AS shop_lat, s.lng AS shop_lng,
            (SELECT bool_and(jj.status='printed') FROM jobs jj WHERE COALESCE(jj.razorpay_order_id, jj.code) = d.order_ref) AS printed,
            (SELECT count(*) FROM jobs jj WHERE COALESCE(jj.razorpay_order_id, jj.code) = d.order_ref)::int AS files
     FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id
     WHERE d.status='requested' AND d.executive_id IS NULL ORDER BY d.paid_at LIMIT 20`, [exec.share_pct]);
  const me = exec.loc_lat != null ? { lat: exec.loc_lat, lng: exec.loc_lng } : null;
  return rows.map(r => ({
    id: r.id, code: r.job_code, km: Number(r.km), pay: r.pay, files: r.files, printed: !!r.printed, test: !!r.is_test,
    shop: { name: r.shop_name, area: r.shop_area, lat: r.shop_lat, lng: r.shop_lng },
    // only the area of the drop until accepted: the house address is for the rider who takes it
    dropArea: String(r.address || '').split(',').slice(-2).join(',').trim().slice(0, 60),
    toShopKm: me && r.shop_lat != null ? Math.round(haversineKm(me, { lat: r.shop_lat, lng: r.shop_lng }) * 1.3 * 10) / 10 : null,
  })).sort((a, b) => (a.toShopKm ?? 99) - (b.toShopKm ?? 99));
}

// First rider to accept gets it (one UPDATE decides).
export async function acceptDelivery(execId, id) {
  const { rows: open } = await run(`SELECT count(*)::int AS n FROM deliveries WHERE executive_id=$1 AND status IN ('assigned','picked_up')`, [execId]);
  if (open[0].n >= RIDER_MAX_OPEN) return { ok: false, error: `Finish your ${RIDER_MAX_OPEN} open deliveries first.` };
  const { rows } = await run(
    `UPDATE deliveries SET executive_id=$1, status='assigned', assigned_at=now()
     WHERE id=$2 AND status='requested' AND executive_id IS NULL
       AND EXISTS (SELECT 1 FROM delivery_executives WHERE id=$1 AND active AND on_duty) RETURNING job_code`, [execId, id]);
  if (!rows[0]) return { ok: false, error: 'Another rider took this one.' };
  await ping(rows[0].job_code);
  await alertOfferGone(rows[0].job_code);
  await customerDeliveryAlert(rows[0].job_code);
  return { ok: true };
}

export async function setRiderDuty(execId, on) {
  await run(`UPDATE delivery_executives SET on_duty=$2 WHERE id=$1`, [execId, !!on]);
}

// Location is kept only while on duty or carrying an order; customers see it only for their own order.
export async function updateRiderLocation(execId, lat, lng) {
  const pt = validPoint({ lat, lng });
  if (!pt) return { ok: false };
  const { rows } = await run(
    `UPDATE delivery_executives e SET loc_lat=$2, loc_lng=$3, loc_at=now() WHERE id=$1
       AND (on_duty OR EXISTS (SELECT 1 FROM deliveries d WHERE d.executive_id=e.id AND d.status IN ('assigned','picked_up')))
     RETURNING (SELECT array_agg(job_code) FROM deliveries d WHERE d.executive_id=e.id AND d.status IN ('assigned','picked_up')) AS codes`, [execId, pt.lat, pt.lng]);
  for (const c of (rows[0]?.codes || [])) sendBroadcast(jobChannel(c), 'update').catch(() => {});
  return { ok: !!rows[0] };
}

export async function updateRiderProfile(execId, b) {
  const vehicle = String(b.vehicle || '').toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 30) || null;
  const upi = String(b.upi || '').trim().toLowerCase();
  if (upi && !/^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,63}$/.test(upi)) throw new Error('Enter a valid UPI ID, like 9876543210@ybl');
  await run(`UPDATE delivery_executives SET vehicle=$2, upi=$3, upi_name=$4 WHERE id=$1`, [execId, vehicle, upi || null, String(b.upiName || '').trim().slice(0, 60) || null]);
}

export async function changeRiderPin(execId, oldPin, newPin) {
  const { rows } = await run(`SELECT pin_hash FROM delivery_executives WHERE id=$1`, [execId]);
  if (!rows[0] || !checkPin(oldPin, rows[0].pin_hash)) return { ok: false, error: 'Your current PIN is wrong.' };
  await run(`UPDATE delivery_executives SET pin_hash=$2 WHERE id=$1`, [execId, hashPin(newPin)]);
  return { ok: true };
}

// Earnings: what was locked in at each handover, minus what was paid out (by UTR).
export async function riderEarnings(execId) {
  const IST = `AT TIME ZONE 'Asia/Kolkata'`;
  const { rows: t } = await run(
    `SELECT
       COALESCE(SUM(rider_pay) FILTER (WHERE (delivered_at ${IST})::date = (now() ${IST})::date),0)::int AS today,
       COUNT(*) FILTER (WHERE (delivered_at ${IST})::date = (now() ${IST})::date)::int AS today_n,
       COALESCE(SUM(km) FILTER (WHERE (delivered_at ${IST})::date = (now() ${IST})::date),0)::float AS today_km,
       COALESCE(SUM(rider_pay) FILTER (WHERE delivered_at ${IST} >= date_trunc('week', now() ${IST})),0)::int AS week,
       COUNT(*) FILTER (WHERE delivered_at ${IST} >= date_trunc('week', now() ${IST}))::int AS week_n,
       COALESCE(SUM(rider_pay) FILTER (WHERE delivered_at ${IST} >= date_trunc('month', now() ${IST})),0)::int AS month,
       COUNT(*) FILTER (WHERE delivered_at ${IST} >= date_trunc('month', now() ${IST}))::int AS month_n,
       COALESCE(SUM(rider_pay),0)::int AS total, COUNT(*)::int AS total_n
     FROM deliveries WHERE executive_id=$1 AND status='delivered'`, [execId]);
  const { rows: days } = await run(
    `SELECT (delivered_at ${IST})::date AS d, SUM(rider_pay)::int AS amt FROM deliveries
     WHERE executive_id=$1 AND status='delivered' AND delivered_at > now() - interval '8 days' GROUP BY 1`, [execId]);
  const { rows: pays } = await run(`SELECT amount, utr, upi, created_at FROM rider_payouts WHERE executive_id=$1 ORDER BY created_at DESC LIMIT 20`, [execId]);
  const paid = (await run(`SELECT COALESCE(SUM(amount),0)::int AS p FROM rider_payouts WHERE executive_id=$1`, [execId])).rows[0].p;
  const r = t[0];
  return {
    today: { amount: r.today, count: r.today_n, km: Math.round(r.today_km * 10) / 10 },
    week: { amount: r.week, count: r.week_n }, month: { amount: r.month, count: r.month_n },
    total: { amount: r.total, count: r.total_n }, due: r.total - paid,
    daily: days.map(x => ({ d: x.d instanceof Date ? x.d.toISOString().slice(0, 10) : String(x.d).slice(0, 10), amount: x.amt })),
    payouts: pays.map(p => ({ amount: p.amount, utr: p.utr, upi: p.upi, at: p.created_at })),
  };
}

// Owner: pay share and payouts.
export async function setRiderShare(execId, pct) {
  const x = Number(pct);
  if (!(x >= 0 && x <= 100)) throw new Error('Share must be between 0 and 100%');
  await run(`UPDATE delivery_executives SET share_pct=$2 WHERE id=$1`, [execId, x]);
}

export async function recordRiderPayout(execId, rupees, utr) {
  const amt = Math.round(Number(rupees) * 100);
  if (!(amt > 0)) throw new Error('Enter an amount greater than zero');
  const ref = String(utr || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,22}$/.test(ref)) throw new Error('Enter the UTR / UPI reference from your payment app');
  try {
    await run(`INSERT INTO rider_payouts (executive_id, amount, utr, upi) SELECT $1,$2,$3,upi FROM delivery_executives WHERE id=$1`, [execId, amt, ref]);
  } catch (e) { if (e.code === '23505') throw new Error('This UTR is already recorded.'); throw e; }
}
