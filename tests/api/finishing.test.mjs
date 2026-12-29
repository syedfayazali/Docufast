// Binding / lamination: the board always shows "To finish" when the shop offers it, and the shop PC
// gets the printed orders to bind or laminate with each check and can mark one Ready.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, sql, OWNER_KEY } from './harness.mjs';

const S = {};
const owner = actor();
const PIN = '518273';
const staff = () => actor({ 'x-staff-slug': 'fin-shop', 'x-staff-pin': PIN });
const pc = () => actor({ 'x-agent-key': S.key, 'x-machine-id': 'fin-pc' });

before(start, { timeout: 180000 });
after(stop);

test('setup: a shop and its PC', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  const r = await owner.post('/api/owner/shops', { name: 'Fin Shop', slug: 'fin-shop', city: 'Mahabubnagar', address: 'Main Road' });
  assert.equal(r.status, 201, r.text);
  S.id = r.body.shop.id; S.key = r.body.shop.api_key;
  assert.equal((await owner.patch(`/api/shops/${S.id}`, { staffPin: PIN })).status, 200);
  assert.equal((await pc().post('/api/agent/heartbeat', { printerName: 'HP', printerId: 'hp1' })).status, 200);
});

test('the board shows To finish only when the shop binds or laminates (even with nothing waiting)', async () => {
  assert.equal((await staff().get('/api/admin/jobs')).body.finishing, false);
  await sql(`UPDATE shops SET prices = COALESCE(prices,'{}'::jsonb) || '{"spiral":3000}'::jsonb WHERE id=$1`, [S.id]);
  assert.equal((await staff().get('/api/admin/jobs')).body.finishing, true);
});

test('the PC gets printed orders to bind / laminate and marks one Ready; then it is gone', async () => {
  await sql(`INSERT INTO jobs (code, shop_id, filename, pages, copies, color_mode, duplex, amount, status, payment_provider, printed_at, finish_spiral_books, finish_laminate_sheets)
             VALUES ('FINJOB01',$1,'Project.pdf',40,1,'bw',false,8000,'printed','counter',now(),1,0),
                    ('FINJOB02',$1,'Plain.pdf',2,1,'bw',false,400,'printed','counter',now(),0,0)`, [S.id]);
  const p = await pc().get('/api/agent/pending');
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.toFinish.map((j) => [j.code, j.spiral, j.laminate]), [['FINJOB01', 1, 0]], 'only the order with binding');
  const done = await pc().post('/api/admin/jobs/FINJOB01/finished', {});
  assert.equal(done.status, 200, done.text);
  assert.deepEqual((await pc().get('/api/agent/pending')).body.toFinish, []);
  assert.equal((await pc().post('/api/admin/jobs/FINJOB01/finished', {})).status, 409, 'twice: refused');
});
