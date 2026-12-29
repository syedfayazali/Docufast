package com.docufast.apps.print;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.pdf.PdfDocument;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Android drawing for printing: PDF and photo pages to A4 images (PWG raster), photos to PDF, the test page. */
public final class Render {
    private Render() {}
    static final float A4_W_IN = 8.2677f, A4_H_IN = 11.6929f;
    static final int A4_W_PT = 595, A4_H_PT = 842;
    static final String A4 = "iso_a4_210x297mm";

    /** Draws every page of a PDF (or a photo) onto the order's paper (A4, Legal or A3) at the printer's resolution and writes PWG raster. */
    public static File toPwg(File src, String kind, IppPrinter.Plan plan, String sheetBack, boolean exactSize, File out) throws IOException {
        // The order's paper: A4, or Legal / A3 for those orders (the PDF's pages are already that size).
        int dpi = plan.dpi / Math.max(1, plan.scale), W = Math.round(plan.widthIn * dpi), H = Math.round(plan.heightIn * dpi);
        String size = plan.media;
        boolean apple = "image/urf".equals(plan.format);
        Bitmap page = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        try (OutputStream o = new BufferedOutputStream(new FileOutputStream(out), 256 * 1024)) {
            if ("pdf".equals(kind)) {
                try (ParcelFileDescriptor fd = ParcelFileDescriptor.open(src, ParcelFileDescriptor.MODE_READ_ONLY);
                     PdfRenderer r = new PdfRenderer(fd)) {
                    int n = r.getPageCount();
                    PwgRaster pwg = new PwgRaster(o, plan.color, plan.dpi, apple, n, plan.scale);
                    for (int i = 0; i < n; i++) {
                        try (PdfRenderer.Page p = r.openPage(i)) {
                            page.eraseColor(Color.WHITE);
                            p.render(page, null, fit(p.getWidth(), p.getHeight(), W, H, dpi, exactSize), PdfRenderer.Page.RENDER_MODE_FOR_PRINT);
                        }
                        PwgRaster.Page side = rows(page);
                        if (plan.duplex && i % 2 == 1) side = PwgRaster.backSide(side, apple ? plan.sheetBack : sheetBack);
                        pwg.page(side, plan.duplex, n, size);
                    }
                }
            } else {
                drawPhoto(src, page, W, H);
                new PwgRaster(o, plan.color, plan.dpi, apple, 1, plan.scale).page(rows(page), false, 1, size);
            }
        } finally { page.recycle(); }
        return out;
    }

    public static File photoToPdf(File src, File out) throws IOException {
        PdfDocument doc = new PdfDocument();
        try {
            PdfDocument.Page pg = doc.startPage(new PdfDocument.PageInfo.Builder(A4_W_PT, A4_H_PT, 1).create());
            Bitmap b = decode(src, 2480 * 3508);
            Canvas c = pg.getCanvas();
            c.drawColor(Color.WHITE);
            RectF dst = fitRect(b.getWidth(), b.getHeight(), A4_W_PT, A4_H_PT, 18);
            c.drawBitmap(b, null, dst, new Paint(Paint.FILTER_BITMAP_FLAG));
            b.recycle();
            doc.finishPage(pg);
            try (OutputStream o = new FileOutputStream(out)) { doc.writeTo(o); }
        } finally { doc.close(); }
        return out;
    }

    /** The DocuFast test page, as a PDF. */
    public static File testPage(String shopName, String printerName, File out) throws IOException {
        PdfDocument doc = new PdfDocument();
        try {
            PdfDocument.Page pg = doc.startPage(new PdfDocument.PageInfo.Builder(A4_W_PT, A4_H_PT, 1).create());
            Canvas c = pg.getCanvas();
            c.drawColor(Color.WHITE);
            Paint frame = new Paint(); frame.setStyle(Paint.Style.STROKE); frame.setStrokeWidth(3); frame.setColor(Color.rgb(11, 37, 89));
            c.drawRect(36, 36, A4_W_PT - 36, A4_H_PT - 36, frame);
            Paint band = new Paint(); band.setColor(Color.rgb(245, 164, 0));
            c.drawRect(36, 36, A4_W_PT - 36, 120, band);
            Paint t = new Paint(Paint.ANTI_ALIAS_FLAG); t.setColor(Color.rgb(11, 37, 89)); t.setTypeface(Typeface.DEFAULT_BOLD); t.setTextSize(30);
            c.drawText("DocuFast test page", 60, 92, t);
            t.setTextSize(18); t.setTypeface(Typeface.DEFAULT);
            int y = 180;
            for (String line : new String[] {
                    "If you can read this, phone printing works.",
                    "Shop: " + shopName,
                    "Printer: " + printerName,
                    "Printed: " + new SimpleDateFormat("d MMM yyyy, h:mm a", Locale.ENGLISH).format(new Date()) }) {
                c.drawText(line, 60, y, t); y += 34;
            }
            Paint grey = new Paint();
            for (int i = 0; i < 10; i++) { grey.setColor(Color.rgb(i * 25, i * 25, i * 25)); c.drawRect(60 + i * 46, 360, 100 + i * 46, 400, grey); }
            t.setTextSize(13); t.setColor(Color.rgb(74, 88, 120));
            c.drawText("Grey steps above should all look different. Check the corners of the frame are on the paper.", 60, 430, t);
            doc.finishPage(pg);
            try (OutputStream o = new FileOutputStream(out)) { doc.writeTo(o); }
        } finally { doc.close(); }
        return out;
    }

