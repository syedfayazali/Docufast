// Scan at the shop, end to end: customer starts, shop scans pages, customer removes one, pays at the
// counter, gets the PDF / JPGs. Plus who can see what. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { start, stop, actor, sql, OWNER_KEY, BASE, PUSH_FILE } from './harness.mjs';

const owner = actor();
const PIN = '573920', PIN2 = '681204';
const staff = () => actor({ 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN });
const other = () => actor({ 'x-staff-slug': 'other-shop', 'x-staff-pin': PIN2 });
const JPG = readFileSync(new URL('../fixtures/scan-page.jpg', import.meta.url));
const S = {};
const raw = (path, buf, headers) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'image/jpeg', 'x-real-ip': '10.9.9.9', ...headers }, body: buf });
const cust = actor();
const tok = () => ({ 'x-scan-token': S.token });
const pushes = () => readFileSync(PUSH_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

before(start, { timeout: 180000 });
after(stop);

test('setup: two shops; the first offers scanning only after it sets a price', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  for (const [slug, pin] of [['scan-shop', PIN], ['other-shop', PIN2]]) {
    const r = await owner.post('/api/owner/shops', { name: slug, slug, city: 'Mahabubnagar', address: 'Main Road' });
    assert.equal(r.status, 201, r.text);
    S[slug] = r.body.shop.id;
    assert.equal((await owner.patch(`/api/shops/${r.body.shop.id}`, { staffPin: pin })).status, 200);
  }
  const no = await cust.post('/api/scans', { shop: 'scan-shop', consent: true });
  assert.equal(no.status, 400); assert.match(no.body.error, /does not scan/);
  const pr = await staff().patch('/api/admin/settings', { prices: { bw: 200, color: 800, scan: 300 } });
  assert.equal(pr.status, 200, pr.text);
  assert.equal((await staff().patch('/api/admin/settings', { counter: { on: true, max: '500', auto: '0' } })).status, 200);
  const cfg = await actor().get('/api/config?shop=scan-shop');
  assert.equal(cfg.body.prices.scan, 300);
});

test('customer starts a scan: needs consent, gets a code and a secret', async () => {
  assert.equal((await cust.post('/api/scans', { shop: 'scan-shop' })).status, 400);
  const r = await cust.post('/api/scans', { shop: 'scan-shop', consent: true });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.code, /^S[A-Z0-9]{5}$/); assert.ok(r.body.token.length > 16); assert.equal(r.body.price, 300);
  Object.assign(S, r.body);
  const v = await cust.get(`/api/scans/${S.code}`, tok());
  assert.equal(v.status, 200); assert.equal(v.body.status, 'waiting'); assert.equal(v.body.count, 0);
  assert.equal((await actor().get(`/api/scans/${S.code}`, { 'x-scan-token': 'wrong' })).status, 404);
  const [row] = await sql(`SELECT token_hash FROM scans WHERE code=$1`, [S.code]);
  assert.notEqual(row.token_hash, S.token, 'the secret itself is not stored');
});

test('only that shop sees and scans it', async () => {
  const l = await staff().get('/api/admin/scans');
  assert.ok(l.body.scans.some((x) => x.code === S.code));
  assert.ok(!(await other().get('/api/admin/scans')).body.scans.some((x) => x.code === S.code));
  assert.equal((await other().post(`/api/admin/scans/${S.code}`, { action: 'join' })).status, 404);
  assert.equal((await raw(`/api/admin/scans/${S.code}/pages`, JPG, { 'x-staff-slug': 'other-shop', 'x-staff-pin': PIN2 })).status, 404);
  assert.equal((await raw(`/api/admin/scans/${S.code}/pages`, JPG, {})).status, 401);
});

