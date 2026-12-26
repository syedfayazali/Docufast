// Feedback from inside the apps: DF Shop (signed in), DF Rider (signed in), the DocuFast app and the WhatsApp bot
// (no sign-in). The owner reads it and marks it read. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, OWNER_KEY, BASE } from './harness.mjs';

const owner = actor();
before(start, { timeout: 180000 });
after(stop);

test('feedback from DF Shop, DF Rider, the DocuFast app and WhatsApp reaches the owner', async () => {
  const shop = await actor().post('/api/app/auth/google', { credential: 'test:fb.shop@gmail.com', machineId: 'and-fb-1', machineName: 'DF Shop app' });
  assert.equal(shop.status, 200, shop.text);
  const h = { authorization: 'Bearer ' + shop.body.token, 'x-machine-id': 'and-fb-1' };
  const s = await actor().post('/api/feedback', { message: 'Printer setup was easy', rating: 5, appVersion: 'android 1.4' }, h);
  assert.equal(s.status, 200, s.text);

  const rider = actor();
  assert.equal((await rider.post('/api/rider', { action: 'google', credential: 'test:fb.rider@gmail.com' })).status, 200);
  assert.equal((await rider.post('/api/feedback', { message: 'Map is good', rating: 4 })).status, 200);

  const cust = actor({ origin: 'https://app.docufastindia.com' });
  const c = await cust.post('/api/feedback', { source: 'customer', message: 'Need spiral binding', contact: '9876543210' });
  assert.equal(c.status, 200, c.text);
  assert.equal((await actor().post('/api/feedback', { source: 'whatsapp', message: 'Bot is quick' })).status, 200);

  // too short, and a bad sign-in, are refused
  assert.equal((await actor().post('/api/feedback', { message: 'a' })).status, 400);
  assert.equal((await actor().post('/api/feedback', { message: 'hello there' }, { authorization: 'Bearer nope', 'x-machine-id': 'x' })).status, 401);

  // only the owner can read it
  assert.equal((await actor().get('/api/owner/feedback')).status, 401);
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const list = (await owner.get('/api/owner/feedback')).body.feedback;
  const by = src => list.find(f => f.source === src);
  assert.equal(by('shop').rating, 5); assert.ok(by('shop').shop_name, 'shop name shown');
  assert.equal(by('rider').rating, 4); assert.ok(by('rider').rider_id);
  assert.equal(by('customer').contact, '9876543210');
  assert.equal(by('whatsapp').message, 'Bot is quick');
  assert.ok(list.every(f => !f.seen));
  assert.equal((await owner.patch('/api/owner/feedback', { seen: list.map(f => f.id) })).body.marked, 4);
  assert.ok((await owner.get('/api/owner/feedback')).body.feedback.every(f => f.seen));
});

test('the DocuFast app on its own domain may send feedback (CORS)', async () => {
  const r = await fetch(BASE + '/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://app.docufastindia.com' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://app.docufastindia.com');
  const bad = await fetch(BASE + '/api/feedback', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(bad.headers.get('access-control-allow-origin'), null);
});
