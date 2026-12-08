// "Protected PDF" on the upload page: unlock a password-protected PDF and check its digital signature,
// all on the customer's phone (public/vendor/pdfsafe.js, built from tools/pdfsafe). The password is
// never sent anywhere; only the unlocked copy goes on to the normal upload.
let safePromise = null;
export function loadPdfSafe() {
  if (window.dfPdfSafe) return Promise.resolve(window.dfPdfSafe);
  if (!safePromise) safePromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/pdfsafe.js?v=2';
    s.onload = () => (window.dfPdfSafe ? resolve(window.dfPdfSafe) : reject(new Error('not loaded')));
    s.onerror = () => { safePromise = null; reject(new Error('Could not load the PDF unlocker. Check your internet and try again.')); };
    document.head.appendChild(s);
  });
  return safePromise;
}

const PDF_LIB_URL = 'https://esm.sh/pdf-lib@1.17.1';
let pdfLibP = null;
const pdfLib = () => (pdfLibP = pdfLibP || import(PDF_LIB_URL));

// Where the signature box is drawn: the last visible signature widget, else null (invisible signature).
function signatureSpot(doc, L) {
  let spot = null;
  doc.getPages().forEach((page, index) => {
    const annots = page.node.lookup(L.PDFName.of('Annots'));
    if (!(annots instanceof L.PDFArray)) return;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i);
      if (!(a instanceof L.PDFDict)) continue;
      let ft = a.lookup(L.PDFName.of('FT')); const parent = a.lookup(L.PDFName.of('Parent'));
      if (!ft && parent instanceof L.PDFDict) ft = parent.lookup(L.PDFName.of('FT'));
      if (!ft || ft.toString() !== '/Sig') continue;
      const r = a.lookup(L.PDFName.of('Rect'));
      if (!(r instanceof L.PDFArray) || r.size() < 4) continue;
      const n = [0, 1, 2, 3].map((k) => { const v = r.lookup(k); return v && v.asNumber ? v.asNumber() : 0; });
      const box = { x: Math.min(n[0], n[2]), y: Math.min(n[1], n[3]), w: Math.abs(n[2] - n[0]), h: Math.abs(n[3] - n[1]) };
      if (box.w > 2 && box.h > 2) spot = { index, box, slot: i };
    }
  });
  return spot;
}

const ascii = (t) => String(t || '').normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();

