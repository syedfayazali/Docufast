// Print layout: what the customer chose under "More options" for a PDF, done on the server so every
// shop device (PC app, DF Shop phone) just receives a normal A4 PDF and prints it as it does today.
//   range   : "Pages to print" ("2-5, 9"), see lib/pageRange.js
//   nup     : pages on one side (1, 2, 4, 6, 9, 16); billed per printed side
//   fit     : 'auto' turns wide pages and fits odd sizes to A4 (A4 portrait pages are left alone),
//             'actual' prints the file exactly as it is (the job's exact_size)
//   booklet : folded A5 booklet: pages in folding order, two A5 pages on each A4 side, both sides
// Only applied when a client sends `layout` (the WhatsApp form before v4 and older pages send nothing).
import { parsePageRange, pagesLabel } from '../pageRange.js';

export const NUP_CHOICES = [1, 2, 4, 6, 9, 16];
const A4 = { w: 595.28, h: 841.89 };
const GRIDS = { 1: [[1, 1]], 2: [[1, 2], [2, 1]], 4: [[2, 2]], 6: [[2, 3], [3, 2]], 9: [[3, 3]], 16: [[4, 4]] };
const GAP = 6;          // points between pages on one side
const MARGIN = 14;      // points round the edge of the sheet (printers can't print to the edge)

/** The customer's layout choices, cleaned. Returns null when nothing differs from a normal print. */
export function cleanLayout(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const nup = NUP_CHOICES.includes(Number(raw.nup)) ? Number(raw.nup) : 1;
  const range = typeof raw.range === 'string' ? raw.range.trim().slice(0, 100) : '';
  const fit = raw.fit === 'actual' ? 'actual' : 'auto';
  const booklet = raw.booklet === true;
  return { nup: booklet ? 1 : nup, range: range || null, fit, booklet };
}

/** Words for the shop and the customer: "4 pages on one side · pages 2-5". */
export function layoutLabel(l) {
  if (!l) return '';
  return [
    l.booklet ? 'Booklet (folded A5)' : '',
    l.nup > 1 ? `${l.nup} pages on one side` : '',
    l.selected ? `pages ${l.selected}` : '',
    l.fitted ? `${l.fitted} page${l.fitted > 1 ? 's' : ''} turned or fitted to A4` : '',
  ].filter(Boolean).join(' · ');
}

// pdf-lib wants { left, bottom, right, top } for the part of a page to embed.
const bb = (b) => ({ left: b.x, bottom: b.y, right: b.x + b.width, top: b.y + b.height });
const near = (a, b) => Math.abs(a - b) / b < 0.03;
const isA4Portrait = (w, h) => near(w, A4.w) && near(h, A4.h);

// A page's visible box and its /Rotate, as the reader sees it.
function pageInfo(page) {
  let box;
  try { box = page.getCropBox(); } catch { box = null; }
  if (!box || !(box.width > 0) || !(box.height > 0)) box = page.getMediaBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const turned = rot === 90 || rot === 270;
  return { box, rot, w: turned ? box.height : box.width, h: turned ? box.width : box.height };
}

// Draws an embedded page so that it fills (w x h, already in the target's direction) at (x, y) with the
// rotation phi (counter-clockwise, multiple of 90) applied about its own corner.
function drawAt(target, emb, { x, y, w, h }, phi, sx, sy) {
  const p = ((phi % 360) + 360) % 360;
  const sw = emb.width * sx, sh = emb.height * sy;
  const at = p === 0 ? [x, y] : p === 90 ? [x + sh, y] : p === 180 ? [x + sw, y + sh] : [x, y + sw];
  target.drawPage(emb, { x: at[0], y: at[1], xScale: sx, yScale: sy, rotate: { type: 'degrees', angle: p } });
  return { w, h };
}

// Places page `info` (with embedded `emb`) centred inside the cell, as big as fits, upright,
// then the whole cell turned by `extra` degrees (counter-clockwise) when the sheet is used sideways.
function placeInCell(target, emb, info, cell, extra = 0) {
  const s = Math.min(cell.w / info.w, cell.h / info.h);
  const dw = info.w * s, dh = info.h * s;
  const phi = (360 - info.rot + extra) % 360;  // undo the page's own /Rotate (clockwise), then the sheet's turn
  drawAt(target, emb, { x: cell.x + (cell.w - dw) / 2, y: cell.y + (cell.h - dh) / 2, w: dw, h: dh }, phi, s, s);
}

