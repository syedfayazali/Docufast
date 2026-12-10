import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abilitiesOf, abilityProblem, cleanCaps } from '../lib/shops/abilityRules.js';

test('auto follows what the printer reported; unknown means allowed', () => {
  assert.deepEqual(abilitiesOf({ cap_color: 'auto', cap_duplex: 'auto', det_color: false, det_duplex: true }), { color: false, duplex: true });
  assert.deepEqual(abilitiesOf({ cap_color: 'auto', cap_duplex: 'auto', det_color: null, det_duplex: null }), { color: true, duplex: true });
});
test('the owner choice wins over detection', () => {
  assert.deepEqual(abilitiesOf({ cap_color: 'yes', cap_duplex: 'no', det_color: false, det_duplex: true }), { color: true, duplex: false });
});
test('orders asking for something the shop cannot do are refused', () => {
  assert.match(abilityProblem({ color: false, duplex: true }, { colorMode: 'color', duplex: false }), /black & white only/);
  assert.match(abilityProblem({ color: true, duplex: false }, { colorMode: 'bw', duplex: true }), /one side only/);
  assert.equal(abilityProblem({ color: false, duplex: false }, { colorMode: 'bw', duplex: false }), null);
});
test('printer reports are cleaned', () => {
  assert.deepEqual(cleanCaps({ color: true, duplex: 'yes' }), { color: true, duplex: null, glossy: false });
  assert.equal(cleanCaps({ glossy: true }).glossy, true);
  assert.equal(cleanCaps('x'), null);
});
