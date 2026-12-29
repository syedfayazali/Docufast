// Run with: npm test — print layout (pages to print, pages on one side, turn and fit, booklet).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { applyLayout, cleanLayout, layoutLabel, splitForHand } from '../lib/printing/layout.js';

async function makePdf(sizes) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  sizes.forEach((s, i) => { const p = d.addPage(s); p.drawText('Page ' + (i + 1), { x: 30, y: s[1] - 60, size: 30, font: f }); });
  return Buffer.from(await d.save());
}
const A4 = [595.28, 841.89];
const sizesOf = async (buf) => (await PDFDocument.load(buf)).getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);

test('cleanLayout keeps only known choices', () => {
  assert.equal(cleanLayout(null), null);
  assert.deepEqual(cleanLayout({ nup: 5, range: ' 2-3 ', fit: 'x' }), { nup: 1, range: '2-3', fit: 'auto', booklet: false, sheet: 'a4' });
  assert.equal(cleanLayout({ nup: 4, booklet: true }).nup, 1, 'booklet wins over pages on one side');
});

test('pages on one side: 24 pages at 4 -> 6 printed sides, all A4 portrait', async () => {
  const r = await applyLayout(await makePdf(Array(24).fill(A4)), cleanLayout({ nup: 4 }));
  assert.equal(r.pages, 6); assert.equal(r.srcPages, 24); assert.equal(r.changed, true);
  for (const s of await sizesOf(r.buffer)) assert.deepEqual(s, [595, 842]);
});

test('pages on one side with a range: only those pages, rounded up', async () => {
  const r = await applyLayout(await makePdf(Array(10).fill(A4)), cleanLayout({ nup: 2, range: '1-5' }));
  assert.equal(r.pages, 3); assert.equal(r.selected, '1-5');
});

test('pages to print alone copies just those pages', async () => {
  const r = await applyLayout(await makePdf(Array(10).fill(A4)), cleanLayout({ range: '3, 7-8' }));
  assert.equal(r.pages, 3); assert.equal(r.selected, '3, 7-8');
});

test('a page the file does not have is refused with the total', async () => {
  const r = await applyLayout(await makePdf(Array(4).fill(A4)), cleanLayout({ range: '9' }));
  assert.equal(r.code, 'bad_pages'); assert.equal(r.total, 4);
});

test('turn and fit: A4 file untouched, wide and odd pages fitted to A4', async () => {
  const same = await makePdf([A4, A4]);
  const r0 = await applyLayout(same, cleanLayout({}));
  assert.equal(r0.changed, false); assert.equal(r0.buffer, same);
  const r = await applyLayout(await makePdf([A4, [841.89, 595.28], [360, 780]]), cleanLayout({}));
  assert.equal(r.fitted, 2); assert.equal(r.pages, 3);
  for (const s of await sizesOf(r.buffer)) assert.deepEqual(s, [595, 842]);
  assert.match(layoutLabel({ fitted: 2 }), /2 pages turned or fitted/);
});

test('actual size leaves the file alone', async () => {
  const b = await makePdf([[841.89, 595.28]]);
  const r = await applyLayout(b, cleanLayout({ fit: 'actual' }));
  assert.equal(r.changed, false);
});

test('booklet: 10 pages -> 3 sheets, 6 printed sides', async () => {
  const r = await applyLayout(await makePdf(Array(10).fill(A4)), cleanLayout({ booklet: true }));
  assert.equal(r.pages, 6);
  for (const s of await sizesOf(r.buffer)) assert.deepEqual(s, [595, 842]);
});

// Pages told apart by their width: page i is 500 + i points wide.
const marked = (n) => makePdf(Array.from({ length: n }, (_, i) => [500 + i + 1, 800]));
const widths = async (buf) => (await PDFDocument.load(buf)).getPages().map((p) => Math.round(p.getWidth()) - 500);

test('both sides by hand: fronts 1,3,5 per copy; backs reversed with a blank where a copy is odd', async () => {
  const r = await splitForHand(await marked(5), { copies: 2 });
  assert.deepEqual(await widths(r.front), [1, 3, 5, 1, 3, 5]);
  // reverse order: copy 2's blank first. The blank takes the last page's size (5).
  assert.deepEqual(await widths(r.back), [5, 4, 2, 5, 4, 2]);
  assert.equal(r.frontPages, 6); assert.equal(r.backPages, 6); assert.equal(r.realBacks, 4);
  const n = await splitForHand(await marked(4), { copies: 1, order: 'normal', turn: true });
  assert.deepEqual(await widths(n.back), [2, 4]);
  for (const p of (await PDFDocument.load(n.back)).getPages()) assert.equal(p.getRotation().angle, 180, 'turned upside down');
  assert.equal((await splitForHand(await marked(1), {})).code, 'one_page');
});

test('Legal and A3: every side is made that size, A4 pages fitted to it', async () => {
  const l = await applyLayout(await makePdf([A4, A4]), cleanLayout({ sheet: 'legal' }));
  assert.equal(l.changed, true); assert.equal(l.fitted, 0, 'an A4 page on Legal is no news to the shop');
  for (const s of await sizesOf(l.buffer)) assert.deepEqual(s, [612, 1008]);
  const a3 = await applyLayout(await makePdf(Array(4).fill(A4)), cleanLayout({ sheet: 'a3', nup: 2 }));
  assert.equal(a3.pages, 2);
  for (const s of await sizesOf(a3.buffer)) assert.deepEqual(s, [842, 1191]);
  const same = await applyLayout(await makePdf([[612, 1008]]), cleanLayout({ sheet: 'legal' }));
  assert.equal(same.changed, false, 'a Legal file prints as it is on Legal');
});