// When the signature checked out, the printout shows the signature box the way a signature-checking viewer
// does ("Signature valid" with a green tick) instead of the "Validity unknown ?" picture that phones and
// shop printers show. The box is redrawn from the verified signer and signing time. Only for 'valid'.
const istStamp = (iso) => {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 330 * 60000), z = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}.${z(d.getUTCMonth() + 1)}.${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())} IST`;
};
function wrap(text, font, size, width) {
  const out = []; let line = '';
  for (const w of text.split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (font.widthOfTextAtSize(t, size) <= width || !line) line = t; else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out;
}
function drawTick(page, L, x, y, s, opacity) {
  // A thick green check mark with a dark outline, inside an s x s square whose bottom-left is (x, y).
  const p1 = { x: x + s * 0.10, y: y + s * 0.50 }, p2 = { x: x + s * 0.38, y: y + s * 0.16 }, p3 = { x: x + s * 0.92, y: y + s * 0.88 };
  const dark = L.rgb(0.05, 0.25, 0.10), green = L.rgb(0.20, 0.66, 0.25);
  for (const [t, c] of [[s * 0.20, dark], [s * 0.14, green]]) {
    page.drawLine({ start: p1, end: p2, thickness: t, color: c, opacity, lineCap: L.LineCapStyle.Round });
    page.drawLine({ start: p2, end: p3, thickness: t, color: c, opacity, lineCap: L.LineCapStyle.Round });
  }
}
function hideWidget(doc, L, spot) {
  // Take the original signature picture off the page so only the redrawn box prints.
  const page = doc.getPage(spot.index);
  const annots = page.node.lookup(L.PDFName.of('Annots'));
  if (annots instanceof L.PDFArray) annots.remove(spot.slot);
}

export async function stampVerified(bytes, sig) {
  const L = await pdfLib();
  const doc = await L.PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const black = L.rgb(0, 0, 0);
  const signer = ascii(sig.signer) || 'the signer';
  const date = istStamp(sig.signedAt);
  const spot = signatureSpot(doc, L);

  if (spot) {
    const page = doc.getPage(spot.index), b = spot.box;
    hideWidget(doc, L, spot);
    page.drawRectangle({ x: b.x, y: b.y, width: b.w, height: b.h, color: L.rgb(1, 1, 1) });
    const pad = Math.max(1, b.h * 0.04);
    // Title "Signature valid" fills the top part of the box.
    let tsize = Math.min(b.h * 0.26, (b.w - 2 * pad) / font.widthOfTextAtSize('Signature valid', 1));
    let bsize = Math.min(tsize * 0.62, b.h * 0.16), lines;
    for (;;) {   // shrink the details until they fit under the title; the date keeps its own line
      lines = wrap(`Digitally signed by ${signer}`, font, bsize, b.w - 2 * pad).concat(date ? wrap(`Date: ${date}`, font, bsize, b.w - 2 * pad) : []);
      if (tsize * 1.1 + lines.length * bsize * 1.15 <= b.h - 2 * pad || bsize < 3) break;
      bsize *= 0.92; tsize = Math.min(tsize, bsize / 0.5);
    }
    // Like the e-Aadhaar printout: the tick sits over the lower-left part of the details.
    const tick = Math.min(b.h * 0.72, b.w * 0.5);
    drawTick(page, L, b.x + b.w * 0.18, b.y + b.h * 0.04, tick, 0.9);
    let y = b.y + b.h - pad - tsize * 0.85;
    page.drawText('Signature valid', { x: b.x + pad, y, size: tsize, font, color: black });
    y -= tsize * 0.35;
    for (const l of lines) { y -= bsize * 1.12; page.drawText(l, { x: b.x + pad, y, size: bsize, font, color: black }); }
  } else {
    // Invisible signature (nothing drawn on the page): a small mark at the bottom-right of page 1.
    const page = doc.getPage(0), mb = page.getMediaBox();
    const size = 7, w = font.widthOfTextAtSize('Signature valid', size + 2) + 26, h = 26;
    const x = mb.x + mb.width - w - 18, y = mb.y + 14;
    page.drawRectangle({ x, y, width: w, height: h, color: L.rgb(1, 1, 1), borderColor: L.rgb(0.2, 0.66, 0.25), borderWidth: 0.8 });
    drawTick(page, L, x + 3, y + 5, 16, 1);
    page.drawText('Signature valid', { x: x + 22, y: y + 14, size: size + 2, font, color: black });
    page.drawText(ascii(signer).slice(0, 48), { x: x + 22, y: y + 5, size: 5.5, font, color: black });
  }
  return doc.save({ useObjectStreams: true });
}

const isPdfFile = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));

// Quick check used by the normal "A file" upload: is this a PDF with a password?
export async function needsUnlock(file) {
  if (!isPdfFile(file)) return false;
  try {
    const tail = new Uint8Array(await file.slice(Math.max(0, file.size - 65536)).arrayBuffer());
    let t = ''; for (let i = 0; i < tail.length; i++) t += String.fromCharCode(tail[i]);
    if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(t) || /\/Encrypt\s*<</.test(t)) return true;
    if (file.size <= 65536) return false;
    const S = await loadPdfSafe();
    return S.inspect(new Uint8Array(await file.arrayBuffer())).encrypted;
  } catch { return false; }
}

const fmtDate = (iso) => {
  if (!iso) return null;
  try { return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; }
};
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CARD = {
  valid: { cls: 'sig-valid', icon: 'check', title: 'Digital signature valid', sub: 'Not changed since it was signed' },
  untrusted: { cls: 'sig-warn', icon: null, mark: '?', title: 'Can’t confirm the signer', sub: 'Not changed, but the signer isn’t traced to a CCA India authority' },
  added: { cls: 'sig-warn', icon: null, mark: '!', title: 'Changed after signing', sub: 'The signed part is intact, but more was added later' },
  changed: { cls: 'sig-bad', icon: null, mark: '!', title: 'Signature broken', sub: 'The file was changed after it was signed' },
  unchecked: { cls: 'sig-warn', icon: null, mark: '?', title: 'Signed, but can’t be checked here', sub: 'This older kind of signature isn’t supported' },
  none: { cls: 'sig-none', icon: null, mark: '–', title: 'Not digitally signed', sub: 'Prints normally' },
};
const NOTE = {
  valid: 'A paper printout can’t carry the digital signature itself, so the printout shows the signature box as “Signature valid” with a green ✓, the way a signature-checking PDF reader shows it. Your receipt says so too.',
  untrusted: 'This can happen with self-made or company certificates. You can still print it.',
  added: 'Some signing tools add information after signing, but it can also mean edits. Get a fresh copy from the sender if you need an original.',
  changed: 'This copy may have been edited. Get a fresh copy from the sender if you need an original. You can still print it; the receipt will say the signature failed.',
  unchecked: 'You can still print it.',
  none: '',
};

export function sigCardHtml(r) {
  const c = CARD[r.status] || CARD.none;
  const rows = [
    ['Signed by', r.signer], ['Certificate issued by', r.issuer],
    r.status === 'valid' ? ['Trusted by', r.root] : null,
    ['Signed on', fmtDate(r.signedAt)],
    r.count > 1 ? ['Signatures', String(r.count)] : null,
  ].filter((x) => x && x[1]);
  return `<div class="sig-head"><span class="sig-dot">${c.icon ? `<i class="ic" data-ic="${c.icon}"></i>` : esc(c.mark)}</span><span><b>${esc(c.title)}</b><span>${esc(c.sub)}</span></span></div>`
    + (r.status !== 'none' && rows.length ? `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '')
    + (NOTE[r.status] ? `<p class="sig-note">${esc(NOTE[r.status])}</p>` : '');
}

