// Shop timing end to end: the shop sets hours and pauses; customers, Print near you, the print page,
// the PC app and new orders all follow it. Orders taken while paused wait until the shop is back.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, sql, fileUrl, OWNER_KEY } from './harness.mjs';

const S = {};
const owner = actor();
const PIN = '384751';
const staff = () => actor({ 'x-staff-slug': 'time-shop', 'x-staff-pin': PIN });
const pc = () => actor({ 'x-agent-key': S.key, 'x-machine-id': 'time-pc' });
const order = (extra = {}) => actor().post('/api/jobs', { filename: 'one.pdf', blobUrl: fileUrl('one.pdf'), pages: 1, copies: 1, colorMode: 'bw', shopSlug: 'time-shop', consent: true, ...extra });
const nearbyShop = async () => (await actor().get('/api/nearby?lat=16.7488&lng=78.0035')).body.shops.find((x) => x.slug === 'time-shop');
const ALL_DAY = { open: '00:00', close: '24:00' };
const week = (d) => Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((k) => [k, d]));

before(start, { timeout: 180000 });
after(stop);

test('setup: a listed shop with its PC online', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const r = await owner.post('/api/owner/shops', { name: 'Time Shop', slug: 'time-shop', city: 'Mahabubnagar', address: 'Main Road' });
  assert.equal(r.status, 201, r.text);
  S.id = r.body.shop.id; S.key = r.body.shop.api_key;
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { staffPin: PIN })).status, 200);
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { listing: { lat: 16.7488, lng: 78.0035, area: 'Main Road', listed: true } })).status, 200);
  assert.equal((await pc().post('/api/agent/heartbeat', { printerName: 'HP', printerId: 'hp1' })).status, 200);
  const sh = await nearbyShop();
  assert.equal(sh.canPrint, true); assert.equal(sh.status.state, 'open'); assert.equal(sh.status.label, '', 'no hours set: no label, as before');
});

test('shop saves hours for each day: refused when wrong, stored and shown when right', async () => {
  const bad = await staff().patch('/api/admin/settings', { timing: { week: { ...week(ALL_DAY), fri: { open: '09:00', close: '21:00', breakFrom: '22:00', breakTo: '23:00' } } } });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /Friday: The break must be inside/);
  const ok = await staff().patch('/api/admin/settings', { timing: { week: week(ALL_DAY), holidays: [{ date: '2099-01-14', name: 'Sankranti' }], afterHours: 'queue', lastOrder: 0 } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.status.state, 'open'); assert.equal(ok.body.timing.week.mon.close, '24:00');
  const g = await staff().get('/api/admin/settings');
  assert.equal(g.body.timing.holidays[0].name, 'Sankranti', 'read back after saving: it really stored');
  assert.equal(g.body.status.label, 'Open 24 hours');
});

test('pause 1 hour: busy everywhere; orders still taken but wait, then Print now releases one', async () => {
  const p = await staff().patch('/api/admin/settings', { pause: 60 });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.status.state, 'busy'); assert.match(p.body.status.label, /^Busy · back at /);
  const sh = await nearbyShop();
  assert.equal(sh.canPrint, false); assert.equal(sh.takesOrders, true); assert.equal(sh.status.state, 'busy');
  const cfg = await actor().get('/api/config?shop=time-shop');
  assert.equal(cfg.body.status.state, 'busy'); assert.equal(cfg.body.status.takesOrders, true);
  const pend = await pc().get('/api/agent/pending');
  assert.equal(pend.body.shopState.state, 'busy', 'the PC app shows the pause too');

  const o = await order();
  assert.equal(o.status, 201, o.text);
  assert.match(o.body.readyNote, /prints as soon as the shop is back/); assert.ok(o.body.holdUntil);
  S.held = o.body.code;
  assert.equal((await actor().post(`/api/jobs/${S.held}/pay`)).status, 200);
  assert.ok(!(await pc().get('/api/agent/pending')).body.jobs.some((j) => j.code === S.held), 'held: not sent to the printer yet');
  const board = await staff().get('/api/admin/jobs');
  const card = board.body.jobs.find((j) => j.code === S.held);
  assert.ok(card.holdUntil, 'DF Shop sees when it will print'); assert.equal(board.body.shopState.state, 'busy');
  // its time comes while the shop is still paused (pause extended): it keeps waiting
  await sql(`UPDATE jobs SET hold_until = now() - interval '1 minute' WHERE code=$1`, [S.held]);
  assert.ok(!(await pc().get('/api/agent/pending')).body.jobs.some((j) => j.code === S.held), 'still paused: keeps waiting');
  assert.equal((await staff().post(`/api/admin/jobs/${S.held}/print-now`)).status, 200);
  assert.ok((await pc().get('/api/agent/pending')).body.jobs.some((j) => j.code === S.held), 'Print now: it goes to the printer');
  assert.equal((await staff().post(`/api/admin/jobs/${S.held}/print-now`)).status, 409, 'only once');
});

test('"Don\'t take orders while closed": a paused shop refuses new orders and scans stay allowed', async () => {
  const g = (await staff().get('/api/admin/settings')).body.timing;
  assert.equal((await staff().patch('/api/admin/settings', { timing: { ...g, afterHours: 'refuse' } })).status, 200);
  const o = await order();
  assert.equal(o.status, 400); assert.match(o.body.error, /not taking orders right now \(Busy/);
  assert.equal((await nearbyShop()).takesOrders, false);
});

test('resume: open again, orders print straight away', async () => {
  const r = await staff().patch('/api/admin/settings', { pause: 0 });
  assert.equal(r.body.status.state, 'open');
  const o = await order();
  assert.equal(o.status, 201, o.text); assert.equal(o.body.readyNote, undefined);
  const [row] = await sql(`SELECT hold_until FROM jobs WHERE code=$1`, [o.body.code]);
  assert.equal(row.hold_until, null);
  assert.equal((await pc().get('/api/agent/pending')).body.shopState.state, 'open');
});

test('closed every day: no orders and the reason is given; the PC app can resume a pause with its key', async () => {
  assert.equal((await staff().patch('/api/admin/settings', { timing: { week: week(null), afterHours: 'queue' } })).status, 200);
  const sh = await nearbyShop();
  assert.equal(sh.status.state, 'closed'); assert.equal(sh.takesOrders, false, 'never opens: nothing to wait for');
  assert.equal((await order()).status, 400);
  assert.equal((await staff().patch('/api/admin/settings', { timing: { week: week(ALL_DAY) } })).status, 200);
  assert.equal((await staff().patch('/api/admin/settings', { pause: 'today' })).body.status.state, 'busy');
  const res = await pc().patch('/api/admin/settings', { pause: 0 });
  assert.equal(res.status, 200, res.text); assert.equal(res.body.status.state, 'open');
  assert.equal((await staff().patch('/api/admin/settings', { pause: 9999 })).status, 400);
});
