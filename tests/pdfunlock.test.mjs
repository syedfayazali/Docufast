// Locked PDFs: "restricted" ones (admit cards) must go through; real password PDFs must be refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isEncryptedPdf, unlockPdf, prepareOrderPdf } from '../lib/pdfUnlock.js';
import { countPdfPages, fileProblem } from '../lib/pagecount.js';

const f = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url));

test('plain PDF is not treated as locked', async () => {
  assert.equal(isEncryptedPdf(f('plain-2pages.pdf')), false);
  const r = await prepareOrderPdf(f('plain-2pages.pdf'));
  assert.equal(r.unlocked, false);
  assert.ok(!r.error);
});

for (const name of ['restricted-aes256.pdf', 'restricted-rc4.pdf']) {
  test(`restricted PDF (${name}) is accepted, unlocked and counted`, async () => {
    const buf = f(name);
    assert.equal(isEncryptedPdf(buf), true);
    assert.equal(fileProblem('pdf', buf), null, 'no blanket refusal any more');
    const r = await prepareOrderPdf(buf);
    assert.ok(!r.error, r.error);
    assert.equal(r.unlocked, true);
    assert.equal(isEncryptedPdf(r.buffer), false);
    assert.equal(await countPdfPages(r.buffer), 2);
  });
}

test('PDF that needs a password is refused with the password code', async () => {
  const r = await prepareOrderPdf(f('password-RAVI1998.pdf'));
  assert.ok(r.error && /password/i.test(r.error));
  assert.equal(r.needsPassword, true);
});

test('right password unlocks, wrong one does not', async () => {
  const ok = await unlockPdf(f('password-RAVI1998.pdf'), 'RAVI1998');
  assert.equal(ok.ok, true);
  assert.equal(await countPdfPages(ok.buffer), 2);
  const bad = await unlockPdf(f('password-RAVI1998.pdf'), 'WRONG');
  assert.equal(bad.ok, false);
  assert.equal(bad.needsPassword, true);
});
