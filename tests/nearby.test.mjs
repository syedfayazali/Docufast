import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, deliveryQuote, inTown, isOpenNow, rankShops, newOtp, TOWN } from '../lib/nearby.js';

const shop = { lat: 16.7488, lng: 78.0035 };

test('distance is sane', () => {
  assert.equal(haversineKm(shop, shop), 0);
  const d = haversineKm({ lat: 16.7488, lng: 78.0035 }, { lat: 16.7578, lng: 78.0035 }); // ~1 km north
  assert.ok(d > 0.95 && d < 1.05, String(d));
});

test('delivery fee: base, per km, town limit, missing location', () => {
  const near = deliveryQuote(shop, { lat: 16.7578, lng: 78.0035 }); // ~1.3 km road
  assert.equal(near.ok, true); assert.equal(near.feePaise, 2000);
  const far = deliveryQuote(shop, { lat: 16.7848, lng: 78.0035 }); // ~4 km straight, ~5.2 road
  assert.equal(far.ok, true); assert.equal(far.feePaise, (20 + 4 * 8) * 100);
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

test('ranking: can-print first, then nearest; no paid boost', () => {
  const list = rankShops([
    { slug: 'far-ok', canPrint: true, lat: 16.80, lng: 78.0, verified: false },
    { slug: 'near-off', canPrint: false, lat: 16.749, lng: 78.0035, verified: true },
    { slug: 'near-ok', canPrint: true, lat: 16.75, lng: 78.0035, verified: false, sponsored: true },
  ], shop);
  assert.deepEqual(list.map(s => s.slug), ['near-ok', 'far-ok', 'near-off']);
  assert.equal(typeof list[0].km, 'number');
});

test('handover code is 4 digits', () => {
  for (let i = 0; i < 50; i++) assert.match(newOtp(), /^\d{4}$/);
});