// Cells for n pages on an A4 portrait side. `side` true: the sheet is read sideways (landscape), cells
// are worked out in the landscape view and turned 90 degrees onto the portrait page.
function cellsFor(n, cols, rows, side) {
  const W = side ? A4.h : A4.w, H = side ? A4.w : A4.h;
  const cw = (W - 2 * MARGIN - (cols - 1) * GAP) / cols, ch = (H - 2 * MARGIN - (rows - 1) * GAP) / rows;
  const out = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    // landscape-view rectangle (origin bottom-left, rows from the top)
    const lx = MARGIN + c * (cw + GAP), ly = H - MARGIN - (r + 1) * ch - r * GAP;
    if (!side) out.push({ x: lx, y: ly, w: cw, h: ch });
    // A point (u, v) of the landscape view lands at (A4.w - v, u) on the portrait page (turned 90° anticlockwise).
    else out.push({ x: A4.w - ly - ch, y: lx, w: ch, h: cw, lw: cw, lh: ch });
  }
  return out;
}

// Best grid and direction for pages shaped w x h: the one where each page comes out biggest.
function bestGrid(n, w, h) {
  let best = null;
  for (const [cols, rows] of GRIDS[n]) for (const side of [false, true]) {
    const cells = cellsFor(n, cols, rows, side);
    const cw = side ? cells[0].lw : cells[0].w, ch = side ? cells[0].lh : cells[0].h;
    const s = Math.min(cw / w, ch / h);
    if (!best || s > best.s + 1e-6) best = { cols, rows, side, s };
  }
  return best;
}

/**
 * Applies the layout to a PDF buffer (already unlocked).
 * -> { buffer, pages, srcPages, selected, fitted, changed } | { error, code, total }
 *    pages: printed sides in the new file (what is billed), srcPages: pages of the customer's file.
 */
