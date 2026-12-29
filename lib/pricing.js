import { randomInt } from 'crypto';

export const RATES = { bw: 200, color: 800 }; // default paise per page

// A shop's price list, in paise per page. duplexBw / duplexColor are optional
// double-sided prices (null = same as single-sided). glossy: price per page on glossy photo
// paper (null = the shop does not offer glossy paper). Glossy is always one-sided.
// spiral: paise per book, laminate: paise per sheet (null = the shop does not offer it).
// scan: paise per scanned page (null = the shop does not scan for customers).
// spiralMaxSheets: most sheets in one book (bigger orders are split into more books).
// finishMinutes: extra minutes binding/lamination adds, shown to customers.
// staple: paise per stapled set (one per copy), fileCover: paise per file cover (one per copy),
// hardBind: paise per hard-bound book (one per copy), hardMinutes: how long hard binding takes, shown
// to customers (null = not offered for each price).
// Other paper, per printed side (null = not offered): bond / bondColor (thick A4 bond paper),
// legalBw / legalColor (Legal, 8.5 x 14 in), a3Bw / a3Color (A3). Legal and A3 are offered only where a
// shop device reports that size. Special paper waits until staff load it, like glossy.
// handOrder / handTurn: how this shop's one-side printer takes the turned stack for the back sides
// ("both sides by hand"): backs in 'reverse' (default) or 'normal' order, and turned upside down or not.
export const DEFAULT_PRICES = { bw: RATES.bw, color: RATES.color, duplexBw: null, duplexColor: null, glossy: null, spiral: null, laminate: null, scan: null, spiralMaxSheets: 100, finishMinutes: 15, staple: null, fileCover: null, hardBind: null, hardMinutes: 1440, bond: null, bondColor: null, legalBw: null, legalColor: null, a3Bw: null, a3Color: null, handOrder: 'reverse', handTurn: false };
// Paper the customer can choose besides normal A4 (glossy is the photo paper, see pricePerPage).
export const PAPERS = ['bond', 'legal', 'a3'];
export const PAPER_NAMES = { glossy: 'Glossy photo paper', bond: 'Bond paper', legal: 'Legal size', a3: 'A3 size' };
// The price keys of a paper: [B&W, colour].
export const PAPER_PRICE_KEYS = { bond: ['bond', 'bondColor'], legal: ['legalBw', 'legalColor'], a3: ['a3Bw', 'a3Color'] };
export const cleanPaper = (p) => (p === 'glossy' || PAPERS.includes(p) ? p : null);
// Most sheets one staple holds; thicker sets need spiral or hard binding.
export const STAPLE_MAX_SHEETS = 50;
// Hard-binding cover colours the customer can pick.
export const HARD_COLOURS = ['navy', 'black', 'maroon', 'green', 'brown'];
const MAX_PAISE = 100000; // ₹1000 per page — a typo guard, not a business rule

