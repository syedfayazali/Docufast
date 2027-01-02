// Home delivery orders: quote, book, pay, assign, track, and what the customer sees.
// Delivery statuses, in order: pending_payment -> requested -> assigned -> picked_up -> delivered (or cancelled).
import { run } from '@/lib/core/db';
import { deliveryQuote, haversineKm, newOtp, validPoint } from '@/lib/nearby';
import { jobChannel, ownerChannel, sendBroadcast } from '@/lib/wake';
import { alertDeliveryOffer, alertOfferGone } from '@/lib/notify/events';
import { customerDeliveryAlert } from '@/lib/notify/customer';
import { riderPhotoPath } from '@/lib/delivery/riderPhoto';

export const ping = (code) => Promise.all([sendBroadcast(ownerChannel(), 'update'), code ? sendBroadcast(jobChannel(code), 'update') : null]).catch(() => {});

const orderRef = (job) => job.razorpay_order_id || job.code;

export async function shopForJob(job) {
  if (!job.shop_id) return null;
  const { rows } = await run(`SELECT id, name, lat, lng, address, area, phone FROM shops WHERE id=$1`, [job.shop_id]);
  return rows[0] || null;
}

export async function getDeliveryForJob(job) {
  const { rows } = await run(`SELECT d.*, e.name AS exec_name, e.phone AS exec_phone, e.vehicle AS exec_vehicle, e.vehicle_model AS exec_model, e.vehicle_color AS exec_color, e.docs_checked_at AS exec_checked, e.photo_at AS exec_photo_at, EXISTS (SELECT 1 FROM rider_files f WHERE f.executive_id=e.id AND f.kind='selfie') AS exec_has_photo, e.loc_lat, e.loc_lng, e.loc_at,
      s.lat AS shop_lat, s.lng AS shop_lng, s.name AS shop_name
    FROM deliveries d LEFT JOIN delivery_executives e ON e.id=d.executive_id LEFT JOIN shops s ON s.id=d.shop_id WHERE d.order_ref=$1`, [orderRef(job)]);
  return rows[0] || null;
}

// What the customer may see. The handover code is shown only to the customer.
export function customerDelivery(d, { withOtp } = {}) {
  if (!d) return null;
  // Anyone with the order link sees the progress; only the payer sees the address, the executive's phone and the code.
  const mine = !!withOtp;
  return {
    status: d.status, name: mine ? d.name : null, address: mine ? d.address : null, km: Number(d.km), fee: d.fee,
    // The rider's selfie, bike and the office's "checked" mark: only for the payer, like the phone number.
    executive: d.executive_id ? { name: d.exec_name, phone: mine ? d.exec_phone : null, vehicle: mine ? d.exec_vehicle || null : null,
      model: mine ? [d.exec_model, d.exec_color].filter(Boolean).join(' · ') || null : null,
      photo: mine && d.exec_has_photo ? riderPhotoPath(d.executive_id, d.exec_photo_at) : null,
      checked: mine ? !!d.exec_checked : false } : null,
    map: mine ? liveMap(d) : null,
    otp: withOtp && ['requested', 'assigned', 'picked_up'].includes(d.status) ? d.otp : null,
    paidAt: d.paid_at, assignedAt: d.assigned_at, pickedAt: d.picked_at, deliveredAt: d.delivered_at,
  };
}

// Map points for the payer. The rider's position only while the order is with them, and only if fresh.
function liveMap(d) {
  const out = { shop: d.shop_lat != null ? { lat: d.shop_lat, lng: d.shop_lng, name: d.shop_name } : null, home: { lat: d.lat, lng: d.lng }, rider: null, etaMin: null };
  const fresh = d.loc_at && Date.now() - new Date(d.loc_at).getTime() < 3 * 60 * 1000;
  if (fresh && ['assigned', 'picked_up'].includes(d.status)) {
    out.rider = { lat: d.loc_lat, lng: d.loc_lng, at: d.loc_at };
    // about 18 km/h in town, road distance ~1.3x straight line, plus a minute at each stop
    const to = d.status === 'assigned' && out.shop ? haversineKm(out.rider, out.shop) * 1.3 + Number(d.km) : haversineKm(out.rider, out.home) * 1.3;
    out.etaMin = Math.max(1, Math.round(to / 18 * 60) + (d.status === 'assigned' ? 3 : 1));
  }
  return out;
}

