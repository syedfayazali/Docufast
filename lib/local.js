// "Print near you", reviews and home delivery. Kept apart from db.js so the core
// print flow is untouched; everything here uses dbQuery (which runs ensureSchema first).
import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { dbQuery, logStatus } from '@/lib/db';
import { billingState } from '@/lib/plans';
import { normalizePrices } from '@/lib/pricing';
import { validPoint, isOpenNow, validHours, rankShops, deliveryQuote, newOtp, haversineKm } from '@/lib/nearby';
import { sendBroadcast, ownerChannel, jobChannel } from '@/lib/wake';

let ready = false;
export async function ensureLocalSchema() {
  if (ready) return;
  const q = (s) => dbQuery(s);
  for (const col of ['lat DOUBLE PRECISION', 'lng DOUBLE PRECISION', 'area TEXT', 'open_time TEXT', 'close_time TEXT', 'phone TEXT', 'listed BOOLEAN NOT NULL DEFAULT FALSE']) {
    await q(`ALTER TABLE shops ADD COLUMN IF NOT EXISTS ${col}`);
  }
  await q(`CREATE TABLE IF NOT EXISTS shop_reviews (
    id SERIAL PRIMARY KEY,
    shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    job_code TEXT NOT NULL UNIQUE,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body TEXT CHECK (body IS NULL OR char_length(body) <= 500),
    name TEXT CHECK (name IS NULL OR char_length(name) <= 40),
    reply TEXT CHECK (reply IS NULL OR char_length(reply) <= 500),
    reply_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS shop_reviews_shop ON shop_reviews (shop_id, created_at DESC)`);
  // One public shop review per app customer per shop; later orders get a private order rating.
  await q(`ALTER TABLE shop_reviews ADD COLUMN IF NOT EXISTS app_ref TEXT`);
  await q(`CREATE INDEX IF NOT EXISTS shop_reviews_ref ON shop_reviews (shop_id, app_ref) WHERE app_ref IS NOT NULL`);
  await q(`CREATE TABLE IF NOT EXISTS order_ratings (
    job_code TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body TEXT CHECK (body IS NULL OR char_length(body) <= 300),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS order_ratings_shop ON order_ratings (shop_id, created_at DESC)`);
  await q(`CREATE TABLE IF NOT EXISTS delivery_executives (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    pin_hash TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    fail_count INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
    order_ref TEXT NOT NULL UNIQUE,          -- the print order: its Razorpay order id, or the job code
    job_code TEXT NOT NULL,
    shop_id TEXT REFERENCES shops(id),
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    km NUMERIC(5,1) NOT NULL,
    fee INTEGER NOT NULL,                    -- paise
    status TEXT NOT NULL DEFAULT 'pending_payment',
    razorpay_order_id TEXT UNIQUE,
    razorpay_payment_id TEXT,
    otp TEXT NOT NULL,
    otp_fails INTEGER NOT NULL DEFAULT 0,
    executive_id TEXT REFERENCES delivery_executives(id),
    assigned_at TIMESTAMPTZ, picked_at TIMESTAMPTZ, delivered_at TIMESTAMPTZ, paid_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS deliveries_status ON deliveries (status, created_at DESC)`);
  await q(`CREATE TABLE IF NOT EXISTS shop_photos (
    id SERIAL PRIMARY KEY,
    shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
    data BYTEA NOT NULL,
    mime TEXT NOT NULL DEFAULT 'image/jpeg',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`CREATE INDEX IF NOT EXISTS shop_photos_shop ON shop_photos (shop_id, id)`);
  for (const t of ['shop_reviews', 'order_ratings', 'delivery_executives', 'deliveries', 'shop_photos']) await q(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
  // Rider app: duty, live location (while delivering), profile, pay share, weekly UPI payouts.
  for (const col of ['vehicle TEXT', 'upi TEXT', 'upi_name TEXT', 'on_duty BOOLEAN NOT NULL DEFAULT FALSE', 'share_pct NUMERIC(5,2) NOT NULL DEFAULT 80',
    'loc_lat DOUBLE PRECISION', 'loc_lng DOUBLE PRECISION', 'loc_at TIMESTAMPTZ']) await q(`ALTER TABLE delivery_executives ADD COLUMN IF NOT EXISTS ${col}`);
  await q(`ALTER TABLE deliveries ADD COLUMN IF NOT EXISTS rider_pay INTEGER`);
  await q(`CREATE TABLE IF NOT EXISTS rider_payouts (
    id SERIAL PRIMARY KEY, executive_id TEXT NOT NULL REFERENCES delivery_executives(id), amount INTEGER NOT NULL,
    utr TEXT UNIQUE, upi TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await q(`ALTER TABLE rider_payouts ENABLE ROW LEVEL SECURITY`);
  ready = true;
}
const run = async (sql, params) => { await ensureLocalSchema(); return dbQuery(sql, params); };
const ping = (code) => Promise.all([sendBroadcast(ownerChannel(), 'update'), code ? sendBroadcast(jobChannel(code), 'update') : null]).catch(() => {});

// ---------------------------------------------------------------- shops
const SHOP_FIELDS = `s.id, s.name, s.slug, s.logo_ver, s.city, s.address, s.area, s.lat, s.lng, s.open_time, s.close_time, s.phone,
  s.prices, s.verified_at, s.plan, s.plan_until, s.plan_trial, s.active, s.listed,
  EXISTS (SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.last_seen > now() - interval '6 minutes') AS online,
  (SELECT count(*) FILTER (WHERE (p.printer_state IN ('offline','error')) AND p.printer_state_since < now() - interval '2 minutes')
     = count(*) AND count(*) > 0 FROM printers p WHERE p.shop_id=s.id AND p.last_seen > now() - interval '6 minutes') AS printer_problem,
  (SELECT round(avg(rating)::numeric, 1) FROM shop_reviews r WHERE r.shop_id=s.id) AS rating,
  (SELECT count(*) FROM shop_reviews r WHERE r.shop_id=s.id)::int AS reviews,
  (SELECT coalesce(array_agg(ph.id ORDER BY ph.id), '{}') FROM shop_photos ph WHERE ph.shop_id=s.id) AS photo_ids`;

function publicShop(r) {
  const open = isOpenNow(r.open_time, r.close_time);
  const taking = r.active && billingState(r).state !== 'expired';
  const canPrint = !!(taking && r.online && !r.printer_problem && open !== false);
  const p = normalizePrices(r.prices);
  return {
    name: r.name, slug: r.slug, area: r.area || null, address: r.address || null, city: r.city || null,
    lat: r.lat, lng: r.lng, phone: r.phone || null,
    hours: r.open_time && r.close_time ? { open: r.open_time, close: r.close_time } : null,
    openNow: open, online: !!r.online, canPrint, printerProblem: !!r.printer_problem,
    verified: !!r.verified_at,
    prices: { bw: p.bw, color: p.color, duplexBw: p.duplexBw, duplexColor: p.duplexColor },
    rating: r.rating === null ? null : Number(r.rating), reviews: r.reviews || 0,
    photos: (r.photo_ids || []).map(id => `/api/shop-photo/${id}`),
    logo: r.logo_ver ? `/api/shop-logo/${encodeURIComponent(r.slug)}?v=${r.logo_ver}` : null,
  };
}

export async function listNearbyShops(from) {
  const { rows } = await run(`SELECT ${SHOP_FIELDS} FROM shops s WHERE s.active AND s.listed`);
  return rankShops(rows.map(publicShop), from);
}

export async function getPublicShop(slug) {
  const { rows } = await run(`SELECT ${SHOP_FIELDS} FROM shops s WHERE s.slug=$1 AND s.active AND s.listed`, [String(slug || '')]);
  if (!rows[0]) return null;
  const shop = publicShop(rows[0]);
  const id = rows[0].id;
  const [reviews, dist] = await Promise.all([
    run(`SELECT rating, body, name, reply, reply_at, created_at FROM shop_reviews WHERE shop_id=$1 ORDER BY created_at DESC LIMIT 30`, [id]),
    run(`SELECT rating, count(*)::int AS n FROM shop_reviews WHERE shop_id=$1 GROUP BY rating`, [id]),
  ]);
  shop.breakdown = [5, 4, 3, 2, 1].map(k => ({ stars: k, count: dist.rows.find(d => d.rating === k)?.n || 0 }));
  shop.recent = reviews.rows.map(r => ({ rating: r.rating, body: r.body, name: r.name || 'Customer', reply: r.reply, replyAt: r.reply_at, at: r.created_at }));
  return shop;
}

// Owner: where the shop is and whether it shows in "Print near you".
export async function setShopListing(id, b) {
  const pt = b.lat === '' || b.lat === null || b.lat === undefined ? null : validPoint(b);
  if ((b.lat || b.lng) && !pt) throw new Error('Latitude and longitude look wrong.');
  const open = String(b.open_time || '').trim() || null, close = String(b.close_time || '').trim() || null;
  if ((open || close) && !validHours(open, close)) throw new Error('Hours must look like 09:00 and 21:00.');
  const phone = String(b.phone || '').replace(/\D/g, '').slice(-10) || null;
  if (phone && phone.length !== 10) throw new Error('Phone must be 10 digits.');
  if (b.listed && !pt) throw new Error('Set the shop location before listing it.');
  const { rows } = await run(
    `UPDATE shops SET lat=$2, lng=$3, area=$4, open_time=$5, close_time=$6, phone=$7, listed=$8 WHERE id=$1 RETURNING id, listed`,
    [id, pt?.lat ?? null, pt?.lng ?? null, String(b.area || '').trim().slice(0, 60) || null, open, close, phone, !!b.listed]);
  return rows[0] || null;
}

// Shop: its own opening hours (shown on "Print near you" and the shop page).
export async function getShopHours(id) {
  const { rows } = await run(`SELECT open_time, close_time FROM shops WHERE id=$1`, [id]);
  return rows[0]?.open_time && rows[0]?.close_time ? { open: rows[0].open_time, close: rows[0].close_time } : null;
}
export async function setShopHours(id, open, close) {
  open = String(open || '').trim() || null; close = String(close || '').trim() || null;
  if (!open && !close) { await run(`UPDATE shops SET open_time=NULL, close_time=NULL WHERE id=$1`, [id]); return null; }
  if (!open || !close || !validHours(open, close)) throw new Error('Choose both an opening and a closing time.');
  if (open === close) throw new Error('Opening and closing time cannot be the same.');
  await run(`UPDATE shops SET open_time=$2, close_time=$3 WHERE id=$1`, [id, open, close]);
  return { open, close };
}

// ---------------------------------------------------------------- reviews
// Only the person who paid for a printed order can review it. A customer reviews a shop once
// (app users are matched by their app reference); after that each order gets a private rating.
async function shopReviewedBy(job) {
  if (!job.app_ref) return false;
  const { rows } = await run(`SELECT 1 FROM shop_reviews WHERE shop_id=$1 AND app_ref=$2 LIMIT 1`, [job.shop_id, job.app_ref]);
  return !!rows[0];
}
const clean = (v, n) => String(v || '').replace(/<[^>]*>/g, '').trim().slice(0, n) || null;
export async function addReview(job, { rating, body, name }) {
  if (!job.shop_id) return { error: 'This order is not linked to a shop.' };
  if (job.status !== 'printed') return { error: 'You can review once your order has been printed.' };
  const n = parseInt(rating, 10);
  if (!(n >= 1 && n <= 5)) return { error: 'Choose 1 to 5 stars.' };
  if (await shopReviewedBy(job)) return { error: 'You have already reviewed this shop. You can rate this order instead.', shopReviewed: true };
  const ref = job.razorpay_order_id || job.code; // one review per paid order, even with several files
  const { rows } = await run(
    `INSERT INTO shop_reviews (shop_id, job_code, rating, body, name, app_ref) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (job_code) DO NOTHING RETURNING id`, [job.shop_id, ref, n, clean(body, 500), clean(name, 40), job.app_ref || null]);
  if (!rows[0]) return { error: 'You have already reviewed this order.' };
  return { ok: true };
}
// Private rating of one order (seen by the shop, not shown on its public page).
export async function addOrderRating(job, { rating, body }) {
  if (!job.shop_id) return { error: 'This order is not linked to a shop.' };
  if (job.status !== 'printed') return { error: 'You can rate once your order has been printed.' };
  const n = parseInt(rating, 10);
  if (!(n >= 1 && n <= 5)) return { error: 'Choose 1 to 5 stars.' };
  const ref = job.razorpay_order_id || job.code;
  const { rows: rv } = await run(`SELECT 1 FROM shop_reviews WHERE job_code=$1`, [ref]);
  if (rv[0]) return { error: 'You have already reviewed this order.' };
  const { rows } = await run(
    `INSERT INTO order_ratings (job_code, shop_id, rating, body) VALUES ($1,$2,$3,$4) ON CONFLICT (job_code) DO NOTHING RETURNING job_code`,
    [ref, job.shop_id, n, clean(body, 300)]);
  if (!rows[0]) return { error: 'You have already rated this order.' };
  return { ok: true };
}
export async function getReviewForJob(job) {
  const ref = job.razorpay_order_id || job.code;
  const [{ rows: r }, { rows: o }] = await Promise.all([
    run(`SELECT rating, body FROM shop_reviews WHERE job_code=$1`, [ref]),
    run(`SELECT rating, body FROM order_ratings WHERE job_code=$1`, [ref]),
  ]);
  return { review: r[0] || null, orderRating: o[0] || null, shopReviewed: !r[0] && await shopReviewedBy(job) };
}
export async function listOrderRatings(shopId) {
  const { rows } = await run(`SELECT o.rating, o.body, o.created_at, o.job_code FROM order_ratings o WHERE o.shop_id=$1 ORDER BY o.created_at DESC LIMIT 100`, [shopId]);
  return rows.map(r => ({ rating: r.rating, body: r.body, at: r.created_at, order: r.job_code }));
}
export async function listShopReviews(shopId) {
  const { rows } = await run(`SELECT id, rating, body, name, reply, created_at FROM shop_reviews WHERE shop_id=$1 ORDER BY created_at DESC LIMIT 100`, [shopId]);
  return rows;
}
// The shop may answer a review; it can never edit or delete it.
export async function replyToReview(shopId, id, reply) {
  const text = String(reply || '').replace(/<[^>]*>/g, '').trim().slice(0, 500) || null;
  const { rows } = await run(`UPDATE shop_reviews SET reply=$3, reply_at=CASE WHEN $3::text IS NULL THEN NULL ELSE now() END WHERE id=$2 AND shop_id=$1 RETURNING id`, [shopId, parseInt(id, 10), text]);
  return !!rows[0];
}

// ---------------------------------------------------------------- delivery
export const DELIVERY_STATUSES = ['pending_payment', 'requested', 'assigned', 'picked_up', 'delivered', 'cancelled'];
const orderRef = (job) => job.razorpay_order_id || job.code;

export async function shopForJob(job) {
  if (!job.shop_id) return null;
  const { rows } = await run(`SELECT id, name, lat, lng, address, area, phone FROM shops WHERE id=$1`, [job.shop_id]);
  return rows[0] || null;
}
export async function getDeliveryForJob(job) {
  const { rows } = await run(`SELECT d.*, e.name AS exec_name, e.phone AS exec_phone, e.vehicle AS exec_vehicle, e.loc_lat, e.loc_lng, e.loc_at,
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
    executive: d.executive_id ? { name: d.exec_name, phone: mine ? d.exec_phone : null, vehicle: mine ? d.exec_vehicle || null : null } : null,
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
  if (rows[0]) await ping(rows[0].job_code);
  return { found: !!any, changed: !!rows[0], jobCode: any?.job_code || null };
}

export async function listDeliveries() {
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.name, d.phone, d.address, d.lat, d.lng, d.km, d.fee, d.status, d.executive_id, d.created_at, d.paid_at,
            d.assigned_at, d.picked_at, d.delivered_at, d.note, s.name AS shop_name, s.address AS shop_address,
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
  if (rows[0]) await ping(rows[0].job_code);
  return !!rows[0];
}
export async function cancelDelivery(id, note) {
  const { rows } = await run(
    `UPDATE deliveries SET status='cancelled', note=$2 WHERE id=$1 AND status NOT IN ('delivered','cancelled') RETURNING job_code`, [id, String(note || '').slice(0, 200) || null]);
  if (rows[0]) await ping(rows[0].job_code);
  return !!rows[0];
}

// ---------------------------------------------------------------- executives
const hashPin = (pin, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(String(pin), salt, 32).toString('hex')}`;
function pinOk(pin, stored) {
  const [salt, hex] = String(stored || '').split(':');
  if (!salt || !hex) return false;
  const a = Buffer.from(hex, 'hex'), b = scryptSync(String(pin), salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}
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
  if (!pinOk(pin, e.pin_hash)) {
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
            CASE WHEN d.razorpay_payment_id = 'test_free' THEN 0 ELSE ROUND(d.fee * (SELECT share_pct FROM delivery_executives WHERE id=$1) / 100) END::int AS pay,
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
  if (rows[0]) await ping(rows[0].job_code);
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
      rider_pay = CASE WHEN d.razorpay_payment_id = 'test_free' THEN 0 ELSE ROUND(d.fee * e.share_pct / 100) END FROM delivery_executives e WHERE d.id=$1 AND e.id=d.executive_id`, [id]);
  await ping(d.job_code);
  return { ok: true };
}

// ---------------------------------------------------------------- app orders
// Orders placed from the DocuFast India app, found by the user's private app reference.
// One entry per payment (a multi-file order is one entry with several files).
export async function listAppOrders(ref) {
  const { rows } = await run(
    `SELECT j.code, j.filename, j.pages, j.copies, j.color_mode, j.duplex, j.amount, j.status, j.created_at, j.printed_at, j.collected_at,
            j.razorpay_order_id, s.name AS shop_name, s.slug AS shop_slug, s.area AS shop_area,
            d.status AS delivery_status,
            EXISTS (SELECT 1 FROM shop_reviews r WHERE r.job_code = COALESCE(j.razorpay_order_id, j.code)) AS reviewed,
            EXISTS (SELECT 1 FROM order_ratings o WHERE o.job_code = COALESCE(j.razorpay_order_id, j.code)) AS order_rated,
            EXISTS (SELECT 1 FROM shop_reviews r2 WHERE r2.shop_id = j.shop_id AND r2.app_ref = $1) AS shop_reviewed
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     LEFT JOIN deliveries d ON d.order_ref = COALESCE(j.razorpay_order_id, j.code) AND d.status <> 'pending_payment'
     WHERE j.app_ref=$1 AND j.created_at > now() - interval '180 days'
     ORDER BY j.created_at DESC, j.code LIMIT 200`, [ref]);
  const groups = new Map();
  for (const r of rows) {
    const key = r.razorpay_order_id || r.code;
    if (!groups.has(key)) groups.set(key, { code: r.code, shop: r.shop_name, shopSlug: r.shop_slug, area: r.shop_area, createdAt: r.created_at, delivery: r.delivery_status || null, reviewed: !!r.reviewed, orderRated: !!r.order_rated, shopReviewed: !!r.shop_reviewed, amount: 0, files: [] });
    const g = groups.get(key);
    g.amount += r.amount;
    g.files.push({ code: r.code, name: r.filename, pages: r.pages, copies: r.copies, color: r.color_mode === 'color', duplex: r.duplex, status: r.status, printedAt: r.printed_at, collectedAt: r.collected_at });
  }
  return [...groups.values()].map(g => {
    const st = g.files.map(f => f.status);
    const status = g.files.every(f => f.collectedAt) ? 'collected'
      : st.every(s => s === 'pending_payment') ? 'unpaid'
      : st.some(s => s === 'on_hold') ? 'counter'
      : st.includes('refunded') ? 'refunded'
      : st.every(s => s === 'printed') ? 'printed'
      : st.some(s => s === 'expired') && !st.some(s => s === 'paid') ? 'expired' : 'printing';
    return { ...g, status, code: g.files[g.files.length - 1].code };
  });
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
  if (rows[0]) await ping(rows[0].job_code);
}
export async function getShopDeliveryInfo(shop) {
  return shop && validPoint(shop) ? { available: true } : { available: false };
}

// ---------------------------------------------------------------- handover at the counter
// The shop enters the customer's code: every printed file of that order is marked collected.
export async function markCollected(shopId, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  if (code.length < 4) return { ok: false, error: 'Enter the order code from the customer.' };
  const { rows } = await run(`SELECT * FROM jobs WHERE code=$1 AND shop_id=$2`, [code, shopId]);
  const job = rows[0];
  if (!job) return { ok: false, error: `No order ${code} at this shop. Check the code.` };
  if (job.collected_at) return { ok: false, error: `${code} was already handed over at ${new Date(job.collected_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}.` };
  if (job.status === 'pending_payment') return { ok: false, error: `${code} is not paid. Do not hand it over.` };
  if (job.status === 'paid') return { ok: false, error: `${code} has not printed yet.` };
  if (job.status !== 'printed') return { ok: false, error: `${code} cannot be handed over (${job.status}).` };
  const dl = await run(`SELECT status FROM deliveries WHERE order_ref=$1 AND status NOT IN ('pending_payment','cancelled')`, [job.razorpay_order_id || job.code]);
  if (dl.rows[0]) return { ok: false, error: `${code} goes by home delivery. Give it only to the DocuFast executive.` };
  const upd = await run(
    `UPDATE jobs SET collected_at=now() WHERE shop_id=$1 AND status='printed' AND collected_at IS NULL
       AND (code=$2 OR ($3::text IS NOT NULL AND razorpay_order_id=$3)) RETURNING code, filename, pages, copies`,
    [shopId, code, job.razorpay_order_id || null]);
  for (const r of upd.rows) await logStatus(r.code, 'collected', 'shop');
  return { ok: true, files: upd.rows };
}

// ---------------------------------------------------------------- shop photos
// Stored in the database (small JPEGs made in the browser), served with a long cache.
export const MAX_SHOP_PHOTOS = 6;
const MAX_PHOTO_BYTES = 700 * 1024;
export async function listShopPhotos(shopId) {
  const { rows } = await run(`SELECT id FROM shop_photos WHERE shop_id=$1 ORDER BY id`, [shopId]);
  return rows.map(r => ({ id: r.id, url: `/api/shop-photo/${r.id}` }));
}
export async function addShopPhoto(shopId, dataUrl) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, error: 'Send the photo as a JPEG.' };
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > MAX_PHOTO_BYTES) return { ok: false, error: 'That photo is too large. Try another one.' };
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) return { ok: false, error: 'That file is not a photo.' };
  const { rows } = await run(
    `INSERT INTO shop_photos (shop_id, data) SELECT $1, $2 WHERE (SELECT count(*) FROM shop_photos WHERE shop_id=$1) < $3 RETURNING id`,
    [shopId, buf, MAX_SHOP_PHOTOS]);
  return rows[0] ? { ok: true, id: rows[0].id } : { ok: false, error: `Up to ${MAX_SHOP_PHOTOS} photos. Remove one first.` };
}
export async function deleteShopPhoto(shopId, id) {
  const { rowCount } = await run(`DELETE FROM shop_photos WHERE shop_id=$1 AND id=$2`, [shopId, parseInt(id, 10)]);
  return rowCount > 0;
}
export async function getShopPhoto(id) {
  const { rows } = await run(
    `SELECT ph.data, ph.mime FROM shop_photos ph JOIN shops s ON s.id=ph.shop_id WHERE ph.id=$1 AND s.active`, [parseInt(id, 10)]);
  return rows[0] || null;
}


// ---------------------------------------------------------------- rider app
const RIDER_MAX_OPEN = 3;
// Paid deliveries nobody has taken yet. Shown only to riders on duty, nearest shop first.
export async function listOpenOffers(exec) {
  if (!exec.on_duty) return [];
  const { rows } = await run(
    `SELECT d.id, d.job_code, d.km, d.fee, d.address, d.lat, d.lng, d.paid_at,
            CASE WHEN d.razorpay_payment_id = 'test_free' THEN 0 ELSE ROUND(d.fee * $1::numeric / 100) END::int AS pay,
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
  if (!rows[0] || !pinOk(oldPin, rows[0].pin_hash)) return { ok: false, error: 'Your current PIN is wrong.' };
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

// ---------------------------------------------------------------- app: live order card
// The user's orders still in progress (last 24 h), with delivery details for the payer:
// handover code, rider, live arrival time. Found by the user's private app reference.
export async function listAppLive(ref) {
  const { rows } = await run(
    `SELECT j.code, j.status, j.collected_at, j.created_at, j.printed_at, j.payment_provider, COALESCE(j.razorpay_order_id, j.code) AS ref_key,
            s.name AS shop_name, s.area AS shop_area
     FROM jobs j LEFT JOIN shops s ON s.id=j.shop_id
     WHERE j.app_ref=$1 AND j.created_at > now() - interval '24 hours' AND j.status IN ('paid','printed','on_hold')
     ORDER BY j.created_at DESC LIMIT 40`, [ref]);
  const groups = new Map();
  for (const r of rows) { if (!groups.has(r.ref_key)) groups.set(r.ref_key, []); groups.get(r.ref_key).push(r); }
  const out = [];
  for (const [key, files] of groups) {
    const first = files[files.length - 1];
    const { rows: dr } = await run(
      `SELECT d.*, e.name AS exec_name, e.phone AS exec_phone, e.vehicle AS exec_vehicle, e.loc_lat, e.loc_lng, e.loc_at,
              s.lat AS shop_lat, s.lng AS shop_lng, s.name AS shop_name
       FROM deliveries d LEFT JOIN delivery_executives e ON e.id=d.executive_id LEFT JOIN shops s ON s.id=d.shop_id
       WHERE d.order_ref=$1 AND d.status NOT IN ('pending_payment','cancelled')`, [key]);
    const d = dr[0];
    // finished: delivered more than 10 minutes ago, or (pickup) every file collected
    if (d && d.status === 'delivered' && Date.now() - new Date(d.delivered_at).getTime() > 10 * 60 * 1000) continue;
    if (!d && files.every(f => f.collected_at)) continue;
    const st = files.map(f => f.status);
    const stage = d ? ({ requested: 'finding_rider', assigned: 'rider_to_shop', picked_up: 'on_the_way', delivered: 'delivered' }[d.status] || 'printing')
      : st.includes('on_hold') ? 'pay_at_counter' : st.every(s => s === 'printed') ? 'ready' : 'printing';
    const cd = d ? customerDelivery(d, { withOtp: true }) : null;
    out.push({
      code: first.code, shop: first.shop_name, area: first.shop_area, files: files.length, stage, isTest: first.payment_provider === 'test',
      delivery: cd ? { status: cd.status, otp: cd.otp, km: cd.km, executive: cd.executive, etaMin: cd.map?.etaMin ?? null, live: !!cd.map?.rider, deliveredAt: cd.deliveredAt } : null,
      createdAt: first.created_at,
    });
  }
  return out;
}
