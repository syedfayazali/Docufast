import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, deliveryQuote, inTown, isOpenNow, rankShops, featureShops, newOtp, TOWN } from '../lib/nearby.js';

const shop = { lat: 16.7488, lng: 78.0035 };

test('distance is sane', () => {
  assert.equal(haversineKm(shop, shop), 0);
  const d = haversineKm({ lat: 16.7488, lng: 78.0035 }, { lat: 16.7578, lng: 78.0035 }); // ~1 km north
  assert.ok(d > 0.95 && d < 1.05, String(d));
});

test('delivery fee: base, per km, town limit, missing location', () => {
  const near = deliveryQuote(shop, { lat: 16.7578, lng: 78.0035 }); // ~1.3 km road
  assert.equal(near.ok, true); assert.equal(near.feePaise, 2500);
  const far = deliveryQuote(shop, { lat: 16.7848, lng: 78.0035 }); // ~4 km straight, ~5.2 road
  assert.equal(far.ok, true); assert.equal(far.feePaise, (25 + 4 * 10) * 100);
  assert.equal(deliveryQuote(shop, { lat: 17.385, lng: 78.4867 }).ok, false); // Hyderabad
  assert.equal(deliveryQuote({}, { lat: 16.75, lng: 78.0 }).ok, false);
  assert.equal(deliveryQuote(shop, { lat: 'x', lng: 1 }).ok, false);
  assert.equal(inTown(TOWN), true);
});

test('opening hours in India time, including overnight', () => {
  const at = (h, m) => new Date(Date.UTC(2026, 0, 1, h, m) - 5.5 * 3600000); // IST h:m
  assert.equal(isOpenNow('09:00', '21:00', at(10, 0)), true);
  assert.equal(isOpenNow('09:00', '21:00', at(21, 0)), false);
  assert.equal(isOpenNow('20:00', '02:00', at(1, 0)), true);
  assert.equal(isOpenNow(null, null), null);
});

test('ranking: can-print first, then nearest; paying does not change the order', () => {
  const list = rankShops([
    { slug: 'far-ok', canPrint: true, lat: 16.80, lng: 78.0, verified: false, featured: true },
    { slug: 'near-off', canPrint: false, lat: 16.749, lng: 78.0035, verified: true },
    { slug: 'near-ok', canPrint: true, lat: 16.75, lng: 78.0035, verified: false },
  ], shop);
  assert.deepEqual(list.map(s => s.slug), ['near-ok', 'far-ok', 'near-off']);
  assert.equal(typeof list[0].km, 'number');
});

test('featured slot: max 2, labelled, only shops that can print within 3 km, no duplicates', () => {
  const ranked = rankShops([
    { slug: 'a', canPrint: true, lat: 16.7500, lng: 78.0035 },                    // ~0.1 km, not paying
    { slug: 'b', canPrint: true, lat: 16.7578, lng: 78.0035, featured: true },    // ~1 km, paying
    { slug: 'c', canPrint: true, lat: 16.7650, lng: 78.0035, featured: true },    // ~1.8 km, paying
    { slug: 'd', canPrint: true, lat: 16.7700, lng: 78.0035, featured: true },    // ~2.4 km, paying (3rd: no slot)
    { slug: 'e', canPrint: false, lat: 16.7490, lng: 78.0035, featured: true },   // paying but cannot print
    { slug: 'f', canPrint: true, lat: 16.8200, lng: 78.0035, featured: true },    // paying but ~8 km away
  ], shop);
  const list = featureShops(ranked);
  assert.deepEqual(list.map(s => s.slug), ['b', 'c', 'a', 'd', 'f', 'e']);
  assert.deepEqual(list.map(s => s.featured), [true, true, false, false, false, false]);
  assert.equal(list.length, 6);
  // No customer location: nobody is featured, order unchanged.
  const noLoc = featureShops(rankShops([{ slug: 'x', canPrint: true, lat: 16.75, lng: 78.0, featured: true }], null));
  assert.equal(noLoc[0].featured, false);
});

