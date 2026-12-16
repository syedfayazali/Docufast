// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePageRange, pagesLabel } from '../lib/pageRange.js';

test('empty or "all" means every page', () => {
  assert.deepEqual(parsePageRange('', 10), { pages: null });
  assert.deepEqual(parsePageRange('  All ', 10), { pages: null });
});
test('ranges, lists, "to" and dashes', () => {
  assert.deepEqual(parsePageRange('2-5', 10).pages, [2, 3, 4, 5]);
  assert.deepEqual(parsePageRange('1, 3, 7', 10).pages, [1, 3, 7]);
  assert.deepEqual(parsePageRange('1 to 3, 8–10', 10).pages, [1, 2, 3, 8, 9, 10]);
  assert.deepEqual(parsePageRange('5-2', 10).pages, [2, 3, 4, 5]);
  assert.deepEqual(parsePageRange('3 3 3', 10).pages, [3]);
});
test('every page typed out = no cutting', () => {
  assert.deepEqual(parsePageRange('1-4', 4), { pages: null });
});
test('a page past the end, page 0 and nonsense are refused in plain words', () => {
  const r = parsePageRange('2-14', 10);
  assert.match(r.error, /has 10 pages, so page 14/);
  assert.match(parsePageRange('0-2', 10).error, /start at 1/);
  assert.match(parsePageRange('pages two', 10).error, /like 2-5/);
  assert.match(parsePageRange('1'.repeat(150), 10).error, /fewer/);
});
test('labels join runs', () => {
  assert.equal(pagesLabel([2, 3, 4, 5, 8]), '2-5, 8');
  assert.equal(pagesLabel([1, 3, 7]), '1, 3, 7');
});
