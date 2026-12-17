// Rider profile and ID card: vehicle, licence, payout, emergency contact, selfie and document photos,
// the office's "checked" mark, and who may see which photo. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, OWNER_KEY } from './harness.mjs';

const owner = actor(), rider = actor();
const jpeg = (fill = 7) => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, fill)]).toString('base64');
let riderId;
const card = async () => (await rider.get('/api/rider')).body.me.card;
const execRow = async () => (await owner.get('/api/owner/delivery')).body.executives.find(e => e.id === riderId);

before(start, { timeout: 180000 });
after(stop);

test('owner adds a rider; the rider signs in and sees an empty ID card', async () => {
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  assert.equal((await owner.post('/api/owner/delivery', { action: 'addExecutive', name: 'Ravi Kumar', phone: '9876543210', email: 'ravi.rider@gmail.com' })).status, 200);
  riderId = (await owner.get('/api/owner/delivery')).body.executives.find(e => e.phone === '9876543210').id;
  assert.equal((await rider.post('/api/rider', { action: 'google', credential: 'test:ravi.rider@gmail.com' })).status, 200);
  const c = await card();
  assert.match(c.riderNo, /^DF-R-\d{4}$/);
  assert.ok(c.joinedAt);
  assert.equal(c.photo, null); assert.equal(c.checked, false);
  assert.equal(c.licence.front, false);
});

test('vehicle, licence, payout and emergency contact save, and bad values are refused', async () => {
  assert.equal((await rider.post('/api/rider', { action: 'vehicle', number: 'ts 06  ek 4521', type: 'Rocket', model: 'x' })).status, 400, 'unknown vehicle type');
  let r = await rider.post('/api/rider', { action: 'vehicle', number: 'ts 06  ek 4521', type: 'Bike', model: 'Honda Shine', color: 'Black', rc: 'ts06ek4521' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.card.vehicle, { number: 'TS 06 EK 4521', type: 'Bike', model: 'Honda Shine', color: 'Black', rc: 'TS06EK4521', rcPhoto: false });
  assert.equal((await rider.get('/api/rider')).body.me.vehicle, 'TS 06 EK 4521', 'the old vehicle field follows');

  assert.equal((await rider.post('/api/rider', { action: 'licence', number: 'TS06 2019', bloodGroup: 'B+' })).status, 400, 'too short');
  assert.equal((await rider.post('/api/rider', { action: 'licence', number: 'TS06 20190012345', bloodGroup: 'Z' })).status, 400, 'blood group');
  assert.equal((await rider.post('/api/rider', { action: 'licence', number: 'TS06 20190012345', validTill: '14-03-2039' })).status, 400, 'date format');
  r = await rider.post('/api/rider', { action: 'licence', number: 'ts06 20190012345', cls: 'mcwg', validTill: '2039-03-14', dob: '1999-03-14', bloodGroup: 'B+', issuedBy: 'RTO Mahabubnagar' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.card.licence, { number: 'TS06 20190012345', cls: 'MCWG', validTill: '2039-03-14', issuedBy: 'RTO Mahabubnagar', dob: '1999-03-14', bloodGroup: 'B+', front: false, back: false });

  assert.equal((await rider.post('/api/rider', { action: 'payout', upi: 'not a upi' })).status, 400);
  assert.equal((await rider.post('/api/rider', { action: 'payout', upi: '9876543210@YBL', upiName: 'Ravi Kumar' })).status, 200);
  const me = (await rider.get('/api/rider')).body.me;
  assert.equal(me.upi, '9876543210@ybl'); assert.equal(me.upiName, 'Ravi Kumar');

  assert.equal((await rider.post('/api/rider', { action: 'emergency', name: 'Suresh (brother)', phone: '12345' })).status, 400);
  r = await rider.post('/api/rider', { action: 'emergency', name: 'Suresh (brother)', phone: '+91 91234 56780' });
  assert.deepEqual(r.body.card.emergency, { name: 'Suresh (brother)', phone: '9123456780' });

  // older DF Rider pages still save with the old "profile" action
  assert.equal((await rider.post('/api/rider', { action: 'profile', vehicle: 'TS 06 EK 4521', upi: '9876543210@ybl', upiName: 'Ravi Kumar' })).status, 200);
});

test('selfie and document photos: only JPEGs, selfie is public, licence photos are not', async () => {
  assert.equal((await rider.post('/api/rider', { action: 'photo', kind: 'selfie', image: 'data:image/png;base64,iVBORw0KGgo=' })).status, 400, 'not a JPEG');
  assert.equal((await rider.post('/api/rider', { action: 'photo', kind: 'passport', image: jpeg() })).status, 400, 'unknown kind');
  let r = await rider.post('/api/rider', { action: 'photo', kind: 'selfie', image: jpeg(1) });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.card.photo, /^\/api\/rider-photo\?id=.+&v=\d+$/);
  const pub = await actor().get(r.body.card.photo);
  assert.equal(pub.status, 200, 'customers can load the selfie');
  for (const kind of ['dl_front', 'dl_back', 'rc']) assert.equal((await rider.post('/api/rider', { action: 'photo', kind, image: jpeg(2) })).status, 200, kind);
  const c = await card();
  assert.equal(c.licence.front, true); assert.equal(c.licence.back, true); assert.equal(c.vehicle.rcPhoto, true);
  assert.equal((await rider.get('/api/rider?file=dl_front')).status, 200, 'the rider sees their own licence photo');
  assert.equal((await actor().get('/api/rider?file=dl_front')).status, 401, 'nobody else does');
  assert.equal((await actor().get(`/api/owner/rider-file?id=${riderId}&kind=dl_front`)).status, 401, 'not without the office sign-in');
  assert.equal((await owner.get(`/api/owner/rider-file?id=${riderId}&kind=dl_front`)).status, 200, 'the office sees it');
  assert.equal((await actor().get(`/api/rider-photo?id=${riderId}&kind=dl_front`)).status, 200, 'the public address only ever gives the selfie');
});

test('office marks documents checked; changing the licence takes the mark away', async () => {
  let e = await execRow();
  assert.equal(e.card.checked, false); assert.ok(e.card.photo);
  assert.equal((await owner.post('/api/owner/delivery', { action: 'checked', id: riderId, on: true })).status, 200);
  assert.equal((await card()).checked, true);
  // saving the same details again keeps it
  await rider.post('/api/rider', { action: 'licence', number: 'TS06 20190012345', cls: 'MCWG', validTill: '2039-03-14', dob: '1999-03-14', bloodGroup: 'B+', issuedBy: 'RTO Mahabubnagar' });
  assert.equal((await card()).checked, true, 'nothing changed, still checked');
  await rider.post('/api/rider', { action: 'licence', number: 'TS06 20190099999', cls: 'MCWG', validTill: '2039-03-14', dob: '1999-03-14', bloodGroup: 'B+', issuedBy: 'RTO Mahabubnagar' });
  assert.equal((await card()).checked, false, 'a new licence number needs a new check');
  await owner.post('/api/owner/delivery', { action: 'checked', id: riderId, on: true });
  await rider.post('/api/rider', { action: 'photo', kind: 'rc', image: jpeg(3) });
  assert.equal((await card()).checked, false, 'a new RC photo needs a new check');
  // a switched-off rider's selfie is no longer served
  const photo = (await card()).photo;
  await owner.post('/api/owner/delivery', { action: 'setExecutive', id: riderId, active: false });
  assert.equal((await actor().get(photo)).status, 404);
  await owner.post('/api/owner/delivery', { action: 'setExecutive', id: riderId, active: true });
  assert.equal((await actor().get(photo)).status, 200);
});