test('handover code is 4 digits', () => {
  for (let i = 0; i < 50; i++) assert.match(newOtp(), /^\d{4}$/);
});

// ---- cities: a shop only shows in its own city's area
import { areaShops, cityOf, cityById, shopCity } from '../lib/nearby.js';
const HYD = { lat: 17.385, lng: 78.4867 }, MBNR = { lat: 16.7488, lng: 78.0035 };
const shops = [
  { slug: 'mbnr-closed', canPrint: false, lat: 16.7500, lng: 78.0040, city: 'Mahabubnagar' },
  { slug: 'mbnr-open',   canPrint: true,  lat: 16.7600, lng: 78.0100, city: '' },
  { slug: 'hyd-open',    canPrint: true,  lat: 17.3900, lng: 78.4900, city: 'hyderabad' },
  { slug: 'hyd-far',     canPrint: true,  lat: 17.5000, lng: 78.4000, city: 'Hyderabad' },  // ~15.5 km from centre
];

test('city of a point and of a shop', () => {
  assert.equal(cityOf(MBNR).id, 'mahabubnagar');
  assert.equal(cityOf(HYD).id, 'hyderabad');
  assert.equal(cityOf({ lat: 13.08, lng: 80.27 }), null);                // Chennai
  assert.equal(cityById(' HYDERABAD ').id, 'hyderabad');
  assert.equal(shopCity({ lat: 16.76, lng: 78.01, city: 'Hyderabad' }).id, 'mahabubnagar'); // pin wins over a wrong typed city
  assert.equal(shopCity({ city: 'Hyderabad' }).id, 'hyderabad');
});

test('Mahabubnagar customer never sees Hyderabad shops, even when the local shop is closed', () => {
  const r = areaShops(shops, { from: MBNR });
  assert.equal(r.area.mode, 'near'); assert.equal(r.area.city, 'Mahabubnagar');
  assert.deepEqual(r.shops.map(s => s.slug), ['mbnr-open', 'mbnr-closed']);
});

test('Hyderabad customer: 5 km first, widens to 15 km, never Mahabubnagar', () => {
  const r = areaShops(shops, { from: HYD });
  assert.deepEqual(r.shops.map(s => s.slug), ['hyd-open']);
  assert.equal(r.area.radiusKm, 5); assert.equal(r.area.widened, false);
  const w = areaShops(shops.filter(s => s.slug !== 'hyd-open'), { from: HYD });
  assert.equal(w.area.mode, 'nearest');             // hyd-far is ~15.5 km: outside 15 km, so nearest-city fallback
  assert.deepEqual(w.shops.map(s => s.slug), ['hyd-far']);
  assert.equal(w.area.city, 'Hyderabad');
});

test('customer far from every shop: nearest city with a note', () => {
  const r = areaShops(shops, { from: { lat: 16.2, lng: 77.8 } });     // ~65 km south of Mahabubnagar
  assert.equal(r.area.mode, 'nearest'); assert.equal(r.area.city, 'Mahabubnagar');
  assert.match(r.area.note, /No DocuFast shop near you yet/);
  assert.ok(r.shops.every(s => s.cityId === 'mahabubnagar'));
});

test('no location: picked city only; nothing picked: ask, list grouped by city', () => {
  const c = areaShops(shops, { cityId: 'Hyderabad' });
  assert.equal(c.area.mode, 'city'); assert.deepEqual(c.shops.map(s => s.slug).sort(), ['hyd-far', 'hyd-open']);
  const n = areaShops(shops, {});
  assert.equal(n.area.mode, 'choose');
  assert.deepEqual(n.shops.map(s => s.cityId), ['mahabubnagar', 'mahabubnagar', 'hyderabad', 'hyderabad']);
  assert.deepEqual(n.cities.map(x => x.id), ['mahabubnagar', 'hyderabad']);
});

test('delivery: Mahabubnagar only, and only from a shop in the same city', () => {
  assert.equal(deliveryQuote({ lat: 17.39, lng: 78.49 }, { lat: 16.7578, lng: 78.0035 }).ok, false);  // Hyderabad shop -> Mahabubnagar home
});