test('shop joins and scans three pages; only JPEG is taken', async () => {
  const j = await staff().post(`/api/admin/scans/${S.code}`, { action: 'join' });
  assert.equal(j.status, 200, j.text); assert.equal(j.body.status, 'scanning');
  for (let i = 0; i < 3; i++) {
    const r = await raw(`/api/admin/scans/${S.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN });
    assert.equal(r.status, 200, await r.text());
  }
  const bad = await raw(`/api/admin/scans/${S.code}/pages`, Buffer.from('%PDF-1.4 not an image'.padEnd(400, ' ')), { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN });
  assert.equal(bad.status, 415);
  const [p] = await sql(`SELECT width, height FROM scan_pages WHERE scan_code=$1 LIMIT 1`, [S.code]);
  assert.equal(p.width, 620); assert.equal(p.height, 877);
});

test('remote scan: DF Shop on a phone asks the shop PC; the PC scans the feeder and sends the pages', async () => {
  const [{ api_key: key }] = await sql(`SELECT api_key FROM shops WHERE id=$1`, [S['scan-shop']]);
  const pc = actor({ 'x-agent-key': key, 'x-machine-id': 'pc-scan-test' });
  const none = await staff().post(`/api/admin/scans/${S.code}`, { action: 'pc-scan', source: 'feeder' });
  assert.equal(none.status, 409); assert.match(none.body.error, /no scanner ready/);
  const hb = await pc.post('/api/agent/heartbeat', { printerName: 'HP Smart Tank 750', printerId: 'hp750', caps: { color: true, scanner: { name: 'HP Smart Tank 750 Scan', feeder: true, junk: 'x' } } });
  assert.equal(hb.status, 200, hb.text);
  const v = await staff().get(`/api/admin/scans/${S.code}`);
  assert.deepEqual(v.body.pcScanner, { name: 'HP Smart Tank 750 Scan', feeder: true });
  assert.equal((await cust.get(`/api/scans/${S.code}`, tok())).body.pcScanner, undefined, 'customers do not see the shop PC');
  const ask = await staff().post(`/api/admin/scans/${S.code}`, { action: 'pc-scan', source: 'feeder', color: false });
  assert.equal(ask.status, 200, ask.text); assert.equal(ask.body.remote.state, 'asked'); assert.equal(ask.body.remote.source, 'feeder');
  assert.equal((await staff().post(`/api/admin/scans/${S.code}`, { action: 'pc-scan' })).status, 409, 'one request at a time');
  const p1 = await pc.get('/api/agent/pending');
  assert.equal(p1.status, 200, p1.text);
  const rq = p1.body.scanRequest;
  assert.equal(rq.code, S.code); assert.equal(rq.source, 'feeder'); assert.equal(rq.color, false); assert.match(rq.id, /^[a-f0-9]{12}$/);
  assert.equal((await pc.get('/api/agent/pending')).body.scanRequest, null, 'only one PC check takes it');
  assert.equal((await staff().get(`/api/admin/scans/${S.code}`)).body.remote.state, 'scanning');
  for (let i = 0; i < 2; i++) {
    const r = await raw(`/api/admin/scans/${S.code}/pages`, JPG, { 'x-agent-key': key, 'x-machine-id': 'pc-scan-test' });
    assert.equal(r.status, 200, await r.text());
  }
  assert.equal((await pc.post(`/api/admin/scans/${S.code}`, { action: 'pc-done', id: 'aaaaaaaaaaaa', ok: true })).status, 409);
  assert.equal((await pc.post(`/api/admin/scans/${S.code}`, { action: 'pc-done', id: rq.id, ok: true })).status, 200);
  const after = await staff().get(`/api/admin/scans/${S.code}`);
  assert.equal(after.body.remote.state, 'done'); assert.equal(after.body.count, 5);
  // two feeder pages are removed again so the rest of the run sees the usual three
  for (const pg of after.body.pages.slice(3)) assert.equal((await staff().del(`/api/admin/scans/${S.code}/pages/${pg.id}`)).status, 200);
});

test('customer sees the pages live through signed image links, and removes one', async () => {
  const v = await cust.get(`/api/scans/${S.code}`, tok());
  assert.equal(v.body.count, 3); assert.equal(v.body.amount, 900);
  const img = await fetch(BASE + v.body.pages[0].src);
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(BASE + v.body.pages[0].src.replace(/s=[a-f0-9]+/, 's=' + '0'.repeat(32)))).status, 403);
  assert.equal(v.body.files, undefined, 'no files before payment');
  assert.equal((await fetch(BASE + `/api/scans/${S.code}/file?f=pdf`)).status, 403);
  const d = await cust.del(`/api/scans/${S.code}/pages/${v.body.pages[1].id}`, undefined, tok());
  assert.equal(d.status, 200, d.text); assert.equal(d.body.count, 2); assert.equal(d.body.amount, 600);
  assert.deepEqual(d.body.pages.map((x) => x.n), [1, 2]);
});

test('All pages done closes it for the shop; online pay is off in tests, so pay at the counter', async () => {
  const d = await cust.post(`/api/scans/${S.code}/done`, {}, tok());
  assert.equal(d.status, 200, d.text); assert.equal(d.body.status, 'done');
  assert.equal((await raw(`/api/admin/scans/${S.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN })).status, 409);
  assert.equal((await staff().post(`/api/admin/scans/${S.code}`, { action: 'cash' })).status, 409, 'no cash before the customer chooses the counter');
  assert.equal((await cust.post(`/api/scans/${S.code}/checkout`, { mode: 'online' }, tok())).status, 503);
  assert.equal((await cust.post(`/api/scans/${S.code}/checkout`, { mode: 'counter', email: 'not-an-email' }, tok())).status, 400);
  const c = await cust.post(`/api/scans/${S.code}/checkout`, { mode: 'counter', format: 'pdf', fileName: 'Land / documents', whatsapp: true, email: 'ravi@example.com' }, tok());
  assert.equal(c.status, 200, c.text); assert.equal(c.body.amount, 600); assert.equal(c.body.scan.status, 'counter');
  assert.equal(c.body.scan.fileName, 'Land documents');
});

