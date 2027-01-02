// Riders: sign-in, duty, offers, accept, pick up, deliver with the code, location, earnings.
import { IST, run } from '@/lib/core/db';
import { sql } from '@/lib/ledger/rules';
import { ping } from '@/lib/delivery/deliveries';
import { customerDeliveryAlert } from '@/lib/notify/customer';
import { alertOfferGone } from '@/lib/notify/events';
import { haversineKm, validPoint } from '@/lib/nearby';
import { jobChannel, sendBroadcast } from '@/lib/wake';
import { riderPhotoPath } from '@/lib/delivery/riderPhoto';
import { manualPickup, manualDeliver } from '@/lib/delivery/manual';

// ---------------------------------------------------------------- executives
export async function listExecutives() {
  const { rows } = await run(`SELECT id, name, phone, google_email, active, on_duty, demo, share_pct, upi, upi_name, vehicle, ${PROFILE_COLS},
      (SELECT count(*) FROM deliveries d WHERE d.executive_id=e.id AND d.status IN ('assigned','picked_up'))::int AS open,
      (SELECT COALESCE(SUM(rider_pay),0) FROM deliveries d WHERE d.executive_id=e.id AND d.status='delivered')::int
        - (SELECT COALESCE(SUM(amount),0) FROM rider_payouts p WHERE p.executive_id=e.id)::int AS due
    FROM delivery_executives e ORDER BY demo ASC, active DESC, name`);   // testers' demo riders last
  return rows.map(r => ({ ...r, card: riderCard(r) }));
}

const GMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Riders sign in with Google: the office adds (or changes) the rider's Gmail here.
export async function addExecutive({ name, phone, email }) {
  const nm = String(name || '').trim().slice(0, 60), ph = String(phone || '').replace(/\D/g, '').slice(-10);
  const em = String(email || '').trim().toLowerCase();
  if (nm.length < 2) throw new Error('Enter the name.');
  if (ph.length !== 10) throw new Error('Enter a 10-digit mobile number.');
  if (!GMAIL.test(em) || em.length > 120) throw new Error('Enter the Google (Gmail) address they will sign in with.');
  await run(`UPDATE delivery_executives SET google_email=NULL, active=false WHERE lower(google_email)=$1 AND demo`, [em]);   // a tester's demo rider steps aside
  const taken = await run(`SELECT id FROM delivery_executives WHERE lower(google_email)=$1 AND phone<>$2`, [em, ph]);
  if (taken.rows[0]) throw new Error('Another rider already uses that Google address.');
  const { rows } = await run(
    `INSERT INTO delivery_executives (name, phone, google_email) VALUES ($1,$2,$3)
     ON CONFLICT (phone) DO UPDATE SET name=$1, google_email=$3, active=true RETURNING id`, [nm, ph, em]);
  return rows[0];
}

/** "Sign in with Google": the active rider with this Gmail, or null. */
export async function riderByGoogleEmail(email) {
  const { rows } = await run(`SELECT * FROM delivery_executives WHERE lower(google_email)=lower($1) AND active`, [String(email || '')]);
  return rows[0] || null;
}

export async function setExecutiveActive(id, active) {
  const { rows } = await run(`UPDATE delivery_executives SET active=$2 WHERE id=$1 RETURNING id`, [id, !!active]);
  return !!rows[0];
}

export async function getExecutive(id) {
  const { rows } = await run(`SELECT id, name, phone, google_email, active, on_duty, demo, vehicle, upi, upi_name, share_pct, loc_lat, loc_lng, loc_at, ${PROFILE_COLS}
    FROM delivery_executives e WHERE id=$1 AND active`, [id]);
  return rows[0] || null;
}

