// Print additions, server side of an order: turns the customer's "More options" for one file into the
// file(s) the shop will actually print. Shared by the website's single and multi-file orders and the
// WhatsApp bot (which use createJobAndRespond / createBatchAndRespond), so all three print the same way.
//   - layout (pages to print, pages on one side, turn and fit, booklet): a new A4 PDF made on the server
//   - colour on chosen pages ("mixed"): two parts, a B&W part and a colour part, each its own print job
//   - Legal or A3 paper: every side is made that size (layout.sheet)
//   - both sides by hand (hand: { order, turn, copies }) at a shop with a one-side printer: two parts,
//     the front sides and the back sides, copies written into the files; the backs wait until staff turn
//     the stack (jobs.hand_of / turned_at)
import crypto from 'crypto';
import { applyLayout, cleanLayout, splitForHand } from '@/lib/printing/layout';
import { parsePageRange, pagesLabel } from '@/lib/pageRange';
import { putPrivate } from '@/lib/privateBlob';
import { countPdfPages } from '@/lib/pagecount';

const safeName = (s) => String(s || 'file.pdf').replace(/[^\w.\-]+/g, '_').slice(-60);

/**
 * One file -> the parts to print.
 * in : { filename, blobUrl, buffer (unlocked PDF or other file), pages (its page count), colorMode, duplex, layout, colorPages }
 * out: { parts: [{ blobUrl, buffer, pages, colorMode, duplex, exactSize, layout }] } | { error, code, total }
 *   layout on a part is what goes into jobs.layout (null when the file prints as it is).
 */
export async function prepareFile({ filename, blobUrl, buffer, pages, colorMode, duplex, layout: rawLayout, colorPages, paper, hand }) {
  const isPdf = /\.pdf$/i.test(String(filename || ''));
  const sheet = paper === 'legal' || paper === 'a3' ? paper : null;
  let layout = cleanLayout(rawLayout);
  if (sheet) layout = { ...(layout || cleanLayout({})), sheet };
  if (hand && duplex) {
    if (!isPdf) return { error: 'This shop prints both sides by hand, which works for PDF files only. Please save the file as a PDF, or choose one side.' };
    if (colorMode === 'mixed') return { error: 'Colour on chosen pages prints on one side only. Please choose one side.' };
    if (layout?.booklet) return { error: 'A booklet needs a printer that prints both sides by itself, and this shop turns the sheets by hand. Please turn off Booklet.' };
    return handParts({ filename, blobUrl, buffer, pages, colorMode, layout, hand });
  }
  if (sheet && !isPdf) return { error: 'Legal and A3 paper work for PDF files only. Please save the file as a PDF, or choose normal paper.' };
  const mode = colorMode === 'color' ? 'color' : colorMode === 'mixed' ? 'mixed' : 'bw';
  const plain = [{ blobUrl, buffer, pages, colorMode: mode === 'mixed' ? 'color' : mode, duplex: !!duplex, exactSize: false, layout: null }];
  if (!isPdf) {
    if (mode === 'mixed') return { error: 'Colour on chosen pages works for PDF files only. Please choose colour or black & white.' };
    return { parts: plain };
  }
  if (!layout && mode !== 'mixed') return { parts: plain };
  const l = layout || cleanLayout({});
  if (l.booklet && mode === 'mixed') return { error: 'A booklet prints all in colour or all in black & white. Please choose one.' };

  // Colour on chosen pages: split the chosen pages (or every page) into colour pages and the rest.
  if (mode === 'mixed') {
    if (l.nup > 1) return { error: 'Colour on chosen pages prints one page on each side. Please set pages on one side to 1.' };
    if (duplex) return { error: 'Colour on chosen pages prints on one side only, so the shop can put the pages in order. Please choose one side.' };
    const all = parsePageRange(l.range || '', pages);
    if (all.error) return { error: all.error, code: 'bad_pages', total: pages };
    const chosen = all.pages || Array.from({ length: pages }, (_, i) => i + 1);
    const col = parsePageRange(String(colorPages || ''), pages);
    if (col.error) return { error: 'Colour pages: ' + col.error, code: 'bad_pages', total: pages };
    if (!col.pages) return { error: 'Type which pages should print in colour, for example 1, 5.' };
    const colourSet = new Set(col.pages.filter((p) => chosen.includes(p)));
    if (!colourSet.size) return { error: 'None of the colour pages are among the pages you chose to print.' };
    const bwPages = chosen.filter((p) => !colourSet.has(p));
    const colourLabel = pagesLabel([...colourSet]);
    const parts = [];
    for (const [m, list] of [['bw', bwPages], ['color', [...colourSet]]]) {
      if (!list.length) continue;
      const r = await make({ filename, buffer, layout: { ...l, range: pagesLabel(list) }, total: pages });
      if (r.error) return r;
      const part = r.part || { blobUrl, buffer, pages, exactSize: false, layout: {} };   // every page, as it is
      parts.push({ ...part, colorMode: m, duplex: false, layout: { ...part.layout, colourPart: m, colourPages: colourLabel } });
    }
    return { parts };
  }

  const r = await make({ filename, buffer, layout: l, total: pages });
  if (r.error) return r;
  if (!r.part) return { parts: [{ ...plain[0], exactSize: l.fit === 'actual' }] };   // nothing to change
  return { parts: [{ ...r.part, colorMode: mode, duplex: l.booklet ? true : !!duplex }] };
}

