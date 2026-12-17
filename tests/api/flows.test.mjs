// End-to-end flows through the public API. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { start, stop, actor, sql, fileUrl, OWNER_KEY, PUSH_FILE, serverLog } from './harness.mjs';
const DL_REF = 'dlcustomerref' + 'd'.repeat(30);
const pushes = () => readFileSync(PUSH_FILE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const SHOP_PHONE = 'fcm-shop-phone-token-' + 'a'.repeat(40), RIDER_PHONE = 'fcm-rider-phone-token-' + 'b'.repeat(40);

const S = {};   // shared state between steps (tests run in order)
const owner = actor();
const SHOP_PIN = '482913';
const shopStaff = () => actor({ 'x-staff-slug': 'test-shop', 'x-staff-pin': SHOP_PIN });
const agentHeaders = () => ({ 'x-agent-key': S.apiKey, 'x-machine-id': 'test-pc-1' });

before(start, { timeout: 180000 });
after(stop);

// ---------------------------------------------------------------- setup through the owner API
test('owner signs in; wrong password is refused', async () => {
  assert.equal((await actor().post('/api/owner/login', { password: 'nope' })).status, 401);
  const r = await owner.post('/api/owner/login', { password: OWNER_KEY });
  assert.equal(r.status, 200, r.text);
});

test('owner creates a shop, sets its PIN, prices, location and hours', async () => {
  const r = await owner.post('/api/owner/shops', { name: 'Test Print Shop', slug: 'test-shop', city: 'Mahabubnagar', address: 'Main Road' });
  assert.equal(r.status, 201, r.text);
  S.shopId = r.body.shop.id; S.apiKey = r.body.shop.api_key;
  assert.ok(S.shopId && S.apiKey);
  assert.equal((await owner.patch(`/api/shops/${S.shopId}`, { staffPin: SHOP_PIN })).status, 200);
  const pr = await owner.patch(`/api/shops/${S.shopId}`, { prices: { bw: 200, color: 1000, duplexBw: 150, duplexColor: null } });
  assert.equal(pr.status, 200, pr.text);
  const li = await owner.patch(`/api/shops/${S.shopId}`, { listing: { lat: 16.7488, lng: 78.0035, area: 'Main Road', open_time: '00:00', close_time: '24:00', phone: '9000000001', listed: true } });
  assert.equal(li.status, 200, li.text);
});

test('owner changes go into the admin audit log, without the PIN', async () => {
  const rows = await sql(`SELECT actor, method, path, detail FROM admin_audit ORDER BY id`);
  assert.ok(rows.some(r => r.actor === 'owner' && r.method === 'PATCH' && r.detail?.body?.prices?.color === 1000), 'price change logged');
  const pin = rows.find(r => r.detail?.body && 'staffPin' in r.detail.body);
  assert.ok(pin, 'PIN change logged');
  assert.equal(pin.detail.body.staffPin, '[hidden]');
  assert.ok(!JSON.stringify(rows).includes(SHOP_PIN), 'the PIN itself is never stored');
  assert.ok(rows.some(r => r.path === '/api/owner/login' && r.detail?.signIn === 'refused'), 'refused sign-in logged');
});

test('the shop PC registers its printer', async () => {
  const r = await actor().post('/api/agent/heartbeat', { printerName: 'HP LaserJet' }, agentHeaders());
  assert.equal(r.status, 200, r.text);
  const bad = await actor().post('/api/agent/heartbeat', { printerName: 'x' }, { 'x-agent-key': 'wrong', 'x-machine-id': 'm' });
  assert.equal(bad.status, 401);
});

test('public config and Print near you show the shop', async () => {
  const c = await actor().get('/api/config?shop=test-shop');
  assert.equal(c.status, 200, c.text);
  const near = await actor().get('/api/nearby?lat=16.75&lng=78.0');
  assert.equal(near.status, 200, near.text);
  const list = near.body.shops || near.body;
  assert.ok(list.some(s => s.slug === 'test-shop'), 'shop listed nearby');
  const one = await actor().get('/api/nearby/test-shop');
  assert.equal(one.status, 200, one.text);
});

// ---------------------------------------------------------------- pickup order: create, pay, print, collect
test('shop phone signs up for push alerts; bad tokens refused', async () => {
  assert.equal((await shopStaff().post('/api/admin/push-token', { token: 'x' })).status, 400);
  assert.equal((await actor().post('/api/admin/push-token', { token: SHOP_PHONE })).status, 401);
  const r = await shopStaff().post('/api/admin/push-token', { token: SHOP_PHONE, app: 'android-shop 1.0' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await shopStaff().post('/api/owner/push-test')).status, 401, 'only the owner sends test alerts');
  const t = await owner.post('/api/owner/push-test');
  assert.equal(t.status, 200, t.text); assert.equal(t.body.sent, 1);
  assert.ok(pushes().some(p => p.token === SHOP_PHONE && p.title === 'DocuFast test alert'));
  const s2 = await owner.post('/api/owner/push-test', { sample: 2 });
  assert.equal(s2.status, 200, s2.text); assert.equal(s2.body.sent, 1);
  assert.ok(pushes().some(p => p.token === SHOP_PHONE && p.channel === 'problems2' && /^TEST/.test(p.title)), 'sample alerts are marked TEST and use their own sound');
  assert.equal((await owner.post('/api/owner/push-test', { sample: 99 })).status, 400);
  const cfg = await actor().get('/api/push-config');
  assert.equal(cfg.status, 200); assert.equal(cfg.body.enabled, false, 'no app key set in tests');
});

test('customer orders a 3-page B&W print; price comes from the shop', async () => {
  const cust = actor(); S.cust = cust;
  const r = await cust.post('/api/jobs', { filename: 'notes.pdf', blobUrl: fileUrl('three.pdf'), pages: 1, copies: 2, colorMode: 'bw', shopSlug: 'test-shop', consent: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 3 * 2 * 200, 'price uses the real page count (3), not the 1 the client claimed');
  assert.equal(r.body.razorpayEnabled, false);
  S.pickup = { code: r.body.code, token: r.body.deleteToken };
  const st = await actor().get(`/api/jobs/${S.pickup.code}`);
  assert.equal(st.body.job.pages, 3);
  assert.equal(st.body.job.status, 'pending_payment');
});

test('unpaid orders are not sent to the shop PC', async () => {
  const p = await actor().get('/api/agent/pending', agentHeaders());
  assert.equal(p.status, 200, p.text);
  assert.ok(!p.body.jobs.some(j => j.code === S.pickup.code));
});

test('after payment the shop PC gets it, prints it, and status shows printed', async () => {
  const before = pushes().length;
  const pay = await actor().post(`/api/jobs/${S.pickup.code}/pay`);
  assert.equal(pay.status, 200, pay.text);
  const rang = pushes().slice(before).filter(p => p.token === SHOP_PHONE && p.channel === 'orders2');
  assert.equal(rang.length, 1, 'shop phone rang once for the paid order');
  assert.match(rang[0].title, /New order · ₹12/); assert.match(rang[0].body, new RegExp(S.pickup.code));
  const p = await actor().get('/api/agent/pending', agentHeaders());
  const j = p.body.jobs.find(x => x.code === S.pickup.code);
  assert.ok(j, 'paid job reaches the shop PC');
  assert.equal(j.copies, 2);
  // The shop PC downloads the file the way it does in production: a signed, expiring
  // link to /api/files/<code> that streams the file.
  assert.match(j.blobUrl, /\/api\/files\/[A-Z0-9]+\?e=\d+&s=[0-9a-f]+$/, 'agent gets a signed link, never the storage address');
  const dl = await fetch(j.blobUrl);
  assert.equal(dl.status, 200, 'file download works');
  assert.equal(dl.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const tampered = await fetch(j.blobUrl.replace(/s=[0-9a-f]+/, 's=' + '0'.repeat(64)));
  assert.equal(tampered.status, 403, 'a changed link is refused');
  const done = await actor().post(`/api/agent/${S.pickup.code}/result`, { success: true }, agentHeaders());
  assert.equal(done.status, 200, done.text);
  const again = await actor().post(`/api/agent/${S.pickup.code}/result`, { success: true }, agentHeaders());
  assert.equal(again.status, 200, 'repeat report is harmless');
  const st = await actor().get(`/api/jobs/${S.pickup.code}`);
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.job.status, 'printed');
  assert.ok(st.body.job.printedAt);
});

test('restricted PDF (admit card style, opens without a password) is accepted and the shop gets an unlocked copy', async () => {
  const r = await actor().post('/api/jobs', { filename: 'admit-card.pdf', blobUrl: fileUrl('restricted-aes256.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'test-shop', consent: true });
  assert.equal(r.status, 201, r.text);
  const st = await actor().get(`/api/jobs/${r.body.code}`);
  assert.equal(st.body.job.pages, 2, 'pages counted from the unlocked copy');
  assert.equal((await actor().post(`/api/jobs/${r.body.code}/pay`)).status, 200);
  const p = await actor().get('/api/agent/pending', agentHeaders());
  const j = p.body.jobs.find(x => x.code === r.body.code);
  assert.ok(j, 'paid restricted-PDF order reaches the shop PC');
  const dl = await fetch(j.blobUrl);
  assert.equal(dl.status, 200);
  const bytes = Buffer.from(await dl.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(!/\/Encrypt\s/.test(bytes.toString('latin1')), 'the printer gets an unlocked copy');
  await actor().post(`/api/agent/${r.body.code}/result`, { success: true }, agentHeaders());
});

test('a PDF that really needs a password is refused before payment, with a clear code', async () => {
  const det = await actor().post('/api/detect-pages', { filename: 'aadhaar.pdf', blobUrl: fileUrl('password-RAVI1998.pdf') });
  assert.equal(det.status, 200);
  assert.equal(det.body.code, 'pdf_password');
  const r = await actor().post('/api/jobs', { filename: 'aadhaar.pdf', blobUrl: fileUrl('password-RAVI1998.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'test-shop', consent: true });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'pdf_password');
  assert.match(r.body.error, /password/i);
});

test('shop portal: PIN sign-in sees the order; wrong PIN refused; collect marks handed over', async () => {
  assert.equal((await actor({ 'x-staff-slug': 'test-shop', 'x-staff-pin': '000000' }).get('/api/admin/jobs')).status, 401);
  assert.equal((await actor().get('/api/admin/jobs')).status, 401);
  const staff = shopStaff();
  const b = await staff.get('/api/admin/jobs');
  assert.equal(b.status, 200, b.text);
  assert.ok(b.body.jobs.some(j => j.code === S.pickup.code));
  const c = await staff.post('/api/admin/collect', { code: S.pickup.code });
  assert.equal(c.status, 200, c.text);
});

// ---------------------------------------------------------------- helpers for the next flows
async function order(cust, extra = {}) {
  const r = await cust.post('/api/jobs', { filename: 'one.pdf', blobUrl: fileUrl('one.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'test-shop', consent: true, ...extra });
  assert.equal(r.status, 201, r.text);
  return { code: r.body.code, token: r.body.deleteToken, amount: r.body.amount, body: r.body };
}
const pay = code => actor().post(`/api/jobs/${code}/pay`);
async function printAll() {
  const p = await actor().get('/api/agent/pending', agentHeaders());
  for (const j of p.body.jobs) await actor().post(`/api/agent/${j.code}/result`, { success: true }, agentHeaders());
  return p.body.jobs.map(j => j.code);
}
const status = async code => (await actor().get(`/api/jobs/${code}`)).body;

// ---------------------------------------------------------------- pay at counter
test('pay at counter: order waits on hold, not printed until the shop takes the money', async () => {
  const c = actor(); const o = await order(c);
  const h = await c.post('/api/jobs/counter', { code: o.code, token: o.token });
  assert.equal(h.status, 200, h.text);
  assert.equal((await status(o.code)).job.status, 'on_hold');
  assert.equal((await status(o.code)).job.payAtCounter, true);
  const p = await actor().get('/api/agent/pending', agentHeaders());
  assert.ok(!p.body.jobs.some(j => j.code === o.code), 'on-hold order not printed');
  const wrong = await actor().post('/api/jobs/counter', { code: o.code, token: 'not-the-token' });
  assert.equal(wrong.status, 400, 'only the person who ordered can put it on hold');
  const rel = await shopStaff().post('/api/admin/collect', { code: o.code });
  assert.equal(rel.status, 200, rel.text);
  assert.ok((await printAll()).includes(o.code), 'released order goes to the printer');
});

// ---------------------------------------------------------------- several files in one payment
test('multi-file order is one payment with the right total', async () => {
  const r = await actor().post('/api/jobs/batch', { shopSlug: 'test-shop', consent: true, items: [
    { filename: 'a.pdf', blobUrl: fileUrl('one.pdf'), pages: 1, copies: 1, colorMode: 'bw' },
    { filename: 'b.pdf', blobUrl: fileUrl('three.pdf'), pages: 3, copies: 2, colorMode: 'color' },
  ] });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.amount, 1 * 200 + 3 * 2 * 1000);
});

// ---------------------------------------------------------------- owner test mode
test('owner test order: free, never printed; a customer cannot ask for test mode', async () => {
  const t = await order(owner, { testMode: true });
  assert.equal(t.body.testPaid, true);
  assert.equal((await status(t.code)).job.isTest, true);
  const p = await actor().get('/api/agent/pending', agentHeaders());
  assert.ok(!p.body.jobs.some(j => j.code === t.code), 'test order never reaches the shop PC');
  const sneaky = await order(actor(), { testMode: true });
  assert.ok(!sneaky.body.testPaid, 'testMode ignored for non-owners');
});

// ---------------------------------------------------------------- printing problems
test('a failed print shows the problem and the shop can retry it', async () => {
  const o = await order(actor()); await pay(o.code);
  await actor().get('/api/agent/pending', agentHeaders());
  const before = pushes().length;
  const f = await actor().post(`/api/agent/${o.code}/result`, { success: false, error: 'Paper jam' }, agentHeaders());
  assert.equal(f.status, 200, f.text);
  await actor().get('/api/agent/pending', agentHeaders());
  await actor().post(`/api/agent/${o.code}/result`, { success: false, error: 'Paper jam' }, agentHeaders());   // automatic retry fails too
  const probs = pushes().slice(before).filter(p => p.channel === 'problems2');
  assert.equal(probs.length, 1, 'one alert per problem, not per retry');
  assert.match(probs[0].title, new RegExp("Couldn't print " + o.code)); assert.match(probs[0].body, /Paper jam/);
  assert.match((await status(o.code)).job.printError || '', /Paper jam/);
  const rt = await shopStaff().post(`/api/admin/jobs/${o.code}/retry`);
  assert.equal(rt.status, 200, rt.text);
  assert.ok((await printAll()).includes(o.code));
  assert.equal((await status(o.code)).job.status, 'printed');
});

test('customer can delete their file with the order secret only', async () => {
  const o = await order(actor()); await pay(o.code); await printAll();
  assert.equal((await actor().post(`/api/jobs/${o.code}/delete`, { token: 'wrong' })).status, 403);
  const d = await actor().post(`/api/jobs/${o.code}/delete`, { token: o.token });
  assert.equal(d.status, 200, d.text);
  assert.equal((await status(o.code)).fileDeleted, true);
});

// ---------------------------------------------------------------- phone printing (DF Shop app) vs PC
test('print mode: PC by default; only one device ever gets orders', async () => {
  const st = shopStaff();
  await sql(`UPDATE shops SET plan='starter', plan_trial=FALSE, plan_until=now() + interval '30 days' WHERE id=$1`, [S.shopId]);
  let p = await st.get('/api/admin/printing');
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.mode, 'pc');
  assert.equal(p.body.pc.online, true, 'the shop PC from setup is online');
  assert.equal(p.body.unlocked, false, 'a PC Starter shop sees phone printing locked');
  assert.deepEqual(p.body.allowed, ['pc']);
  assert.equal(p.body.phone, null);
  assert.equal((await st.patch('/api/admin/printing', { mode: 'fax' })).status, 400);
  const notInPlan = await st.patch('/api/admin/printing', { mode: 'phone' });
  assert.equal(notInPlan.status, 400, 'PC Starter cannot switch to phone printing');
  assert.match(notInPlan.body.error, /PC Starter plan/);
  await sql(`UPDATE shops SET plan='pro' WHERE id=$1`, [S.shopId]);   // PC Pro: phone as backup
  assert.equal((await st.get('/api/admin/printing')).body.unlocked, true);
  const early = await st.patch('/api/admin/printing', { mode: 'phone' });
  assert.equal(early.status, 400, 'cannot switch to phone printing before a phone is set up');
  assert.match(early.body.error, /DF Shop app/);
  // In PC mode the phone gets nothing, even if it asks.
  const hb = await st.post('/api/admin/phone-print/heartbeat', { deviceId: 'testphone-0001', printerName: 'HP Smart Tank 750', printerState: 'ready', version: '1.0' });
  assert.equal(hb.status, 200, hb.text);
  S.phonePrinter = hb.body.printerId;
  const o1 = await order(actor()); await pay(o1.code);
  assert.deepEqual((await st.get('/api/admin/phone-print/pending', { 'x-printer-id': S.phonePrinter })).body.jobs, []);
  assert.ok((await printAll()).includes(o1.code), 'PC mode: the PC prints');
  // PC switched off, DF Shop app open on a phone: the shop must NOT look online (it prints from the PC)
  await sql(`UPDATE printers SET last_seen = now() - interval '1 hour' WHERE kind='pc'`);
  await st.post('/api/admin/phone-print/heartbeat', { deviceId: 'testphone-0001', printerName: 'HP Smart Tank 750', printerState: 'ready', version: '1.0' });
  const dash = await st.get('/api/admin/jobs');
  assert.equal(dash.body.today.printersOnline, 0, 'shop badge: PC off means offline, even with the phone app open');
  const pub = await actor().get('/api/nearby/test-shop');
  assert.equal(pub.body.shop?.online ?? pub.body.online, false, 'customers see the shop offline too');
  await sql(`UPDATE printers SET last_seen = now() WHERE kind='pc'`);
  assert.equal((await st.get('/api/admin/jobs')).body.today.printersOnline, 1, 'PC back: online');
});

test('phone mode: the PC gets nothing; the phone downloads, prints and reports', async () => {
  const st = shopStaff();
  const sw = await st.patch('/api/admin/printing', { mode: 'phone' });
  assert.equal(sw.status, 200, sw.text);
  assert.equal(sw.body.mode, 'phone');
  const o = await order(actor()); await pay(o.code);
  const pc = await actor().get('/api/agent/pending', agentHeaders());
  assert.equal(pc.status, 200);
  assert.deepEqual(pc.body.jobs, [], 'phone mode: the PC never gets an order');
  const ph = await st.get('/api/admin/phone-print/pending', { 'x-printer-id': S.phonePrinter });
  assert.equal(ph.status, 200, ph.text);
  const j = ph.body.jobs.find(x => x.code === o.code);
  assert.ok(j, 'phone gets the paid order');
  const dl = await fetch(j.url);
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const bad = await actor().get('/api/admin/phone-print/pending');
  assert.equal(bad.status, 401, 'phone queue needs the shop sign-in');
  const r = await st.post(`/api/admin/phone-print/${o.code}/result`, { success: true });
  assert.equal(r.status, 200, r.text);
  assert.equal((await status(o.code)).job.status, 'printed');
  assert.equal((await st.post(`/api/admin/phone-print/${o.code}/result`, { success: true })).body.already, true, 'repeat report is harmless');
  const p = await st.get('/api/admin/printing');
  assert.equal(p.body.phone.online, true);
  assert.equal(p.body.phone.printer, 'HP Smart Tank 750');
  // A failure is recorded and shown, like the PC's.
  const f = await order(actor()); await pay(f.code);
  await st.get('/api/admin/phone-print/pending', { 'x-printer-id': S.phonePrinter });
  await st.post(`/api/admin/phone-print/${f.code}/result`, { success: false, error: 'Printer out of paper' });
  assert.match((await status(f.code)).job.printError, /out of paper/);
  S.phoneFailed = f.code;
});

test('switching back to PC: the PC prints again (including the failed one after retry)', async () => {
  const st = shopStaff();
  const own = await owner.patch(`/api/shops/${S.shopId}`, { printMode: 'pc' });
  assert.equal(own.status, 200, own.text);
  assert.equal((await st.get('/api/admin/printing')).body.mode, 'pc');
  await st.post(`/api/admin/jobs/${S.phoneFailed}/retry`);
  assert.ok((await printAll()).includes(S.phoneFailed));
  assert.deepEqual((await st.get('/api/admin/phone-print/pending')).body.jobs, []);
});

// ---------------------------------------------------------------- home delivery with a rider
const HOME = { name: 'Syed', phone: '9876543210', address: 'Flat 12, Near Clock Tower', lat: 16.7600, lng: 78.0120 };
const RIDER = { phone: '9123456780', email: 'imran.rider@gmail.com' };
const rider = actor();

test('delivery quote and order: fee added to the total', async () => {
  const q = await actor().post('/api/delivery-quote', { shopSlug: 'test-shop', lat: HOME.lat, lng: HOME.lng });
  assert.equal(q.status, 200, q.text);
  S.cust2 = actor();
  const o = await order(S.cust2, { delivery: HOME, appRef: DL_REF });
  assert.ok(o.body.deliveryFee > 0);
  assert.equal(o.body.amount, 200 + o.body.deliveryFee);
  S.dl = { ...o, fee: o.body.deliveryFee };
  const bad = await S.cust2.post('/api/jobs', { filename: 'one.pdf', blobUrl: fileUrl('one.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'test-shop', delivery: { ...HOME, phone: '12' } });
  assert.equal(bad.status, 400);
});

test('owner adds a rider with their Gmail; rider signs in with Google, goes on duty and sees the paid order', async () => {
  assert.equal((await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Imran', phone: RIDER.phone })).status, 400, 'a Gmail is needed');
  const a = await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Imran', ...RIDER });
  assert.equal(a.status, 200, a.text);
  const dup = await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Other', phone: '9123400000', email: 'IMRAN.rider@gmail.com' });
  assert.equal(dup.status, 400, 'one Gmail, one rider');
  assert.equal((await actor().post('/api/rider', { action: 'login', phone: RIDER.phone, pin: '246813' })).status, 410, 'PIN sign-in is gone');
  const stranger = await actor().post('/api/rider', { action: 'google', credential: 'test:someone@gmail.com' });
  assert.equal(stranger.status, 403);
  assert.match(stranger.body.error, /not a DocuFast rider/);
  assert.equal((await actor().post('/api/rider', { action: 'google', credential: 'not-a-google-token' })).status, 401);
  const si = await rider.post('/api/rider', { action: 'google', credential: 'test:Imran.Rider@gmail.com' });
  assert.equal(si.status, 200, si.text);
  assert.equal((await rider.get('/api/rider')).body.me.email, RIDER.email);
  const duty = await rider.post('/api/rider', { action: 'duty', on: true });
  assert.equal(duty.status, 200, duty.text);
  assert.equal(duty.body.onDuty, true, 'the answer says the state now saved, so the app can show it at once');
  assert.equal((await rider.post('/api/rider', { action: 'duty', on: true })).body.onDuty, true, 'a second tap with the same choice changes nothing');
  assert.equal((await rider.post('/api/rider', { action: 'push', token: RIDER_PHONE, app: 'android-rider 1.0' })).status, 200);
  let me = await rider.get('/api/rider');
  assert.ok(!me.body.offers.some(o => o.code === S.dl.code), 'unpaid delivery is not offered');
  const before = pushes().length;
  await pay(S.dl.code);
  const offerPush = pushes().slice(before).find(p => p.token === RIDER_PHONE);
  assert.ok(offerPush && offerPush.dataOnly && offerPush.data.type === 'offer', 'rider phone rings (app-built ring) for the paid delivery');
  assert.equal(offerPush.data.code, S.dl.code); assert.ok(offerPush.data.id, 'carries the delivery id for Accept');
  assert.match(offerPush.data.title, new RegExp('New delivery · ₹' + (Math.round(S.dl.fee * 80 / 100) / 100)));
  me = await rider.get('/api/rider');
  const offer = me.body.offers.find(o => o.code === S.dl.code);
  assert.ok(offer, 'paid delivery offered to riders on duty');
  assert.equal(offer.pay, Math.round(S.dl.fee * 80 / 100), 'rider gets 80% of the delivery fee');
  S.offer = offer;
  const lite = await rider.get('/api/rider?lite=1');
  assert.equal(lite.status, 200, lite.text);
  assert.equal(lite.body.onDuty, true);
  assert.equal(lite.body.carrying, false);
  const lo = lite.body.offers.find(o => o.id === offer.id);
  assert.equal(lo.code, S.dl.code, 'background check knows the order code (one ring per order)');
  assert.ok(lo && lo.pay === offer.pay && typeof lo.shop === 'string' && !('dropArea' in lo), 'app check gets a small offer list');
  assert.equal((await actor().get('/api/rider?lite=1')).status, 401);
});

test('first rider to accept gets it; customer sees the rider and the code', async () => {
  const beforeAcc = pushes().length;
  const acc = await rider.post('/api/rider', { action: 'accept', id: S.offer.id });
  assert.equal(acc.status, 200, acc.text);
  assert.ok(pushes().slice(beforeAcc).some(p => p.token === RIDER_PHONE && p.data?.type === 'offer_gone' && p.data.code === S.dl.code), 'other phones stop ringing once taken');
  const twice = await rider.post('/api/rider', { action: 'accept', id: S.offer.id });
  assert.notEqual(twice.status, 200, 'cannot accept twice');
  const g = await S.cust2.post(`/api/jobs/${S.dl.code}/delivery`, { action: 'get', token: S.dl.token });
  assert.equal(g.status, 200, g.text);
  const d = g.body.delivery;
  assert.match(String(d.otp), /^\d{4}$/);
  assert.equal(d.executive.name, 'Imran');
  S.otp = String(d.otp);
  const stranger = await actor().post(`/api/jobs/${S.dl.code}/delivery`, { action: 'get', token: 'nope' });
  assert.ok(stranger.status >= 400 || !stranger.body?.delivery?.otp, 'code shown only to the payer');
});

test('rider picks up after printing, shares location, and must use the right code', async () => {
  assert.ok((await printAll()).includes(S.dl.code));
  const up = await rider.post('/api/rider', { action: 'pickup', id: S.offer.id });
  assert.equal(up.status, 200, up.text);
  assert.equal((await rider.post('/api/rider', { action: 'location', lat: 16.755, lng: 78.008 })).status, 200);
  const g = await S.cust2.post(`/api/jobs/${S.dl.code}/delivery`, { action: 'get', token: S.dl.token });
  assert.equal(g.body.delivery.status, 'picked_up');
  assert.ok(g.body.delivery.map?.rider, 'customer sees the rider on the map');
  const wrongCode = S.otp === '0000' ? '1111' : '0000';
  assert.notEqual((await rider.post('/api/rider', { action: 'deliver', id: S.offer.id, otp: wrongCode })).status, 200);
  const ok = await rider.post('/api/rider', { action: 'deliver', id: S.offer.id, otp: S.otp });
  const told = pushes().filter(p => p.customer === DL_REF).map(p => p.title);
  for (const t of ['Your prints are ready', 'Rider assigned', 'Out for delivery', 'Delivered'])
    assert.ok(told.includes(t), `customer app told: ${t} (got ${told.join(' | ')})`);
  assert.ok(!told.includes('Your prints are ready to collect'), 'delivery orders are not told to come and collect');
  assert.equal(ok.status, 200, ok.text);
  const me = await rider.get('/api/rider');
  assert.equal(me.body.earnings.today.amount, S.offer.pay);
  const after = await S.cust2.post(`/api/jobs/${S.dl.code}/delivery`, { action: 'get', token: S.dl.token });
  assert.equal(after.body.delivery.status, 'delivered');
  assert.ok(!after.body.delivery.map?.rider, 'rider location hidden after delivery');
});

test('signed-out rider is refused', async () => {
  assert.equal((await actor().get('/api/rider')).status, 401);
});

// ---------------------------------------------------------------- reviews, order ratings, app order lists
const APP_REF = 'apptestref_' + 'x'.repeat(30);
test('app orders: listed by the private app reference; live card shows orders in progress', async () => {
  const c = actor(); S.appCust = c;
  const a = await order(c, { appRef: APP_REF }); await pay(a.code);
  const live = await actor().post('/api/app-orders', { ref: APP_REF, live: true });
  if (live.status === 200 && live.body.live) assert.ok(live.body.live.some(o => o.code === a.code));
  await printAll();
  const ready = pushes().filter(p => p.customer === APP_REF);
  assert.equal(ready.length, 1, 'customer app told once');
  assert.equal(ready[0].title, 'Your prints are ready to collect'); assert.match(ready[0].body, new RegExp(a.code));
  assert.equal(ready[0].url, '/print/track/' + a.code);
  const b = await order(c, { appRef: APP_REF }); await pay(b.code); await printAll();
  S.revA = a; S.revB = b;
  const list = await actor().post('/api/app-orders', { ref: APP_REF });
  assert.equal(list.status, 200, list.text);
  const codes = list.body.orders.map(o => o.code);
  assert.ok(codes.includes(a.code) && codes.includes(b.code));
  assert.equal((await actor().post('/api/app-orders', {})).status, 400);
});

test('reviews: only the payer, once per shop; later orders get a private order rating', async () => {
  const rv = (o, body) => actor().post(`/api/jobs/${o.code}/review`, { token: o.token, ...body });
  assert.equal((await actor().post(`/api/jobs/${S.revA.code}/review`, { token: 'x', rating: 5 })).status, 403);
  const first = await rv(S.revA, { rating: 5, body: 'Fast and clean', name: 'Syed' });
  assert.equal(first.status, 201, first.text);
  const second = await rv(S.revB, { rating: 4 });
  if (second.status === 400 && second.body.shopReviewed !== undefined) {
    // once-per-shop rule (present in current code)
    assert.equal(second.body.shopReviewed, true);
    const or = await rv(S.revB, { kind: 'order', rating: 4, body: 'Good' });
    assert.equal(or.status, 201, or.text);
  }
  const shop = await actor().get('/api/nearby/test-shop');
  assert.equal(shop.body.reviews ?? shop.body.shop?.reviews, 1, 'one public review');
  const sr = await shopStaff().get('/api/admin/reviews');
  assert.equal(sr.status, 200, sr.text);
  assert.equal(sr.body.reviews.length, 1);
});

// ---------------------------------------------------------------- shop portal settings
test('shop settings: prices, counter, hours, name', async () => {
  const st = shopStaff();
  const g = await st.get('/api/admin/settings');
  assert.equal(g.status, 200, g.text);
  assert.equal(g.body.prices.bw, 200);
  assert.equal((await st.patch('/api/admin/settings', { prices: { bw: 300, color: 1000 } })).status, 200);
  assert.equal((await actor().post('/api/jobs', { filename: 'one.pdf', blobUrl: fileUrl('one.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'test-shop' })).body.amount, 300);
  assert.equal((await st.patch('/api/admin/settings', { prices: { bw: 200, color: 1000, duplexBw: 150 } })).status, 200);
  assert.equal((await st.patch('/api/admin/settings', { counter: { on: true, max: '300', auto: '0' } })).status, 200);
  const hrs = await st.patch('/api/admin/settings', { hours: { open: '09:00', close: '21:00' } });
  if (hrs.status !== 400 || !/Nothing to change/.test(hrs.text)) {
    assert.equal(hrs.status, 200, hrs.text);
    assert.equal((await st.patch('/api/admin/settings', { hours: { open: '09:00', close: '' } })).status, 400);
    assert.equal((await st.patch('/api/admin/settings', { hours: { open: '00:00', close: '24:00' } })).status, 200);
  }
  const n = await st.patch('/api/admin/profile', { name: 'Test Print Shop & Xerox' });
  assert.equal(n.status, 200, n.text);
  assert.notEqual((await st.patch('/api/admin/profile', { name: 'DocuFast Official' })).status, 200, 'cannot take the DocuFast name');
  for (const p of ['/api/admin/analytics', '/api/admin/payouts', '/api/admin/profile', '/api/admin/signin-emails', '/api/admin/plan']) {
    const r = await st.get(p);
    assert.ok(r.status === 200, `${p} → ${r.status} ${r.text.slice(0, 200)}`);
  }
});

// ---------------------------------------------------------------- shop payouts (the money ledger)
test('Featured listing: owner turns it on, customers see a labelled slot, off again', async () => {
  const plan = await shopStaff().get('/api/admin/plan');
  assert.equal(plan.status, 200, plan.text);
  assert.deepEqual(plan.body.extras.map(x => [x.id, x.price]), [['featured', 299], ['setup', 999]]);
  assert.equal(plan.body.featuredUntil, null);
  await sql(`UPDATE printers SET last_seen = now()`);
  const on = await owner.post('/api/owner/subscriptions', { shopId: S.shopId, action: 'featured', days: 30 });
  assert.equal(on.status, 200, on.text);
  const subs = await owner.get('/api/owner/subscriptions');
  assert.ok(subs.body.shops.find(x => x.id === S.shopId).featuredUntil, 'owner sees the end date');
  const near = await actor().get('/api/nearby?lat=16.75&lng=78.0');
  const me = (near.body.shops || near.body).find(x => x.slug === 'test-shop');
  assert.equal(me.canPrint, true, 'test shop is online here');
  assert.equal(me.featured, true, 'can print and within 3 km: shown as Featured');
  const far = await actor().get('/api/nearby?lat=16.80&lng=78.0');          // ~6 km away: no paid slot
  assert.equal((far.body.shops || far.body).find(x => x.slug === 'test-shop').featured, false);
  const one = await actor().get('/api/nearby/test-shop');
  assert.equal((one.body.shop || one.body).featured, undefined, 'the label is only for the Featured slot');
  assert.equal((await owner.post('/api/owner/subscriptions', { shopId: S.shopId, action: 'featured', days: 0 })).status, 200);
  const off = await actor().get('/api/nearby?lat=16.75&lng=78.0');
  assert.equal((off.body.shops || off.body).find(x => x.slug === 'test-shop').featured, false);
  assert.equal((await shopStaff().post('/api/admin/plan', { extra: 'nope' })).status, 503, 'no Razorpay in tests');
});

test('referrals: invite link, 60-day trial lead, link, pay, reward after 7 days, Featured every 3', async () => {
  const mine = await shopStaff().get('/api/admin/referrals');
  assert.equal(mine.status, 200, mine.text);
  assert.match(mine.body.code, /^[A-Z]{4}\d{3}$/);
  assert.equal(mine.body.link, 'https://software.docufastindia.com/r/' + mine.body.code);
  assert.equal((await shopStaff().get('/api/admin/referrals')).body.code, mine.body.code, 'the code never changes');
  const pub = await actor().get('/api/software/ref?code=' + mine.body.code.toLowerCase());
  assert.equal(pub.status, 200, pub.text);
  assert.equal(pub.body.trialDays, 60); assert.match(pub.body.name, /^Test Print Shop/);
  assert.equal(pub.body.phone, undefined, 'the public lookup shows only the name and town');
  assert.equal((await actor().get('/api/software/ref?code=ZZZZ999')).status, 404);
  // A shop asks for a call through the link.
  const lead = await actor().post('/api/software/signup', { shopName: 'Ravi Xerox', ownerName: 'Ravi', phone: '9876500011', plan: 'm_starter', ref: mine.body.code });
  assert.equal(lead.status, 200, lead.text);
  assert.equal((await sql(`SELECT ref_code FROM shop_leads WHERE phone='9876500011'`))[0].ref_code, mine.body.code);
  assert.deepEqual((await shopStaff().get('/api/admin/referrals')).body.list.map(x => [x.name, x.status]), [['Ravi Xerox', 'asked']]);
  // The owner signs them up and links them; they pay; 7 days later the inviter gets 30 days.
  const before = (await sql(`SELECT plan_until FROM shops WHERE id=$1`, [S.shopId]))[0].plan_until;
  const ids = [];
  for (const n of ['Ravi Xerox', 'Balaji Online', 'Sri Ram Prints']) {
    const ns = await owner.post('/api/owner/shops', { name: n, slug: n.toLowerCase().replace(/ /g, '-'), city: 'Mahabubnagar' });
    assert.equal(ns.status, 201, ns.text); ids.push(ns.body.shop.id);
    const ln = await owner.post('/api/owner/referrals', { action: 'link', shopId: ns.body.shop.id, code: mine.body.code });
    assert.equal(ln.status, 200, ln.text);
    assert.equal(ln.body.status, 'trial');
  }
  assert.equal((await owner.post('/api/owner/referrals', { action: 'link', shopId: ids[0], code: mine.body.code })).status, 400, 'one referral per shop');
  assert.equal((await owner.post('/api/owner/referrals', { action: 'link', shopId: S.shopId, code: mine.body.code })).status, 400, 'a shop cannot refer itself');
  for (const id of ids) assert.equal((await owner.post('/api/owner/subscriptions', { shopId: id, action: 'payment', plan: 'm_starter', months: 1, amount: 149 })).status, 200);
  let list = (await owner.get('/api/owner/referrals')).body.referrals;
  assert.ok(list.filter(r => ids.includes(r.referred_shop_id)).every(r => r.status === 'paid'), 'paid, waiting out the 7 days');
  assert.equal(String((await sql(`SELECT plan_until FROM shops WHERE id=$1`, [S.shopId]))[0].plan_until), String(before), 'no reward before 7 days');
  await sql(`UPDATE referrals SET paid_at = now() - interval '8 days' WHERE referred_shop_id = ANY($1)`, [ids]);
  list = (await owner.get('/api/owner/referrals')).body.referrals;
  assert.ok(list.filter(r => ids.includes(r.referred_shop_id)).every(r => r.status === 'rewarded' && r.reward_days === 30));
  const after = (await sql(`SELECT plan_until, featured_until FROM shops WHERE id=$1`, [S.shopId]))[0];
  assert.equal(Math.round((new Date(after.plan_until) - new Date(before)) / 864e5), 90, '3 rewards = 90 free days');
  assert.ok(new Date(after.featured_until) > new Date(Date.now() + 29 * 864e5), '3 paid referrals = 30 days Featured');
  const card = (await shopStaff().get('/api/admin/referrals')).body;
  assert.equal(card.freeDays, 90);
  assert.equal(card.invited, 4);
  // Reject only before the reward.
  assert.equal((await owner.post('/api/owner/referrals', { action: 'reject', id: list[0].id })).status, 400);
  await sql(`UPDATE shops SET featured_until = NULL WHERE id=$1`, [S.shopId]);
  await sql(`UPDATE shops SET active = FALSE WHERE id = ANY($1)`, [ids]);   // keep them out of the other tests' lists
});

test('shop owner signs in with Google (website button or DF Shop app); unknown Gmail refused', async () => {
  await sql(`INSERT INTO app_users (id, email, shop_id) VALUES ('u-google-1', 'owner.shop@gmail.com', $1) ON CONFLICT (email) DO UPDATE SET shop_id=$1`, [S.shopId]);
  const ok = await actor().post('/api/app/auth/google', { credential: 'test:Owner.Shop@gmail.com', machineId: 'and-test-1', machineName: 'DF Shop app' });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.body.token && ok.body.hasShop);
  const no = await actor().post('/api/app/auth/google', { credential: 'test:stranger@gmail.com', machineId: 'and-test-1' });
  assert.equal(no.status, 403);
  assert.equal((await actor().post('/api/app/auth/google', { credential: 'junk', machineId: 'and-test-1' })).status, 401);
  assert.equal((await actor().post('/api/app/auth/google', { credential: 'test:owner.shop@gmail.com' })).status, 400, 'needs a device id');
});

test('payouts: shop statement = online orders minus fee and commission, minus counter commission, minus payouts', async () => {
  const on = await owner.patch('/api/owner/partners', { shopId: S.shopId, payoutsOn: true });
  assert.equal(on.status, 200, on.text);
  await new Promise(r => setTimeout(r, 50));
  // Orders as Razorpay / the counter would leave them (payments can't run in tests).
  const add = (code, amount, provider, status = 'printed', appRef = null) => sql(
    `INSERT INTO jobs (code, filename, pages, copies, color_mode, amount, payment_provider, status, shop_id, printed_at, app_ref)
     VALUES ($1,'x.pdf',1,1,'bw',$2,$3,$4,$5, CASE WHEN $4='printed' THEN now() END, $6)`, [code, amount, provider, status, S.shopId, appRef]);
  // Commission only on orders from the DocuFast app (app_ref set); gateway fee 2.36% on every online order.
  await add('LEDG01', 6000, 'razorpay', 'printed', 'APPT1');   // ₹60 app order   -> fee 142, comm 300, shop 5558
  await add('LEDG02', 50000, 'razorpay');                      // ₹500 own QR order -> fee 1180, no comm, shop 48820
  await add('LEDG03', 6000, 'counter', 'printed', 'APPT2');    // app order paid at the counter -> owes ₹3 back
  await add('LEDG06', 6000, 'counter');                        // own customer at the counter -> owes nothing
  await add('LEDG04', 9000, 'razorpay', 'refunded');           // refunded: not counted
  await add('LEDG05', 9000, 'test');                           // owner test order: not counted
  const st = await shopStaff().get('/api/admin/payouts');
  assert.equal(st.status, 200, st.text);
  assert.equal(st.body.earned, 5558 + 48820 - 300);
  assert.equal(st.body.due, 54078);
  assert.equal(st.body.total.fees, 142 + 1180);
  assert.equal(st.body.total.comm, 300 + 0 + 300);
  const paid = await owner.post('/api/owner/partners', { shopId: S.shopId, amount: 100, utr: 'UTR123456789' });
  assert.equal(paid.status, 200, paid.text);
  assert.equal((await shopStaff().get('/api/admin/payouts')).body.due, 54078 - 10000);
  const again = await owner.post('/api/owner/partners', { shopId: S.shopId, amount: 100, utr: 'UTR123456789' });
  assert.notEqual(again.status, 200, 'the same UTR cannot be recorded twice');
  const report = await owner.get('/api/owner/partners');
  assert.equal(report.body.shops.find(x => x.id === S.shopId).due, 44078);
});

// ---------------------------------------------------------------- owner pages and sign-in everywhere
const OWNER_GETS = ['/api/owner/stats', '/api/owner/reports', '/api/owner/partners', '/api/owner/delivery', '/api/owner/jobs', '/api/owner/accounts',
  '/api/owner/coupons', '/api/owner/services', '/api/owner/leads', '/api/owner/subscriptions', '/api/owner/free-accounts', '/api/owner/audit', '/api/owner/shops', '/api/owner/session'];
test('owner pages load for the owner', async () => {
  for (const p of OWNER_GETS.map(p => p === '/api/owner/audit' ? `${p}?code=${S.pickup.code}` : p)) {
    const r = await owner.get(p);
    assert.ok(r.status === 200, `${p} → ${r.status} ${r.text.slice(0, 200)}`);
  }
});
test('owner pages refuse everyone else, including a signed-in shop', async () => {
  for (const p of OWNER_GETS.filter(p => p !== '/api/owner/session')) {
    assert.equal((await actor().get(p)).status, 401, `${p} without sign-in`);
    assert.equal((await shopStaff().get(p)).status, 401, `${p} with a shop PIN`);
  }
});
test('shop pages refuse a missing or wrong sign-in', async () => {
  for (const p of ['/api/admin/jobs', '/api/admin/settings', '/api/admin/reviews', '/api/admin/payouts', '/api/admin/analytics', '/api/admin/profile']) {
    assert.equal((await actor().get(p)).status, 401, p);
    assert.equal((await actor({ 'x-staff-slug': 'test-shop', 'x-staff-pin': '135791' }).get(p)).status, 401, p + ' wrong PIN');
  }
});
test('scheduled jobs need the cron secret', async () => {
  for (const p of ['/api/cron/cleanup', '/api/cron/alerts']) assert.equal((await actor().get(p)).status, 401, p);
});

// ---------------------------------------------------------------- owner: pause, unlist and delete a shop (runs last)
const nearbySlugs = async () => { const r = await actor().get('/api/nearby?lat=16.75&lng=78.0'); return (r.body.shops || r.body || []).map(s => s.slug); };
test('owner pauses and resumes a shop; paused shops leave Print near you', async () => {
  assert.equal((await owner.patch(`/api/shops/${S.shopId}`, { active: false })).status, 200);
  assert.equal((await owner.get('/api/owner/stats')).body.shops.find(s => s.id === S.shopId)?.active ?? false, false);
  assert.ok(!(await nearbySlugs()).includes('test-shop'), 'paused shop hidden');
  assert.equal((await owner.patch(`/api/shops/${S.shopId}`, { active: true })).status, 200);
  assert.ok((await nearbySlugs()).includes('test-shop'), 'back after resume');
});
test('owner can remove a shop from Print near you and the location is kept', async () => {
  const [s] = await sql('SELECT lat, lng, area, open_time, close_time, phone FROM shops WHERE id=$1', [S.shopId]);
  const off = await owner.patch(`/api/shops/${S.shopId}`, { listing: { ...s, listed: false } });
  assert.equal(off.status, 200, off.text); assert.equal(off.body.listed, false);
  assert.ok(!(await nearbySlugs()).includes('test-shop'), 'unlisted');
  const [after] = await sql('SELECT lat, lng, listed FROM shops WHERE id=$1', [S.shopId]);
  assert.equal(after.lat, s.lat); assert.equal(after.listed, false);
});
test('a shop with orders, a finished home delivery, payouts and reviews can be deleted', async () => {
  const dueBefore = (await rider.get('/api/rider')).body.earnings;
  assert.ok((await sql('SELECT count(*)::int AS n FROM deliveries WHERE shop_id=$1', [S.shopId]))[0].n > 0, 'test shop has a delivery (this used to block the delete)');
  // a rider carrying a parcel right now blocks it, with a reason
  const [d] = await sql(`INSERT INTO deliveries (order_ref, job_code, shop_id, name, phone, address, lat, lng, km, fee, otp, status)
    VALUES ('moving-1','MOVING1',$1,'X','9000000000','addr',16.7,78,1,1000,'1234','picked_up') RETURNING id`, [S.shopId]);
  const [{ name }] = await sql('SELECT name FROM shops WHERE id=$1', [S.shopId]);
  const blocked = await owner.del(`/api/shops/${S.shopId}`, { confirm: name });
  assert.equal(blocked.status, 409, blocked.text); assert.match(blocked.body.error, /MOVING1/);
  await sql(`UPDATE deliveries SET status='cancelled' WHERE id=$1`, [d.id]);
  assert.equal((await owner.del(`/api/shops/${S.shopId}`, { confirm: 'wrong name' })).status, 400);
  const ok = await owner.del(`/api/shops/${S.shopId}`, { confirm: '  ' + name.toUpperCase() + ' ' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await sql('SELECT count(*)::int AS n FROM shops WHERE id=$1', [S.shopId]))[0].n, 0, 'shop gone');
  assert.equal((await sql('SELECT count(*)::int AS n FROM jobs WHERE shop_id=$1', [S.shopId]))[0].n, 0, 'orders gone');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM deliveries WHERE job_code='MOVING1'`))[0].n, 0, 'unfinished delivery removed');
  assert.equal((await sql(`SELECT count(*)::int AS n FROM deliveries WHERE job_code=$1 AND shop_id IS NULL AND status='delivered'`, [S.dl.code]))[0].n, 1, 'delivered parcel kept for the rider');
  assert.deepEqual((await rider.get('/api/rider')).body.earnings, dueBefore, 'rider earnings unchanged');
  assert.equal((await owner.get('/api/owner/delivery')).status, 200, 'delivery list still loads');
});

// ---------------------------------------------------------------- owner sign-in code (second step)
const lastCode = (email) => { const m = [...serverLog().matchAll(new RegExp(`sign-in code for ${email.replace('.', '\\.')}: (\\d{6})`, 'g'))]; return m.length ? m[m.length - 1][1] : null; };
test('owner can switch on an emailed sign-in code; then the password alone is not enough', async () => {
  const me = 'owner.check@example.com';
  assert.equal((await owner.get('/api/owner/signin-code')).body.on, false);
  assert.equal((await owner.post('/api/owner/signin-code', { action: 'send', email: me })).status, 200);
  await new Promise(r => setTimeout(r, 300));
  assert.equal((await owner.post('/api/owner/signin-code', { action: 'confirm', code: '000000' })).status, 400, 'wrong code refused');
  const on = await owner.post('/api/owner/signin-code', { action: 'confirm', code: lastCode(me) });
  assert.equal(on.status, 200, on.text); assert.equal(on.body.on, true); assert.ok(!on.body.email.includes('owner.check'), 'address is masked');

  const someone = actor();
  const step1 = await someone.post('/api/owner/login', { password: OWNER_KEY });
  assert.equal(step1.status, 200, step1.text); assert.equal(step1.body.needCode, true);
  assert.equal((await someone.get('/api/owner/stats')).status, 401, 'no session from the password alone');
  await new Promise(r => setTimeout(r, 300));
  const code = lastCode(me);
  assert.equal((await someone.post('/api/owner/login', { password: OWNER_KEY, code: '111111' })).status, 401);
  assert.equal((await someone.post('/api/owner/login', { password: 'wrong', code })).status, 401, 'code without the password does nothing');
  const step2 = await someone.post('/api/owner/login', { password: OWNER_KEY, code });
  assert.equal(step2.status, 200, step2.text);
  assert.equal((await someone.get('/api/owner/stats')).status, 200);
  assert.equal((await someone.post('/api/owner/login', { password: OWNER_KEY, code })).status, 401, 'a code works once');

  assert.equal((await owner.post('/api/owner/signin-code', { action: 'off', password: 'wrong' })).status, 401);
  const off = await owner.post('/api/owner/signin-code', { action: 'off', password: OWNER_KEY });
  assert.equal(off.status, 200); assert.equal(off.body.on, false);
  assert.equal((await actor().post('/api/owner/login', { password: OWNER_KEY })).body.ok, true, 'password alone works again');
  const audit = JSON.stringify(await sql(`SELECT detail FROM admin_audit`));
  assert.ok(!audit.includes(OWNER_KEY), 'the password is never stored in the log');
});

