// Print additions (Dec 2026): pages on one side, pages to print, turn and fit, booklet, colour on chosen
// pages, staple / file cover / hard binding, and the shop's prices for them saving from DF Shop.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { start, stop, actor, sql, fileUrl, OWNER_KEY } from './harness.mjs';

const S = {};
const owner = actor();
const PIN = '615243';
const staff = () => actor({ 'x-staff-slug': 'opt-shop', 'x-staff-pin': PIN });
const pc = () => actor({ 'x-agent-key': S.key, 'x-machine-id': 'opt-pc' });
const order = (extra) => actor().post('/api/jobs', { filename: 'notes.pdf', blobUrl: fileUrl('notes24.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'opt-shop', consent: true, ...extra });

before(async () => {
  await start();
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 24; i++) d.addPage([595.28, 841.89]).drawText('Page ' + i, { x: 40, y: 780, size: 24, font: f });
  writeFileSync('/tmp/df-test-files/notes24.pdf', await d.save());
}, { timeout: 180000 });
after(stop);

test('setup: a shop with a PC that prints both sides', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const r = await owner.post('/api/owner/shops', { name: 'Opt Shop', slug: 'opt-shop', city: 'Mahabubnagar', address: 'Main Road' });
  assert.equal(r.status, 201, r.text);
  S.id = r.body.shop.id; S.key = r.body.shop.api_key;
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { staffPin: PIN })).status, 200);
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { prices: { bw: 200, color: 1000 }, listing: { open_time: '00:00', close_time: '24:00' } })).status, 200);
  assert.equal((await pc().post('/api/agent/heartbeat', { printerName: 'HP', printerId: 'hp1' })).status, 200);
});

test('DF Shop saves the new finishing prices, and an older screen that sends only some prices keeps them', async () => {
  const s = await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 1000, staple: 100, fileCover: 1500, hardBind: 15000, hardMinutes: 1440 } });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.prices.staple, 100); assert.equal(s.body.prices.hardBind, 15000);
  const older = await staff().patch('/api/admin/settings', { prices: { bw: 250, color: 1000, spiral: 3000 } });
  assert.equal(older.status, 200, older.text);
  const g = await staff().get('/api/admin/settings');
  assert.equal(g.body.prices.bw, 250); assert.equal(g.body.prices.staple, 100, 'staple kept'); assert.equal(g.body.prices.fileCover, 1500); assert.equal(g.body.prices.spiral, 3000);
  const cleared = await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 1000, fileCover: null } });
  assert.equal(cleared.body.prices.fileCover, null, 'an empty box clears the price');
  assert.equal((await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 1000, fileCover: 1500 } })).status, 200);
  const cfg = await actor().get('/api/config?shop=opt-shop');
  assert.equal(cfg.body.prices.staple, 100, 'the print page sees the price');
  assert.equal((await staff().get('/api/admin/jobs')).body.finishing, true);
});

