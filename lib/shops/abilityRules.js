// Pure rules for what a shop can print (no database), shared by the server and the tests.
export const CAP_CHOICES = ['auto', 'yes', 'no'];
// Both sides only: 'hand' = the printer prints one side, and staff turn the sheets by hand for the backs.
export const DUPLEX_CHOICES = [...CAP_CHOICES, 'hand'];

const decide = (choice, detected) => (choice === 'yes' ? true : choice === 'no' ? false : detected !== false);

/** row: a shop row with cap_color, cap_duplex and (optionally) det_color, det_duplex. */
export function abilitiesOf(row) {
  if (!row) return { color: true, duplex: true, hand: false, papers: [] };
  const hand = row.cap_duplex === 'hand';
  const papers = Array.isArray(row.det_papers) ? row.det_papers.filter((x) => x === 'legal' || x === 'a3') : [];
  return { color: decide(row.cap_color, row.det_color), duplex: hand || decide(row.cap_duplex, row.det_duplex), hand, papers };
}

/** The PC app's report for one printer: { color, duplex } each true / false / null. */
export function cleanCaps(c) {
  if (!c || typeof c !== 'object') return null;
  const b = (v) => (v === true || v === false ? v : null);
  const out = { color: b(c.color), duplex: b(c.duplex), glossy: c.glossy === true };   // glossy: a glossy photo printer is set up
  // papers: paper sizes besides A4 that a printer takes (PC app 2.4+ from Windows, DF Shop 1.7+ from the
  // Wi-Fi printer). Legal and A3 orders are offered only where a device has reported them.
  if (Array.isArray(c.papers)) out.papers = [...new Set(c.papers.filter((x) => x === 'legal' || x === 'a3'))];
  // scanner: the scanner Windows has on this PC, so DF Shop phones can scan with it ({name, feeder}).
  if (c.scanner && typeof c.scanner === 'object' && typeof c.scanner.name === 'string') {
    out.scanner = { name: c.scanner.name.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 80) || 'Scanner', feeder: c.scanner.feeder === true };
  }
  return out;
}

/** User-facing refusal when an order asks for something the shop cannot print, else null. */
export function abilityProblem(ab, { colorMode, duplex }) {
  if (colorMode === 'color' && !ab.color) return 'This shop prints black & white only. Please choose Black & white.';
  if (duplex && !ab.duplex) return 'This shop prints on one side only. Please choose Single-sided.';
  return null;
}
