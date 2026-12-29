// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { calcAmount, DEFAULT_PRICES, generateCode } from '../lib/pricing.js';

test('single-sided black & white is pages x copies x rate', () => {
  assert.equal(calcAmount(DEFAULT_PRICES, { mode: 'bw', duplex: false, pages: 3, copies: 2 }), 3 * 2 * 200);
});
test('colour uses the colour rate', () => {
  assert.equal(calcAmount(DEFAULT_PRICES, { mode: 'color', duplex: false, pages: 5, copies: 1 }), 5 * 800);
});
test('a shop with its own prices is charged its own prices', () => {
  const prices = { bw: 100, color: 500, duplexBw: 80, duplexColor: null };
  assert.equal(calcAmount(prices, { mode: 'bw', duplex: true, pages: 10, copies: 1 }), 800);
  assert.equal(calcAmount(prices, { mode: 'bw', duplex: false, pages: 10, copies: 1 }), 1000);
});
test('order codes are 6 characters with no look-alike letters', () => {
  for (let i = 0; i < 200; i++) assert.match(generateCode(), /^[A-HJ-NP-Z2-9]{8}$/);
});

test('glossy photo paper has its own price, only when the shop offers it', async () => {
  const { calcAmount, normalizePrices } = await import('../lib/pricing.js');
  const shop = { bw: 200, color: 1000, glossy: 2500 };
  assert.equal(calcAmount(shop, { mode: 'color', duplex: false, pages: 2, copies: 3, paper: 'glossy' }), 2500 * 6);
  assert.equal(calcAmount(shop, { mode: 'color', duplex: false, pages: 2, copies: 3 }), 1000 * 6);
  assert.equal(normalizePrices({ bw: 200, color: 1000 }).glossy, null);
  assert.equal(calcAmount({ bw: 200, color: 1000 }, { mode: 'bw', duplex: false, pages: 1, copies: 1, paper: 'glossy' }), 200);
});

// ---- Finishing: spiral binding (per book) and lamination (per sheet) ----
import { calcFinishing as fin, validatePrices as vp, cleanFinishing, finishWords } from '../lib/pricing.js';
const pick = (o) => ({ books: o.books, sheets: o.sheets, amount: o.amount, error: o.error });
test('finishing: spiral is one book per copy; double-sided halves the sheets', () => {
  const p = { bw: 200, color: 800, spiral: 3000, laminate: 1500, spiralMaxSheets: 100 };
  assert.deepEqual(pick(fin(p, { duplex: true, pages: 24, copies: 2, finishing: { spiral: true } })), { books: 2, sheets: 0, amount: 6000, error: null });
  assert.equal(fin(p, { duplex: false, pages: 250, copies: 1, finishing: { spiral: true } }).books, 3);
  assert.deepEqual(pick(fin(p, { duplex: false, pages: 3, copies: 2, finishing: { laminate: true } })), { books: 0, sheets: 6, amount: 9000, error: null });
  assert.equal(fin(p, { duplex: false, pages: 1, copies: 1, finishing: { spiral: true } }).error, 'Spiral binding needs at least 2 sheets. Please turn it off for a one-page file.');
  assert.match(fin({ bw: 200, color: 800 }, { pages: 5, copies: 1, finishing: { laminate: true } }).error, /does not offer lamination/);
  assert.equal(fin(p, { pages: 5, copies: 1, finishing: null }).amount, 0);
});
test('finishing prices save and an owner save of other prices keeps them', () => {
  const saved = vp({ bw: 200, color: 800, glossy: 2000, spiral: 3000, laminate: 1500, spiralMaxSheets: 80, finishMinutes: 20 });
  const again = vp({ ...saved, bw: 250, color: 900 });
  assert.equal(again.spiral, 3000); assert.equal(again.laminate, 1500); assert.equal(again.glossy, 2000); assert.equal(again.spiralMaxSheets, 80);
  assert.throws(() => vp({ bw: 200, color: 800, spiral: -1 }), /Spiral binding price/);
});

// ---- Staple, file cover, hard binding (print additions, Dec 2026) ----
test('staple and file cover are per copy; hard binding is one book per copy', () => {
  const p = { bw: 200, color: 800, staple: 100, fileCover: 1500, hardBind: 15000, spiral: 3000 };
  const a = fin(p, { duplex: false, pages: 8, copies: 2, finishing: { staple: true, cover: true } });
  assert.equal(a.staples, 2); assert.equal(a.covers, 2); assert.equal(a.amount, 2 * 100 + 2 * 1500);
  const h = fin(p, { duplex: true, pages: 64, copies: 1, finishing: { hard: true } });
  assert.equal(h.hard, 1); assert.equal(h.amount, 15000);
  assert.match(fin(p, { pages: 1, copies: 1, finishing: { staple: true } }).error, /at least 2 sheets/);
  assert.match(fin(p, { pages: 120, copies: 1, finishing: { staple: true } }).error, /up to 50 sheets/);
  assert.match(fin(p, { pages: 8, copies: 1, finishing: { staple: true, spiral: true } }).error, /one binding/);
  assert.match(fin({ bw: 200, color: 800 }, { pages: 8, copies: 1, finishing: { staple: true } }).error, /does not offer stapling/);
  assert.match(fin(p, { pages: 8, copies: 1, booklet: true, finishing: { staple: true } }).error, /booklet/i);
  assert.equal(fin(p, { pages: 8, copies: 3, booklet: true, finishing: null }).booklet, 3);
});
test('new finishing prices save, and cleanFinishing keeps only known choices', () => {
  const saved = vp({ bw: 200, color: 800, staple: 100, fileCover: 1500, hardBind: 15000, hardMinutes: 1440 });
  const again = vp({ ...saved, bw: 250 });
  assert.equal(again.staple, 100); assert.equal(again.fileCover, 1500); assert.equal(again.hardBind, 15000); assert.equal(again.hardMinutes, 1440);
  assert.throws(() => vp({ bw: 200, color: 800, staple: 0.2 }), /Stapling price/);
  assert.equal(cleanFinishing({}), null);
  assert.deepEqual(cleanFinishing({ hard: true, hardWords: 'Project <b>2027</b>' }), { spiral: false, laminate: false, staple: false, cover: false, hard: true, hardColour: 'navy', hardWords: 'Project  b 2027 /b' });
  assert.equal(finishWords({ staples: 2, covers: 2 }), 'Staple × 2 · File cover × 2');
});
