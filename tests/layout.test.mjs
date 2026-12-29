// Run with: npm test — print layout (pages to print, pages on one side, turn and fit, booklet).
import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { applyLayout, cleanLayout, layoutLabel } from '../lib/printing/layout.js';

async function makePdf(sizes) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  sizes.forEach((s, i) => { const p = d.addPage(s); p.drawText('Page ' + (i + 1), { x: 30, y: s[1] - 60, size: 30, font: f }); });
  return Buffer.from(await d.save());
}
const A4 = [595.28, 841.89];
const sizesOf = async (buf) => (await PDFDocument.load(buf)).getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);

test('cleanLayout keeps only known choices', () => {
  assert.equal(cleanLayout(null), null);
  assert.deepEqual(cleanLayout({ nup: 5, range: ' 2-3 ', fit: 'x' }), { nup: 1, range: '2-3', fit: 'auto', booklet: false });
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
