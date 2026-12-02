import { randomInt } from 'crypto';

// Pure helpers for "Print near you" and home delivery. No database here, so they are easy to test.

// Mahabubnagar town. Deliveries are offered only inside this circle.
export const TOWN = { name: 'Mahabubnagar', lat: 16.7488, lng: 78.0035, radiusKm: 8 };

// Delivery fee by road distance from the shop to the customer (rupees).
// Editable in one place. Road distance is estimated as straight-line × ROAD_FACTOR.
export const DELIVERY = {
  baseRupees: 25,      // covers the first baseKm
  baseKm: 2,
  perKmRupees: 10,     // every started km after that
  maxKm: 10,           // longer trips are refused
  roadFactor: 1.3,
};

const R = 6371; // km
const rad = d => (d * Math.PI) / 180;
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function validPoint(p) {
  const lat = Number(p?.lat), lng = Number(p?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 6 || lat > 37 || lng < 68 || lng > 98) return null; // inside India's box
  return { lat, lng };
}

export function inTown(p) {
  const q = validPoint(p);
  return !!q && haversineKm(TOWN, q) <= TOWN.radiusKm;
}

// { ok, km, feePaise } or { ok:false, error }
export function deliveryQuote(shop, customer) {
  const s = validPoint(shop), c = validPoint(customer);
  if (!s) return { ok: false, error: 'This shop has not set its location yet, so delivery is not available.' };
  if (!c) return { ok: false, error: 'Please share your location or pick it on the map.' };
  if (!inTown(c)) return { ok: false, error: `Home delivery is only available inside ${TOWN.name} town for now.` };
  const km = Math.round(haversineKm(s, c) * DELIVERY.roadFactor * 10) / 10;
  if (km > DELIVERY.maxKm) return { ok: false, error: `That is about ${km} km from the shop. We deliver up to ${DELIVERY.maxKm} km.` };
  const extra = Math.max(0, Math.ceil(km - DELIVERY.baseKm));
  const rupees = DELIVERY.baseRupees + extra * DELIVERY.perKmRupees;
  return { ok: true, km, feePaise: rupees * 100 };
}

// "HH:MM" strings, India time. Overnight hours (close < open) are allowed.
const toMin = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? (+m[1]) * 60 + (+m[2]) : null; };
export function validHours(open, close) { return toMin(open) !== null && toMin(close) !== null && toMin(open) < 24 * 60 && toMin(close) <= 24 * 60; }
export function isOpenNow(open, close, now = new Date()) {
  const o = toMin(open), c = toMin(close);
  if (o === null || c === null) return null; // unknown
  const ist = new Date(now.getTime() + 5.5 * 3600000);
  const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return o <= c ? m >= o && m < c : m >= o || m < c;
}

// Ranking: shops that can print right now first, then distance (or rating when
// there is no location), then Verified, then the cheaper black-and-white price.
// Nothing in this order can be bought. Paid placement is separate (featureShops below).
export function rankShops(shops, from) {
  const p = validPoint(from);
  const withKm = shops.map(s => ({ ...s, km: p && validPoint(s) ? Math.round(haversineKm(p, s) * 10) / 10 : null }));
  return withKm.sort((a, b) =>
    (b.canPrint - a.canPrint) ||
    (a.km !== null && b.km !== null ? a.km - b.km : (a.km === null) - (b.km === null)) ||
    ((b.rating || 0) - (a.rating || 0)) ||
    (b.verified - a.verified) ||
    ((a.prices?.bw || 0) - (b.prices?.bw || 0)));
}

// Paid "Featured" slot, kept apart from the ranking above so the normal order stays
// honest. Up to FEATURED.max paying shops go on top, each clearly labelled
// featured:true (Indian ad rules (ASCI) require paid placement to be identifiable),
// and only if it can print right now and is close to the customer. Every other shop
// keeps its earned place; a featured shop is not listed twice.
export const FEATURED = { max: 2, maxKm: 3 };
export function featureShops(ranked, { max = FEATURED.max, maxKm = FEATURED.maxKm } = {}) {
  const top = ranked.filter(s => s.featured && s.canPrint && s.km !== null && s.km <= maxKm).slice(0, max);
  const rest = ranked.filter(s => !top.includes(s)).map(s => ({ ...s, featured: false }));
  return [...top.map(s => ({ ...s, featured: true })), ...rest];
}

// 4-digit handover code.
export function newOtp() { return String(randomInt(10000)).padStart(4, '0'); }
