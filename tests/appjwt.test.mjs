import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signAppToken, jwks } from './fixtures/appKey.js';
import { verifyAppJwt, _resetAppJwtCache } from '../lib/identity/appJwt.js';

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (k, v) => m.set(k, v) }; }
const APP = 'https://app.docufastindia.com';
const PRINT = 'https://print.docufastindia.com';

async function setup() {
  _resetAppJwtCache();
  const env = { DF_KV: kv() };
  const pub = await jwks(env);
  let calls = 0;
  const fetchImpl = async (u) => { calls++; assert.equal(u, `${APP}/.well-known/df-jwks.json`); return new Response(JSON.stringify(pub)); };
  return { env, fetchImpl, calls: () => calls };
}

test('a token from the app on Cloudflare is accepted', async () => {
  const { env, fetchImpl } = await setup();
  const claims = await verifyAppJwt(await signAppToken(env, APP, PRINT), { fetchImpl });
  assert.equal(claims.iss, APP);
});
test('another address, another audience or a changed token is refused', async () => {
  const { env, fetchImpl } = await setup();
  assert.equal(await verifyAppJwt(await signAppToken(env, 'https://evil.example', PRINT), { fetchImpl }), null);
  assert.equal(await verifyAppJwt(await signAppToken(env, APP, 'https://other.example'), { fetchImpl }), null);
  const t = (await signAppToken(env, APP, PRINT)).split('.');
  const body = JSON.parse(Buffer.from(t[1], 'base64url')); body.exp += 1000;
  t[1] = Buffer.from(JSON.stringify(body)).toString('base64url');
  assert.equal(await verifyAppJwt(t.join('.'), { fetchImpl }), null);
});
test('a key from somewhere else is refused', async () => {
  const { fetchImpl } = await setup();
  const other = { DF_KV: kv() };
  assert.equal(await verifyAppJwt(await signAppToken(other, APP, PRINT), { fetchImpl }), null);
});
test('Vercel tokens and junk are not taken for app tokens', async () => {
  const { fetchImpl } = await setup();
  assert.equal(await verifyAppJwt('a.b.c', { fetchImpl }), null);
  assert.equal(await verifyAppJwt('', { fetchImpl }), null);
});