// Both sides by hand: lay out the file (if asked), then split it into front sides and back sides.
async function handParts({ filename, blobUrl, buffer, pages, colorMode, layout, hand }) {
  let src = buffer, info = null, sides = pages;
  if (layout) {
    const r = await applyLayout(buffer, layout);
    if (r.error) return { error: r.error, code: r.code, total: r.total || pages };
    if (r.changed) { src = r.buffer; sides = r.pages; info = { nup: layout.nup, selected: r.selected || undefined, ofPages: r.selected ? r.srcPages : undefined, fitted: r.fitted || undefined }; }
  }
  const copies = Math.min(50, Math.max(1, parseInt(hand.copies, 10) || 1));
  const sp = await splitForHand(src, { copies, order: hand.order, turn: hand.turn });
  if (sp.error) return { error: sp.error, code: sp.code };
  const mode = colorMode === 'color' ? 'color' : 'bw';
  const parts = [];
  for (const [role, buf, n, bill] of [['front', sp.front, sp.frontPages, sp.frontPages], ['back', sp.back, sp.backPages, sp.realBacks]]) {
    const url = await putPrivate(`layout/${crypto.randomUUID()}-${role}-${safeName(filename)}`, buf, 'application/pdf');
    if (!url) return { error: 'Secure storage is not set up, so printing both sides by hand is not available right now. Please choose one side.', code: 'storage' };
    parts.push({
      blobUrl: url, buffer: buf, pages: n, colorMode: mode, duplex: false, exactSize: layout?.fit === 'actual',
      copies: 1, billPages: bill, billDuplex: true, finPages: sides, finCopies: copies, handRole: role,
      layout: { ...(info || {}), handPart: role, handCopies: copies, handSides: sides },
    });
  }
  return { parts, hand: true };
}

// Runs the layout and stores the new file. -> { part } | { part: null } (unchanged) | { error, code, total }
async function make({ filename, buffer, layout, total }) {
  const r = await applyLayout(buffer, layout);
  if (r.error) return { error: r.error, code: r.code, total: r.total || total };
  if (!r.changed) return { part: null };
  const pages = (await countPdfPages(r.buffer)) || r.pages;
  const url = await putPrivate(`layout/${crypto.randomUUID()}-${safeName(filename)}`, r.buffer, 'application/pdf');
  if (!url) return { error: 'Secure storage is not set up, so these print options are not available right now. Please print the file as it is.', code: 'storage' };
  return {
    part: {
      blobUrl: url, buffer: r.buffer, pages, exactSize: false,
      layout: { nup: layout.nup, booklet: layout.booklet || undefined, selected: r.selected || undefined, ofPages: r.selected ? r.srcPages : undefined, fitted: r.fitted || undefined },
    },
  };
}
