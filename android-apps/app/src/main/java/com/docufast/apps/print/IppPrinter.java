package com.docufast.apps.print;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * One Wi-Fi printer reached over IPP (port 631). Asks what it supports, sends a document,
 * and waits for the printer to say the job finished. Plain Java (no Android).
 */
public final class IppPrinter {
    private static final AtomicInteger IDS = new AtomicInteger(1);
    public final String host;
    public final int port;
    public final String path;

    public IppPrinter(String host, int port, String path) {
        this.host = host; this.port = port <= 0 ? 631 : port;
        this.path = path == null || path.isEmpty() ? "/ipp/print" : (path.startsWith("/") ? path : "/" + path);
    }
    public String uri() { return "ipp://" + host + ":" + port + path; }
    private String httpUrl() { return "http://" + host + ":" + port + path; }

    /** What the printer can do (the parts we use). */
    public static final class Caps {
        public String name = "Wi-Fi printer";
        public final List<String> formats = new ArrayList<>();
        public boolean pwgGray, pwgColor, duplex, color;
        public int pwgDpi = 300, copiesMax = 1, state = 3;
        public boolean urfGray, urfColor;                     // Apple Raster (AirPrint) W8 / SRGB24
        public int urfDpi = 300;
        public String urfSheetBack = "normal";   // printer-state: 3 idle, 4 printing, 5 stopped
        public String sheetBack = "normal";
        public final List<String> reasons = new ArrayList<>();
        public final List<String> media = new ArrayList<>();   // media-supported, e.g. iso_a4_210x297mm, na_legal_8.5x14in
        /** Paper sizes besides A4 this printer takes, as DocuFast names them ("legal", "a3"). */
        public List<String> papers() {
            List<String> out = new ArrayList<>();
            for (String m : media) { if (m.startsWith("na_legal_") && !out.contains("legal")) out.add("legal"); if (m.startsWith("iso_a3_") && !out.contains("a3")) out.add("a3"); }
            return out;
        }
        public boolean pdf() { return formats.contains("application/pdf"); }
        public boolean jpeg() { return formats.contains("image/jpeg"); }
        public boolean pwg() { return formats.contains("image/pwg-raster"); }
        public boolean urf() { return formats.contains("image/urf") && (urfGray || urfColor); }
        public boolean usable() { return pdf() || pwg() || urf(); }
        /** What the printer said it accepts, for messages. */
        public String formatList() { return formats.isEmpty() ? "nothing" : String.join(", ", formats); }
        /** "ready", "busy", or a plain problem such as "Out of paper". */
        /**
         * "ready", "busy", or a problem that stops printing. Some printers (HP Laser 10x) keep a stale
         * "cover-open" in their reasons while idle and printing fine, so a reason only stops us when the
         * printer itself says it is stopped, or marks the reason as an error.
         */
        public String status() {
            String p = state == 5 ? problem(reasons) : problem(errorsOnly(reasons));
            return p != null ? p : state == 5 ? "Printer stopped" : state == 4 ? "busy" : "ready";
        }
    }

    public Caps caps() throws IOException {
        Ipp.Request rq = new Ipp.Request(Ipp.GET_PRINTER_ATTRIBUTES, IDS.getAndIncrement(), uri())
                .strs(Ipp.KEYWORD, "requested-attributes", "printer-make-and-model", "printer-info", "printer-name",
                        "document-format-supported", "pwg-raster-document-type-supported", "pwg-raster-document-resolution-supported",
                        "pwg-raster-document-sheet-back", "urf-supported", "sides-supported", "print-color-mode-supported", "color-supported",
                        "copies-supported", "printer-state", "printer-state-reasons", "media-supported");
        Ipp.Response r = send(rq.bytes(), null);
        if (!r.ok()) throw new IOException("Printer refused the request (status 0x" + Integer.toHexString(r.status) + ")");
        Caps c = new Caps();
        String n = r.string("printer-make-and-model");
        if (n == null || n.isEmpty()) n = r.string("printer-info");
        if (n == null || n.isEmpty()) n = r.string("printer-name");
        if (n != null && !n.isEmpty()) c.name = n.trim();
        for (Object o : r.all("document-format-supported")) c.formats.add(String.valueOf(o).toLowerCase());
        c.pwgGray = r.has("pwg-raster-document-type-supported", "sgray_8");
        c.pwgColor = r.has("pwg-raster-document-type-supported", "srgb_8");
        List<Object> res = r.all("pwg-raster-document-resolution-supported");
        if (!res.isEmpty()) {
            c.pwgDpi = 0;
            for (Object o : res) { int d = dpi(String.valueOf(o)); if (d == 300) { c.pwgDpi = 300; break; } if (c.pwgDpi == 0 || (d > 0 && d < c.pwgDpi)) c.pwgDpi = d; }
            if (c.pwgDpi <= 0) c.pwgDpi = 300;
        }
        String sb = r.string("pwg-raster-document-sheet-back"); if (sb != null) c.sheetBack = sb;
        // urf-supported: keywords like V1.4, W8, SRGB24, RS300-600, DM1 (Apple Raster abilities)
        int urfBest = 0;
        for (Object o : r.all("urf-supported")) {
            String k = String.valueOf(o).trim().toUpperCase();
            if (k.equals("W8")) c.urfGray = true;
            else if (k.equals("SRGB24")) c.urfColor = true;
            else if (k.startsWith("RS")) {
                for (String d : k.substring(2).split("-")) {
                    int v; try { v = Integer.parseInt(d.trim()); } catch (Exception e) { continue; }
                    if (v == 300 || (urfBest != 300 && (urfBest == 0 || v < urfBest))) urfBest = v;
                }
            }
            else if (k.equals("DM2")) c.urfSheetBack = "flipped";
            else if (k.equals("DM3")) c.urfSheetBack = "rotated";
        }
        if (urfBest > 0) c.urfDpi = urfBest;
        c.duplex = r.has("sides-supported", "two-sided-long-edge");
        c.color = r.has("print-color-mode-supported", "color") || Boolean.TRUE.equals(first(r, "color-supported"));
        c.copiesMax = r.rangeMax("copies-supported", 1);
        c.state = r.integer("printer-state", 3);
        for (Object o : r.all("printer-state-reasons")) c.reasons.add(String.valueOf(o));
        for (Object o : r.all("media-supported")) c.media.add(String.valueOf(o).toLowerCase());
        return c;
    }