export async function quoteForJob(job, point) {
  if (!['paid', 'printed'].includes(job.status)) return { ok: false, error: 'Pay for the print first, then choose delivery.' };
  if (job.payment_provider === 'counter') return { ok: false, error: 'This order is paid at the shop counter, so it is collected there.' };
  const shop = await shopForJob(job);
  if (!shop) return { ok: false, error: 'This order is not linked to a shop.' };
  return deliveryQuote(shop, point);
}

// Creates (or refreshes, while unpaid) the delivery and returns it. The fee is always worked out here.
export async function upsertDelivery(job, { name, phone, address, lat, lng }, razorpayOrderId) {
  const q = await quoteForJob(job, { lat, lng });
  if (!q.ok) return q;
  const nm = String(name || '').trim().slice(0, 60), ph = String(phone || '').replace(/\D/g, '').slice(-10), ad = String(address || '').trim().slice(0, 300);
  if (nm.length < 2) return { ok: false, error: 'Enter your name.' };
  if (ph.length !== 10) return { ok: false, error: 'Enter a 10-digit mobile number.' };
  if (ad.length < 8) return { ok: false, error: 'Enter your full address with a landmark.' };
  const existing = await getDeliveryForJob(job);
  if (existing && existing.status !== 'pending_payment') return { ok: false, error: 'Delivery is already booked for this order.' };
  const { rows } = await run(
    `INSERT INTO deliveries (order_ref, job_code, shop_id, name, phone, address, lat, lng, km, fee, razorpay_order_id, otp)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (order_ref) DO UPDATE SET name=$4, phone=$5, address=$6, lat=$7, lng=$8, km=$9, fee=$10, razorpay_order_id=$11
       WHERE deliveries.status='pending_payment'
     RETURNING *`,
    [orderRef(job), job.code, job.shop_id, nm, ph, ad, Number(lat), Number(lng), q.km, q.feePaise, razorpayOrderId, newOtp()]);
  return rows[0] ? { ok: true, delivery: rows[0], quote: q } : { ok: false, error: 'Delivery is already booked for this order.' };
}

// Safe to call twice (checkout callback and webhook): only an unpaid row changes.
export async function markDeliveryPaid(razorpayOrderId, paymentId) {
  const { rows } = await run(
    `UPDATE deliveries SET status='requested', razorpay_payment_id=$2, paid_at=now()
     WHERE razorpay_order_id=$1 AND status='pending_payment' RETURNING job_code`, [razorpayOrderId, paymentId]);
  const any = rows[0] || (await run(`SELECT job_code FROM deliveries WHERE razorpay_order_id=$1`, [razorpayOrderId])).rows[0];
  if (rows[0]) { await ping(rows[0].job_code); await alertDeliveryOffer(rows[0].job_code); }
  return { found: !!any, changed: !!rows[0], jobCode: any?.job_code || null };
}

