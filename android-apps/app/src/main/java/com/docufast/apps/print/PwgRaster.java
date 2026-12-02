package com.docufast.apps.print;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * PWG Raster (PWG 5102.4): the page-image format IPP Everywhere / Mopria printers must accept.
 * Used when a printer can't take the PDF itself. Writes "RaS2", then for every page a
 * 1796-byte header and the pixels, run-length compressed. Plain Java, unit-tested on a computer.
 */
public final class PwgRaster {
    /** Pixels of one page, a row at a time, as 0xRRGGBB ints (white = 0xFFFFFF). */
    public interface Page {
        int width();
        int height();
        void row(int y, int[] out);
    }

    public static final int SGRAY = 18, SRGB = 19;   // ColorSpace values

    /**
     * The back of a two-sided sheet, as the printer wants it (pwg-raster-document-sheet-back):
     * "rotated" = turned 180 degrees, "flipped" = upside down (mirrored top to bottom),
     * "normal" / "manual-tumble" = as is (for long-edge binding).
     */
    public static Page backSide(Page p, String sheetBack) {
        final boolean rotate = "rotated".equals(sheetBack), flip = "flipped".equals(sheetBack);
        if (!rotate && !flip) return p;
        return new Page() {
            public int width() { return p.width(); }
            public int height() { return p.height(); }
            public void row(int y, int[] out) {
                p.row(p.height() - 1 - y, out);
                if (rotate) for (int i = 0, j = out.length - 1; i < j; i++, j--) { int t = out[i]; out[i] = out[j]; out[j] = t; }
            }
        };
    }

    private final OutputStream out;
    private final boolean color;
    private final int dpi;

    public PwgRaster(OutputStream out, boolean color, int dpi) throws IOException {
        this.out = out; this.color = color; this.dpi = dpi;
        out.write(new byte[] { 'R', 'a', 'S', '2' });
    }

    /** One side of a sheet. duplex: printing two-sided; total: total pages in the job (0 = unknown). */
    public void page(Page p, boolean duplex, int total, String pageSizeName) throws IOException {
        int w = p.width(), h = p.height();
        int bpp = color ? 3 : 1;
        out.write(header(w, h, bpp, duplex, total, pageSizeName));
        int[] cur = new int[w], next = new int[w];
        byte[] line = new byte[w * bpp];
        int y = 0;
        p.row(0, cur);
        while (y < h) {
            // count identical lines after this one (one record covers at most 256 lines)
            int repeat = 0;
            boolean nextDiffers = false;
            while (y + repeat + 1 < h && repeat < 255) {
                p.row(y + repeat + 1, next);
                if (!same(cur, next)) { nextDiffers = true; break; }
                repeat++;
            }
            out.write(repeat);
            pack(cur, line, bpp);
            writeLine(line, w, bpp);
            y += repeat + 1;
            if (y < h) {
                if (nextDiffers) { int[] t = cur; cur = next; next = t; }   // already read
                else p.row(y, cur);
            }
        }
    }

    private static boolean same(int[] a, int[] b) { for (int i = 0; i < a.length; i++) if (a[i] != b[i]) return false; return true; }

    private static void pack(int[] px, byte[] line, int bpp) {
        for (int i = 0; i < px.length; i++) {
            int c = px[i], r = (c >> 16) & 0xFF, g = (c >> 8) & 0xFF, b = c & 0xFF;
            if (bpp == 1) line[i] = (byte) ((r * 299 + g * 587 + b * 114 + 500) / 1000);
            else { line[i * 3] = (byte) r; line[i * 3 + 1] = (byte) g; line[i * 3 + 2] = (byte) b; }
        }
    }

    /** PackBits-style runs of whole pixels: 0..127 = repeat next pixel n+1 times; 129..255 = 257-n literal pixels. */
    private void writeLine(byte[] line, int w, int bpp) throws IOException {
        int x = 0;
        while (x < w) {
            int run = 1;
            while (x + run < w && run < 128 && samePixel(line, x, x + run, bpp)) run++;
            if (run > 1) {
                out.write(run - 1);
                out.write(line, x * bpp, bpp);
                x += run;
            } else {
                int start = x, n = 0;
                while (x < w && n < 128) {
                    if (x + 1 < w && samePixel(line, x, x + 1, bpp)) break;
                    x++; n++;
                }
                if (n == 0) { x = start + 1; n = 1; }      // a lone pixel right before a run
                out.write(257 - n);
                out.write(line, start * bpp, n * bpp);
            }
        }
    }
    private static boolean samePixel(byte[] l, int a, int b, int bpp) {
        for (int i = 0; i < bpp; i++) if (l[a * bpp + i] != l[b * bpp + i]) return false;
        return true;
    }

    private byte[] header(int w, int h, int bpp, boolean duplex, int total, String sizeName) {
        byte[] hd = new byte[1796];
        put(hd, 0, "PwgRaster");
        put(hd, 64, "");                       // MediaColor
        put(hd, 128, "");                      // MediaType
        u32(hd, 272, duplex ? 1 : 0);          // Duplex
        u32(hd, 276, dpi); u32(hd, 280, dpi);  // HWResolution
        u32(hd, 340, 1);                       // NumCopies (copies are a job attribute)
        u32(hd, 352, Math.round(w * 72f / dpi)); u32(hd, 356, Math.round(h * 72f / dpi)); // PageSize in points
        u32(hd, 372, w); u32(hd, 376, h);      // Width, Height in pixels
        u32(hd, 384, 8);                       // BitsPerColor
        u32(hd, 388, bpp * 8);                 // BitsPerPixel
        u32(hd, 392, w * bpp);                 // BytesPerLine
        u32(hd, 396, 0);                       // ColorOrder: chunky
        u32(hd, 400, color ? SRGB : SGRAY);    // ColorSpace
        u32(hd, 420, bpp);                     // NumColors
        u32(hd, 452, total);                   // TotalPageCount
        u32(hd, 456, 1); u32(hd, 460, 1);      // CrossFeedTransform, FeedTransform
        u32(hd, 480, 0xFFFFFF);                // AlternatePrimary
        put(hd, 1732, sizeName);               // PageSizeName
        return hd;
    }
    private static void put(byte[] b, int off, String s) { byte[] v = s.getBytes(StandardCharsets.US_ASCII); System.arraycopy(v, 0, b, off, Math.min(v.length, 63)); }
    private static void u32(byte[] b, int o, int v) { b[o] = (byte) (v >>> 24); b[o + 1] = (byte) (v >>> 16); b[o + 2] = (byte) (v >>> 8); b[o + 3] = (byte) v; }
}
