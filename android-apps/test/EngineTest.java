import com.docufast.apps.print.*;
import java.io.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;

/** Runs the printing engine against fake_printer.py. Exit code 0 = all passed. */
public class EngineTest {
    static int fails = 0;
    static void check(boolean ok, String what) { System.out.println((ok ? "ok   " : "FAIL ") + what); if (!ok) fails++; }

    // A test page: white, a black frame, a grey band, a red square (colour test).
    static PwgRaster.Page page(int w, int h, int seed) {
        return new PwgRaster.Page() {
            public int width() { return w; }
            public int height() { return h; }
            public void row(int y, int[] out) {
                for (int x = 0; x < w; x++) {
                    int c = 0xFFFFFF;
                    if (x < 20 || x >= w - 20 || y < 20 || y >= h - 20) c = 0x000000;
                    else if (y > h / 3 && y < h / 3 + 60) c = 0x808080;
                    else if (x > 200 + seed && x < 400 + seed && y > 200 && y < 400) c = 0xFF0000;
                    else if (y == h / 2 && x % 7 == 0) c = 0x000000;   // a dotted line (no runs)
                    out[x] = c;
                }
            }
        };
    }
    static PwgRaster.Page doubled(PwgRaster.Page p) {
        return new PwgRaster.Page() {
            public int width() { return p.width() * 2; }
            public int height() { return p.height() * 2; }
            public void row(int y, int[] out) { int[] r = new int[p.width()]; p.row(y / 2, r); for (int x = 0; x < out.length; x++) out[x] = r[x / 2]; }
        };
    }
    static String md5(PwgRaster.Page p, boolean color) throws Exception {
        MessageDigest m = MessageDigest.getInstance("MD5"); int[] row = new int[p.width()];
        for (int y = 0; y < p.height(); y++) { p.row(y, row);
            for (int c : row) { int r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
                if (color) m.update(new byte[] { (byte) r, (byte) g, (byte) b }); else m.update((byte) ((r * 299 + g * 587 + b * 114 + 500) / 1000)); } }
        StringBuilder s = new StringBuilder(); for (byte x : m.digest()) s.append(String.format("%02x", x)); return s.toString();
    }
    static List<Map<String, Object>> log(String f) throws Exception {
        String s = new String(Files.readAllBytes(Paths.get(f)));
        List<Map<String, Object>> out = new ArrayList<>();
        for (String part : s.split("\\{\"format\"")) if (part.contains("\"ok\"")) { Map<String, Object> m = new HashMap<>(); m.put("raw", part); out.add(m); }
        return out;
    }
    static String last(String f) throws Exception { List<Map<String, Object>> l = log(f); return l.isEmpty() ? "" : (String) l.get(l.size() - 1).get("raw"); }