test('shop takes the cash: the scan is paid, counted as a finished order, never printed', async () => {
  const r = await staff().post(`/api/admin/scans/${S.code}`, { action: 'cash' });
  assert.equal(r.status, 200, r.text); assert.ok(['paid', 'sent'].includes(r.body.status));
  const [s] = await sql(`SELECT job_code, status, pdf_url FROM scans WHERE code=$1`, [S.code]);
  assert.equal(s.status, 'sent'); assert.ok(s.pdf_url);
  const [j] = await sql(`SELECT status, payment_provider, amount, blob_url, service_id, shop_id FROM jobs WHERE code=$1`, [s.job_code]);
  assert.deepEqual({ ...j }, { status: 'printed', payment_provider: 'counter', amount: 600, blob_url: null, service_id: 'scan', shop_id: S['scan-shop'] });
  assert.equal((await staff().post(`/api/admin/scans/${S.code}`, { action: 'cash' })).status, 409, 'cannot be paid twice');
});

test('an e-mail that does not go says why, to the shop and the customer, and the shop can send it again', async () => {
  // Mail is not set up in tests, so the send fails the same way a refused send does.
  const [row] = await sql(`SELECT emailed_at, email_error FROM scans WHERE code=$1`, [S.code]);
  assert.equal(row.emailed_at, null); assert.ok(row.email_error);
  const shop = await staff().get(`/api/admin/scans/${S.code}`);
  assert.deepEqual(shop.body.email, { to: 'ra•••@example.com', sent: false, error: 'e-mail is not set up yet.' });
  const v = await cust.get(`/api/scans/${S.code}`, tok());
  assert.equal(v.body.emailTo, 'ravi@example.com'); assert.equal(v.body.emailedTo, null); assert.equal(v.body.emailError, 'e-mail is not set up yet.');
  const again = await staff().post(`/api/admin/scans/${S.code}`, { action: 'email' });
  assert.equal(again.status, 502); assert.match(again.body.error, /e-mail didn't go/);
});

test('the shop can open a paid scan by its order code too', async () => {
  const [r] = await sql(`SELECT job_code FROM scans WHERE code=$1`, [S.code]);
  const [j] = await sql(`SELECT collected_at FROM jobs WHERE code=$1`, [r.job_code]);
  assert.ok(j.collected_at, 'a paid scan is already collected: DF Shop never asks for the money again');
  const v = await staff().get(`/api/admin/scans/${r.job_code}`);
  assert.equal(v.status, 200); assert.equal(v.body.code, S.code);
});

test('an e-mail cut off before it went (no answer recorded) shows as not sent after 2 minutes, so the shop can send again', async () => {
  const [keep] = await sql(`SELECT email_error, paid_at FROM scans WHERE code=$1`, [S.code]);
  await sql(`UPDATE scans SET email_error=NULL, paid_at=now() WHERE code=$1`, [S.code]);
  assert.equal((await staff().get(`/api/admin/scans/${S.code}`)).body.email.error, null, 'just paid: still sending');
  await sql(`UPDATE scans SET paid_at=now() - interval '3 minutes' WHERE code=$1`, [S.code]);
  assert.equal((await staff().get(`/api/admin/scans/${S.code}`)).body.email.error, 'it did not go out. Tap Send e-mail again.');
  await sql(`UPDATE scans SET email_error=$2, paid_at=$3 WHERE code=$1`, [S.code, keep.email_error, keep.paid_at]);
});

test('customer downloads the PDF and each page as JPG; WhatsApp key works, a wrong one does not', async () => {
  const v = await cust.get(`/api/scans/${S.code}`, tok());
  assert.ok(v.body.paid);
  const pdf = await fetch(BASE + v.body.files.pdf);
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  const bytes = Buffer.from(await pdf.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal((bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, 2, 'two pages');
  assert.equal(v.body.files.jpg.length, 2);
  const jpg = await fetch(BASE + v.body.files.jpg[1]);
  assert.equal(jpg.status, 200); assert.equal(jpg.headers.get('content-type'), 'image/jpeg');
  const text = decodeURIComponent(new URL(v.body.whatsapp).searchParams.get('text'));
  const [, code, key] = text.split(' ');
  assert.equal(code, S.code);
  assert.equal((await fetch(BASE + `/api/scans/${S.code}/file?f=pdf&k=${key}`)).status, 200);
  assert.equal((await fetch(BASE + `/api/scans/${S.code}/file?f=pdf&k=AAAAAAAAAA`)).status, 403);
});

test('pages cannot change after payment; the shop list no longer shows it', async () => {
  const v = await cust.get(`/api/scans/${S.code}`, tok());
  assert.equal((await cust.del(`/api/scans/${S.code}/pages/${v.body.pages[0].id}`, undefined, tok())).status, 409);
  assert.ok(!(await staff().get('/api/admin/scans')).body.scans.some((x) => x.code === S.code));
});

test('scans older than a day are deleted: pages and PDF gone, the order record stays', async () => {
  await sql(`UPDATE scans SET created_at = now() - interval '25 hours' WHERE code=$1`, [S.code]);
  const r = await cust.post('/api/scans', { shop: 'scan-shop', consent: true });   // a new scan runs the clean-up
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 1500));
  const [s] = await sql(`SELECT purged_at, pdf_url, job_code FROM scans WHERE code=$1`, [S.code]);
  assert.ok(s.purged_at); assert.equal(s.pdf_url, null);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM scan_pages WHERE scan_code=$1`, [S.code]))[0].n, 0);
  assert.equal((await sql(`SELECT count(*)::int AS n FROM jobs WHERE code=$1`, [s.job_code]))[0].n, 1);
  assert.equal((await cust.get(`/api/scans/${S.code}`, tok())).status, 404);
});

test('shop taps Finish: needs a page; then the customer moves on to pay and the shop cannot add more', async () => {
  const ref = 'r'.repeat(40);
  const r = await cust.post('/api/scans', { shop: 'scan-shop', consent: true, appRef: ref });
  assert.equal(r.status, 200, r.text);
  const F = r.body; const t = { 'x-scan-token': F.token };
  const [row] = await sql(`SELECT app_ref FROM scans WHERE code=$1`, [F.code]);
  assert.equal(row.app_ref, ref, 'linked to the app customer');
  const odd = await cust.post('/api/scans', { shop: 'scan-shop', consent: true, appRef: 'bad ref!' });
  assert.equal((await sql(`SELECT app_ref FROM scans WHERE code=$1`, [odd.body.code]))[0].app_ref, null, 'a malformed ref is dropped');
  assert.equal((await staff().post(`/api/admin/scans/${F.code}`, { action: 'join' })).status, 200);
  const empty = await staff().post(`/api/admin/scans/${F.code}`, { action: 'finish' });
  assert.equal(empty.status, 409); assert.match(empty.body.error, /No pages/);
  assert.equal((await raw(`/api/admin/scans/${F.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN })).status, 200);
  assert.equal((await other().post(`/api/admin/scans/${F.code}`, { action: 'finish' })).status, 404, 'another shop cannot finish it');
  const f = await staff().post(`/api/admin/scans/${F.code}`, { action: 'finish' });
  assert.equal(f.status, 200, f.text); assert.equal(f.body.status, 'done'); assert.equal(f.body.doneBy, 'shop');
  assert.equal((await staff().post(`/api/admin/scans/${F.code}`, { action: 'finish' })).status, 200, 'tapping twice is fine');
  const v = await cust.get(`/api/scans/${F.code}`, t);
  assert.equal(v.body.status, 'done'); assert.equal(v.body.doneBy, 'shop'); assert.equal(v.body.count, 1);
  assert.equal((await raw(`/api/admin/scans/${F.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN })).status, 409, 'no pages after Finish');
  const board = (await staff().get('/api/admin/scans')).body.scans.find((x) => x.code === F.code);
  assert.equal(board.status, 'done', 'stays on the board until paid');
  const c = await cust.post(`/api/scans/${F.code}/checkout`, { mode: 'counter', format: 'pdf' }, t);
  assert.equal(c.status, 200, c.text); assert.equal(c.body.scan.status, 'counter');
  assert.equal((await staff().post(`/api/admin/scans/${F.code}`, { action: 'cash' })).status, 200);
});

test('app customer: scan opens with their reference, shows in My prints and the live card, and they get updates', async () => {
  const ref = 'a1'.repeat(24);
  const r = await cust.post('/api/scans', { shop: 'scan-shop', consent: true, appRef: ref });
  const T = r.body; const byRef = { 'x-scan-ref': ref };
  assert.equal((await actor().get(`/api/scans/${T.code}`, byRef)).status, 200, 'their reference opens it on another device');
  assert.equal((await actor().get(`/api/scans/${T.code}`, { 'x-scan-ref': 'b2'.repeat(24) })).status, 404, 'another reference does not');
  const live0 = await actor().post('/api/app-orders', { ref, live: true });
  assert.equal(live0.status, 200, live0.text);
  assert.equal(live0.body.live.find((x) => x.code === T.code)?.stage, 'scan_waiting');
  const before = pushes().length;
  assert.equal((await staff().post(`/api/admin/scans/${T.code}`, { action: 'join' })).status, 200);
  assert.equal((await staff().post(`/api/admin/scans/${T.code}`, { action: 'busy', on: true })).status, 200);
  let v = await actor().get(`/api/scans/${T.code}`, byRef);
  assert.equal(v.body.busy, true, 'the customer sees the shop scanning');
  assert.equal((await raw(`/api/admin/scans/${T.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN })).status, 200);
  v = await actor().get(`/api/scans/${T.code}`, byRef);
  assert.equal(v.body.busy, false, 'a page arriving ends it'); assert.equal(v.body.count, 1);
  assert.equal((await raw(`/api/admin/scans/${T.code}/pages`, JPG, { 'x-staff-slug': 'scan-shop', 'x-staff-pin': PIN })).status, 200);
  assert.equal((await staff().post(`/api/admin/scans/${T.code}`, { action: 'finish' })).status, 200);
  const live1 = (await actor().post('/api/app-orders', { ref, live: true })).body.live.find((x) => x.code === T.code);
  assert.equal(live1.stage, 'scan_choose'); assert.equal(live1.pages, 2); assert.equal(live1.amount, 600);
  assert.equal((await actor().post(`/api/scans/${T.code}/checkout`, { mode: 'counter', format: 'pdf', fileName: 'Land papers' }, byRef)).status, 200, 'pays with their reference too');
  assert.equal((await staff().post(`/api/admin/scans/${T.code}`, { action: 'cash' })).status, 200);
  await new Promise((res) => setTimeout(res, 800));
  const mine = pushes().slice(before).filter((p) => p.customer === ref);
  assert.deepEqual(mine.map((p) => p.tag), [`scan-${T.code}-started`, `scan-${T.code}-ready`, `scan-${T.code}-sent`]);
  assert.match(mine[1].title, /2 pages are scanned/); assert.equal(mine[1].url, `/print/scan-shop/order?scan=${T.code}`);
  assert.equal(mine[2].scanFile.code, T.code); assert.match(mine[2].scanFile.key, /^[A-Z0-9]{10}$/);
  const list = await actor().post('/api/app-orders', { ref });
  const row = list.body.orders.find((o) => o.code === T.code);
  assert.equal(row.kind, 'scan'); assert.equal(row.status, 'scan_sent'); assert.equal(row.fileName, 'Land papers.pdf'); assert.equal(row.pages, 2);
  assert.ok(!(await actor().post('/api/app-orders', { ref, live: true })).body.live.some((x) => x.code === T.code), 'off the live card once sent');
  assert.ok(!list.body.orders.some((o) => o.kind !== 'scan' && o.files.some((f) => /Land papers/.test(f.name))), 'the ledger order is not listed twice');
});

test('app admin link: owner routes refuse a made-up app token or a missing admin name', async () => {
  const fake = 'eyJhbGciOiJSUzI1NiIsImtpZCI6IngifQ.eyJwcm9qZWN0IjoiZG9jdWZhc3QtYXBwIiwiZW52aXJvbm1lbnQiOiJwcm9kdWN0aW9uIn0.c2ln';
  assert.equal((await actor().get('/api/owner/stats', { authorization: 'Bearer ' + fake, 'x-df-admin': 'admin@example.com' })).status, 401);
  assert.equal((await actor().get('/api/owner/shops', { authorization: 'Bearer ' + fake })).status, 401);
  assert.equal((await actor().patch(`/api/shops/${S['scan-shop']}`, { prices: { bw: 1, color: 1 } }, { authorization: 'Bearer x.y.z', 'x-df-admin': 'a@b.c' })).status, 401);
});
