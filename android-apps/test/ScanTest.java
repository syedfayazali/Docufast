import com.docufast.apps.scan.Escl;
import java.nio.file.*;

/** Scan engine tests against fake_scanner.py (run_scan_tests.sh). */
public class ScanTest {
    static int fails = 0;
    static void ok(boolean c, String what) { System.out.println((c ? "ok   " : "FAIL ") + what); if (!c) fails++; }
    static String sent(int port) throws Exception { return new String(Files.readAllBytes(Paths.get("/tmp/fs-" + port + ".xml"))); }
    public static void main(String[] a) throws Exception {
        Escl s = new Escl("127.0.0.1", 18641, "eSCL");
        Escl.Caps c = s.caps();
        ok(c.name.equals("HP Smart Tank 750 series"), "reads the model name");
        ok(c.platen && c.color && c.gray && c.jpeg && c.pdf, "glass, colour, grey, JPEG and PDF");
        ok(c.maxWidth == 2550 && c.maxHeight == 3508, "glass size");
        ok(c.pick(300) == 300 && c.pick(250) == 200 && c.pick(1000) == 600, "nearest resolution");
        ok("Idle".equals(s.state()), "scanner state");
        byte[] page = s.scanPage(c, true, 300);
        ok(page.length > 1000 && (page[0] & 0xff) == 0xff && (page[1] & 0xff) == 0xd8, "scans one JPEG page");
        String x = sent(18641);
        ok(x.contains("<scan:ColorMode>RGB24</scan:ColorMode>") && x.contains("<scan:XResolution>300</scan:XResolution>"), "asks colour at 300 dpi");
        ok(x.contains("<pwg:Width>2480</pwg:Width>") && x.contains("<pwg:Height>3508</pwg:Height>") && x.contains("Platen") && x.contains("<pwg:Version>2.63</pwg:Version>"), "A4 from the glass, in the scanner's eSCL version");
        ok(Files.exists(Paths.get("/tmp/fs-18641.deleted")), "cleans up the job");
        byte[] grey = new Escl("127.0.0.1", 18642, "/eSCL/").scanPage(new Escl("127.0.0.1", 18642, "eSCL").caps(), false, 300);
        ok(grey.length > 1000 && sent(18642).contains("Grayscale8"), "black & white, and waits while the page is not ready (503)");
        try { Escl n = new Escl("127.0.0.1", 18643, "eSCL"); n.scanPage(n.caps(), true, 300); ok(false, "no-JPEG scanner refused"); }
        catch (Exception e) { ok(e.getMessage().contains("JPEG"), "a scanner without JPEG says so"); }
        try { Escl b = new Escl("127.0.0.1", 18644, "eSCL"); b.scanPage(b.caps(), true, 300); ok(false, "busy"); }
        catch (Exception e) { ok(e.getMessage().contains("busy"), "busy scanner: try again"); }
        try { Escl e0 = new Escl("127.0.0.1", 18645, "eSCL"); e0.scanPage(e0.caps(), true, 300); ok(false, "empty"); }
        catch (Exception e) { ok(e.getMessage().contains("no page"), "no page: check the lid and glass"); }
        try { new Escl("127.0.0.1", 18649, "eSCL").caps(); ok(false, "nothing there"); }
        catch (Exception e) { ok(true, "no scanner at the address: error, no hang"); }
        Escl f = new Escl("127.0.0.1", 18646, "eSCL"); Escl.Caps fc = f.caps();
        ok(fc.adf, "sees the document feeder");
        java.util.List<byte[]> fp = f.scanPages(fc, false, 300, true);
        ok(fp.size() == 3 && sent(18646).contains("<pwg:InputSource>Feeder</pwg:InputSource>"), "feeder: all 3 pages in one go");
        try { s.scanPages(c, true, 300, true); ok(false, "no feeder"); }
        catch (Exception e) { ok(e.getMessage().contains("no document feeder"), "a scanner without a feeder says so"); }
        System.out.println(fails == 0 ? "all scan tests passed" : fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
