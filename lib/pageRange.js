// "Print only some pages" (WhatsApp print form): reads what the customer typed, such as "2-5",
// "1, 3, 7" or "1 to 3, 8-10", and makes a PDF with just those pages. Used only for a single PDF.

const MAX_TEXT = 100;

/** Page numbers (1-based, in order, no repeats) for `text` in a file of `total` pages,
 *  or { error } in words a customer understands. An empty text means every page. */
export function parsePageRange(text, total) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || t === 'all' || t === 'all pages') return { pages: null };
  if (t.length > MAX_TEXT) return { error: 'Please type fewer pages, for example 2-5 or 1, 3, 7.' };
  const parts = t.replace(/[–—]/g, '-').replace(/\s+to\s+/g, '-').replace(/\band\b/g, ',').split(/[,;\s]+/).filter(Boolean);
  const set = new Set();
  for (const p of parts) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(p);
    if (!m) return { error: 'Please type pages like 2-5 or 1, 3, 7.' };
    let a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
    if (a > b) [a, b] = [b, a];
    if (a < 1) return { error: 'Page numbers start at 1.' };
    if (b > total) return { error: `This file has ${total} page${total === 1 ? '' : 's'}, so page ${b} isn't there.`, outOfRange: true };
    for (let i = a; i <= b; i++) set.add(i);
  }
  if (!set.size) return { pages: null };
  const pages = [...set].sort((x, y) => x - y);
  return { pages: pages.length === total ? null : pages };
}

/** Short label for the chosen pages: [2,3,4,5,8] -> "2-5, 8". */
export function pagesLabel(pages) {
  const out = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > i ? `${pages[i]}-${pages[j]}` : `${pages[i]}`);
    i = j;
  }
  return out.join(', ');
}

/** A new PDF holding only `pages` (1-based) of `buffer`. */
export async function pickPdfPages(buffer, pages) {
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  const src = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p - 1));
  for (const pg of copied) out.addPage(pg);
  return Buffer.from(await out.save());
}
