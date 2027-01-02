// Manual rider jobs from the DocuFast customer app's admin (counter bills, application orders): assigned by
// the office straight to a rider, confirmed by scanning the label barcode at pick-up and hand-over (no customer
// code), fixed pay. Print deliveries keep the 4-digit code. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, OWNER_KEY, sql } from './harness.mjs';

const owner = actor(), rider = actor(), other = actor();
let riderId, otherId;
before(start, { timeout: 180000 });
after(stop);

test('office adds riders; a manual job goes straight to the chosen rider', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  assert.equal((await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Ravi Kumar', phone: '9876543210', email: 'ravi.rider@gmail.com' })).status, 200);
  assert.equal((await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Sai', phone: '9876500000', email: 'sai.rider@gmail.com' })).status, 200);
  const ex = (await owner.get('/api/owner/delivery')).body.executives;
  riderId = ex.find(e => e.phone === '9876543210').id; otherId = ex.find(e => e.phone === '9876500000').id;
  assert.equal((await rider.post('/api/rider', { action: 'google', credential: 'test:ravi.rider@gmail.com' })).status, 200);
  assert.equal((await other.post('/api/rider', { action: 'google', credential: 'test:sai.rider@gmail.com' })).status, 200);

  assert.equal((await owner.post('/api/owner/delivery', { action: 'manualJob', executiveId: riderId, kind: 'nope', ref: 'DF-0143', scanCode: 'X', name: 'ARK', address: 'New bus stand' })).status, 400, 'unknown kind');
  const r = await owner.post('/api/owner/delivery', { action: 'manualJob', executiveId: riderId, kind: 'bill_delivery', ref: 'DF-0143', scanCode: 'DFI/DEL/2027/0001',
    name: 'ARK JUNIOR COLLEGE', phone: '7207105312', address: 'Siraj ul uloom trust, near new bus stand, Mahabubnagar', collectRupees: 1720, payRupees: 30 });
  assert.equal(r.status, 200, r.text);
  const mine = (await rider.get('/api/rider')).body.jobs;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].source, 'manual'); assert.equal(mine[0].kind, 'bill_delivery'); assert.equal(mine[0].ext_ref, 'DF-0143');
  assert.equal(mine[0].collect_amount, 1720); assert.equal(mine[0].pay, 3000, 'fixed pay in paise');
  assert.equal(mine[0].scan_code, undefined, 'the barcode is not sent to the app');
  assert.equal((await other.get('/api/rider')).body.jobs.length, 0, 'not offered to other riders');
  assert.equal((await other.get('/api/rider')).body.offers.length, 0);
});

test('pick-up and hand-over need the right label; the office board shows it; pay is the fixed amount', async () => {
  const job = (await rider.get('/api/rider')).body.jobs[0];
  let r = await rider.post('/api/rider', { action: 'pickup', id: job.id, scan: 'DFI/DEL/2027/0002' });
  assert.equal(r.status, 409); assert.match(r.body.error, /not this job/);
  assert.equal((await rider.post('/api/rider', { action: 'deliver', id: job.id, scan: 'DFI/DEL/2027/0001' })).status, 400, 'hand-over before pick-up');
  assert.equal((await other.post('/api/rider', { action: 'pickup', id: job.id, scan: 'dfi/del/2027/0001' })).status, 409, 'not the other rider');
  r = await rider.post('/api/rider', { action: 'pickup', id: job.id, scan: ' dfi/del/2027/0001 ' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await rider.get('/api/rider')).body.jobs[0].status, 'picked_up');
  assert.equal((await rider.post('/api/rider', { action: 'deliver', id: job.id, otp: '1234' })).status, 400, 'a customer code does not work');
  r = await rider.post('/api/rider', { action: 'deliver', id: job.id, scan: 'DFI/DEL/2027/0001' });
  assert.equal(r.status, 200, r.text);
  const d = (await rider.get('/api/rider')).body;
  assert.equal(d.jobs[0].status, 'delivered'); assert.equal(d.jobs[0].rider_pay, 3000);
  assert.equal(d.earnings.today.amount, 3000);
  const board = (await owner.get('/api/owner/delivery')).body.deliveries.find(x => x.id === job.id);
  assert.equal(board.source, 'manual'); assert.equal(board.status, 'delivered'); assert.equal(board.ext_ref, 'DF-0143');
});

test('reassign moves the job; cancel takes it off', async () => {
  const mk = (ex) => owner.post('/api/owner/delivery', { action: 'manualJob', executiveId: ex, kind: 'app_collect', ref: 'DFA-2701', scanCode: 'DFA-2701', name: 'Priya', phone: '9000000000', address: 'Shivaji nagar, Mahabubnagar', payRupees: 25 });
  assert.equal((await mk(riderId)).status, 200);
  assert.equal((await rider.get('/api/rider')).body.jobs.filter(j => j.status === 'assigned').length, 1);
  assert.equal((await mk(otherId)).status, 200, 'give it to another rider');
  assert.equal((await rider.get('/api/rider')).body.jobs.filter(j => j.status === 'assigned').length, 0, 'gone from the first rider');
  assert.equal((await other.get('/api/rider')).body.jobs.filter(j => j.status === 'assigned').length, 1);
  const r = await owner.post('/api/owner/delivery', { action: 'manualCancel', ref: 'DFA-2701' });
  assert.equal(r.body.cancelled, 1);
  assert.equal((await other.get('/api/rider')).body.jobs.filter(j => j.status === 'assigned').length, 0);
  const rows = await sql(`SELECT status FROM deliveries WHERE ext_ref='DFA-2701' ORDER BY created_at`);
  assert.deepEqual(rows.map(x => x.status), ['cancelled', 'cancelled']);
});

test('only the office can send manual jobs', async () => {
  assert.equal((await actor().post('/api/owner/delivery', { action: 'manualJob', executiveId: riderId, kind: 'bill_delivery', ref: 'X', scanCode: 'X', name: 'Aa', address: 'Somewhere 1' })).status, 401);
  assert.equal((await rider.post('/api/owner/delivery', { action: 'manualJob', executiveId: riderId, kind: 'bill_delivery', ref: 'X', scanCode: 'X', name: 'Aa', address: 'Somewhere 1' })).status, 401);
});