function cleanPaise(v, fallback, allowNull) {
  if (v === null || v === undefined || v === '') return allowNull ? null : fallback;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > MAX_PAISE) return allowNull ? null : fallback;
  return n;
}
// Always returns a complete, valid price list (bad or missing values fall back).
export function normalizePrices(p) {
  const x = p && typeof p === 'object' ? p : {};
  return {
    bw: cleanPaise(x.bw, DEFAULT_PRICES.bw, false),
    color: cleanPaise(x.color, DEFAULT_PRICES.color, false),
    duplexBw: cleanPaise(x.duplexBw, null, true),
    duplexColor: cleanPaise(x.duplexColor, null, true),
    glossy: cleanPaise(x.glossy, null, true),
    spiral: cleanPaise(x.spiral, null, true),
    laminate: cleanPaise(x.laminate, null, true),
    scan: cleanPaise(x.scan, null, true),
    spiralMaxSheets: cleanInt(x.spiralMaxSheets, DEFAULT_PRICES.spiralMaxSheets, 10, 500),
    finishMinutes: cleanInt(x.finishMinutes, DEFAULT_PRICES.finishMinutes, 0, 600),
    staple: cleanPaise(x.staple, null, true),
    fileCover: cleanPaise(x.fileCover, null, true),
    hardBind: cleanPaise(x.hardBind, null, true),
    hardMinutes: cleanInt(x.hardMinutes, DEFAULT_PRICES.hardMinutes, 0, 10080),
    bond: cleanPaise(x.bond, null, true),
    bondColor: cleanPaise(x.bondColor, null, true),
    legalBw: cleanPaise(x.legalBw, null, true),
    legalColor: cleanPaise(x.legalColor, null, true),
    a3Bw: cleanPaise(x.a3Bw, null, true),
    a3Color: cleanPaise(x.a3Color, null, true),
    handOrder: x.handOrder === 'normal' ? 'normal' : 'reverse',
    handTurn: x.handTurn === true,
  };
}
function cleanInt(v, fallback, min, max) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}
const PRICE_NAMES = { bw: 'Black & white', color: 'Colour', duplexBw: 'Double-sided B&W', duplexColor: 'Double-sided colour', glossy: 'Glossy paper', spiral: 'Spiral binding', laminate: 'Lamination', scan: 'Scanning', staple: 'Stapling', fileCover: 'File cover', hardBind: 'Hard binding', bond: 'Bond paper B&W', bondColor: 'Bond paper colour', legalBw: 'Legal B&W', legalColor: 'Legal colour', a3Bw: 'A3 B&W', a3Color: 'A3 colour' };
// Strict version for owner input: throws on an out-of-range value.
export function validatePrices(p) {
  for (const k of ['bw', 'color']) {
    const n = Number(p?.[k]);
    if (!Number.isFinite(n) || n < 1 || n > MAX_PAISE) throw new Error(`${k} price must be between ₹0.01 and ₹${MAX_PAISE / 100}`);
  }
  for (const k of ['duplexBw', 'duplexColor', 'glossy', 'spiral', 'laminate', 'scan', 'staple', 'fileCover', 'hardBind', 'bond', 'bondColor', 'legalBw', 'legalColor', 'a3Bw', 'a3Color']) {
    const v = p?.[k];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 1 || n > MAX_PAISE) throw new Error(`${PRICE_NAMES[k] || k} price must be between ₹0.01 and ₹${MAX_PAISE / 100}`);
  }
  return normalizePrices(p);
}
export function pricePerPage(prices, mode, duplex, paper) {
  const p = normalizePrices(prices);
  if (paper === 'glossy' && p.glossy) return p.glossy;
  if (PAPER_PRICE_KEYS[paper]) {
    const [kb, kc] = PAPER_PRICE_KEYS[paper];
    const v = mode === 'color' ? p[kc] : p[kb];
    if (v) return v;
  }
  const single = mode === 'color' ? p.color : p.bw;
  const dbl = mode === 'color' ? p.duplexColor : p.duplexBw;
  return duplex && dbl ? dbl : single;
}
// Can this shop print this paper and colour? -> null when fine, else the customer-facing reason.
export function paperProblem(prices, paper, mode, papersSeen = null) {
  if (!paper || paper === 'glossy') return null;
  const p = normalizePrices(prices);
  const keys = PAPER_PRICE_KEYS[paper];
  if (!keys) return 'Please choose a paper this shop offers.';
  const name = PAPER_NAMES[paper];
  if (!p[keys[0]] && !p[keys[1]]) return `This shop does not offer ${name.toLowerCase()}. Please choose normal paper.`;
  if (mode === 'color' && !p[keys[1]]) return `This shop prints ${name.toLowerCase()} in black & white only. Please choose Black & white or normal paper.`;
  if (mode !== 'color' && !p[keys[0]]) return `This shop prints ${name.toLowerCase()} in colour only. Please choose Colour or normal paper.`;
  // Legal and A3 need a printer that takes that size (reported by the shop's PC app or DF Shop phone).
  if ((paper === 'legal' || paper === 'a3') && papersSeen && !papersSeen.includes(paper)) return `This shop's printer can't take ${name.toLowerCase()} right now. Please choose normal paper.`;
  return null;
}
// Billing: double-sided is charged per PAGE of the document at the double rate.
export function calcAmount(prices, { mode, duplex, pages, copies, paper }) {
  return pricePerPage(prices, mode, duplex, paper) * pages * copies;
}

