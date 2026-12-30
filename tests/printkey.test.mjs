import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pk-'));
const file = path.join(dir, 'k.pem');
fs.writeFileSync(file, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
process.env.PRINT_SIGNING_KEY_FILE = file;
process.env.PRINT_ISSUER = 'https://print.test';
const { signPrintToken, printJwks, hasPrintKey, _resetPrintKey } = await import('../lib/identity/printKey.js');

test('signs an RS256 token that verifies with the published key', () => {
  assert.equal(hasPrintKey(), true);
  const t = signPrintToken('https://app.test');
  const [h, b, s] = t.split('.');
  const head = JSON.parse(Buffer.from(h, 'base64url')), claims = JSON.parse(Buffer.from(b, 'base64url'));
  const jwk = printJwks().keys[0];
  assert.equal(head.alg, 'RS256'); assert.equal(head.kid, jwk.kid);
  assert.equal(claims.iss, 'https://print.test'); assert.equal(claims.aud, 'https://app.test');
  assert.ok(claims.exp - claims.iat <= 300);
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${b}`), key, Buffer.from(s, 'base64url')));
  assert.equal(jwk.d, undefined, 'private part never published');
});

test('no key file: nothing published and signing refuses', () => {
  process.env.PRINT_SIGNING_KEY_FILE = path.join(dir, 'missing.pem'); _resetPrintKey();
  assert.equal(hasPrintKey(), false);
  assert.deepEqual(printJwks(), { keys: [] });
  assert.throws(() => signPrintToken('x'));
});