    /** How to print one order on this printer. */
    public static final class Plan {
        public String format;          // application/pdf, image/jpeg or image/pwg-raster
        public boolean raster;         // we draw the pages ourselves (PWG raster)
        public boolean color, duplex;
        public int copiesByPrinter;    // copies the printer makes (the "copies" attribute)
        public int copiesByUs;         // times we repeat the document ourselves
        public int dpi;                // resolution the printer gets
        public int scale = 1;          // we draw at dpi/scale and enlarge while sending
        public String sheetBack = "normal";
        public String media = "iso_a4_210x297mm";   // the order's paper (Legal and A3 orders, DocuFast 2026-12-29+)
        public float widthIn = 8.2677f, heightIn = 11.6929f;
    }
    /** kind: "pdf" or "jpeg" or "image" (other picture types). paper: the order's paper ("legal", "a3" or A4). */
    public static Plan plan(Caps c, String kind, int copies, boolean wantColor, boolean wantDuplex) throws IOException {
        return plan(c, kind, copies, wantColor, wantDuplex, null);
    }
    public static Plan plan(Caps c, String kind, int copies, boolean wantColor, boolean wantDuplex, String paper) throws IOException {
        Plan p = new Plan();
        if ("legal".equals(paper)) { p.media = "na_legal_8.5x14in"; p.widthIn = 8.5f; p.heightIn = 14f; }
        else if ("a3".equals(paper)) { p.media = "iso_a3_297x420mm"; p.widthIn = 11.6929f; p.heightIn = 16.5354f; }
        if ("pdf".equals(kind) && c.pdf()) p.format = "application/pdf";
        else if ("jpeg".equals(kind) && c.jpeg()) p.format = "image/jpeg";
        else if (c.pwg() && (c.pwgGray || c.pwgColor)) { p.format = "image/pwg-raster"; p.raster = true; }
        else if (c.urf()) { p.format = "image/urf"; p.raster = true; }
        else if (c.pdf()) p.format = "application/pdf";       // pictures go as a PDF we make
        else throw new IOException("This printer can't print from a phone. It accepts: " + c.formatList() + ".");
        boolean urf = "image/urf".equals(p.format);
        boolean rasterColor = urf ? c.urfColor : c.pwgColor, rasterGray = urf ? c.urfGray : c.pwgGray;
        p.color = wantColor && (c.color || (urf && c.urfColor)) && (!p.raster || rasterColor);
        if (p.raster && !p.color && !rasterGray) p.color = true;  // colour-only raster printer: grey pages in colour
        p.duplex = wantDuplex && c.duplex;
        int n = Math.max(1, copies);
        if (c.copiesMax >= n) { p.copiesByPrinter = n; p.copiesByUs = 1; } else { p.copiesByPrinter = 1; p.copiesByUs = n; }
        p.dpi = urf ? c.urfDpi : c.pwgDpi;
        p.sheetBack = urf ? c.urfSheetBack : c.sheetBack;
        // never draw above 300 dpi on the phone: a 600-dpi A4 page would need ~140 MB
        if (p.dpi > 300 && p.dpi % 2 == 0) p.scale = p.dpi % 300 == 0 ? p.dpi / 300 : 2;
        return p;
    }

