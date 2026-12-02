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
        public int pwgDpi = 300, copiesMax = 1, state = 3;   // printer-state: 3 idle, 4 printing, 5 stopped
        public String sheetBack = "normal";
        public final List<String> reasons = new ArrayList<>();
        public boolean pdf() { return formats.contains("application/pdf"); }
        public boolean jpeg() { return formats.contains("image/jpeg"); }
        public boolean pwg() { return formats.contains("image/pwg-raster"); }
        public boolean usable() { return pdf() || pwg(); }
        /** "ready", "busy", or a plain problem such as "Out of paper". */
        public String status() { String p = problem(reasons); return p != null ? p : state == 5 ? "Printer stopped" : state == 4 ? "busy" : "ready"; }
    }

    public Caps caps() throws IOException {
        Ipp.Request rq = new Ipp.Request(Ipp.GET_PRINTER_ATTRIBUTES, IDS.getAndIncrement(), uri())
                .strs(Ipp.KEYWORD, "requested-attributes", "printer-make-and-model", "printer-info", "printer-name",
                        "document-format-supported", "pwg-raster-document-type-supported", "pwg-raster-document-resolution-supported",
                        "pwg-raster-document-sheet-back", "sides-supported", "print-color-mode-supported", "color-supported",
                        "copies-supported", "printer-state", "printer-state-reasons");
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
        c.duplex = r.has("sides-supported", "two-sided-long-edge");
        c.color = r.has("print-color-mode-supported", "color") || Boolean.TRUE.equals(first(r, "color-supported"));
        c.copiesMax = r.rangeMax("copies-supported", 1);
        c.state = r.integer("printer-state", 3);
        for (Object o : r.all("printer-state-reasons")) c.reasons.add(String.valueOf(o));
        return c;
    }

    /** How to print one order on this printer. */
    public static final class Plan {
        public String format;          // application/pdf, image/jpeg or image/pwg-raster
        public boolean raster;         // we draw the pages ourselves (PWG raster)
        public boolean color, duplex;
        public int copiesByPrinter;    // copies the printer makes (the "copies" attribute)
        public int copiesByUs;         // times we repeat the document ourselves
        public int dpi;
    }
    /** kind: "pdf" or "jpeg" or "image" (other picture types). */
    public static Plan plan(Caps c, String kind, int copies, boolean wantColor, boolean wantDuplex) throws IOException {
        Plan p = new Plan();
        if ("pdf".equals(kind) && c.pdf()) p.format = "application/pdf";
        else if ("jpeg".equals(kind) && c.jpeg()) p.format = "image/jpeg";
        else if (c.pwg() && (c.pwgGray || c.pwgColor)) { p.format = "image/pwg-raster"; p.raster = true; }
        else if (c.pdf()) p.format = "application/pdf";       // pictures go as a PDF we make
        else throw new IOException("This printer can't print from a phone (it accepts neither PDF nor PWG raster).");
        p.color = wantColor && c.color && (!p.raster || c.pwgColor);
        if (p.raster && !p.color && !c.pwgGray) p.color = true;  // colour-only raster printer: grey pages in colour
        p.duplex = wantDuplex && c.duplex;
        int n = Math.max(1, copies);
        if (c.copiesMax >= n) { p.copiesByPrinter = n; p.copiesByUs = 1; } else { p.copiesByPrinter = 1; p.copiesByUs = n; }
        p.dpi = c.pwgDpi;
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
        if (!p.raster) rq.str(Ipp.KEYWORD, "media", "iso_a4_210x297mm");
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

    /** Printer problems in plain words, or null. */
    public static String problem(List<String> reasons) {
        for (String raw : reasons) {
            String s = raw.toLowerCase();
            if (s.endsWith("-report") || s.equals("none")) continue;       // informational only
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
