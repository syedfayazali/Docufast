// Protected & signed PDFs, handled entirely on the customer's phone.
//   dfPdfSafe.inspect(bytes)          -> { encrypted, signed }
//   dfPdfSafe.unlock(bytes, password) -> Uint8Array (a copy without the password)  | throws { code: 'bad-password' | 'failed' }
//   dfPdfSafe.verify(bytes, password) -> { status, signer, issuer, root, signedAt, count }
// status: 'valid' (unchanged, signer traced to a CCA India root), 'untrusted' (unchanged, signer not traced),
//         'changed' (the signed bytes no longer match), 'added' (signature fine, but more was added after signing),
//         'unchecked' (signed, but this kind of signature can't be checked here), 'none' (not signed).
// The password never leaves the phone: qpdf (WebAssembly) runs in the page, and only the unlocked copy is uploaded.
// Build: see tools/pdfsafe/README.md.
import createQpdf from '@neslinesli93/qpdf-wasm';
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { ROOTS } from './roots.generated.js';

const WASM_URL = globalThis.DF_QPDF_WASM || '/vendor/qpdf.wasm?v=1';
let wasmBinary = null;

const latin1 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s; };

function isEncrypted(text) {
  // /Encrypt only appears in a trailer (or xref stream dictionary), never in page content of an encrypted file.
  return /\/Encrypt\s+\d+\s+\d+\s+R/.test(text) || /\/Encrypt\s*<</.test(text);
}

// One fresh qpdf per run (Emscripten programs don't like main() twice); the wasm bytes are fetched once.
async function qpdfRun(input, args) {
  if (!wasmBinary) {
    const r = await fetch(WASM_URL);
    if (!r.ok) throw Object.assign(new Error('Could not load the PDF unlocker. Check your internet and try again.'), { code: 'failed' });
    wasmBinary = new Uint8Array(await r.arrayBuffer());
  }
  // This qpdf build writes its messages with console.error/console.log, bound when the module is created:
  // catch them for the duration of the run so a wrong password can be told apart from a damaged file.
  let errText = '';
  const keep = { error: console.error, log: console.log, warn: console.warn };
  console.error = console.log = console.warn = (...a) => { errText += a.join(' ') + '\n'; };
  let q, code = 0;
  try {
    q = await createQpdf({ wasmBinary, locateFile: () => WASM_URL });
    q.FS.writeFile('/in.pdf', input);
    try { code = q.callMain([...args, '/in.pdf', '/out.pdf']); } catch (e) { code = typeof e?.status === 'number' ? e.status : 2; errText += String(e?.message || ''); }
  } finally { Object.assign(console, keep); }
  // qpdf exit codes: 0 ok, 3 ok with warnings, 2 error.
  let out = null;
  try { out = q.FS.readFile('/out.pdf'); } catch { /* none written */ }
  if ((code === 0 || code === 3) && out && out.length) return out;
  if (/invalid password/i.test(errText)) throw Object.assign(new Error('Wrong password'), { code: 'bad-password' });
  throw Object.assign(new Error('This PDF could not be opened. It may be damaged.'), { code: 'failed', detail: errText.slice(0, 300) });
}