    // ---- helpers ----
    /**
     * Maps a PDF page (size in points) onto a W x H pixel A4 page at dpi: shrink to fit, keep its
     * shape, centred. Landscape pages are turned to fit portrait paper. exactSize keeps true size
     * (ID cards, photo sheets) unless the page is bigger than A4.
     */
    static Matrix fit(int ptW, int ptH, int W, int H, int dpi, boolean exactSize) {
        boolean rotate = ptW > ptH && W < H && !exactSize;
        float w = rotate ? ptH : ptW, h = rotate ? ptW : ptH;      // page size in points, as it will lie
        float s = exactSize ? dpi / 72f : Math.min(W / w, H / h);
        if (w * s > W || h * s > H) s = Math.min(W / w, H / h);
        Matrix m = new Matrix();
        if (rotate) { m.postRotate(90); m.postTranslate(ptH, 0); }   // (x,y) -> (ptH - y, x)
        m.postScale(s, s);
        m.postTranslate((W - w * s) / 2f, (H - h * s) / 2f);
        return m;
    }
    static RectF fitRect(int bw, int bh, float W, float H, float margin) {
        float s = Math.min((W - 2 * margin) / bw, (H - 2 * margin) / bh);
        float w = bw * s, h = bh * s, x = (W - w) / 2f, y = (H - h) / 2f;
        return new RectF(x, y, x + w, y + h);
    }
    static void drawPhoto(File src, Bitmap page, int W, int H) throws IOException {
        page.eraseColor(Color.WHITE);
        Bitmap b = decode(src, W * H);
        boolean rotate = b.getWidth() > b.getHeight();
        Canvas c = new Canvas(page);
        Paint p = new Paint(Paint.FILTER_BITMAP_FLAG);
        if (rotate) { c.save(); c.rotate(90, W / 2f, H / 2f); c.translate((W - H) / 2f, (H - W) / 2f); c.drawBitmap(b, null, fitRect(b.getWidth(), b.getHeight(), H, W, W * 0.03f), p); c.restore(); }
        else c.drawBitmap(b, null, fitRect(b.getWidth(), b.getHeight(), W, H, W * 0.03f), p);
        b.recycle();
    }
    /** Decodes a photo, shrinking very large ones so they fit in memory. */
    static Bitmap decode(File f, int maxPixels) throws IOException {
        BitmapFactory.Options o = new BitmapFactory.Options(); o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(f.getPath(), o);
        if (o.outWidth <= 0) throw new IOException("This picture could not be opened");
        int sample = 1;
        while ((long) (o.outWidth / sample) * (o.outHeight / sample) > maxPixels) sample *= 2;
        o = new BitmapFactory.Options(); o.inSampleSize = sample;
        Bitmap b = BitmapFactory.decodeFile(f.getPath(), o);
        if (b == null) throw new IOException("This picture could not be opened");
        return b;
    }
    /** A bitmap as rows of 0xRRGGBB for the raster writer (transparent counts as white). */
    static PwgRaster.Page rows(Bitmap b) {
        final int w = b.getWidth(), h = b.getHeight();
        return new PwgRaster.Page() {
            public int width() { return w; }
            public int height() { return h; }
            public void row(int y, int[] out) {
                b.getPixels(out, 0, w, 0, y, w, 1);
                for (int i = 0; i < w; i++) { int c = out[i]; out[i] = (c >>> 24) < 128 ? 0xFFFFFF : (c & 0xFFFFFF); }
            }
        };
    }
}