export async function listExecutiveJobs(execId) {
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.name, d.phone, d.address, d.lat, d.lng, d.km, d.status, d.assigned_at, d.picked_at, d.delivered_at, d.rider_pay,
            CASE WHEN d.source='manual' THEN COALESCE(d.manual_pay,0) ELSE ${sql.riderPay('(SELECT share_pct FROM delivery_executives WHERE id=$1)')} END::int AS pay,
            d.source, d.kind, d.ext_ref, d.collect_amount, d.note,
            (d.razorpay_payment_id = 'test_free') AS is_test,
            (SELECT count(*) FROM jobs jj WHERE COALESCE(jj.razorpay_order_id, jj.code) = d.order_ref)::int AS files,
            s.name AS shop_name, s.address AS shop_address, s.area AS shop_area, s.lat AS shop_lat, s.lng AS shop_lng, s.phone AS shop_phone,
            j.status AS print_status
     FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id LEFT JOIN jobs j ON j.code=d.job_code
     WHERE d.executive_id=$1 AND (d.status IN ('assigned','picked_up') OR d.delivered_at > (date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'))
     ORDER BY (d.status='delivered'), d.assigned_at`, [execId]);
  return rows;
}

export async function markPickedUp(execId, id, scanned) {
  // Manual jobs (from the customer app's admin): confirmed by scanning the label, not by the shop's print status.
  const { rows: m } = await run(`SELECT * FROM deliveries WHERE id=$1 AND executive_id=$2 AND source='manual'`, [id, execId]);
  if (m[0]) return manualPickup(execId, m[0], scanned);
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
  if (d.source === 'manual') return manualDeliver(execId, d, otp);   // the scanned label, not a customer code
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
     WHERE d.status='requested' AND d.executive_id IS NULL ${exec.demo ? `AND d.razorpay_payment_id = 'test_free'` : 'AND NOT COALESCE(s.demo, false)'} ORDER BY d.paid_at LIMIT 20`, [exec.share_pct]);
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
       AND EXISTS (SELECT 1 FROM delivery_executives WHERE id=$1 AND active AND on_duty AND (NOT demo OR deliveries.razorpay_payment_id = 'test_free')) RETURNING job_code`, [execId, id]);
  if (!rows[0]) return { ok: false, error: 'Another rider took this one.' };
  await ping(rows[0].job_code);
  await alertOfferGone(rows[0].job_code);
  await customerDeliveryAlert(rows[0].job_code);
  return { ok: true };
}

/** On or off duty. Returns the state now saved, so the app shows exactly what the server has. */
export async function setRiderDuty(execId, on) {
  const { rows } = await run(`UPDATE delivery_executives SET on_duty=$2 WHERE id=$1 AND active RETURNING on_duty`, [execId, !!on]);
  if (!rows[0]) throw new Error('Your rider account is switched off. Call the DocuFast office.');
  return !!rows[0].on_duty;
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

// ---------------------------------------------------------------- rider profile and ID card
// Columns the profile and ID card need (the table is aliased "e"). files = which photos the rider has.
const PROFILE_COLS = `e.rider_no, e.created_at, e.vehicle_type, e.vehicle_model, e.vehicle_color, e.rc_number,
  e.dl_number, e.dl_class, e.dl_valid_till, e.dl_issued_by, e.dob, e.blood_group, e.emergency_name, e.emergency_phone,
  e.photo_at, e.docs_checked_at, (SELECT array_agg(f.kind) FROM rider_files f WHERE f.executive_id=e.id) AS files`;

export const RIDER_FILE_KINDS = ['selfie', 'dl_front', 'dl_back', 'rc'];
export const VEHICLE_TYPES = ['Bike', 'Scooter', 'Electric scooter', 'Cycle'];
export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const MAX_FILE_BYTES = 700 * 1024;

const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);
export const riderNo = (n) => (n ? 'DF-R-' + String(n).padStart(4, '0') : null);

/** The rider's profile and ID card, as the rider app and the office see it. */
export function riderCard(e) {
  const files = new Set(e.files || []);
  return {
    riderNo: riderNo(e.rider_no), joinedAt: e.created_at || null,
    photo: files.has('selfie') ? riderPhotoPath(e.id, e.photo_at || e.created_at) : null,
    vehicle: { number: e.vehicle || null, type: e.vehicle_type || null, model: e.vehicle_model || null, color: e.vehicle_color || null, rc: e.rc_number || null, rcPhoto: files.has('rc') },
    licence: { number: e.dl_number || null, cls: e.dl_class || null, validTill: day(e.dl_valid_till), issuedBy: e.dl_issued_by || null,
      dob: day(e.dob), bloodGroup: e.blood_group || null, front: files.has('dl_front'), back: files.has('dl_back') },
    emergency: { name: e.emergency_name || null, phone: e.emergency_phone || null },
    checked: !!e.docs_checked_at, checkedAt: e.docs_checked_at || null,
  };
}

const txt = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) || null;
function dateOrNull(v, label, { min, max }) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s + 'T00:00:00Z'))) throw new Error(`Enter the ${label} as a date.`);
  const y = Number(s.slice(0, 4));
  if (y < min || y > max) throw new Error(`Check the ${label}.`);
  return s;
}

/** Vehicle and RC. Changing the RC number takes away the office's "checked" mark until they check again. */
export async function updateRiderVehicle(execId, b) {
  const number = String(b.number ?? b.vehicle ?? '').toUpperCase().replace(/\s+/g, ' ').trim().slice(0, 30) || null;
  const type = txt(b.type, 30);
  if (type && !VEHICLE_TYPES.includes(type)) throw new Error('Choose the vehicle type.');
  const rc = String(b.rc || '').toUpperCase().replace(/[^A-Z0-9 -]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24) || null;
  await run(`UPDATE delivery_executives SET vehicle=$2, vehicle_type=$3, vehicle_model=$4, vehicle_color=$5, rc_number=$6,
      docs_checked_at = CASE WHEN rc_number IS DISTINCT FROM $6 THEN NULL ELSE docs_checked_at END WHERE id=$1`,
    [execId, number, type, txt(b.model, 40), txt(b.color, 20), rc]);
}

/** Driving licence details. Any change takes away the office's "checked" mark until they check again. */
export async function updateRiderLicence(execId, b) {
  const number = String(b.number || '').toUpperCase().replace(/[^A-Z0-9 -]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24) || null;
  if (number && number.replace(/[^A-Z0-9]/g, '').length < 10) throw new Error('Enter the full licence number, like TS06 20190012345.');
  const now = new Date().getUTCFullYear();
  const validTill = dateOrNull(b.validTill, 'licence valid-till date', { min: now - 1, max: now + 60 });
  const dob = dateOrNull(b.dob, 'date of birth', { min: now - 80, max: now - 16 });
  const blood = txt(b.bloodGroup, 3);
  if (blood && !BLOOD_GROUPS.includes(blood)) throw new Error('Choose the blood group.');
  const cls = String(b.cls || '').toUpperCase().replace(/[^A-Z0-9 ,/-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || null;
  await run(`UPDATE delivery_executives SET dl_number=$2, dl_class=$3, dl_valid_till=$4, dl_issued_by=$5, dob=$6, blood_group=$7,
      docs_checked_at = CASE WHEN (dl_number, dl_class, dl_valid_till, dl_issued_by, dob) IS DISTINCT FROM ($2, $3, $4::date, $5, $6::date)
        THEN NULL ELSE docs_checked_at END WHERE id=$1`,
    [execId, number, cls, validTill, txt(b.issuedBy, 60), dob, blood]);
}

/** UPI ID for the Sunday payout. */
export async function updateRiderPayout(execId, b) {
  const upi = String(b.upi || '').trim().toLowerCase();
  if (upi && !/^[a-z0-9._-]{2,64}@[a-z][a-z0-9]{1,63}$/.test(upi)) throw new Error('Enter a valid UPI ID, like 9876543210@ybl');
  await run(`UPDATE delivery_executives SET upi=$2, upi_name=$3 WHERE id=$1`, [execId, upi || null, txt(b.upiName, 60)]);
}

/** Someone the office can call if the rider has an accident. */
export async function updateRiderEmergency(execId, b) {
  const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
  if (phone && phone.length !== 10) throw new Error('Enter a 10-digit mobile number.');
  await run(`UPDATE delivery_executives SET emergency_name=$2, emergency_phone=$3 WHERE id=$1`, [execId, txt(b.name, 40), phone || null]);
}

/**
 * A photo from the rider app: kind selfie | dl_front | dl_back | rc, sent as a JPEG data URL (the app
 * shrinks it first). A new selfie replaces the old one everywhere customers see it. A new licence or RC
 * photo takes away the office's "checked" mark until they check again.
 */
export async function saveRiderFile(execId, kind, dataUrl) {
  if (!RIDER_FILE_KINDS.includes(kind)) throw new Error('Unknown photo.');
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Send the photo as a JPEG.');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAX_FILE_BYTES) throw new Error('That photo is too large. Try again.');
  if (buf.length < 200 || !(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw new Error('That file is not a photo.');
  await run(`INSERT INTO rider_files (executive_id, kind, data, mime) VALUES ($1,$2,$3,'image/jpeg')
     ON CONFLICT (executive_id, kind) DO UPDATE SET data=EXCLUDED.data, mime=EXCLUDED.mime, created_at=now()`, [execId, kind, buf]);
  if (kind === 'selfie') await run(`UPDATE delivery_executives SET photo_at=now() WHERE id=$1`, [execId]);
  else await run(`UPDATE delivery_executives SET docs_checked_at=NULL WHERE id=$1`, [execId]);
}

/** One of a rider's photos, or null. activeOnly: only for riders who are switched on (the public selfie). */
export async function getRiderFile(execId, kind, { activeOnly = false } = {}) {
  if (!RIDER_FILE_KINDS.includes(kind)) return null;
  const { rows } = await run(
    `SELECT f.data, f.mime FROM rider_files f JOIN delivery_executives e ON e.id=f.executive_id
     WHERE f.executive_id=$1 AND f.kind=$2 ${activeOnly ? 'AND e.active' : ''}`, [String(execId || ''), kind]);
  return rows[0] || null;
}

/** Office: mark the rider's licence and RC as checked (or take the mark away). */
export async function setRiderChecked(execId, on) {
  const { rows } = await run(`UPDATE delivery_executives SET docs_checked_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1 RETURNING id`, [execId, !!on]);
  return !!rows[0];
}
