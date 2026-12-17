// Run with: npm test (needs npm install: it draws with next/og)
import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptPng, receiptTree, receiptHeight } from '../lib/notify/receiptImage.js';

const job = (o) => ({ code: '8UCDEX', filename: 'notes.pdf', pages: 4, copies: 1, color_mode: 'bw', duplex: false, paper: null, amount: 800, razorpay_payment_id: 'pay_Q1w2', ...o });
const textOf = (n) => (n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(textOf).join(' ') : textOf(n.props?.children));

test('the picture is a PNG, taller for more files', async () => {
  const png = await receiptPng({ jobs: [job()], shop: 'Near Shop' });
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.ok(receiptHeight({ jobs: [job(), job()] }) > receiptHeight({ jobs: [job()] }));
});
test('order code big, details, total; counter has no payment id', () => {
  const t = textOf(receiptTree({ jobs: [job()], shop: 'Near Shop', logo: 'data:,' }));
  for (const s of ['PAYMENT RECEIPT', 'ORDER CODE', '8UCDEX', 'Show this code at the counter', '4 pages x 1 copy · B&W · one side', 'TOTAL PAID', '₹8', 'pay_Q1w2', 'not a tax invoice']) assert.ok(t.includes(s), s);
  const c = textOf(receiptTree({ jobs: [job({ razorpay_payment_id: 'counter' })], shop: 'S', counter: 'collected', logo: 'data:,' }));
  assert.ok(c.includes('At the counter')); assert.ok(!c.includes('Payment ID')); assert.ok(c.includes('Collected. Thank you!'));
});