export async function applyLayout(buffer, layout) {
  const { PDFDocument } = await import('@cantoo/pdf-lib');
  let src;
  try { src = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false }); }
  catch { return { error: 'We could not open this PDF to arrange its pages. Please save it again as a normal PDF, or print it as it is.', code: 'layout_failed' }; }
  const total = src.getPageCount();
  if (!total) return { error: 'This PDF has no pages.', code: 'layout_failed' };

  let picked = null;
  if (layout.range) {
    const r = parsePageRange(layout.range, total);
    if (r.error) return { error: r.error, code: 'bad_pages', total };
    picked = r.pages;   // null = every page
  }
  const idx = (picked || Array.from({ length: total }, (_, i) => i + 1)).map((p) => p - 1);
  const srcPages = src.getPages();
  const infos = idx.map((i) => pageInfo(srcPages[i]));
  const out = await PDFDocument.create();
  let fitted = 0;

  try {
    if (layout.booklet) {
      await booklet(out, src, idx, infos);
    } else if (layout.nup > 1) {
      const first = infos[0];
      const g = bestGrid(layout.nup, first.w, first.h);
      const cells = cellsFor(layout.nup, g.cols, g.rows, g.side);
      const embs = await out.embedPages(idx.map((i) => srcPages[i]), infos.map((f) => bb(f.box)));
      for (let k = 0; k < idx.length; k += layout.nup) {
        const page = out.addPage([A4.w, A4.h]);
        for (let j = 0; j < layout.nup && k + j < idx.length; j++) {
          const c = cells[j];
          const cell = g.side ? { x: c.x, y: c.y, w: c.w, h: c.h } : c;
          // Sideways sheet: fit the page into the landscape-view cell, then turn it with the sheet.
          if (g.side) {
            const f = infos[k + j];
            const s = Math.min(c.lw / f.w, c.lh / f.h);
            const dw = f.w * s, dh = f.h * s;           // in the landscape view
            // centred in the landscape cell, turned 90°: on the portrait page it is dh wide, dw high
            const x = cell.x + (cell.w - dh) / 2, y = cell.y + (cell.h - dw) / 2;
            drawAt(page, embs[k + j], { x, y, w: dh, h: dw }, (360 - f.rot + 90) % 360, s, s);
          } else placeInCell(page, embs[k + j], infos[k + j], cell, 0);
        }
      }
    } else if (layout.fit === 'auto' && infos.some((f) => !isA4Portrait(f.w, f.h))) {
      // Turn and fit: A4 portrait pages are copied as they are, anything else is fitted to A4.
      const copied = await out.copyPages(src, idx);
      for (let k = 0; k < idx.length; k++) {
        const f = infos[k];
        if (isA4Portrait(f.w, f.h)) { out.addPage(copied[k]); continue; }
        fitted++;
        const [emb] = await out.embedPages([srcPages[idx[k]]], [bb(f.box)]);
        const page = out.addPage([A4.w, A4.h]);
        const wide = f.w > f.h * 1.05;
        if (wide) {
          // Read sideways: fit into the landscape view, then turn it onto the portrait sheet.
          const s = Math.min((A4.h - 2 * MARGIN) / f.w, (A4.w - 2 * MARGIN) / f.h);
          const dw = f.w * s, dh = f.h * s;
          drawAt(page, emb, { x: (A4.w - dh) / 2, y: (A4.h - dw) / 2, w: dh, h: dw }, (360 - f.rot + 90) % 360, s, s);
        } else {
          placeInCell(page, emb, f, { x: MARGIN, y: MARGIN, w: A4.w - 2 * MARGIN, h: A4.h - 2 * MARGIN }, 0);
        }
      }
    } else if (picked) {
      const copied = await out.copyPages(src, idx);
      for (const p of copied) out.addPage(p);
    } else {
      return { buffer, pages: total, srcPages: total, selected: null, fitted: 0, changed: false };
    }
  } catch (err) {
    console.warn('applyLayout failed:', err?.message);
    return { error: 'We could not arrange the pages of this PDF. Please print it as it is, or save it again as a normal PDF.', code: 'layout_failed' };
  }
  const bytes = Buffer.from(await out.save());
  return { buffer: bytes, pages: out.getPageCount(), srcPages: total, selected: picked ? pagesLabel(picked) : null, fitted, changed: true };
}

// Booklet: pages padded to a multiple of 4, then on each A4 sheet (read sideways, folded in the middle)
// front = [last, first], back = [second, second-last] and so on. The sheet is drawn portrait for the
// printer: the front turned +90°, the back -90°, so ordinary long-edge two-sided printing comes out right.
async function booklet(out, src, idx, infos) {
  const n = Math.ceil(idx.length / 4) * 4;
  const srcPages = src.getPages();
  const embs = await out.embedPages(idx.map((i) => srcPages[i]), infos.map((f) => bb(f.box)));
  const half = { w: A4.h / 2, h: A4.w };      // one A5 page in the sideways view
  const slot = (p, leftSide, turn, page) => {
    if (p >= idx.length) return;   // a blank page at the end
    const f = infos[p], emb = embs[p];
    const m = 10;
    const s = Math.min((half.w - 2 * m) / f.w, (half.h - 2 * m) / f.h);
    const dw = f.w * s, dh = f.h * s;
    // position in the sideways view
    const lx = (leftSide ? 0 : half.w) + (half.w - dw) / 2, ly = (half.h - dh) / 2;
    if (turn === 90) {
      // (u, v) -> (A4.w - v, u)
      drawAt(page, emb, { x: A4.w - ly - dh, y: lx, w: dh, h: dw }, (360 - f.rot + 90) % 360, s, s);
    } else {
      // turned -90: (u, v) -> (v, A4.h - u)
      drawAt(page, emb, { x: ly, y: A4.h - lx - dw, w: dh, h: dw }, (360 - f.rot + 270) % 360, s, s);
    }
  };
  for (let i = 0; i < n / 4; i++) {
    const front = out.addPage([A4.w, A4.h]);
    slot(n - 1 - 2 * i, true, 90, front);
    slot(2 * i, false, 90, front);
    const back = out.addPage([A4.w, A4.h]);
    slot(2 * i + 1, true, -90, back);
    slot(n - 2 - 2 * i, false, -90, back);
  }
}
