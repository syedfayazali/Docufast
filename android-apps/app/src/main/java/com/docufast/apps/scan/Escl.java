package com.docufast.apps.scan;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * One network scanner reached over eSCL ("AirScan", "Mopria scan"): most printers with a scanner
 * since about 2015 (HP Smart Tank / DeskJet / LaserJet, Canon PIXMA, Epson EcoTank, Brother...).
 * Asks what it supports, scans one page from the glass, returns it as a JPEG. Plain Java (no Android),
 * so it is tested on a computer against a fake scanner (android-apps/test).
 */
public final class Escl {
    public final String base;     // http://host:port/eSCL (no slash at the end)

    public Escl(String host, int port, String root) {
        String r = root == null || root.isEmpty() ? "eSCL" : root.replaceAll("^/+|/+$", "");
        this.base = "http://" + host + ":" + port + "/" + r;
    }

    public static final class Caps {
        public String name = "Scanner", version = "2.6";
        public boolean color, gray, jpeg, pdf, platen, adf;
        public int maxWidth = 2550, maxHeight = 3508;   // 300ths of an inch (A4 is 2480 x 3508)
        public final List<Integer> resolutions = new ArrayList<>();
        public boolean usable() { return platen && (jpeg || pdf); }
        /** The resolution closest to the one asked for (the scanner refuses others). */
        public int pick(int want) {
            int best = 0;
            for (int r : resolutions) if (best == 0 || Math.abs(r - want) < Math.abs(best - want)) best = r;
            return best == 0 ? want : best;
        }
    }

    public Caps caps() throws Exception {
        String x = new String(http("GET", base + "/ScannerCapabilities", null, 8000, 15000).body, StandardCharsets.UTF_8);
        Caps c = new Caps();
        String mm = tag(x, "MakeAndModel");
        if (mm != null && !mm.trim().isEmpty()) c.name = mm.trim();
        String v = tag(x, "Version");
        if (v != null && v.trim().matches("[0-9.]{1,6}")) c.version = v.trim();
        String platen = section(x, "Platen");
        c.platen = platen != null;
        c.adf = section(x, "Adf") != null;
        String src = platen != null ? platen : x;
        for (String m : all(src, "ColorMode")) { if (m.startsWith("RGB")) c.color = true; if (m.startsWith("Grayscale")) c.gray = true; }
        for (String f : all(src, "DocumentFormat")) { f = f.toLowerCase(); if (f.contains("jpeg")) c.jpeg = true; if (f.contains("pdf")) c.pdf = true; }
        for (String f : all(src, "DocumentFormatExt")) { f = f.toLowerCase(); if (f.contains("jpeg")) c.jpeg = true; if (f.contains("pdf")) c.pdf = true; }
        for (String r : all(src, "XResolution")) { try { int n = Integer.parseInt(r.trim()); if (n >= 75 && n <= 1200 && !c.resolutions.contains(n)) c.resolutions.add(n); } catch (Exception ignored) { } }
        try { c.maxWidth = Integer.parseInt(tag(src, "MaxWidth").trim()); } catch (Exception ignored) { }
        try { c.maxHeight = Integer.parseInt(tag(src, "MaxHeight").trim()); } catch (Exception ignored) { }
        return c;
    }

    /** Idle | Processing | Testing | Stopped | Down (or null). */
    public String state() {
        try { return tag(new String(http("GET", base + "/ScannerStatus", null, 5000, 8000).body, StandardCharsets.UTF_8), "State"); }
        catch (Exception e) { return null; }
    }

    /** Scans the page on the glass: A4 (or the glass size if smaller), as JPEG. */
    public byte[] scanPage(Caps c, boolean color, int dpi) throws Exception {
        return scanPages(c, color, dpi, false).get(0);
    }

