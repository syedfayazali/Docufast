// Print additions build 2: both sides on a one-side printer (staff turn the sheets), bond paper, and
// Legal / A3 paper offered only where a shop device reports that size.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { start, stop, actor, sql, fileUrl, OWNER_KEY } from './harness.mjs';

const S = {};
const owner = actor();
const PIN = '615244';
const staff = () => actor({ 'x-staff-slug': 'b2-shop', 'x-staff-pin': PIN });
const pc = () => actor({ 'x-agent-key': S.key, 'x-machine-id': 'b2-pc' });
const batch = (items) => actor().post('/api/jobs/batch', { shopSlug: 'b2-shop', consent: true, items });
const paidNow = (codes) => sql(`UPDATE jobs SET status='paid', razorpay_payment_id='pay_test' WHERE code = ANY($1)`, [codes]);

before(async () => {
  await start();
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 5; i++) d.addPage([595.28, 841.89]).drawText('Page ' + i, { x: 40, y: 780, size: 24, font: f });
  writeFileSync('/tmp/df-test-files/five.pdf', await d.save());
}, { timeout: 180000 });
after(stop);

test('setup: a shop whose PC printer prints one side', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const r = await owner.post('/api/owner/shops', { name: 'B2 Shop', slug: 'b2-shop', city: 'Mahabubnagar', address: 'Main Road' });
  assert.equal(r.status, 201, r.text);
  S.id = r.body.shop.id; S.key = r.body.shop.api_key;
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { staffPin: PIN })).status, 200);
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { prices: { bw: 200, color: 1000 }, listing: { open_time: '00:00', close_time: '24:00' } })).status, 200);
  assert.equal((await pc().post('/api/agent/heartbeat', { printerName: 'HP Laser 108w', printerId: 'hp1', caps: { color: false, duplex: false } })).status, 200);
  const cfg = await actor().get('/api/config?shop=b2-shop');
  assert.equal(cfg.body.can.duplex, false, 'one side only until the shop turns on By hand');
});

test('DF Shop: both sides By hand and the new paper prices save', async () => {
  const a = await staff().patch('/api/admin/settings', { abilities: { duplex: 'hand' } });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.body.abilities.duplex, true); assert.equal(a.body.abilities.hand, true);
  const p = await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 1000, duplexBw: 150, bond: 500, legalBw: 300, a3Bw: 1000, handOrder: 'normal' } });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.prices.bond, 500); assert.equal(p.body.prices.legalBw, 300); assert.equal(p.body.prices.handOrder, 'normal');
  const older = await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 1000 } });
  assert.equal(older.body.prices.bond, 500, 'an older screen keeps the bond price');
  assert.equal(older.body.prices.handOrder, 'normal', 'and the hand order');
  const cfg = await actor().get('/api/config?shop=b2-shop');
  assert.equal(cfg.body.can.duplex, true); assert.equal(cfg.body.can.hand, true);
  assert.deepEqual(cfg.body.can.papers, []);
  assert.equal(cfg.body.prices.bond, 500);
});

test('both sides by hand: fronts, then backs after staff turn the stack', async () => {
  const r = await batch([{ filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 2, colorMode: 'bw', duplex: true, finishing: null }]);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.jobs.length, 2);
  assert.equal(r.body.amount, 5 * 2 * 150, '10 printed sides at the both-sides rate, no charge for the blank backs');
  const codes = r.body.jobs.map((j) => j.code);
  const rows = await sql(`SELECT code, pages, copies, duplex, hand_of, layout FROM jobs WHERE code = ANY($1) ORDER BY hand_of NULLS FIRST`, [codes]);
  const [front, back] = rows;
  assert.equal(front.pages, 6); assert.equal(front.copies, 1); assert.equal(front.duplex, false); assert.equal(front.layout.handPart, 'front');
  assert.equal(back.pages, 6, '4 real backs and 2 blanks'); assert.equal(back.hand_of, front.code); assert.equal(back.layout.handCopies, 2);
  await paidNow(codes);
  let pend = await pc().get('/api/agent/pending');
  assert.deepEqual(pend.body.jobs.map((j) => j.code), [front.code], 'only the fronts print first');
  const tw = pend.body.turnWaiting.find((j) => j.code === back.code);
  assert.ok(tw, 'the PC app lists the backs'); assert.equal(tw.frontPrinted, false); assert.equal(tw.frontCode, front.code);
  const early = await staff().post(`/api/admin/jobs/${back.code}/turned`, {});
  assert.equal(early.status, 409); assert.match(early.body.error, /not printed yet/);
  const board = await staff().get('/api/admin/jobs');
  const bj = board.body.jobs.find((j) => j.code === back.code);
  assert.equal(bj.waitingForTurn, true); assert.equal(bj.frontPrinted, false); assert.equal(bj.handPart, 'back');
  assert.match(bj.layoutWords, /BACK sides of 2 copies/);
  assert.equal((await pc().post(`/api/agent/${front.code}/result`, { success: true })).status, 200);
  assert.equal((await staff().get('/api/admin/jobs')).body.jobs.find((j) => j.code === back.code).frontPrinted, true);
  assert.equal((await pc().get('/api/agent/pending')).body.turnWaiting.find((j) => j.code === back.code).frontPrinted, true);
  assert.equal((await pc().post(`/api/admin/jobs/${back.code}/turned`, {})).status, 200, 'the PC app can press Print back sides');
  pend = await pc().get('/api/agent/pending');
  assert.deepEqual(pend.body.jobs.map((j) => j.code), [back.code], 'the backs print after turning');
  // The back file: normal order (the shop's choice), backs of copy 1 then copy 2, a blank after page 4.
  const [b] = await sql(`SELECT blob_url FROM jobs WHERE code=$1`, [back.code]);
  assert.ok(b.blob_url && b.blob_url !== fileUrl('five.pdf'));
});

