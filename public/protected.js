// "Protected PDF" on the upload page: unlock a password-protected PDF and check its digital signature,
// all on the customer's phone (public/vendor/pdfsafe.js, built from tools/pdfsafe). The password is
// never sent anywhere; only the unlocked copy goes on to the normal upload.
let safePromise = null;
export function loadPdfSafe() {
  if (window.dfPdfSafe) return Promise.resolve(window.dfPdfSafe);
  if (!safePromise) safePromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/pdfsafe.js?v=1';
    s.onload = () => (window.dfPdfSafe ? resolve(window.dfPdfSafe) : reject(new Error('not loaded')));
    s.onerror = () => { safePromise = null; reject(new Error('Could not load the PDF unlocker. Check your internet and try again.')); };
    document.head.appendChild(s);
  });
  return safePromise;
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
  valid: 'A paper printout can’t carry the digital signature itself. Your receipt will say the file’s signature was checked and valid.',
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
    pwErr = $('protPwErr'), unlockBtn = $('protUnlock'), sigBox = $('protSig'), useBtn = $('protUse');
  if (!input) return { open() {} };
  let original = null, originalName = '', password = '', ready = null, sig = null;

  const busy = (btn, text) => { btn.disabled = !!text; if (text) { btn.dataset.label = btn.dataset.label || btn.textContent; btn.textContent = text; } else if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.label; } };

  function reset() {
    original = null; password = ''; ready = null; sig = null;
    fileBox.style.display = 'none'; fileBox.classList.remove('open');
    pwBox.style.display = 'none'; sigBox.style.display = 'none'; useBtn.style.display = 'none';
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
  useBtn.addEventListener('click', () => {
    if (!ready) return;
    const file = new File([ready], originalName.replace(/\.pdf$/i, '') + '.pdf', { type: 'application/pdf' });
    const signature = sig && sig.status !== 'none' ? { status: sig.status, signer: sig.signer || null } : null;
    password = ''; original = null; useBtn.style.display = 'none';
    opts.onFile(file, { signature });
  });

  return { open: take, reset };
}
