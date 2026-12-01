import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The browser file is a plain ES module with a .js name; copy it to .mjs so Node loads it as one.
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'collage-')), 'geom.mjs');
fs.copyFileSync(new URL('../public/collage-geom.js', import.meta.url), tmp);
const G = await import(pathToFileURL(tmp).href);

for (const per of [9, 6, 4, 2]) for (const shape of ['fill', 'square', 'wide', 'tall']) for (const gap of Object.keys(G.GAPS)) for (const title of [false, true]) {
  test(`layout ${per} ${shape} ${gap} title=${title}`, () => {
    const { cells } = G.collageCells(per, shape, G.GAPS[gap], title);
    const L = G.LAYOUTS[per];
    assert.equal(cells.length, L.cols * L.rows);
    const { w: W, h: H, margin, titleH } = G.SHEET;
    const top = margin + (title ? titleH : 0);
    for (const c of cells) {
      assert.ok(c.x >= margin && c.x + c.w <= W - margin, 'inside side margins');
      assert.ok(c.y >= top && c.y + c.h <= H - margin, 'inside top/bottom margins');
      assert.equal(c.w, cells[0].w); assert.equal(c.h, cells[0].h);
    }
    const left = cells[0].x - margin, right = W - margin - (cells[L.cols - 1].x + cells[0].w);
    assert.ok(Math.abs(left - right) <= 1, 'centred left/right');
    const gapX = L.cols > 1 ? cells[1].x - (cells[0].x + cells[0].w) : G.GAPS[gap];
    assert.equal(gapX, G.GAPS[gap]);
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i], b = cells[j];
      assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'no overlap');
    }
  });
}

test('nine photos in a 3x3 are equal rows and columns', () => {
  const { cells } = G.collageCells(9, 'tall', G.GAPS.normal, false);
  assert.equal(new Set(cells.map(c => c.x)).size, 3);
  assert.equal(new Set(cells.map(c => c.y)).size, 3);
});
test('auto shape follows the photos', () => {
  assert.equal(G.pickShape([{ w: 4000, h: 3000 }, { w: 4000, h: 3000 }, { w: 3000, h: 4000 }]), 'square');
  assert.equal(G.pickShape([{ w: 3000, h: 4000 }, { w: 3000, h: 4000 }, { w: 4000, h: 3000 }]), 'tall');
  assert.equal(G.pickShape([{ w: 1000, h: 1000 }]), 'square');
  assert.equal(G.pickShape([]), 'fill');
});
test('fill crops the middle, whole keeps every pixel', () => {
  const cell = { x: 10, y: 20, w: 300, h: 300 };
  const f = G.placePhoto(4000, 3000, cell, 'fill');
  assert.equal(f.sh, 3000); assert.equal(f.sw, 3000); assert.equal(f.sx, 500);
  const w = G.placePhoto(4000, 3000, cell, 'whole');
  assert.equal(w.sw, 4000); assert.equal(w.dw, 300); assert.equal(w.dh, 225); assert.equal(w.dy, 20 + 37.5);
});
