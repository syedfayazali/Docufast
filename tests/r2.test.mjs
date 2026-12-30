import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.R2_ACCOUNT_ID = 'acc123'; process.env.R2_BUCKET = 'df-files';
process.env.R2_ACCESS_KEY_ID = 'AKIDEXAMPLE'; process.env.R2_SECRET_ACCESS_KEY = 'secretexample';
const r2 = await import('../lib/r2.js');

test('only files in our bucket count as stored', () => {
  assert.equal(r2.r2Enabled(), true);
  const u = r2.r2UrlFor('wa/abc-My file.pdf');
  assert.equal(u, 'https://acc123.r2.cloudflarestorage.com/df-files/wa/abc-My%20file.pdf');
  assert.equal(r2.isR2Url(u), true);
  assert.equal(r2.r2KeyOf(u), 'wa/abc-My file.pdf');
  assert.equal(r2.isR2Url('https://acc123.r2.cloudflarestorage.com/other/wa/x.pdf'), false);
  assert.equal(r2.isR2Url('https://evil.example/df-files/wa/x.pdf'), false);
  assert.equal(r2.isR2Url('http://acc123.r2.cloudflarestorage.com/df-files/x.pdf'), false);
});

test('upload links are signed, expire, and fix size and type', async () => {
  const s = await r2.presignPut('u/1-a.pdf', { contentType: 'application/pdf', size: 1234 });
  const q = new URL(s.putUrl).searchParams;
  assert.equal(q.get('X-Amz-Expires'), '900');
  assert.ok(q.get('X-Amz-Signature'));
  assert.match(q.get('X-Amz-SignedHeaders'), /content-length/);
  assert.match(q.get('X-Amz-SignedHeaders'), /content-type/);
  assert.equal(s.url, r2.r2UrlFor('u/1-a.pdf'));
  assert.equal(s.putUrl.includes('secretexample'), false);
});
