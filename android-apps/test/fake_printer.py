# A fake IPP Wi-Fi printer for testing the DF Shop printing engine on a computer.
# Profiles: pdf (accepts PDF + PWG raster), pwg (PWG raster + JPEG only), urf (Apple Raster only, 600 dpi,
# like the HP Laser 108w), none (nothing a phone can send), jam (jams every job).
# Every received PWG raster page is fully decoded and checked; results go to a JSON file.
import json, struct, sys, hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer

PROFILE, PORT, OUT = sys.argv[1], int(sys.argv[2]), sys.argv[3]
log = []

def attr(tag, name, value):
    v = value if isinstance(value, bytes) else value.encode()
    return bytes([tag]) + struct.pack('>H', len(name)) + name.encode() + struct.pack('>H', len(v)) + v
def more(tag, value):
    v = value if isinstance(value, bytes) else value.encode()
    return bytes([tag]) + struct.pack('>H', 0) + struct.pack('>H', len(v)) + v
def intv(tag, name, n): return attr(tag, name, struct.pack('>i', n))

def parse(body):
    ver, op, rid = struct.unpack('>HHI', body[:8]); i = 8; attrs = {}; last = None
    while True:
        t = body[i]; i += 1
        if t == 3: break
        if t < 0x10: continue
        nl = struct.unpack('>H', body[i:i+2])[0]; i += 2; name = body[i:i+nl].decode(); i += nl
        vl = struct.unpack('>H', body[i:i+2])[0]; i += 2; val = body[i:i+vl]; i += vl
        if nl: last = name
        v = struct.unpack('>i', val)[0] if t in (0x21, 0x23) else val.decode()
        attrs.setdefault(last, []).append(v)
    return ver, op, rid, attrs, body[i:]

def decode_lines(doc, i, w, hgt, px):
    bpl = w * px; rows = 0; md5 = hashlib.md5(); dark = 0
    while rows < hgt:
        rep = doc[i] + 1; i += 1; line = bytearray()
        while len(line) < bpl:
            c = doc[i]; i += 1
            if c == 128: raise AssertionError('fill code 128 not expected')
            if c < 128:
                line += doc[i:i+px] * (c + 1); i += px
            else:
                n = 257 - c; line += doc[i:i+n*px]; i += n * px
        assert len(line) == bpl, ('line overflow', len(line), bpl)
        for _ in range(rep): md5.update(line)
        dark += rep * sum(1 for k in range(0, bpl, px) if line[k] < 128)
        rows += rep
    assert rows == hgt, ('row count', rows, hgt)
    return i, md5.hexdigest(), dark