test('4 pages on one side: 24 pages bill as 6 printed sides', async () => {
  const r = await order({ layout: { nup: 4 } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 6 * 200);
  const st = await actor().get(`/api/jobs/${r.body.code}`);
  assert.equal(st.body.job.pages, 6);
  assert.match(st.body.job.layoutWords, /4 pages on one side/);
  const [row] = await sql(`SELECT blob_url, layout FROM jobs WHERE code=$1`, [r.body.code]);
  assert.notEqual(row.blob_url, fileUrl('notes24.pdf'), 'the shop gets the new file');
  assert.equal(row.layout.nup, 4);
});

test('pages to print with 2 on one side; a page the file lacks is refused', async () => {
  const r = await order({ layout: { nup: 2, range: '1-5, 9' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 3 * 200);
  const bad = await order({ layout: { range: '30' } });
  assert.equal(bad.status, 400); assert.equal(bad.body.code, 'bad_pages'); assert.equal(bad.body.total, 24);
});

test('an order without layout prints exactly as before', async () => {
  const r = await order({});
  assert.equal(r.status, 201, r.text); assert.equal(r.body.amount, 24 * 200);
  const [row] = await sql(`SELECT blob_url, layout, finish_extra FROM jobs WHERE code=$1`, [r.body.code]);
  assert.equal(row.blob_url, fileUrl('notes24.pdf')); assert.equal(row.layout, null); assert.equal(row.finish_extra, null);
});

test('staple and file cover are charged per copy and wait in To finish', async () => {
  const r = await order({ copies: 2, layout: { range: '1-8' }, finishing: { staple: true, cover: true } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 8 * 2 * 200 + 2 * 100 + 2 * 1500);
  await sql(`UPDATE jobs SET status='printed', printed_at=now() WHERE code=$1`, [r.body.code]);
  const st = await actor().get(`/api/jobs/${r.body.code}`);
  assert.equal(st.body.stage, 'finishing'); assert.equal(st.body.job.staples, 2); assert.equal(st.body.job.covers, 2);
  const p = await pc().get('/api/agent/pending');
  const tf = p.body.toFinish.find((j) => j.code === r.body.code);
  assert.ok(tf, 'the PC lists it'); assert.match(tf.filename, /Staple × 2 · File cover × 2/);
  const handover = await staff().post('/api/admin/counter/collect', { code: r.body.code }).catch(() => null);
  if (handover && handover.status !== 404) assert.notEqual(handover.status, 200, 'not handed over before Ready');
  assert.equal((await staff().post(`/api/admin/jobs/${r.body.code}/finished`, {})).status, 200);
  assert.equal((await actor().get(`/api/jobs/${r.body.code}`)).body.stage, 'printed');
});

test('two bindings at once and a binding the shop does not offer are refused', async () => {
  assert.equal((await order({ finishing: { staple: true, spiral: true } })).status, 400);
  assert.equal((await order({ layout: { range: '1-60' } })).status, 400);
  assert.match((await order({ finishing: { laminate: true } })).body.error, /does not offer lamination/);
});

test('hard binding keeps the cover colour and words', async () => {
  const r = await order({ finishing: { hard: true, hardColour: 'maroon', hardWords: 'Project Report 2027' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 24 * 200 + 15000);
  const st = await actor().get(`/api/jobs/${r.body.code}`);
  assert.equal(st.body.job.hardColour, 'maroon'); assert.equal(st.body.job.hardWords, 'Project Report 2027');
});

test('booklet: 24 pages -> 6 sheets, both sides, fold and staple', async () => {
  const r = await order({ layout: { booklet: true } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 12 * 200, '12 printed sides at the B&W rate');
  const [row] = await sql(`SELECT duplex, pages, finish_extra FROM jobs WHERE code=$1`, [r.body.code]);
  assert.equal(row.duplex, true); assert.equal(row.pages, 12); assert.equal(row.finish_extra.booklet, 1);
});

test('colour on chosen pages: a B&W part and a colour part, one payment', async () => {
  const r = await actor().post('/api/jobs/batch', { shopSlug: 'opt-shop', consent: true, items: [
    { filename: 'report.pdf', blobUrl: fileUrl('notes24.pdf'), pages: 24, copies: 1, colorMode: 'mixed', colorPages: '1, 5', layout: { range: '1-10' }, finishing: { staple: true } },
  ] });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.jobs.length, 2);
  assert.equal(r.body.amount, 8 * 200 + 2 * 1000 + 100);
  const rows = await sql(`SELECT color_mode, pages, layout, finish_extra FROM jobs WHERE code = ANY($1) ORDER BY color_mode`, [r.body.jobs.map((j) => j.code)]);
  assert.deepEqual(rows.map((x) => [x.color_mode, x.pages]), [['bw', 8], ['color', 2]]);
  assert.equal(rows[1].finish_extra.staples, 1, 'the staple goes on the last part');
  const both = await actor().post('/api/jobs/batch', { shopSlug: 'opt-shop', consent: true, items: [
    { filename: 'report.pdf', blobUrl: fileUrl('notes24.pdf'), pages: 24, copies: 1, colorMode: 'mixed', colorPages: '1', duplex: true },
  ] });
  assert.equal(both.status, 400, 'mixed colour is one-sided');
});
