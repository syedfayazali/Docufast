import test from 'node:test';
import assert from 'node:assert/strict';
import { haversineKm, validLatLng } from '../lib/geo.js';

test('same point is 0 km', () => assert.equal(haversineKm(16.7, 77.98, 16.7, 77.98), 0));
test('Hyderabad to Mahabubnagar is about 95 km', () => {
  const d = haversineKm(17.385, 78.4867, 16.7488, 77.9886);
  assert.ok(d > 85 && d < 105, 'got ' + d);
});
test('200 m apart reads about 0.2 km', () => {
  const d = haversineKm(16.7488, 77.9886, 16.7506, 77.9886);
  assert.ok(Math.abs(d - 0.2) < 0.02, 'got ' + d);
});
test('validLatLng rejects bad values', () => {
  assert.ok(validLatLng(16.7, 77.9));
  for (const [a, b] of [[NaN, 1], [91, 1], [1, 181], [0, 0], [null, 5]]) assert.equal(validLatLng(a, b), false);
});
