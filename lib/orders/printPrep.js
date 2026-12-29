// Print additions, server side of an order: turns the customer's "More options" for one file into the
// file(s) the shop will actually print. Shared by the website's single and multi-file orders and the
// WhatsApp bot (which use createJobAndRespond / createBatchAndRespond), so all three print the same way.
//   - layout (pages to print, pages on one side, turn and fit, booklet): a new A4 PDF made on the server
//   - colour on chosen pages ("mixed"): two parts, a B&W part and a colour part, each its own print job
import crypto from 'crypto';
import { applyLayout, cleanLayout } from '@/lib/printing/layout';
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
export async function prepareFile({ filename, blobUrl, buffer, pages, colorMode, duplex, layout: rawLayout, colorPages }) {
  const isPdf = /\.pdf$/i.test(String(filename || ''));
  const layout = cleanLayout(rawLayout);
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
