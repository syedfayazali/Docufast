// "Print near you": public shop pages, location, hours and photos.
import { run } from '@/lib/core/db';
import { areaShops, cityById, cityOf, featureShops, validHours, validPoint } from '@/lib/nearby';
import { billingState } from '@/lib/plans';
import { normalizePrices } from '@/lib/pricing';
import { DETECTED_FIELDS, abilitiesOf } from '@/lib/shops/abilities';
import { shopStatus, timingOf } from '@/lib/shops/timing';

// ---------------------------------------------------------------- shops
// online / printer_problem count only the device the shop prints from (PC app or DF Shop phone):
// the other one may just be open.
const SHOP_FIELDS = `s.id, s.name, s.slug, s.logo_ver, s.city, s.address, s.area, s.lat, s.lng, s.open_time, s.close_time, s.timing, s.paused_until, s.phone,
  s.prices, s.verified_at, (s.featured_until IS NOT NULL AND s.featured_until > now()) AS featured, s.plan, s.plan_until, s.plan_trial, s.active, s.listed,
  EXISTS (SELECT 1 FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode AND p.last_seen > now() - interval '6 minutes') AS online,
  (SELECT count(*) FILTER (WHERE (p.printer_state IN ('offline','error')) AND p.printer_state_since < now() - interval '2 minutes')
     = count(*) AND count(*) > 0 FROM printers p WHERE p.shop_id=s.id AND p.kind = s.print_mode AND p.last_seen > now() - interval '6 minutes') AS printer_problem,
  (SELECT round(avg(rating)::numeric, 1) FROM shop_reviews r WHERE r.shop_id=s.id) AS rating,
  (SELECT count(*) FROM shop_reviews r WHERE r.shop_id=s.id)::int AS reviews,
  (SELECT coalesce(array_agg(ph.id ORDER BY ph.id), '{}') FROM shop_photos ph WHERE ph.shop_id=s.id) AS photo_ids,
  s.cap_color, s.cap_duplex, s.counter_on, s.counter_max, ${DETECTED_FIELDS}`;

function publicShop(r) {
  // Open, break, busy (paused), closed or holiday: lib/shops/timing.js, the same answer everywhere.
  const st = shopStatus(r);
  const taking = r.active && billingState(r).state !== 'expired';
  const printerOk = !!(r.online && !r.printer_problem);
  const canPrint = !!(taking && printerOk && st.printsNow);                       // prints straight away
  const takesOrders = !!(taking && st.takesOrders && (st.printsNow ? printerOk : true));   // or later, when it opens
  const t = timingOf(r);
  const p = normalizePrices(r.prices);
  return {
    name: r.name, slug: r.slug, area: r.area || null, address: r.address || null, city: cityOf(r)?.name || r.city || null,
    lat: r.lat, lng: r.lng, phone: r.phone || null,
    hours: st.today && st.today.open ? { open: st.today.open, close: st.today.close } : null,   // today's hours
    week: t ? t.week : null,
    openNow: st.known ? st.state === 'open' : null, online: !!r.online, canPrint, takesOrders, printerProblem: !!r.printer_problem,
    status: { state: st.state, label: st.label, short: st.short, opensAt: st.opensAt, closesAt: st.closesAt, holdUntil: takesOrders && !canPrint ? st.holdUntil : null },
    verified: !!r.verified_at, featured: !!r.featured,
    prices: { bw: p.bw, color: p.color, duplexBw: p.duplexBw, duplexColor: p.duplexColor, glossy: p.glossy, spiral: p.spiral, laminate: p.laminate, scan: p.scan, finishMinutes: p.finishMinutes, staple: p.staple, fileCover: p.fileCover, hardBind: p.hardBind, hardMinutes: p.hardMinutes, bond: p.bond, bondColor: p.bondColor, legalBw: p.legalBw, legalColor: p.legalColor, a3Bw: p.a3Bw, a3Color: p.a3Color },
    can: abilitiesOf(r),   // { color, duplex, hand, papers }: what this shop can print
    counter: r.counter_on && r.counter_max > 0 ? { max: r.counter_max } : null,   // "Pay at counter" allowed, up to max (paise)
    rating: r.rating === null ? null : Number(r.rating), reviews: r.reviews || 0,
    photos: (r.photo_ids || []).map(id => `/api/shop-photo/${id}`),
    logo: r.logo_ver ? `/api/shop-logo/${encodeURIComponent(r.slug)}?v=${r.logo_ver}` : null,
  };
}

// -> { shops, area, cities }: only the shops of the customer's area (see areaShops in lib/nearby).
export async function listNearbyShops(from, cityId = null) {
  const { rows } = await run(`SELECT ${SHOP_FIELDS} FROM shops s WHERE s.active AND s.listed AND NOT s.demo`);
  const r = areaShops(rows.map(publicShop), { from, cityId });
  return { ...r, shops: featureShops(r.shops) };
}

export async function getPublicShop(slug) {
  const { rows } = await run(`SELECT ${SHOP_FIELDS} FROM shops s WHERE s.slug=$1 AND s.active AND s.listed`, [String(slug || '')]);
  if (!rows[0]) return null;
  const shop = publicShop(rows[0]);
  delete shop.featured;            // the paid label belongs only to the Featured slot in lists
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
  // City: what the owner typed, else worked out from the map pin. Older forms send no city: keep the saved one,
  // or fill it from the pin when it is empty.
  const typed = b.city === undefined ? undefined : String(b.city || '').trim().slice(0, 60);
  const known = typed ? (cityById(typed)?.name || typed) : null;
  const fromPin = cityOf(pt)?.name || null;
  const city = known || fromPin;
  const { rows } = await run(
    `UPDATE shops SET lat=$2, lng=$3, area=$4, open_time=$5, close_time=$6, phone=$7, listed=$8,
       city = CASE WHEN $10 THEN $9 ELSE COALESCE(NULLIF(city, ''), $9) END
     WHERE id=$1 RETURNING id, listed, city`,
    [id, pt?.lat ?? null, pt?.lng ?? null, String(b.area || '').trim().slice(0, 60) || null, open, close, phone, !!b.listed, city, typed !== undefined]);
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