test('both sides by hand: the single-file route refuses so the page uses the right path', async () => {
  const r = await actor().post('/api/jobs', { filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', duplex: true, shopSlug: 'b2-shop', consent: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /by hand/);
  const one = await actor().post('/api/jobs', { filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', shopSlug: 'b2-shop', consent: true });
  assert.equal(one.status, 201, 'one side still works as before');
});

test('bond paper: priced per side and held until staff press Paper loaded', async () => {
  const r = await actor().post('/api/jobs', { filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', shopSlug: 'b2-shop', consent: true, paper: 'bond' });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 5 * 500);
  await paidNow([r.body.code]);
  let pend = await pc().get('/api/agent/pending');
  assert.ok(!pend.body.jobs.some((j) => j.code === r.body.code), 'waits for bond paper');
  const board = await staff().get('/api/admin/jobs');
  const j = board.body.jobs.find((x) => x.code === r.body.code);
  assert.equal(j.waitingForPaper, true); assert.equal(j.waitingPaper, 'bond'); assert.equal(j.paper, 'bond');
  assert.equal(pend.body.paperWaiting.find((x) => x.code === r.body.code).paper, 'bond', 'the PC app lists it');
  assert.ok(!pend.body.glossyWaiting.some((x) => x.code === r.body.code), 'not shown as glossy on older PC apps');
  assert.equal((await staff().post(`/api/admin/jobs/${r.body.code}/paper-ready`, {})).status, 200);
  pend = await pc().get('/api/agent/pending');
  const got = pend.body.jobs.find((x) => x.code === r.body.code);
  assert.ok(got); assert.equal(got.paper, 'bond');
  const colour = await actor().post('/api/jobs', { filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'color', shopSlug: 'b2-shop', consent: true, paper: 'bond' });
  assert.equal(colour.status, 400, 'no colour bond price set');
});

test('Legal and A3: refused until a shop device reports the size, then the file is made Legal size', async () => {
  const before = await actor().post('/api/jobs', { filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', shopSlug: 'b2-shop', consent: true, paper: 'legal' });
  assert.equal(before.status, 400); assert.match(before.body.error, /can't take legal/i);
  assert.equal((await pc().post('/api/agent/heartbeat', { printerName: 'HP Laser 108w', printerId: 'hp1', caps: { color: false, duplex: false, papers: ['legal', 'letter', 'bogus'] } })).status, 200);
  const cfg = await actor().get('/api/config?shop=b2-shop');
  assert.deepEqual(cfg.body.can.papers, ['legal']);
  const r = await actor().post('/api/jobs/batch', { shopSlug: 'b2-shop', consent: true, items: [{ filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', paper: 'legal' }] });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 5 * 300);
  const [row] = await sql(`SELECT paper, blob_url, layout FROM jobs WHERE code=$1`, [r.body.jobs[0].code]);
  assert.equal(row.paper, 'legal'); assert.notEqual(row.blob_url, fileUrl('five.pdf'));
  const a3 = await actor().post('/api/jobs/batch', { shopSlug: 'b2-shop', consent: true, items: [{ filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', paper: 'a3' }] });
  assert.equal(a3.status, 400, 'no device reported A3');
});

test('bond paper on both sides by hand: one Paper loaded press covers the backs too', async () => {
  const r = await batch([{ filename: 'five.pdf', blobUrl: fileUrl('five.pdf'), pages: 5, copies: 1, colorMode: 'bw', duplex: true, paper: 'bond' }]);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 5 * 500);
  const codes = r.body.jobs.map((j) => j.code);
  await paidNow(codes);
  const [front] = await sql(`SELECT code FROM jobs WHERE code = ANY($1) AND hand_of IS NULL`, [codes]);
  const [back] = await sql(`SELECT code FROM jobs WHERE code = ANY($1) AND hand_of IS NOT NULL`, [codes]);
  assert.equal((await staff().post(`/api/admin/jobs/${front.code}/paper-ready`, {})).status, 200);
  assert.ok((await pc().get('/api/agent/pending')).body.jobs.some((j) => j.code === front.code));
  assert.equal((await pc().post(`/api/agent/${front.code}/result`, { success: true })).status, 200);
  assert.equal((await staff().post(`/api/admin/jobs/${back.code}/turned`, {})).status, 200);
  assert.ok((await pc().get('/api/agent/pending')).body.jobs.some((j) => j.code === back.code), 'no second paper press needed');
});
