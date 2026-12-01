// Pure layout maths for the photo-collage sheet (no browser needed, so it can be tested).
// Units are pixels of an A4 page at 300 dpi.
export const SHEET = { w: 2480, h: 3508, margin: 150, titleH: 190 };
export const LAYOUTS = { 9: { cols: 3, rows: 3 }, 6: { cols: 2, rows: 3 }, 4: { cols: 2, rows: 2 }, 2: { cols: 1, rows: 2 } };
export const GAPS = { tight: 24, normal: 56, roomy: 100 };
const RATIO = { square: 1, wide: 4 / 3, tall: 3 / 4 };

// Chooses a cell shape from the photos themselves: mostly portrait -> tall, otherwise square (uses the page well;
// the customer can still pick wide or fill-the-sheet by hand).
export function pickShape(dims) {
  if (!dims.length) return 'fill';
  let port = 0;
  for (const d of dims) if (d.w / d.h < 0.87) port++;
  if (port > dims.length / 2) return 'tall';
  return 'square';
}

// Every cell of the full grid (so a half-empty last sheet keeps the same alignment).
export function collageCells(perSheet, shape, gap, hasTitle) {
  const L = LAYOUTS[perSheet] || LAYOUTS[9];
  const { w: W, h: H, margin, titleH } = SHEET;
  const top = margin + (hasTitle ? titleH : 0);
  const aw = W - 2 * margin, ah = H - margin - top;
  const maxW = (aw - (L.cols - 1) * gap) / L.cols, maxH = (ah - (L.rows - 1) * gap) / L.rows;
  const r = RATIO[shape] || maxW / maxH;
  let cw, ch;
  if (maxW / maxH > r) { ch = maxH; cw = ch * r; } else { cw = maxW; ch = cw / r; }
  cw = Math.floor(cw); ch = Math.floor(ch);
  const gw = L.cols * cw + (L.cols - 1) * gap, gh = L.rows * ch + (L.rows - 1) * gap;
  const ox = Math.round(margin + (aw - gw) / 2), oy = Math.round(top + (ah - gh) / 2);
  const cells = [];
  for (let i = 0; i < L.cols * L.rows; i++) cells.push({ x: ox + (i % L.cols) * (cw + gap), y: oy + Math.floor(i / L.cols) * (ch + gap), w: cw, h: ch });
  return { cells, titleY: margin + 110 };
}

// How the photo is placed inside its cell: "fill" crops the middle, "whole" shows all of it.
export function placePhoto(sw, sh, cell, fit) {
  if (fit === 'whole') {
    const k = Math.min(cell.w / sw, cell.h / sh), w = sw * k, h = sh * k;
    return { sx: 0, sy: 0, sw, sh, dx: cell.x + (cell.w - w) / 2, dy: cell.y + (cell.h - h) / 2, dw: w, dh: h };
  }
  const ratio = cell.w / cell.h;
  let cw = sw, ch = sh;
  if (sw / sh > ratio) cw = sh * ratio; else ch = sw / ratio;
  return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch, dx: cell.x, dy: cell.y, dw: cell.w, dh: cell.h };
}
