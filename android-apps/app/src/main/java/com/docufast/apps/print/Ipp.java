package com.docufast.apps.print;

import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The Internet Printing Protocol (IPP, RFC 8010/8011): the language Wi-Fi printers speak
 * for AirPrint / Mopria / IPP Everywhere. Builds requests and reads responses.
 * Plain Java (no Android), so it is unit-tested on a computer.
 */
public final class Ipp {
    private Ipp() {}

    // Operations
    public static final int PRINT_JOB = 0x0002;
    public static final int GET_JOB_ATTRIBUTES = 0x0009;
    public static final int GET_PRINTER_ATTRIBUTES = 0x000B;

    // Group tags
    static final int OPERATION = 0x01, JOB = 0x02, END = 0x03, PRINTER = 0x04, UNSUPPORTED = 0x05;
    // Value tags
    static final int INTEGER = 0x21, BOOLEAN = 0x22, ENUM = 0x23, KEYWORD = 0x44, URI = 0x45,
            CHARSET = 0x47, LANGUAGE = 0x48, MIME = 0x49, NAME = 0x42, TEXT = 0x41,
            BEG_COLLECTION = 0x34, END_COLLECTION = 0x37, MEMBER_NAME = 0x4A, RANGE = 0x33, RESOLUTION = 0x32;

    /** Builds one IPP request message (without the document data that may follow it). */
    public static final class Request {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();
        private int group = -1;

        public Request(int operation, int requestId, String printerUri) {
            out.write(0x02); out.write(0x00);              // IPP 2.0
            u16(operation); u32(requestId);
            group(OPERATION);
            str(CHARSET, "attributes-charset", "utf-8");
            str(LANGUAGE, "attributes-natural-language", "en");
            str(URI, "printer-uri", printerUri);
        }
        public Request group(int tag) { if (group != tag) { out.write(tag); group = tag; } return this; }
        public Request str(int tag, String name, String value) {
            byte[] n = name == null ? new byte[0] : name.getBytes(StandardCharsets.UTF_8);
            byte[] v = value.getBytes(StandardCharsets.UTF_8);
            out.write(tag); u16(n.length); out.write(n, 0, n.length); u16(v.length); out.write(v, 0, v.length);
            return this;
        }
        /** Several values for one attribute (the extra values carry an empty name). */
        public Request strs(int tag, String name, String... values) {
            for (int i = 0; i < values.length; i++) str(tag, i == 0 ? name : null, values[i]);
            return this;
        }
        public Request integer(String name, int value) {
            byte[] n = name.getBytes(StandardCharsets.UTF_8);
            out.write(INTEGER); u16(n.length); out.write(n, 0, n.length); u16(4); u32(value);
            return this;
        }
        public byte[] bytes() { ByteArrayOutputStream b = new ByteArrayOutputStream(); b.write(out.toByteArray(), 0, out.size()); b.write(END); return b.toByteArray(); }
        private void u16(int v) { out.write((v >> 8) & 0xFF); out.write(v & 0xFF); }
        private void u32(int v) { u16((v >> 16) & 0xFFFF); u16(v & 0xFFFF); }
    }

    /** A parsed IPP response: status code and attributes by name (all groups merged, first group wins). */
    public static final class Response {
        public final int status;
        public final Map<String, List<Object>> attrs = new LinkedHashMap<>();
        Response(int status) { this.status = status; }
        public boolean ok() { return status < 0x0100; }
        public List<Object> all(String name) { List<Object> v = attrs.get(name); return v == null ? new ArrayList<>() : v; }
        public String string(String name) { List<Object> v = all(name); return v.isEmpty() ? null : String.valueOf(v.get(0)); }
        public int integer(String name, int dflt) { List<Object> v = all(name); return !v.isEmpty() && v.get(0) instanceof Integer ? (Integer) v.get(0) : dflt; }
        public boolean has(String name, String value) { for (Object o : all(name)) if (value.equalsIgnoreCase(String.valueOf(o))) return true; return false; }
        /** Upper bound of a rangeOfInteger attribute such as copies-supported, or dflt. */
        public int rangeMax(String name, int dflt) { for (Object o : all(name)) if (o instanceof int[]) return ((int[]) o)[1]; return dflt; }
    }

    public static Response parse(InputStream raw) throws IOException {
        DataInputStream in = new DataInputStream(raw);
        in.readUnsignedShort();                              // version
        int status = in.readUnsignedShort();
        in.readInt();                                        // request id
        Response r = new Response(status);
        String last = null;
        boolean skip = false;                                // a repeated name from a later group
        int depth = 0;                                       // inside a collection: skip its members
        while (true) {
            int tag = in.read();
            if (tag < 0 || tag == END) break;
            if (tag <= 0x0F) { last = null; continue; }        // a new attribute group
            int nl = in.readUnsignedShort();
            byte[] nb = new byte[nl]; in.readFully(nb);
            int vl = in.readUnsignedShort();
            byte[] vb = new byte[vl]; in.readFully(vb);
            if (tag == BEG_COLLECTION) { depth++; if (nl > 0) last = null; continue; }
            if (tag == END_COLLECTION) { if (depth > 0) depth--; continue; }
            if (depth > 0) continue;
            String name = nl > 0 ? new String(nb, StandardCharsets.UTF_8) : last;
            if (name == null) continue;
            if (nl > 0) skip = r.attrs.containsKey(name);
            last = name;
            if (skip) continue;
            Object value;
            if ((tag == INTEGER || tag == ENUM) && vl == 4) value = ((vb[0] & 0xFF) << 24) | ((vb[1] & 0xFF) << 16) | ((vb[2] & 0xFF) << 8) | (vb[3] & 0xFF);
            else if (tag == BOOLEAN && vl == 1) value = vb[0] != 0;
            else if (tag == RANGE && vl == 8) value = new int[] { int32(vb, 0), int32(vb, 4) };
            else if (tag == RESOLUTION && vl == 9) value = int32(vb, 0) + "x" + int32(vb, 4) + (vb[8] == 3 ? "dpi" : "dpcm");
            else value = new String(vb, StandardCharsets.UTF_8);
            r.attrs.computeIfAbsent(name, k -> new ArrayList<>()).add(value);
        }
        return r;
    }
    private static int int32(byte[] b, int o) { return ((b[o] & 0xFF) << 24) | ((b[o + 1] & 0xFF) << 16) | ((b[o + 2] & 0xFF) << 8) | (b[o + 3] & 0xFF); }
}
