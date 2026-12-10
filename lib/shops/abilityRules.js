// Pure rules for what a shop can print (no database), shared by the server and the tests.
export const CAP_CHOICES = ['auto', 'yes', 'no'];

const decide = (choice, detected) => (choice === 'yes' ? true : choice === 'no' ? false : detected !== false);

/** row: a shop row with cap_color, cap_duplex and (optionally) det_color, det_duplex. */
export function abilitiesOf(row) {
  if (!row) return { color: true, duplex: true };
  return { color: decide(row.cap_color, row.det_color), duplex: decide(row.cap_duplex, row.det_duplex) };
}

/** The PC app's report for one printer: { color, duplex } each true / false / null. */
export function cleanCaps(c) {
  if (!c || typeof c !== 'object') return null;
  const b = (v) => (v === true || v === false ? v : null);
  return { color: b(c.color), duplex: b(c.duplex), glossy: c.glossy === true };   // glossy: a glossy photo printer is set up
}

/** User-facing refusal when an order asks for something the shop cannot print, else null. */
export function abilityProblem(ab, { colorMode, duplex }) {
  if (colorMode === 'color' && !ab.color) return 'This shop prints black & white only. Please choose Black & white.';
  if (duplex && !ab.duplex) return 'This shop prints on one side only. Please choose Single-sided.';
  return null;
}
