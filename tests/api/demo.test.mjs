// Demo accounts for app testers: an unknown Gmail gets its own demo shop (DF Shop) or demo rider (DF Rider).
// The demo shop is not listed and takes no orders; the demo rider sees only free test deliveries and earns 0;
// real riders never see demo deliveries. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, OWNER_KEY, fileUrl } from './harness.mjs';

const owner = actor(), tester = actor(), tester2 = actor(), real = actor();
before(start, { timeout: 180000 });
after(stop);

test('DF Shop: unknown Gmail gets its own unlisted demo shop that takes no orders', async () => {
  const a = await actor().post('/api/app/auth/google', { credential: 'test:tester.one@gmail.com', machineId: 'and-demo-1', machineName: 'DF Shop app' });
  assert.equal(a.status, 200, a.text); assert.equal(a.body.demo, true); assert.ok(a.body.token);
  const b = await actor().post('/api/app/auth/google', { credential: 'test:tester.two@gmail.com', machineId: 'and-demo-2', machineName: 'DF Shop app' });
  assert.equal(b.status, 200, b.text);
  const h1 = { authorization: 'Bearer ' + a.body.token, 'x-machine-id': 'and-demo-1' }, h2 = { authorization: 'Bearer ' + b.body.token, 'x-machine-id': 'and-demo-2' };
  const s1 = await actor().get('/api/admin/settings', h1);
  assert.equal(s1.status, 200, s1.text); assert.equal(s1.body.demo, true, 'dashboard shows the demo banner');
  // own shop each: a price set by one tester is not seen by the other
  assert.equal((await actor().patch('/api/admin/settings', { prices: { bw: 300, color: 900, duplexBw: 300, duplexColor: 900 } }, h1)).status, 200);
  assert.equal((await actor().get('/api/admin/settings', h1)).body.prices.bw, 300, 'prices save');
  assert.notEqual((await actor().get('/api/admin/settings', h2)).body.prices.bw, 300, 'other tester has their own shop');
  // never listed for customers, and no orders
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const demos = (await owner.get('/api/owner/shops')).body.shops.filter(s => s.demo);
  assert.ok(demos.length >= 2);
  const near = await actor().get('/api/nearby?lat=16.7488&lng=78.0035');
  assert.ok(!near.body.shops.some(s => demos.some(d => d.slug === s.slug)), 'demo shops never shown to customers');
  const order = await actor().post('/api/jobs', { filename: 'a.pdf', blobUrl: fileUrl('three.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: demos[0].slug, consent: true });
  assert.equal(order.status, 403, order.text); assert.match(order.body.error, /demo shop/);
});

test('DF Rider: unknown Gmail gets its own demo rider; test deliveries only, pay 0; real riders never see them', async () => {
  const si = await tester.post('/api/rider', { action: 'google', credential: 'test:tester.one@gmail.com' });
  assert.equal(si.status, 200, si.text); assert.equal(si.body.demo, true);
  let me = (await tester.get('/api/rider')).body.me;
  assert.equal(me.demo, true); assert.equal(me.demoCode, '1234'); assert.equal(me.sharePct, 0); assert.equal(me.phone, null);
  assert.equal((await tester2.post('/api/rider', { action: 'google', credential: 'test:tester.two@gmail.com' })).status, 200);
  // nothing personal is saved on demo accounts
  const up = await tester.post('/api/rider', { action: 'payout', upi: 'someone@ybl', name: 'Some One' });
  assert.equal(up.status, 403); assert.match(up.body.error, /Demo account/);
  // a real rider, on duty
  assert.equal((await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Real Rider', phone: '9811122233', email: 'real.rider@gmail.com' })).status, 200);
  assert.equal((await real.post('/api/rider', { action: 'google', credential: 'test:real.rider@gmail.com' })).status, 200);
  assert.equal((await real.post('/api/rider', { action: 'duty', on: true })).status, 200);
  // test delivery: only for demo riders, after starting duty
  assert.equal((await real.post('/api/rider', { action: 'demo-delivery' })).status, 403, 'real riders cannot make demo deliveries');
  assert.equal((await tester.post('/api/rider', { action: 'duty', on: true })).status, 200);
  const dl = await tester.post('/api/rider', { action: 'demo-delivery' });
  assert.equal(dl.status, 200, dl.text); assert.ok(dl.body.code);
  const offers = (await tester.get('/api/rider')).body.offers;
  const o = offers.find(x => x.code === dl.body.code);
  assert.ok(o, 'demo rider sees the test delivery'); assert.equal(o.pay, 0);
  assert.ok(!(await real.get('/api/rider')).body.offers.some(x => x.code === dl.body.code), 'real riders never see demo deliveries');
  // full run: accept, collect, deliver with 1234
  assert.equal((await tester.post('/api/rider', { action: 'accept', id: o.id })).status, 200);
  assert.equal((await tester.post('/api/rider', { action: 'pickup', id: o.id })).status, 200);
  assert.equal((await tester.post('/api/rider', { action: 'deliver', id: o.id, otp: '1111' })).status, 400);
  const done = await tester.post('/api/rider', { action: 'deliver', id: o.id, otp: '1234' });
  assert.equal(done.status, 200, done.text);
  const e = (await tester.get('/api/rider')).body.earnings;
  assert.equal(e.today.amount, 0, 'demo deliveries pay nothing');
});

test('office adds a tester as a real rider: their demo rider steps aside', async () => {
  const add = await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Tester Two', phone: '9822233344', email: 'tester.two@gmail.com' });
  assert.equal(add.status, 200, add.text);
  const fresh = actor();
  assert.equal((await fresh.post('/api/rider', { action: 'google', credential: 'test:tester.two@gmail.com' })).body.demo, false);
});