    /** Glass: one page. Feeder: every page in the document feeder (up to 50), in order. */
    public List<byte[]> scanPages(Caps c, boolean color, int dpi, boolean feeder) throws Exception {
        if (feeder && !c.adf) throw new Exception("This scanner has no document feeder.");
        if (!feeder && !c.platen) throw new Exception("This scanner has no glass (flatbed).");
        if (!c.jpeg) throw new Exception("This scanner can't send photos (JPEG).");
        int res = c.pick(dpi);
        String mode = color && c.color ? "RGB24" : "Grayscale8";
        int w = Math.min(2480, c.maxWidth), h = Math.min(3508, c.maxHeight);
        String src = feeder ? "Feeder" : "Platen";
        String xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
            + "<scan:ScanSettings xmlns:scan=\"http://schemas.hp.com/imaging/escl/2011/05/03\" xmlns:pwg=\"http://www.pwg.org/schemas/2010/12/sm\">"
            + "<pwg:Version>" + c.version + "</pwg:Version>"
            + "<scan:Intent>Document</scan:Intent>"
            + "<pwg:ScanRegions><pwg:ScanRegion><pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits>"
            + "<pwg:XOffset>0</pwg:XOffset><pwg:YOffset>0</pwg:YOffset><pwg:Width>" + w + "</pwg:Width><pwg:Height>" + h + "</pwg:Height></pwg:ScanRegion></pwg:ScanRegions>"
            + "<pwg:InputSource>" + src + "</pwg:InputSource>"
            + "<scan:ColorMode>" + mode + "</scan:ColorMode>"
            + "<scan:XResolution>" + res + "</scan:XResolution><scan:YResolution>" + res + "</scan:YResolution>"
            + "<pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat><scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>"
            + "</scan:ScanSettings>";
        Resp r = http("POST", base + "/ScanJobs", xml.getBytes(StandardCharsets.UTF_8), 8000, 30000);
        if (r.code == 503) throw new Exception("The scanner is busy. Try again in a moment.");
        if (r.code == 409 && feeder) throw new Exception("No pages in the feeder. Put the pages in the document feeder, face up.");
        if (r.code != 201 || r.location == null) throw new Exception("The scanner did not start (" + r.code + ").");
        String job = r.location.startsWith("http") ? r.location : base.substring(0, base.indexOf('/', 8)) + (r.location.startsWith("/") ? "" : "/") + r.location;
        List<byte[]> pages = new ArrayList<>();
        try {
            // Each page comes when the scanner has read it (10-40 s). 503 = not ready yet, 404 = no more pages.
            long until = System.currentTimeMillis() + 90000;
            while (pages.size() < 50) {
                Resp d = http("GET", job + "/NextDocument", null, 8000, 90000);
                if (d.code == 200 && d.body.length > 0) { pages.add(d.body); until = System.currentTimeMillis() + 90000; if (!feeder) break; continue; }
                if (d.code == 404 && !pages.isEmpty()) break;
                if (d.code != 503 || System.currentTimeMillis() > until) {
                    throw new Exception(d.code == 404 ? (feeder ? "No pages came from the feeder. Put the pages in face up." : "The scanner sent no page. Is the lid closed and a page on the glass?") : "The scanner stopped (" + d.code + ").");
                }
                Thread.sleep(1500);
            }
            return pages;
        } finally {
            try { http("DELETE", job, null, 4000, 4000); } catch (Exception ignored) { }
        }
    }

    // ---- HTTP + tiny XML helpers (the eSCL documents are simple, no parser needed) ----
    static final class Resp { int code; byte[] body = new byte[0]; String location; }
    static Resp http(String method, String url, byte[] body, int connect, int read) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setConnectTimeout(connect); c.setReadTimeout(read);
            c.setRequestMethod(method);
            c.setInstanceFollowRedirects(false);
            if (body != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "text/xml");
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream o = c.getOutputStream()) { o.write(body); }
            }
            Resp r = new Resp();
            r.code = c.getResponseCode();
            r.location = c.getHeaderField("Location");
            InputStream in = r.code < 400 ? c.getInputStream() : c.getErrorStream();
            if (in != null) try (InputStream i = in) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[64 * 1024]; int n; long total = 0;
                while ((n = i.read(buf)) > 0) { total += n; if (total > 40L * 1024 * 1024) throw new Exception("Page too large"); out.write(buf, 0, n); }
                r.body = out.toByteArray();
            }
            return r;
        } finally { c.disconnect(); }
    }
    private static final String NS = "(?:[A-Za-z0-9]+:)?";
    static String tag(String x, String name) {
        Matcher m = Pattern.compile("<" + NS + name + "(?:\\s[^>]*)?>([^<]*)</" + NS + name + ">").matcher(x);
        return m.find() ? m.group(1) : null;
    }
    static List<String> all(String x, String name) {
        List<String> out = new ArrayList<>();
        Matcher m = Pattern.compile("<" + NS + name + "(?:\\s[^>]*)?>([^<]*)</" + NS + name + ">").matcher(x);
        while (m.find()) out.add(m.group(1).trim());
        return out;
    }
    static String section(String x, String name) {
        Matcher m = Pattern.compile("<" + NS + name + "(?:\\s[^>]*)?>(.*?)</" + NS + name + ">", Pattern.DOTALL).matcher(x);
        return m.find() ? m.group(1) : null;
    }
}