// Finishing for one file. Sheets per copy: double-sided prints use half the sheets (glossy is
// one-sided). Spiral: one book per copy, more if a copy has more sheets than one book holds.
// Lamination: every sheet of every copy. Staple: one set per copy (2 to 50 sheets). File cover: one
// per copy. Hard binding: one book per copy. Only one binding per file (staple, spiral or hard).
// A booklet is folded and stapled in the middle by the shop, at no extra charge.
// -> { books, sheets, staples, covers, hard, booklet, amount, error }
export function cleanFinishing(f) {
  if (!f || typeof f !== 'object') return null;
  const out = {
    spiral: !!f.spiral, laminate: !!f.laminate, staple: !!f.staple, cover: !!f.cover, hard: !!f.hard,
    hardColour: HARD_COLOURS.includes(f.hardColour) ? f.hardColour : null,
    hardWords: typeof f.hardWords === 'string' ? f.hardWords.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 60) || null : null,
  };
  if (out.hard && !out.hardColour) out.hardColour = HARD_COLOURS[0];
  if (!out.hard) { out.hardColour = null; out.hardWords = null; }
  return out.spiral || out.laminate || out.staple || out.cover || out.hard ? out : null;
}
export function calcFinishing(prices, { duplex, pages, copies, paper, finishing, booklet }) {
  const p = normalizePrices(prices);
  const want = finishing && typeof finishing === 'object' ? finishing : {};
  const out = { books: 0, sheets: 0, staples: 0, covers: 0, hard: 0, booklet: booklet ? copies : 0, amount: 0, error: null };
  if (!want.spiral && !want.laminate && !want.staple && !want.cover && !want.hard) return out;
  const perCopy = duplex && paper !== 'glossy' ? Math.ceil(pages / 2) : pages;
  if ([want.spiral, want.staple, want.hard].filter(Boolean).length > 1) return { ...out, error: 'Please choose one binding: staple, spiral or hard binding.' };
  if (booklet && (want.spiral || want.staple || want.hard)) return { ...out, error: 'A booklet is folded and stapled in the middle. Please turn off the other binding.' };
  if (want.spiral) {
    if (!p.spiral) return { ...out, error: 'This shop does not offer spiral binding. Please turn it off.' };
    if (perCopy < 2) return { ...out, error: 'Spiral binding needs at least 2 sheets. Please turn it off for a one-page file.' };
    out.books = copies * Math.ceil(perCopy / p.spiralMaxSheets);
    out.amount += out.books * p.spiral;
  }
  if (want.staple) {
    if (!p.staple) return { ...out, error: 'This shop does not offer stapling. Please turn it off.' };
    if (perCopy < 2) return { ...out, error: 'A staple needs at least 2 sheets. Please turn it off for a one-page file.' };
    if (perCopy > STAPLE_MAX_SHEETS) return { ...out, error: `One staple holds up to ${STAPLE_MAX_SHEETS} sheets. Please choose spiral or hard binding instead.` };
    out.staples = copies;
    out.amount += out.staples * p.staple;
  }
  if (want.hard) {
    if (!p.hardBind) return { ...out, error: 'This shop does not offer hard binding. Please turn it off.' };
    if (perCopy < 2) return { ...out, error: 'Hard binding needs at least 2 sheets. Please turn it off for a one-page file.' };
    out.hard = copies;
    out.amount += out.hard * p.hardBind;
  }
  if (want.cover) {
    if (!p.fileCover) return { ...out, error: 'This shop does not offer file covers. Please turn it off.' };
    out.covers = copies;
    out.amount += out.covers * p.fileCover;
  }
  if (want.laminate) {
    if (!p.laminate) return { ...out, error: 'This shop does not offer lamination. Please turn it off.' };
    out.sheets = perCopy * copies;
    out.amount += out.sheets * p.laminate;
  }
  return out;
}
// What the shop has to do by hand after printing, as words for the board, the PC and the customer.
export function finishWords(f) {
  if (!f) return '';
  return [
    f.books ? `Spiral × ${f.books}` : '',
    f.hard ? `Hard bind × ${f.hard}${f.hardColour ? ` (${f.hardColour} cover${f.hardWords ? `, "${f.hardWords}"` : ''})` : ''}` : '',
    f.staples ? `Staple × ${f.staples}` : '',
    f.covers ? `File cover × ${f.covers}` : '',
    f.booklet ? `Fold and staple booklet × ${f.booklet}` : '',
    f.sheets ? `Laminate × ${f.sheets}` : '',
  ].filter(Boolean).join(' · ');
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// New order codes have 8 characters (about a million million choices), so nobody can find other
// people's orders by guessing. Older 6-character codes keep working everywhere.
export const CODE_LENGTH = 8;
export function generateCode() {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return code;
}
