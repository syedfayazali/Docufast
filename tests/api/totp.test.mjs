// Owner two-step sign-in (security audit H4): set up, sign-in needs the code, wrong and reused codes
// are refused, turning it off needs a code. Run: npm run test:api
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, actor, OWNER_KEY, sql } from './harness.mjs';
import { codeAt } from '../../lib/owner/totp.js';

before(start, { timeout: 180000 });
after(stop);
const now = () => Math.floor(Date.now() / 30000);

test('owner two-step sign-in: on, required, no reuse, off', async () => {
  const owner = actor();
  assert.equal((await owner.post('/api/owner/login', { password: OWNER_KEY })).status, 200);
  assert.equal((await owner.get('/api/owner/totp')).body.on, false);
  assert.equal((await actor().post('/api/owner/totp', { action: 'start' })).status, 401, 'needs the owner');

  const st = await owner.post('/api/owner/totp', { action: 'start' });
  assert.equal(st.status, 200, st.text); assert.match(st.body.uri, /^otpauth:\/\/totp\//);
  assert.equal((await owner.post('/api/owner/totp', { action: 'confirm', code: '000000' })).status, 400);
  const c1 = codeAt(st.body.secret, now());
  assert.equal((await owner.post('/api/owner/totp', { action: 'confirm', code: c1 })).status, 200);
  assert.equal((await owner.get('/api/owner/totp')).body.on, true);

  // Password alone no longer signs in.
  const noCode = await actor().post('/api/owner/login', { password: OWNER_KEY });
  assert.equal(noCode.status, 401); assert.equal(noCode.body.needCode, true);
  // The code used to confirm cannot be used again.
  assert.equal((await actor().post('/api/owner/login', { password: OWNER_KEY, code: c1 })).status, 401, 'reuse refused');
  // Wrong password with a good code still fails.
  const next = codeAt(st.body.secret, now() + 1);
  assert.equal((await actor().post('/api/owner/login', { password: 'nope', code: next })).status, 401);
  await sql(`DELETE FROM rate_limits WHERE key LIKE 'ownerfail:%'`);
  const ok = await actor().post('/api/owner/login', { password: OWNER_KEY, code: next });
  assert.equal(ok.status, 200, ok.text);

  // Turning it off needs a fresh code.
  assert.equal((await owner.post('/api/owner/totp', { action: 'off', code: '123456' })).status, 401);
  await sql(`UPDATE owner_auth SET totp_last_step=0`);
  assert.equal((await owner.post('/api/owner/totp', { action: 'off', code: codeAt(st.body.secret, now()) })).status, 200);
  assert.equal((await actor().post('/api/owner/login', { password: OWNER_KEY })).status, 200, 'password alone works again');
});