    /** Sends the document; returns the printer's job id. */
    public int print(File document, Plan p, String jobName) throws IOException {
        Ipp.Request rq = new Ipp.Request(Ipp.PRINT_JOB, IDS.getAndIncrement(), uri())
                .str(Ipp.NAME, "requesting-user-name", "DocuFast")
                .str(Ipp.NAME, "job-name", jobName)
                .str(Ipp.MIME, "document-format", p.format)
                .group(Ipp.JOB)
                .str(Ipp.KEYWORD, "sides", p.duplex ? "two-sided-long-edge" : "one-sided")
                .str(Ipp.KEYWORD, "print-color-mode", p.color ? "color" : "monochrome");
        if (p.copiesByPrinter > 1) rq.integer("copies", p.copiesByPrinter);
        if (!p.raster) rq.str(Ipp.KEYWORD, "media", p.media);
        Ipp.Response r = send(rq.bytes(), document);
        if (!r.ok()) {
            String why = problem(stringList(r.all("printer-state-reasons")));
            throw new IOException(why != null ? why : "Printer refused the job (status 0x" + Integer.toHexString(r.status) + ")");
        }
        return r.integer("job-id", 0);
    }

    /** Waits until the job ends. Returns null when printed, else a plain reason. */
    public String waitForJob(int jobId, long timeoutMs) throws InterruptedException {
        if (jobId <= 0) return null;                                   // printer gave no id: trust the accepted job
        long end = System.currentTimeMillis() + timeoutMs;
        String lastProblem = null;
        while (System.currentTimeMillis() < end) {
            try {
                Ipp.Request rq = new Ipp.Request(Ipp.GET_JOB_ATTRIBUTES, IDS.getAndIncrement(), uri());
                rq.integer("job-id", jobId);
                rq.strs(Ipp.KEYWORD, "requested-attributes", "job-state", "job-state-reasons");
                Ipp.Response r = send(rq.bytes(), null);
                int st = r.integer("job-state", 0);                    // 3..6 waiting/printing, 7 canceled, 8 aborted, 9 done
                if (st == 9) return null;
                if (st == 7) return "The job was cancelled on the printer";
                if (st == 8) { String p = problem(stringList(r.all("job-state-reasons"))); return p != null ? p : "The printer stopped the job"; }
                Caps c = caps();
                lastProblem = problem(c.reasons);
            } catch (IOException e) { lastProblem = "Lost contact with the printer"; }
            Thread.sleep(3000);
        }
        return lastProblem != null ? lastProblem : "The printer did not finish in time";
    }

    static List<String> errorsOnly(List<String> reasons) {
        List<String> out = new ArrayList<>();
        for (String r : reasons) if (r.toLowerCase().endsWith("-error")) out.add(r);
        return out;
    }

    /** Printer problems in plain words, or null. */
    public static String problem(List<String> reasons) {
        for (String raw : reasons) {
            String s = raw.toLowerCase();
            if (s.endsWith("-report") || s.endsWith("-warning") || s.equals("none")) continue;   // informational only
            if (s.startsWith("media-empty") || s.startsWith("media-needed") || s.startsWith("input-tray-missing")) return "Out of paper";
            if (s.startsWith("media-jam")) return "Paper jam";
            if (s.startsWith("toner-empty") || s.startsWith("marker-supply-empty")) return "Out of ink or toner";
            if (s.startsWith("door-open") || s.startsWith("cover-open")) return "Printer cover is open";
            if (s.startsWith("offline") || s.startsWith("shutdown")) return "Printer is offline";
            if (s.endsWith("-error")) return "Printer error (" + raw + ")";
        }
        return null;
    }

    private Ipp.Response send(byte[] request, File document) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(httpUrl()).openConnection();
        try {
            c.setConnectTimeout(8000);
            c.setReadTimeout(document == null ? 15000 : 120000);
            c.setDoOutput(true);
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/ipp");
            long len = request.length + (document == null ? 0 : document.length());
            c.setFixedLengthStreamingMode(len);
            try (OutputStream o = c.getOutputStream()) {
                o.write(request);
                if (document != null) try (InputStream in = new FileInputStream(document)) {
                    byte[] buf = new byte[64 * 1024]; int n;
                    while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                }
            }
            int code = c.getResponseCode();
            if (code != 200) throw new IOException("Printer answered HTTP " + code);
            try (InputStream in = c.getInputStream()) {
                java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[16 * 1024]; int n;
                while ((n = in.read(buf)) > 0) b.write(buf, 0, n);           // (readAllBytes needs Android 13)
                return Ipp.parse(new ByteArrayInputStream(b.toByteArray()));
            }
        } finally { c.disconnect(); }
    }

    private static Object first(Ipp.Response r, String n) { List<Object> v = r.all(n); return v.isEmpty() ? null : v.get(0); }
    private static List<String> stringList(List<Object> v) { List<String> s = new ArrayList<>(); for (Object o : v) s.add(String.valueOf(o)); return s; }
    private static int dpi(String s) { try { return Integer.parseInt(s.substring(0, s.indexOf('x'))); } catch (Exception e) { return -1; } }
}