export async function listDeliveries() {
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.name, d.phone, d.address, d.lat, d.lng, d.km, d.fee, d.status, d.executive_id, d.created_at, d.paid_at,
            d.assigned_at, d.picked_at, d.delivered_at, d.note, d.source, d.kind, d.ext_ref, d.collect_amount, s.name AS shop_name, s.address AS shop_address,
            e.name AS exec_name, j.status AS print_status
     FROM deliveries d LEFT JOIN shops s ON s.id=d.shop_id LEFT JOIN delivery_executives e ON e.id=d.executive_id
     LEFT JOIN jobs j ON j.code=d.job_code
     WHERE d.status <> 'pending_payment' ORDER BY (d.status IN ('delivered','cancelled')), d.created_at DESC LIMIT 200`);
  return rows;
}

export async function assignDelivery(id, executiveId) {
  const { rows } = await run(
    `UPDATE deliveries SET executive_id=$2, status='assigned', assigned_at=now()
     WHERE id=$1 AND status IN ('requested','assigned') AND EXISTS (SELECT 1 FROM delivery_executives WHERE id=$2 AND active) RETURNING job_code`, [id, executiveId]);
  if (rows[0]) { await ping(rows[0].job_code); await customerDeliveryAlert(rows[0].job_code); await alertOfferGone(rows[0].job_code); }
  return !!rows[0];
}

export async function cancelDelivery(id, note) {
  const { rows } = await run(
    `UPDATE deliveries SET status='cancelled', note=$2 WHERE id=$1 AND status NOT IN ('delivered','cancelled') RETURNING job_code`, [id, String(note || '').slice(0, 200) || null]);
  if (rows[0]) { await ping(rows[0].job_code); await customerDeliveryAlert(rows[0].job_code); await alertOfferGone(rows[0].job_code); }
  return !!rows[0];
}

// Shop board: which of these orders go out for home delivery.
export async function deliveryFlags(codes) {
  if (!codes.length) return {};
  const { rows } = await run(
    `SELECT j.code, d.status FROM jobs j JOIN deliveries d ON d.order_ref = COALESCE(j.razorpay_order_id, j.code)
     WHERE j.code = ANY($1) AND d.status NOT IN ('pending_payment','cancelled')`, [codes]);
  return Object.fromEntries(rows.map(r => [r.code, r.status]));
}

// ---------------------------------------------------------------- delivery chosen at checkout
// Checks the customer's delivery details against the shop. -> { ok, quote, d } | { ok:false, error }
export function checkCheckoutDelivery(shop, raw) {
  if (!raw) return { ok: true, none: true };
  const d = {
    name: String(raw.name || '').trim().slice(0, 60),
    phone: String(raw.phone || '').replace(/\D/g, '').slice(-10),
    address: String(raw.address || '').trim().slice(0, 300),
    lat: Number(raw.lat), lng: Number(raw.lng),
  };
  if (!shop) return { ok: false, error: 'Choose a shop for home delivery.' };
  const q = deliveryQuote(shop, d);
  if (!q.ok) return q;
  if (d.name.length < 2) return { ok: false, error: 'Enter your name for delivery.' };
  if (d.phone.length !== 10) return { ok: false, error: 'Enter a 10-digit mobile number for delivery.' };
  if (d.address.length < 8) return { ok: false, error: 'Enter your full delivery address with a landmark.' };
  return { ok: true, quote: q, d };
}

// Saved with the order, unpaid; the same payment that pays for the print books it.
export async function insertCheckoutDelivery({ orderRef, jobCode, shopId, d, quote, razorpayOrderId }) {
  await run(
    `INSERT INTO deliveries (order_ref, job_code, shop_id, name, phone, address, lat, lng, km, fee, razorpay_order_id, otp)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (order_ref) DO NOTHING`,
    [orderRef, jobCode, shopId, d.name, d.phone, d.address, d.lat, d.lng, quote.km, quote.feePaise, razorpayOrderId, newOtp()]);
}

// Test (mock) payments: the order has no Razorpay id, so the delivery is keyed by the first file's code.
export async function markDeliveryPaidForJob(job, paymentId = 'mock_payment') {
  const { rows } = await run(`UPDATE deliveries SET status='requested', razorpay_payment_id=$2, paid_at=now()
    WHERE order_ref=$1 AND status='pending_payment' RETURNING job_code`, [job.razorpay_order_id || job.code, paymentId]);
  if (rows[0]) { await ping(rows[0].job_code); await alertDeliveryOffer(rows[0].job_code); }
}

