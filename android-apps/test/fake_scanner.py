# A fake eSCL network scanner for the scan engine tests (python3 fake_scanner.py <port> <mode>).
# mode: ok (HP-like: colour+grey, 75-600 dpi, JPEG+PDF), slow (page ready after 2 tries),
#       nojpeg (PDF only), busy (refuses jobs), empty (job ends without a page).
import sys, http.server, json
PORT, MODE = int(sys.argv[1]), sys.argv[2]
JPEG = bytes.fromhex('ffd8ffe000104a46494600010100000100010000') + b'\x00' * 3000 + bytes.fromhex('ffd9')
LOG = []
CAPS = f'''<?xml version="1.0" encoding="UTF-8"?>
<scan:ScannerCapabilities xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03" xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm">
 <pwg:Version>2.63</pwg:Version><pwg:MakeAndModel>HP Smart Tank 750 series</pwg:MakeAndModel>
 <scan:Platen><scan:PlatenInputCaps><scan:MinWidth>8</scan:MinWidth><scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>3508</scan:MaxHeight>
  <scan:SettingProfiles><scan:SettingProfile><scan:ColorModes><scan:ColorMode>RGB24</scan:ColorMode><scan:ColorMode>Grayscale8</scan:ColorMode></scan:ColorModes>
  <scan:DocumentFormats>{'' if MODE == 'nojpeg' else '<pwg:DocumentFormat>image/jpeg</pwg:DocumentFormat>'}<pwg:DocumentFormat>application/pdf</pwg:DocumentFormat>
  {'' if MODE == 'nojpeg' else '<scan:DocumentFormatExt>image/jpeg</scan:DocumentFormatExt>'}</scan:DocumentFormats>
  <scan:SupportedResolutions><scan:DiscreteResolutions>
   <scan:DiscreteResolution><scan:XResolution>75</scan:XResolution><scan:YResolution>75</scan:YResolution></scan:DiscreteResolution>
   <scan:DiscreteResolution><scan:XResolution>200</scan:XResolution><scan:YResolution>200</scan:YResolution></scan:DiscreteResolution>
   <scan:DiscreteResolution><scan:XResolution>300</scan:XResolution><scan:YResolution>300</scan:YResolution></scan:DiscreteResolution>
   <scan:DiscreteResolution><scan:XResolution>600</scan:XResolution><scan:YResolution>600</scan:YResolution></scan:DiscreteResolution>
  </scan:DiscreteResolutions></scan:SupportedResolutions></scan:SettingProfile></scan:SettingProfiles></scan:PlatenInputCaps></scan:Platen>
 {'<scan:Adf><scan:AdfSimplexInputCaps><scan:MaxWidth>2550</scan:MaxWidth><scan:MaxHeight>4200</scan:MaxHeight></scan:AdfSimplexInputCaps></scan:Adf>' if MODE == 'adf' else ''}
</scan:ScannerCapabilities>'''
state = {'tries': 0, 'job': 0}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body=b'', ctype='text/xml', extra=None):
        self.send_response(code); self.send_header('Content-Type', ctype); self.send_header('Content-Length', str(len(body)))
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)
    def do_GET(self):
        if self.path == '/eSCL/ScannerCapabilities': return self.send(200, CAPS.encode())
        if self.path == '/eSCL/ScannerStatus': return self.send(200, b'<scan:ScannerStatus xmlns:scan="x" xmlns:pwg="y"><pwg:State>Idle</pwg:State></scan:ScannerStatus>')
        if self.path == '/eSCL/ScanJobs/1/NextDocument':
            state['tries'] += 1
            if MODE == 'empty': return self.send(404)
            if MODE == 'adf': return self.send(200, JPEG, 'image/jpeg') if state['tries'] <= 3 else self.send(404)
            if MODE == 'slow' and state['tries'] < 3: return self.send(503)
            if state['tries'] > (3 if MODE == 'slow' else 1): return self.send(404)
            return self.send(200, JPEG, 'image/jpeg')
        self.send(404)
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0)); body = self.rfile.read(n).decode()
        if self.path == '/eSCL/ScanJobs':
            open(f'/tmp/fs-{PORT}.xml', 'w').write(body)
            if MODE == 'busy': return self.send(503)
            return self.send(201, b'', extra={'Location': f'http://127.0.0.1:{PORT}/eSCL/ScanJobs/1'})
        self.send(404)
    def do_DELETE(self):
        open(f'/tmp/fs-{PORT}.deleted', 'w').write('1'); self.send(200)
http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