// opts: { onFile(file, meta), onError(msg), show() }
export function initProtected(opts) {
  const $ = (id) => document.getElementById(id);
  const input = $('protInput'), pick = $('protPick'), fileBox = $('protFile'), pwBox = $('protPwBox'), pw = $('protPw'),
    pwErr = $('protPwErr'), unlockBtn = $('protUnlock'), sigBox = $('protSig'), useBtn = $('protUse'),
    markBox = $('protMarkBox'), markChk = $('protMark');
  if (!input) return { open() {} };
  let original = null, originalName = '', password = '', ready = null, sig = null;

  const busy = (btn, text) => { btn.disabled = !!text; if (text) { btn.dataset.label = btn.dataset.label || btn.textContent; btn.textContent = text; } else if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.label; } };

  function reset() {
    original = null; password = ''; ready = null; sig = null;
    fileBox.style.display = 'none'; fileBox.classList.remove('open');
    pwBox.style.display = 'none'; sigBox.style.display = 'none'; useBtn.style.display = 'none'; markBox.style.display = 'none';
    pw.value = ''; pwErr.style.display = 'none';
    pick.innerHTML = '<i class="ic" data-ic="file"></i> Choose a PDF';
  }

  async function finish(unlocked) {
    ready = unlocked;
    fileBox.classList.add('open');
    $('protMeta').textContent = password ? 'Unlocked on this phone' : 'Ready';
    pwBox.style.display = 'none';
    sigBox.className = 'sig-card'; sigBox.style.display = 'block';
    sigBox.innerHTML = '<div class="sig-head"><span><b>Checking digital signature…</b></span></div>';
    try {
      const S = await loadPdfSafe();
      sig = await S.verify(original, password);
    } catch { sig = { status: 'unchecked' }; }
    sigBox.className = 'sig-card ' + (CARD[sig.status] || CARD.none).cls;
    sigBox.innerHTML = sigCardHtml(sig);
    markBox.style.display = sig.status === 'valid' ? '' : 'none';
    useBtn.style.display = '';
  }

  async function take(file) {
    reset();
    if (!isPdfFile(file)) { opts.onError('Please choose a PDF file.'); return; }
    opts.show();
    originalName = file.name || 'document.pdf';
    $('protName').textContent = originalName;
    $('protMeta').textContent = `${(file.size / 1024 / 1024).toFixed(file.size > 1048576 ? 1 : 2)} MB · checking…`;
    fileBox.style.display = 'flex';
    pick.innerHTML = '<i class="ic" data-ic="file"></i> Choose a different PDF';
    try {
      original = new Uint8Array(await file.arrayBuffer());
      const S = await loadPdfSafe();
      if (!S.inspect(original).encrypted) { await finish(original); return; }
      try { password = ''; await finish(await S.unlock(original, '')); return; }   // restrictions only, no open password
      catch (e) { if (e.code !== 'bad-password') throw e; }
      $('protMeta').textContent = 'Password-protected';
      pwBox.style.display = 'block';
      setTimeout(() => pw.focus(), 50);
    } catch (e) { opts.onError(e.message || 'This PDF could not be opened.'); }
  }

  async function unlock() {
    const value = pw.value;
    if (!value) { pwErr.textContent = 'Enter the password first.'; pwErr.style.display = ''; return; }
    pwErr.style.display = 'none';
    busy(unlockBtn, 'Unlocking…');
    try {
      const S = await loadPdfSafe();
      const out = await S.unlock(original, value);
      password = value;
      pw.value = '';
      await finish(out);
    } catch (e) {
      if (e.code === 'bad-password') { pwErr.textContent = 'That password didn’t open the file. Check capital letters and try again.'; pwErr.style.display = ''; pw.select(); }
      else opts.onError(e.message || 'This PDF could not be opened.');
    } finally { busy(unlockBtn, null); }
  }

  pick.addEventListener('click', () => input.click());
  input.addEventListener('change', (e) => { const f = e.target.files[0]; input.value = ''; if (f) take(f); });
  unlockBtn.addEventListener('click', unlock);
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); unlock(); } });
  $('protShow').addEventListener('click', () => { pw.type = pw.type === 'password' ? 'text' : 'password'; });
  useBtn.addEventListener('click', async () => {
    if (!ready) return;
    let out = ready;
    if (sig && sig.status === 'valid' && markChk.checked) {
      busy(useBtn, 'Adding the \u2713 mark\u2026');
      try { out = await stampVerified(ready, sig); } catch { out = ready; }   // the mark is a nicety; print without it if it fails
      busy(useBtn, null);
    }
    const file = new File([out], originalName.replace(/\.pdf$/i, '') + '.pdf', { type: 'application/pdf' });
    const signature = sig && sig.status !== 'none' ? { status: sig.status, signer: sig.signer || null } : null;
    password = ''; original = null; useBtn.style.display = 'none';
    opts.onFile(file, { signature });
  });

  return { open: take, reset };
}