export function inspect(bytes) {
  const t = latin1(bytes);
  return { encrypted: isEncrypted(t), signed: /\/ByteRange\s*\[/.test(t) || /\/Type\s*\/Sig\b/.test(t) };
}

// Owner-password-only files (print/copy restrictions) open with an empty password: try that first.
export async function unlock(bytes, password = '') {
  return qpdfRun(bytes, ['--password=' + password, '--decrypt']);
}

function byteRanges(text) {
  const out = []; const re = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g; let m;
  while ((m = re.exec(text))) out.push(m.slice(1, 5).map(Number));
  return out;
}

const cn = (name) => {
  if (!name) return null;
  const pick = (oid) => name.typesAndValues.find((t) => t.type === oid)?.value?.valueBlock?.value;
  return pick('2.5.4.3') || pick('2.5.4.10') || null;   // common name, else organisation
};

let rootCerts = null;
function roots() {
  if (!rootCerts) rootCerts = ROOTS.map((r) => {
    const der = Uint8Array.from(atob(r.der), (c) => c.charCodeAt(0));
    return { name: r.name, cert: new pkijs.Certificate({ schema: asn1js.fromBER(der.buffer).result }) };
  });
  return rootCerts;
}

async function checkOne(bytes, [a, b, c, d]) {
  const len = bytes.length;
  if (a !== 0 || b <= 0 || c <= b || c + d > len) return { status: 'changed' };
  // The signature itself sits between the two signed ranges as <hex>; signing tools never encrypt it.
  const hex = latin1(bytes.subarray(b, c)).replace(/[<>\s]/g, '');
  if (!/^[0-9a-fA-F]+$/.test(hex)) return { status: 'unchecked' };
  const der = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < der.length; i++) der[i] = parseInt(hex.substr(i * 2, 2), 16);
  const data = new Uint8Array(b + d); data.set(bytes.subarray(0, b), 0); data.set(bytes.subarray(c, c + d), b);

  let signed;
  try {
    const ci = new pkijs.ContentInfo({ schema: asn1js.fromBER(der.buffer).result });
    signed = new pkijs.SignedData({ schema: ci.content });
  } catch { return { status: 'unchecked' }; }   // e.g. old adbe.x509.rsa_sha1 signatures, not CMS

  const si = signed.signerInfos[0];
  const sid = si?.sid;
  const certs = (signed.certificates || []).filter((x) => x instanceof pkijs.Certificate);
  const signerCert = certs.find((x) => sid instanceof pkijs.IssuerAndSerialNumber
    ? x.serialNumber.isEqual(sid.serialNumber) && x.issuer.isEqual(sid.issuer) : false) || certs[0];
  const timeAttr = si?.signedAttrs?.attributes?.find((x) => x.type === '1.2.840.113549.1.9.5');
  let signedAt = null;
  try { signedAt = timeAttr ? timeAttr.values[0].toDate() : null; } catch { /* no time */ }
  const info = { signer: cn(signerCert?.subject), issuer: cn(signerCert?.issuer), signedAt: signedAt ? signedAt.toISOString() : null };

  // verify() answers false when the bytes don't match; it throws when it can't check at all
  // (no WebCrypto, an unsupported algorithm) and that must not be reported as tampering.
  let intact;
  try { intact = await signed.verify({ signer: 0, data: data.buffer, checkChain: false }); } catch (e) {
    if (/digest doesn't match/i.test(String(e && e.message))) intact = false;   // PKI.js reports a hash mismatch this way
    else return { status: 'unchecked', ...info };
  }
  if (!intact) return { status: 'changed', ...info };

  // Trace the signer to a CCA India root, as of the signing time (old documents were signed under roots that have since expired).
  let root = null;
  try {
    const all = roots();
    if (all.length) {
      const engine = new pkijs.CertificateChainValidationEngine({
        trustedCerts: all.map((r) => r.cert), certs: certs, checkDate: signedAt || new Date(),
      });
      const res = await engine.verify();
      if (res.result) {
        const top = res.certificatePath?.[res.certificatePath.length - 1];
        root = (top && all.find((r) => r.cert.subject.isEqual(top.subject))?.name) || 'CCA India';
      }
    }
  } catch { root = null; }
  return { status: root ? 'valid' : 'untrusted', root, ...info, coversAll: c + d === len };
}

export async function verify(bytes, password = '') {
  let text = latin1(bytes);
  let ranges = byteRanges(text);
  // In encrypted or compressed files the signature dictionary may sit inside an object stream. Read the
  // ByteRange numbers from an unpacked copy instead; they still point at the original file's bytes.
  if (!ranges.length && (isEncrypted(text) || /\/ObjStm/.test(text) || /\/Type\s*\/Sig\b/.test(text))) {
    try {
      const flat = await qpdfRun(bytes, ['--password=' + password, '--decrypt', '--object-streams=disable']);
      ranges = byteRanges(latin1(flat));
    } catch { /* fall through */ }
  }
  if (!ranges.length) return { status: 'none', count: 0 };
  // The signature that covers the most of the file is the last one; judge the document by it.
  ranges.sort((x, y) => (x[2] + x[3]) - (y[2] + y[3]));
  const r = await checkOne(bytes, ranges[ranges.length - 1]);
  if (r.status === 'valid' && !r.coversAll) r.status = 'added';
  if (r.status === 'untrusted' && !r.coversAll) r.status = 'added';
  delete r.coversAll;
  return { ...r, count: ranges.length };
}
