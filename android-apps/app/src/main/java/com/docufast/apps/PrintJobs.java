package com.docufast.apps;

import android.content.Context;
import com.docufast.apps.print.IppPrinter;
import com.docufast.apps.print.Render;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONObject;

/** Prints one DocuFast order (or the test page) on the shop's chosen Wi-Fi printer. */
final class PrintJobs {
    private PrintJobs() {}

    static IppPrinter chosen(Context c) {
        try {
            JSONObject p = new JSONObject(Store.get(c, Store.PRINTER));
            return new IppPrinter(p.getString("host"), p.optInt("port", 631), p.optString("path", "/ipp/print"));
        } catch (Exception e) { return null; }
    }

    /** Returns null when printed, else a plain reason (shown to the shop and the customer's status page). */
    static String order(Context c, IppPrinter printer, JSONObject job) {
        File dir = c.getCacheDir(), src = new File(dir, "order.bin"), out = new File(dir, "order.out");
        try {
            Net.download(job.getString("url"), src);
            return print(printer, src, job.optString("code", "DocuFast"), job.optInt("copies", 1),
                    "color".equals(job.optString("colorMode")), job.optBoolean("duplex"), job.optBoolean("exactSize"), job.optString("paper", ""), out);
        } catch (OutOfMemoryError e) {
            return "This file is too large for the phone to print";
        } catch (Exception e) {
            return e.getMessage() == null ? "Printing failed" : e.getMessage();
        } finally { src.delete(); out.delete(); }
    }

    static String testPage(Context c, IppPrinter printer, String shopName, String printerName) {
        File dir = c.getCacheDir(), src = new File(dir, "test.pdf"), out = new File(dir, "test.out");
        try {
            Render.testPage(shopName, printerName, src);
            return print(printer, src, "DocuFast test page", 1, true, false, true, "", out);
        } catch (Exception e) {
            return e.getMessage() == null ? "Printing failed" : e.getMessage();
        } finally { src.delete(); out.delete(); }
    }

    private static String print(IppPrinter printer, File src, String name, int copies, boolean color, boolean duplex, boolean exact, String paper, File out) throws IOException, InterruptedException {
        String kind = kind(src);
        IppPrinter.Caps caps = printer.caps();
        String st = caps.status();
        if (!st.equals("ready") && !st.equals("busy")) return st;                // out of paper, cover open... before we start
        if (("legal".equals(paper) || "a3".equals(paper)) && !caps.papers().contains(paper))
            return "This printer does not take " + ("a3".equals(paper) ? "A3" : "Legal size") + " paper";
        IppPrinter.Plan plan = IppPrinter.plan(caps, kind, copies, color, duplex, paper);
        File doc = src;
        if (plan.raster) doc = Render.toPwg(src, kind, plan, caps.sheetBack, exact, out);
        else if (kind.equals("image") && plan.format.equals("application/pdf")) doc = Render.photoToPdf(src, out);
        for (int i = 0; i < plan.copiesByUs; i++) {
            int id = printer.print(doc, plan, name);
            String problem = printer.waitForJob(id, 10 * 60 * 1000);
            if (problem != null) return problem;
        }
        return null;
    }

    /** pdf / jpeg / image, from the file's first bytes (never trust the name). */
    static String kind(File f) throws IOException {
        byte[] h = new byte[5];
        try (InputStream in = new FileInputStream(f)) { if (in.read(h) < 4) throw new IOException("The file is empty"); }
        if (h[0] == '%' && h[1] == 'P' && h[2] == 'D' && h[3] == 'F') return "pdf";
        if ((h[0] & 0xFF) == 0xFF && (h[1] & 0xFF) == 0xD8) return "jpeg";
        return "image";
    }
}