    public static void main(String[] a) throws Exception {
        File pdf = File.createTempFile("dftest", ".pdf"); Files.write(pdf.toPath(), "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".getBytes());

        // 1. PDF printer: PDF goes as-is, copies and duplex by the printer
        IppPrinter p1 = new IppPrinter("127.0.0.1", 18631, "/ipp/print");
        IppPrinter.Caps c1 = p1.caps();
        check(c1.name.equals("Fake PDF Printer"), "reads the printer name: " + c1.name);
        check(c1.pdf() && c1.pwg() && c1.duplex && c1.color && c1.copiesMax == 99, "reads formats, duplex, colour, copies");
        check(c1.pwgDpi == 300, "prefers 300 dpi raster (offered 600 and 300): " + c1.pwgDpi);
        check(c1.status().equals("ready"), "status ready");
        IppPrinter.Plan pl1 = IppPrinter.plan(c1, "pdf", 3, false, true);
        check(!pl1.raster && pl1.format.equals("application/pdf") && pl1.copiesByPrinter == 3 && pl1.duplex && !pl1.color, "plan: PDF, printer makes 3 copies, two-sided, B&W");
        int job = p1.print(pdf, pl1, "R5MPN9");
        check(job == 42, "job accepted, id 42");
        check(p1.waitForJob(job, 10000) == null, "job finishes as printed");
        String l1 = last("/tmp/fp-pdf.json");
        check(l1.contains("\"ok\": true") && l1.contains("\"copies\": 3") && l1.contains("two-sided-long-edge") && l1.contains("monochrome"), "printer received PDF, 3 copies, two-sided, monochrome");

        // 1b. Paper sizes (DocuFast 2026-12-29+): the printer lists Legal, not A3; a Legal order says so.
        check(c1.papers().contains("legal") && !c1.papers().contains("a3"), "reads paper sizes: " + c1.papers());
        check(l1.contains("iso_a4_210x297mm"), "A4 orders ask for A4 paper");
        IppPrinter.Plan pll = IppPrinter.plan(c1, "pdf", 1, false, false, "legal");
        check(pll.media.equals("na_legal_8.5x14in") && pll.heightIn == 14f, "plan: Legal paper");
        check(p1.waitForJob(p1.print(pdf, pll, "LEGAL1"), 10000) == null && last("/tmp/fp-pdf.json").contains("na_legal_8.5x14in"), "printer received a Legal order on Legal paper");

        // 2. Raster-only printer: we draw pages; copies by us (printer allows 1)
        IppPrinter p2 = new IppPrinter("127.0.0.1", 18632, "ipp/print");
        IppPrinter.Caps c2 = p2.caps();
        IppPrinter.Plan pl2 = IppPrinter.plan(c2, "pdf", 2, true, false);
        check(pl2.raster && pl2.format.equals("image/pwg-raster") && pl2.copiesByUs == 2 && pl2.copiesByPrinter == 1 && pl2.color, "plan: raster, we repeat 2 copies, colour");
        for (boolean color : new boolean[] { false, true }) {
            int W = 2480, Hh = 3508;                                     // A4 at 300 dpi
            File ras = File.createTempFile("dftest", ".pwg");
            try (OutputStream o = new BufferedOutputStream(new FileOutputStream(ras))) {
                PwgRaster pr = new PwgRaster(o, color, 300);
                pr.page(page(W, Hh, 0), false, 2, "iso_a4_210x297mm");
                pr.page(page(W, Hh, 50), false, 2, "iso_a4_210x297mm");
            }
            IppPrinter.Plan pl = IppPrinter.plan(c2, "pdf", 1, color, false);
            p2.print(ras, pl, "TEST" + color);
            String l2 = last("/tmp/fp-pwg.json");
            check(l2.contains("\"ok\": true"), (color ? "colour" : "grey") + " raster decoded by the printer (" + ras.length() / 1024 + " KB for 2 A4 pages)");
            check(l2.contains("\"w\": 2480") && l2.contains("\"h\": 3508") && l2.contains("\"dpi\": 300") && l2.contains("iso_a4_210x297mm"), "page size, dpi and name right");
            check(l2.contains(md5(page(W, Hh, 0), color)) && l2.contains(md5(page(W, Hh, 50), color)), "every pixel of both pages arrives exactly");
        }
        // tiny and odd-sized pages (edge cases of the compression)
        for (int[] d : new int[][] { { 1, 1 }, { 3, 2 }, { 129, 3 }, { 300, 600 } }) {
            File ras = File.createTempFile("dftest", ".pwg");
            try (OutputStream o = new FileOutputStream(ras)) { new PwgRaster(o, false, 300).page(page(d[0], d[1], 0), false, 1, "iso_a4_210x297mm"); }
            p2.print(ras, IppPrinter.plan(c2, "pdf", 1, false, false), "EDGE");
            String l = last("/tmp/fp-pwg.json");
            check(l.contains("\"ok\": true") && l.contains(md5(page(d[0], d[1], 0), false)), "edge page " + d[0] + "x" + d[1] + " exact");
        }

        // 2b. Back of a two-sided sheet: rotated = 180 degrees, flipped = upside down
        PwgRaster.Page base = page(40, 30, 0);
        int[] a1 = new int[40], b1 = new int[40];
        PwgRaster.Page rot = PwgRaster.backSide(base, "rotated"), flp = PwgRaster.backSide(base, "flipped");
        boolean okR = true, okF = true;
        for (int y = 0; y < 30; y++) { base.row(29 - y, a1); rot.row(y, b1); for (int x = 0; x < 40; x++) if (b1[x] != a1[39 - x]) okR = false;
            flp.row(y, b1); for (int x = 0; x < 40; x++) if (b1[x] != a1[x]) okF = false; }
        check(okR && okF && PwgRaster.backSide(base, "normal") == base, "back of sheet: rotated, flipped and normal");

        // 3. AirPrint-only laser (like HP Laser 108w): Apple Raster at 600 dpi, drawn at 300 and doubled
        IppPrinter p3 = new IppPrinter("127.0.0.1", 18633, "/ipp/print");
        IppPrinter.Caps c3 = p3.caps();
        check(c3.urf() && c3.usable() && !c3.pdf() && !c3.pwg() && c3.urfGray && !c3.urfColor && c3.urfDpi == 600, "reads AirPrint abilities: grey, 600 dpi");
        check("rotated".equals(c3.urfSheetBack), "DM3 = back of sheet rotated");
        check("ready".equals(c3.status()), "idle printer with a stale cover-open still counts as ready (HP Laser 108w)");
        IppPrinter.Caps stopped = new IppPrinter.Caps(); stopped.state = 5; stopped.reasons.add("cover-open");
        check("Printer cover is open".equals(stopped.status()), "stopped printer with cover-open is a real problem");
        IppPrinter.Caps err = new IppPrinter.Caps(); err.state = 3; err.reasons.add("media-empty-error");
        check("Out of paper".equals(err.status()), "an -error reason stops us even when idle");
        IppPrinter.Caps warn = new IppPrinter.Caps(); warn.state = 3; warn.reasons.add("toner-low-warning");
        check("ready".equals(warn.status()), "warnings don't stop printing");
        IppPrinter.Plan pl3 = IppPrinter.plan(c3, "pdf", 2, true, true);
        check(pl3.raster && pl3.format.equals("image/urf") && !pl3.color && pl3.dpi == 600 && pl3.scale == 2 && pl3.copiesByUs == 2, "plan: URF, grey (printer is mono), 600 dpi drawn at 300");
        {
            int W = 2480, Hh = 3508;
            File ras = File.createTempFile("dftest", ".urf");
            try (OutputStream o = new BufferedOutputStream(new FileOutputStream(ras))) {
                PwgRaster ur = new PwgRaster(o, false, 600, true, 2, 2);
                ur.page(page(W, Hh, 0), true, 2, "iso_a4_210x297mm");
                ur.page(PwgRaster.backSide(page(W, Hh, 50), pl3.sheetBack), true, 2, "iso_a4_210x297mm");
            }
            p3.print(ras, pl3, "URF");
            String l3 = last("/tmp/fp-urf.json");
            check(l3.contains("\"ok\": true") && l3.contains("image/urf"), "Apple Raster decoded by the printer (" + ras.length() / 1024 + " KB for 2 A4 pages at 600 dpi)");
            check(l3.contains("\"w\": 4960") && l3.contains("\"h\": 7016") && l3.contains("\"dpi\": 600") && l3.contains("\"duplex\": 3"), "600-dpi A4 size, two-sided");
            check(l3.contains(md5(doubled(page(W, Hh, 0)), false)) && l3.contains(md5(doubled(PwgRaster.backSide(page(W, Hh, 50), "rotated")), false)), "every pixel arrives exactly, doubled");
        }
        for (int[] d : new int[][] { { 1, 1 }, { 3, 2 }, { 129, 3 }, { 100, 200 } }) {
            File ras = File.createTempFile("dftest", ".urf");
            try (OutputStream o = new FileOutputStream(ras)) { new PwgRaster(o, false, 600, true, 1, 2).page(page(d[0], d[1], 0), false, 1, "x"); }
            p3.print(ras, IppPrinter.plan(c3, "pdf", 1, false, false), "EDGE");
            String l = last("/tmp/fp-urf.json");
            check(l.contains("\"ok\": true") && l.contains(md5(doubled(page(d[0], d[1], 0)), false)), "URF edge page " + d[0] + "x" + d[1] + " exact");
        }

        // 3b. Printer with nothing a phone can send: clear message naming what it takes
        IppPrinter p5 = new IppPrinter("127.0.0.1", 18635, "/ipp/print");
        try { IppPrinter.plan(p5.caps(), "pdf", 1, false, false); check(false, "unsupported printer refused"); }
        catch (IOException e) { check(e.getMessage().contains("can't print from a phone") && e.getMessage().contains("octet-stream"), "unsupported printer: " + e.getMessage()); }

        // 4. A jam: plain reason back
        IppPrinter p4 = new IppPrinter("127.0.0.1", 18634, "/ipp/print");
        int j4 = p4.print(pdf, IppPrinter.plan(p4.caps(), "pdf", 1, false, false), "JAM");
        check("Paper jam".equals(p4.waitForJob(j4, 10000)), "jam reported as: Paper jam");

        // 5. Problems in plain words
        check("Out of paper".equals(IppPrinter.problem(Arrays.asList("media-empty-error"))), "media-empty -> Out of paper");
        check(IppPrinter.problem(Arrays.asList("none", "media-low-report")) == null, "warnings are not problems");
        // 6. No printer there at all
        try { new IppPrinter("127.0.0.1", 18699, "/ipp/print").caps(); check(false, "no printer"); }
        catch (IOException e) { check(true, "no printer at that address: " + e.getClass().getSimpleName()); }

        System.out.println(fails == 0 ? "ALL PASSED" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
