import { test } from 'node:test';
import assert from 'node:assert/strict';
import { printKind } from '../lib/printing/kind.js';
import { canRoutePrinters } from '../lib/plans.js';

test('photo tools go to the photo printer, even when colour', () => {
  assert.equal(printKind({ service_id: 'tool-passport-photo', color_mode: 'color' }), 'photo');
  assert.equal(printKind({ service_id: 'tool-photo-collage', color_mode: 'bw' }), 'photo');
});
test('ID card copies and normal prints go by colour', () => {
  assert.equal(printKind({ service_id: 'tool-idcard', color_mode: 'color' }), 'color');
  assert.equal(printKind({ service_id: null, color_mode: 'bw' }), 'bw');
  assert.equal(printKind({ color_mode: null }), 'bw');
});
test('several printers only on plans with more than one printer', () => {
  assert.equal(canRoutePrinters({ plan: 'pro' }), true);
  assert.equal(canRoutePrinters({ plan: 'starter' }), false);
  assert.equal(canRoutePrinters({ plan: 'm_pro' }), false);
  assert.equal(canRoutePrinters({ plan: 'starter', acct_type: 'owner' }), true);
  assert.equal(canRoutePrinters({ plan: null }), true);
});
