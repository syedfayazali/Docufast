// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { receiptText } from '../lib/notify/receipt.js';

const job = (o) => ({ code: 'ABC234', filename: 'notes.pdf', pages: 4, copies: 1, color_mode: 'bw', duplex: false, paper: null, amount: 800, razorpay_payment_id: 'pay_Q1w2', ...o });

test('one file: order, file line, shop, total, payment id, not a tax invoice', () => {
  const t = receiptText({ jobs: [job()], shop: 'Near Shop', paidAt: '2026-12-17T09:55:00Z' });
  assert.match(t, /Order \*ABC234\*/);
  assert.match(t, /17 Dec 2026, 3:25 PM/);
  assert.match(t, /notes\.pdf: 4 pages × 1 · B&W · one side · ₹8/);
  assert.match(t, /Collect at: Near Shop/);
  assert.match(t, /Paid online: ₹8\*/);
  assert.match(t, /Payment ID: pay_Q1w2/);
  assert.match(t, /payment receipt, not a tax invoice/);
});
test('several files and home delivery: each file, delivery fee, one total', () => {
  const t = receiptText({ jobs: [job(), job({ code: 'DEF567', filename: 'photo.jpg', pages: 1, copies: 2, color_mode: 'color', paper: 'glossy', amount: 2000 })], shop: 'Far Shop', fee: 2500 });
  assert.match(t, /\(2 files\)/);
  assert.match(t, /photo\.jpg: 1 page × 2 · Colour · glossy paper · ₹20/);
  assert.match(t, /Home delivery: ₹25/);
  assert.match(t, /Paid online: ₹53\*/);
  assert.match(t, /Printed at: Far Shop/);
  assert.match(t, /rider/);
});
test('paise shown with decimals only when needed; long lists are cut', () => {
  const many = Array.from({ length: 9 }, (_, i) => job({ code: 'C' + i, amount: 150 }));
  const t = receiptText({ jobs: many, shop: 'S' });
  assert.match(t, /₹1\.50/); assert.match(t, /and 3 more files/); assert.match(t, /Paid online: ₹13\.50/);
});
test('paid at the counter: no payment id, counter wording', () => {
  const t = receiptText({ jobs: [job({ razorpay_payment_id: 'counter' })], shop: 'Near Shop', counter: 'collected' });
  assert.match(t, /Paid at the counter: ₹8\*/); assert.doesNotMatch(t, /Payment ID/); assert.match(t, /Thank you for collecting/);
  assert.match(receiptText({ jobs: [job()], shop: 'S', counter: 'release' }), /printing now/);
});