def decode_urf(doc):
    assert doc[:8] == b'UNIRAST\0', 'bad URF sync'
    count = struct.unpack('>I', doc[8:12])[0]; i = 12; pages = []
    while i < len(doc):
        h = doc[i:i+32]; assert len(h) == 32, 'short URF header'; i += 32
        bpp, cs, dup, q = h[0], h[1], h[2], h[3]
        w, hgt, dpi = struct.unpack('>III', h[12:24])
        assert (bpp == 8 and cs == 0) or (bpp == 24 and cs == 1), ('URF colour', bpp, cs)
        assert dup in (1, 2, 3) and q in (0, 3, 4, 5), ('URF duplex/quality', dup, q)
        i, md5, dark = decode_lines(doc, i, w, hgt, bpp // 8)
        pages.append({'w': w, 'h': hgt, 'dpi': dpi, 'color': cs == 1, 'duplex': dup, 'md5': md5, 'dark': dark})
    assert len(pages) == count, ('URF page count', count, len(pages))
    return pages

def decode_pwg(doc):
    assert doc[:4] == b'RaS2', 'bad sync word'
    i = 4; pages = []
    while i < len(doc):
        h = doc[i:i+1796]; assert len(h) == 1796, 'short header'; i += 1796
        u = lambda o: struct.unpack('>I', h[o:o+4])[0]
        assert h[:9] == b'PwgRaster', 'bad header name'
        w, hgt, bpc, bpp, bpl, cs, ncol = u(372), u(376), u(384), u(388), u(392), u(400), u(420)
        assert bpc == 8 and bpp in (8, 24) and bpl == w * bpp // 8, (bpc, bpp, bpl, w)
        assert (cs == 18 and bpp == 8) or (cs == 19 and bpp == 24), ('colorspace', cs, bpp)
        px = bpp // 8; rows = 0; md5 = hashlib.md5(); dark = 0
        while rows < hgt:
            rep = doc[i] + 1; i += 1; line = bytearray()
            while len(line) < bpl:
                c = doc[i]; i += 1
                if c == 128: raise AssertionError('fill code 128 not expected')
                if c < 128:
                    line += doc[i:i+px] * (c + 1); i += px
                else:
                    n = 257 - c; line += doc[i:i+n*px]; i += n * px
            assert len(line) == bpl, ('line overflow', len(line), bpl)
            for _ in range(rep): md5.update(line)
            dark += rep * sum(1 for k in range(0, bpl, px) if line[k] < 128)
            rows += rep
        assert rows == hgt, ('row count', rows, hgt)
        pages.append({'w': w, 'h': hgt, 'dpi': u(276), 'color': cs == 19, 'duplex': u(272), 'size': h[1732:1796].split(b'\0')[0].decode(), 'md5': md5.hexdigest(), 'dark': dark})
    return pages

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        ver, op, rid, a, doc = parse(body)
        out = struct.pack('>HHI', 0x0200, 0, rid) + b'\x01' + attr(0x47, 'attributes-charset', 'utf-8') + attr(0x48, 'attributes-natural-language', 'en')
        if op == 0x0B:
            out += b'\x04' + attr(0x41, 'printer-make-and-model', 'Fake ' + PROFILE.upper() + ' Printer')
            fmts = {'pdf': ['application/pdf', 'image/pwg-raster', 'image/jpeg'], 'pwg': ['image/pwg-raster', 'image/jpeg', 'image/urf'], 'urf': ['application/octet-stream', 'image/urf'], 'none': ['application/octet-stream'], 'jam': ['application/pdf']}[PROFILE]
            out += attr(0x49, 'document-format-supported', fmts[0]) + b''.join(more(0x49, f) for f in fmts[1:])
            if PROFILE == 'urf':
                urf = ['V1.4', 'CP1', 'W8', 'RS600', 'DM3', 'IS1']
                out += attr(0x44, 'urf-supported', urf[0]) + b''.join(more(0x44, k) for k in urf[1:])
            else:
                out += attr(0x44, 'pwg-raster-document-type-supported', 'sgray_8') + more(0x44, 'srgb_8')
            res = struct.pack('>iib', 600, 600, 3); res3 = struct.pack('>iib', 300, 300, 3)
            out += attr(0x32, 'pwg-raster-document-resolution-supported', res) + more(0x32, res3)
            out += attr(0x44, 'pwg-raster-document-sheet-back', 'rotated')
            out += attr(0x44, 'sides-supported', 'one-sided') + more(0x44, 'two-sided-long-edge')
            out += attr(0x44, 'print-color-mode-supported', 'monochrome') + (b'' if PROFILE == 'urf' else more(0x44, 'color'))
            out += attr(0x33, 'copies-supported', struct.pack('>ii', 1, 99 if PROFILE == 'pdf' else 1))
            if PROFILE == 'pdf': out += attr(0x44, 'media-supported', 'iso_a4_210x297mm') + more(0x44, 'na_legal_8.5x14in') + more(0x44, 'na_letter_8.5x11in')
            out += intv(0x23, 'printer-state', 3) + attr(0x44, 'printer-state-reasons', 'cover-open' if PROFILE == 'urf' else 'none')   # urf: like the HP Laser 108w, a stale cover-open while idle
            # a collection the client must skip safely
            out += attr(0x34, 'media-col-default', b'') + attr(0x4A, '', 'media-size') + attr(0x34, '', b'') + attr(0x4A, '', 'x-dimension') + intv(0x21, '', 21000) + attr(0x37, '', b'') + attr(0x37, '', b'')
        elif op == 0x02:
            fmt = a['document-format'][0]; entry = {'format': fmt, 'copies': a.get('copies', [1])[0], 'sides': a['sides'][0], 'color': a['print-color-mode'][0], 'media': a.get('media', [''])[0], 'bytes': len(doc)}
            try:
                if fmt == 'application/pdf': assert doc[:5] == b'%PDF-', 'not a PDF'
                elif fmt == 'image/pwg-raster': entry['pages'] = decode_pwg(doc)
                elif fmt == 'image/urf' and PROFILE == 'urf': entry['pages'] = decode_urf(doc)
                elif fmt == 'image/jpeg': assert doc[:2] == b'\xff\xd8', 'not a JPEG'
                else: raise AssertionError('format not accepted: ' + fmt)
                entry['ok'] = True
            except AssertionError as e:
                entry['ok'] = False; entry['error'] = str(e)
            log.append(entry); json.dump(log, open(OUT, 'w'))
            if not entry['ok']: out = struct.pack('>HHI', 0x0200, 0x040A, rid) + out[8:]   # client-error-document-format-error
            out += b'\x02' + intv(0x21, 'job-id', 42) + intv(0x23, 'job-state', 3)
        elif op == 0x09:
            if PROFILE == 'jam': out += b'\x02' + intv(0x23, 'job-state', 8) + attr(0x44, 'job-state-reasons', 'media-jam-error')
            else: out += b'\x02' + intv(0x23, 'job-state', 9)
        out += b'\x03'
        self.send_response(200); self.send_header('Content-Type', 'application/ipp'); self.send_header('Content-Length', str(len(out))); self.end_headers(); self.wfile.write(out)

HTTPServer(('127.0.0.1', PORT), H).serve_forever()
