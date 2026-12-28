import { randomInt } from 'crypto';

// Pure helpers for "Print near you" and home delivery. No database here, so they are easy to test.

// Cities DocuFast works in. Edit here to add a city or change its numbers.
//   areaKm:     how far from the centre still counts as this city (used to tag shops and customers)
//   radiusKm:   "Print near you" shows shops this close to the customer...
//   maxKm:      ...and widens to this if nothing is that close
//   deliveryKm: home delivery inside this circle around the centre (null = no delivery in this city yet)
export const CITIES = [
  { id: 'mahabubnagar', name: 'Mahabubnagar', lat: 16.7488, lng: 78.0035, areaKm: 30, radiusKm: 10, maxKm: 25, deliveryKm: 8 },
  { id: 'hyderabad',    name: 'Hyderabad',    lat: 17.3850, lng: 78.4867, areaKm: 35, radiusKm: 5,  maxKm: 15, deliveryKm: null },
];
// A customer outside every city above (e.g. a nearby village) uses these.
export const DEFAULT_AREA = { radiusKm: 10, maxKm: 25 };

// Mahabubnagar town delivery circle (kept for older callers that show the town name).
const MBNR = CITIES[0];
export const TOWN = { name: MBNR.name, lat: MBNR.lat, lng: MBNR.lng, radiusKm: MBNR.deliveryKm };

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

// The city a map point is in (nearest centre within its areaKm), or null.
export function cityOf(p) {
  const q = validPoint(p);
  if (!q) return null;
  let best = null, bestKm = Infinity;
  for (const c of CITIES) { const km = haversineKm(c, q); if (km <= c.areaKm && km < bestKm) { best = c; bestKm = km; } }
  return best;
}

// City by id or name, any case ("Hyderabad", "hyderabad", " HYDERABAD ").
export function cityById(v) {
  const k = String(v || '').trim().toLowerCase();
  return k ? CITIES.find(c => c.id === k || c.name.toLowerCase() === k) || null : null;
}

// A shop's city: from its map pin first (the owner may have typed the city loosely), else its city field.
export function shopCity(shop) { return cityOf(shop) || cityById(shop?.city); }

// Cities where home delivery is on, e.g. "Mahabubnagar".
export const deliveryCityNames = () => CITIES.filter(c => c.deliveryKm).map(c => c.name).join(', ');

// { ok, km, feePaise } or { ok:false, error }
export function deliveryQuote(shop, customer) {
  const s = validPoint(shop), c = validPoint(customer);
  if (!s) return { ok: false, error: 'This shop has not set its location yet, so delivery is not available.' };
  if (!c) return { ok: false, error: 'Please share your location or pick it on the map.' };
  const city = cityOf(c);
  if (!city || !city.deliveryKm || haversineKm(city, c) > city.deliveryKm) return { ok: false, error: `Home delivery is only available inside ${deliveryCityNames()} town for now.` };
  if (shopCity(s)?.id !== city.id) return { ok: false, error: `This shop is not in ${city.name}, so it cannot deliver to you. Choose a shop near you.` };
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
    (!!b.takesOrders - !!a.takesOrders) ||   // closed shops that still take orders (printed at opening) next
    (a.km !== null && b.km !== null ? a.km - b.km : (a.km === null) - (b.km === null)) ||
    ((b.rating || 0) - (a.rating || 0)) ||
    (b.verified - a.verified) ||
    ((a.prices?.bw || 0) - (b.prices?.bw || 0)));
}

// "Print near you": which of the ranked shops this customer sees, and why.
// from = customer location (or null), cityId = city they picked (or null).
// Returns { shops, area } where area.mode is:
//   'near'     shops within the radius of the customer (radiusKm, or maxKm when widened)
//   'nearest'  nothing near the customer: the closest city's shops, with km, and a note
//   'city'     no location: the shops of the city they picked
//   'choose'   no location and no city: ask them to pick (shops = all, grouped by city, for older app versions)
// A shop is never listed in a city it is not in.
export function areaShops(shops, { from = null, cityId = null } = {}) {
  const p = validPoint(from);
  const tagged = shops.map(s => ({ ...s, cityId: shopCity(s)?.id || null }));
  const cities = CITIES.map(c => ({ id: c.id, name: c.name, shops: tagged.filter(s => s.cityId === c.id).length })).filter(c => c.shops > 0);
  if (p) {
    const here = cityOf(p);
    const lim = here || DEFAULT_AREA;
    const ranked = rankShops(tagged, p);
    for (const [km, widened] of [[lim.radiusKm, false], [lim.maxKm, true]]) {
      const near = ranked.filter(s => s.km !== null && s.km <= km);
      if (near.length) return { shops: near, area: { mode: 'near', city: here?.name || near[0].city || null, cityId: here?.id || near[0].cityId, radiusKm: km, widened }, cities };
    }
    const closest = ranked.filter(s => s.km !== null).sort((a, b) => a.km - b.km)[0];
    const c = closest && CITIES.find(x => x.id === closest.cityId);
    const list = closest ? ranked.filter(s => (c ? s.cityId === c.id : s.km !== null && s.km <= closest.km + lim.maxKm)) : [];   // same order: can print first, then nearest
    return { shops: list, area: { mode: 'nearest', city: c?.name || null, cityId: c?.id || null, km: closest ? closest.km : null,
      note: closest ? `No DocuFast shop near you yet. The nearest ${c ? 'shops are in ' + c.name : 'shop is'}, about ${Math.round(closest.km)} km away.` : 'No DocuFast shop near you yet.' }, cities };
  }
  const c = cityById(cityId);
  if (c) return { shops: rankShops(tagged.filter(s => s.cityId === c.id), null), area: { mode: 'city', city: c.name, cityId: c.id }, cities };
  // Older app versions ask without location or city: give them every shop, grouped city by city (first city first).
  const order = id => { const i = CITIES.findIndex(x => x.id === id); return i < 0 ? CITIES.length : i; };
  const all = rankShops(tagged, null).sort((a, b) => order(a.cityId) - order(b.cityId));
  return { shops: all, area: { mode: 'choose' }, cities };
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
