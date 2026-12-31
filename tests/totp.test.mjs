import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeAt, checkCode, newSecret, otpauthUri } from '../lib/owner/totp.js';

// RFC 6238 test secret "12345678901234567890" in base32; at T=59s the 8-digit code is 94287082.
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
test('codes match the RFC 6238 test vector', () => {
  assert.equal(codeAt(RFC, 1), '287082');
  assert.equal(codeAt(RFC, Math.floor(1111111109 / 30)), '081804');
});
test('a code works once, with one step of clock drift', () => {
  const now = 1798700000000, s = Math.floor(now / 30000);
  assert.equal(checkCode(RFC, codeAt(RFC, s), 0, now), s);
  assert.equal(checkCode(RFC, codeAt(RFC, s - 1), 0, now), s - 1);
  assert.equal(checkCode(RFC, codeAt(RFC, s - 2), 0, now), null);
  assert.equal(checkCode(RFC, codeAt(RFC, s), s, now), null, 'replay refused');
  assert.equal(checkCode(RFC, '12345', 0, now), null);
});
test('new secrets are 32 base32 characters and give an authenticator link', () => {
  const sec = newSecret();
  assert.match(sec, /^[A-Z2-7]{32}$/);
  assert.match(otpauthUri(sec), /^otpauth:\/\/totp\/DocuFast%20India%3AOwner\?secret=[A-Z2-7]{32}&issuer=DocuFast%20India/);
});
