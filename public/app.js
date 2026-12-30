// DocuFast India — customer upload + Razorpay Standard Checkout.
// Flow: upload file DIRECTLY to Blob storage (browser -> Blob, bypassing
//   this app's serverless functions entirely for the file bytes — see
//   the comment on MAX_UPLOAD_BYTES below for why) → detect pages →
//   POST /api/jobs (gets razorpayOrderId) → open Razorpay modal →
//   on success, POST /api/verify-payment → show ticket + poll until printed.
import { initTools } from '/tools.js';
import { initBatch } from '/batch.js';
import { initProtected, needsUnlock } from '/protected.js';
import { initDelivery } from '/delivery.js';
import { initMoreOptions } from '/moreopts.js';
let delivery = null; // set up below, once the page is ready

// New uploads go to the PRIVATE store once the server says it is enabled
// (/api/config -> privateUploads); until then the original public store is
// used unchanged.
let configP = null;
function loadConfig() {
  if (!configP) {
    const q = shopSlug ? `?shop=${encodeURIComponent(shopSlug)}` : '';
    configP = fetch('/api/config' + q).then(r => r.json()).catch(() => ({}));
  }
  return configP;
}
function privateUploadsEnabled() { return loadConfig().then(c => !!c.privateUploads); }
// One file to the private store. R2: a signed link from /api/upload-url, then a direct PUT (with progress).
// Otherwise Vercel Blob, as before. onPct(0-100). Returns the stored file's URL.
async function uploadFile(file, onPct) {
  const c = await loadConfig();
  if (c.storage === 'r2') {
    const r = await fetch('/api/upload-url', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, type: file.type || 'application/octet-stream', size: file.size }) });
    const s = await r.json().catch(() => ({}));
    if (!r.ok || !s.putUrl) throw new Error(s.error || 'Upload could not start');
    await new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('PUT', s.putUrl);
      for (const [k, v] of Object.entries(s.headers || {})) x.setRequestHeader(k, v);
      x.upload.onprogress = (e) => { if (e.lengthComputable && onPct) onPct(e.loaded / e.total * 100); };
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error('Upload failed (' + x.status + ')')));
      x.onerror = () => reject(new Error('Network problem while uploading'));
      x.send(file);
    });
    return s.url;
  }
  const { upload } = await import('https://esm.sh/@vercel/blob@2.8.2/client');
  const blob = await upload(file.name, file, { access: 'private', handleUploadUrl: '/api/blob-upload-token?private=1',
    onUploadProgress: ({ percentage }) => onPct && onPct(percentage) });
  return blob.url;
}

// Display prices (paise per page) come from the shop's price list; the server
// recomputes the amount from the same list when the order is created.
let prices = { bw: 200, color: 800, duplexBw: null, duplexColor: null };
// Finishing — the same rule as the server's calcFinishing (lib/pricing.js). `pages` = printed sides.
// Spiral per book, lamination per sheet, staple / file cover / hard binding per copy (one binding only).
function finishOf(pages, copies, duplex, paper, fin, booklet) {
  const out = { books: 0, sheets: 0, staples: 0, covers: 0, hard: 0, booklet: booklet ? copies : 0, amount: 0, error: '' };
  if (!fin) return out;
  const perCopy = duplex && paper !== 'glossy' ? Math.ceil(pages / 2) : pages;
  if ([fin.spiral, fin.staple, fin.hard].filter(Boolean).length > 1) out.error = 'Please choose one binding: staple, spiral or hard binding.';
  if (fin.spiral && prices.spiral && perCopy >= 2) { out.books = copies * Math.ceil(perCopy / (prices.spiralMaxSheets || 100)); out.amount += out.books * prices.spiral; }
  if (fin.staple && prices.staple) {
    if (perCopy < 2) out.error = out.error || 'A staple needs at least 2 sheets.';
    else if (perCopy > 50) out.error = out.error || 'One staple holds up to 50 sheets. Please choose spiral or hard binding.';
    else { out.staples = copies; out.amount += copies * prices.staple; }
  }
  if (fin.hard && prices.hardBind && perCopy >= 2) { out.hard = copies; out.amount += copies * prices.hardBind; }
  if (fin.cover && prices.fileCover) { out.covers = copies; out.amount += copies * prices.fileCover; }
  if (fin.laminate && prices.laminate) { out.sheets = perCopy * copies; out.amount += out.sheets * prices.laminate; }
  return out;
}
// Bond, Legal and A3 (print additions build 2): [B&W price key, colour price key], per printed side.
const PAPER_KEYS = { bond: ['bond', 'bondColor'], legal: ['legalBw', 'legalColor'], a3: ['a3Bw', 'a3Color'] };
const PAPER_LABEL = { bond: 'bond paper', legal: 'Legal size paper', a3: 'A3 paper' };
function paperOffered(p) {
  const k = PAPER_KEYS[p]; if (!k) return false;
  if (!prices[k[0]] && !prices[k[1]]) return false;
  return p === 'bond' || (can.papers || []).includes(p);   // Legal / A3 need a printer that takes the size
}
function perPage(mode, duplex, paper = state.paper) {
  if (paper === 'glossy' && prices.glossy) return prices.glossy;   // glossy photo paper: its own price
  if (PAPER_KEYS[paper]) { const v = prices[PAPER_KEYS[paper][mode === 'color' ? 1 : 0]]; if (v) return v; }
  const single = mode === 'color' ? prices.color : prices.bw;
  const dbl = mode === 'color' ? prices.duplexColor : prices.duplexBw;
  return duplex && dbl ? dbl : single;
}
const rs = paise => '₹' + (paise / 100).toFixed(paise % 100 === 0 ? 0 : 2);

// Vercel's serverless functions hard-cap request bodies at roughly 4.5MB
// regardless of any app-level config — a real multi-page scanned PDF (ID
// proofs, mark sheets, a phone-scanned assignment — completely normal for a
// print shop customer) routinely exceeds that. Uploading straight to Blob
// storage from the browser sidesteps the limit entirely; this is just a
// sanity ceiling so nobody accidentally uploads something absurd.
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25MB

// Shops link customers here via /?shop=<their-slug> (see /admin for that
// shop's URL). No slug in the URL just means "no specific shop assigned" —
// only the legacy single-shop agent setup will pick those jobs up.
const shopSlug = new URLSearchParams(window.location.search).get('shop');
// Opened from the DocuFast India app: its private reference arrives in the #hash (never sent to servers in the URL)
// and is kept for this tab, so the order also shows in the app under "My prints".
const appRef = (() => {
  try {
    const m = /(?:^|[#&])ref=([A-Za-z0-9_-]{24,80})/.exec(location.hash);
    if (m) { sessionStorage.setItem('df_app_ref', m[1]); history.replaceState(null, '', location.pathname + location.search); }
    return sessionStorage.getItem('df_app_ref') || undefined;
  } catch { return undefined; }
})();

// Compresses photo uploads client-side before they ever leave the browser.
// A modern phone photo is routinely 8-15MB at 12+ megapixels — way more
// resolution than printing actually needs — and every byte trimmed here is
// a byte never charged for Blob storage or the bandwidth of downloading it
// back down to the shop's PC to print. Runs entirely in the browser via
// Canvas, no library needed.
//
// PDFs are deliberately left untouched: reliably recompressing an existing
// PDF's embedded images needs a much heavier library and real testing
// against varied real-world files — a subtly-corrupted customer ID proof
// or certificate is a far worse outcome than the storage cost saved, so
// this isn't attempted here.
const COMPRESSIBLE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp'];
const MAX_IMAGE_DIMENSION = 2480; // ~A4 at 300dpi — plenty for a printed page
const JPEG_QUALITY = 0.82;

async function compressImageIfNeeded(file) {
  if (!COMPRESSIBLE_TYPES.includes(file.type)) return file;

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file; // decode failed for some reason — upload the original rather than block the customer

  let { width, height } = bitmap;
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    const scale = MAX_IMAGE_DIMENSION / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();

  const compressedBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  if (!compressedBlob || compressedBlob.size >= file.size) return file; // didn't actually help — keep the original

  // Re-encoded as JPEG regardless of the original format, so rename to
  // match — avoids a .png file that's actually JPEG bytes confusing
  // anything downstream that sniffs the extension.
  const newName = file.name.replace(/\.[^.]+$/, '') + '.jpg';
  return new File([compressedBlob], newName, { type: 'image/jpeg' });
}

function payLabel() {
  if (payBtn && payBtn.dataset.test) return 'Place test order (free)';
  if (state.account) return 'Bill to ' + state.account.name + ' & print';
  const amt = (amountLabel && amountLabel.textContent || '').replace(/\.00$/, '');
  return 'Pay ' + (amt && amt !== '₹0' ? amt + ' ' : '') + (delivery && delivery.on() ? '& get it delivered' : '& print');
}
const state = { exact: false, account: null, file: null, blobUrl: null, pages: 1, copies: 1, colorMode: 'bw', duplex: 'single', paper: 'plain', service: null, coupon: null, finishing: { spiral: false, laminate: false, staple: false, cover: false, hard: false, hardColour: 'navy', hardWords: '' } };

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
const camInput = document.getElementById('camInput');
const filenameLabel = document.getElementById('filenameLabel');
const pagesInput = document.getElementById('pages');
const pagesField = document.getElementById('pagesField');
const copiesInput = document.getElementById('copies');
const amountLabel = document.getElementById('amountLabel');
const payBtn = document.getElementById('payBtn');
const counterBtn = document.getElementById('counterBtn');
let counterCfg = null, counterTotal = 0;
const next1 = document.getElementById('next1');
const uploadStatus = document.getElementById('uploadStatus');

function setStatus(text, cls) { uploadStatus.textContent = text; uploadStatus.className = 'upload-status' + (cls ? ' ' + cls : ''); }

// --- Steps ---
const STEP_SUB = { 1: 'Step 1 · add what you want to print', 2: 'Step 2 · how should we print it?', 3: 'Step 3 · check and pay' };
let curStep = 1;
function goStep(n) {
  curStep = n;
  const hs = document.getElementById('hdSub'); if (hs) hs.textContent = STEP_SUB[n];
  [1, 2, 3].forEach(i => { document.getElementById('step' + i).style.display = i === n ? 'block' : 'none'; });
  document.querySelectorAll('#steps li').forEach(li => {
    const i = Number(li.dataset.step);
    li.className = i === n ? 'on' : i < n ? 'done' : '';
  });
  // Step 2 has the total + Continue bar; step 3 has its own Pay button.
  document.getElementById('priceBar').style.display = n === 2 ? 'flex' : 'none';
  updatePrice();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
next1.addEventListener('click', () => { if (batch.active) { batch.enterOptions(); goStep(2); } else if (state.blobUrl) goStep(2); });
document.getElementById('next2').addEventListener('click', () => goStep(3));
document.getElementById('back2').addEventListener('click', () => goStep(1));
document.getElementById('back3').addEventListener('click', () => goStep(2));
// Header back: a step back inside the page, or leave the page from step 1.
document.getElementById('hdBack').addEventListener('click', () => {
  if (curStep > 1) return goStep(curStep - 1);
  if (history.length > 1 && document.referrer && new URL(document.referrer).host === location.host) history.back();
  else location.href = '/';
});
// "Add files" opens the picker (more files join the list once one is chosen).
document.getElementById('addFiles').addEventListener('click', () => { if (!needConsent()) fileInput.click(); });
// Business account code: tucked behind a link until asked for.
document.getElementById('acctOpen').addEventListener('click', () => {
  document.getElementById('acctRow').style.display = ''; document.getElementById('acctLink').style.display = 'none';
  document.getElementById('acctInput').focus();
});
// The picked file as a row: type badge, name, "24 pages · ready".
function showFileRow(name, meta, ready) {
  const ext = (String(name).split('.').pop() || '').toUpperCase();
  document.getElementById('fileBadge').textContent = ext === 'JPEG' ? 'JPG' : ext === 'DOCX' ? 'DOC' : ext.slice(0, 4) || 'FILE';
  document.getElementById('fileMeta').textContent = meta || '';
  document.getElementById('fileOk').style.visibility = ready ? 'visible' : 'hidden';
  dropzone.classList.toggle('has-file', !!name);
}

// Show the shop's real prices on the option cards.
loadConfig().then(cfg => {
  if (cfg.prices) prices = cfg.prices;
  if (cfg.shopName) {
    document.getElementById('hdTitle').textContent = 'Print at ' + cfg.shopName;
    const line = document.getElementById('shopLine');
    line.textContent = '';
    if (cfg.shopLogo) { const im = document.createElement('img'); im.className = 'shop-logo'; im.src = cfg.shopLogo; im.alt = ''; line.append(im); }
    const nm = document.createElement('span'); nm.textContent = 'Printing at '; const b0 = document.createElement('b'); b0.textContent = cfg.shopName; nm.append(b0); line.append(nm);
    if (cfg.verified) { const b = document.createElement('span'); b.className = 'vbadge'; b.textContent = '\u2713 Verified DocuFast shop'; b.title = 'The DocuFast team has checked this shop'; line.append(' ', b); }
    // Closed, on a break or paused (shop timing): say so, and whether files can still be sent now.
    const st = cfg.status;
    if (st && st.state !== 'open') {
      const w = document.createElement('div'); w.className = st.takesOrders ? 'shop-warn shop-later' : 'shop-warn';
      w.textContent = st.takesOrders
        ? `${st.label}. You can still send your files now; they print ${st.state === 'busy' ? 'as soon as the shop is back' : 'when the shop opens'}.`
        : `${st.label}. This shop is not taking orders right now. Please choose another shop or come back later.`;
      line.append(w);
    } else if (cfg.printerProblem) { const w = document.createElement('div'); w.className = 'shop-warn'; w.textContent = "This shop's printer is not ready right now. Please try again in a few minutes."; line.append(w); }
  }
  applyAbilities(cfg.can);
  // Glossy photo paper: offered only when the shop has set a glossy price.
  if (prices.glossy && document.getElementById('paperGroup')) document.getElementById('paperGroup').style.display = '';
  batch.setGlossy && batch.setGlossy(!!prices.glossy);
  renderPriceLabels();
});

// Glossy photo paper is one-sided: choosing it switches to single-sided and greys out double-sided.
function setPaper(p) {
  state.paper = p === 'glossy' && prices.glossy ? 'glossy' : paperOffered(p) ? p : 'plain';
  document.querySelectorAll('.cards[data-group="paper"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === state.paper));
  const dbl = document.querySelector('.cards[data-group="duplex"] .ocard[data-value="double"]');
  const glossy = state.paper === 'glossy';
  const pn = document.getElementById('paperNote'); if (pn) pn.style.display = glossy ? '' : 'none';
  if (dbl && !dbl.classList.contains('nocap')) { dbl.classList.toggle('glossyoff', glossy); dbl.disabled = glossy; }
  if (glossy && state.duplex === 'double') { state.duplex = 'single'; document.querySelectorAll('.cards[data-group="duplex"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === 'single')); }
  renderPriceLabels(); updatePrice();
  if (typeof mo !== 'undefined') mo.refresh();
}
// Bond, Legal, A3 under More options: only what this shop offers (Legal and A3 for PDFs only).
function paintPaperMore() {
  const box = document.getElementById('paperMore'); if (!box) return;
  const pdf = /\.pdf$/i.test(state.file?.name || '');
  let shown = 0;
  for (const p of ['bond', 'legal', 'a3']) {
    const card = box.querySelector(`.ocard[data-value="${p}"]`);
    const ok = paperOffered(p) && (p === 'bond' || pdf);
    card.style.display = ok ? '' : 'none'; if (ok) shown++;
    const k = PAPER_KEYS[p], bw = prices[k[0]], col = prices[k[1]];
    const sp = card.querySelector('span');
    if (sp) sp.textContent = bw && col ? `${rs(bw)} · colour ${rs(col)}` : bw ? `${rs(bw)}/side · B&W` : col ? `${rs(col)}/side · colour` : '';
  }
  if (!shown && PAPER_KEYS[state.paper]) setPaper('plain');
  box.style.display = shown ? '' : 'none';
  const k = PAPER_KEYS[state.paper];
  let note = '';
  if (k) {
    const mode = state.colorMode === 'color' ? 1 : 0;
    note = !prices[k[mode]] ? `This shop prints ${PAPER_LABEL[state.paper]} in ${mode ? 'black & white' : 'colour'} only.` : `Prints when the shop loads ${PAPER_LABEL[state.paper]}.`;
    if (state.paper !== 'bond') note += ` Your pages are fitted to ${state.paper === 'a3' ? 'A3' : 'Legal'} size.`;
  }
  document.getElementById('paperMoreNote').textContent = note;
  state.paperError = k && !prices[k[state.colorMode === 'color' ? 1 : 0]] ? `This shop prints ${PAPER_LABEL[state.paper]} in ${state.colorMode === 'color' ? 'black & white' : 'colour'} only. Please change the colour or the paper.` : '';
}

// ---- What this shop can print ----
// Options the shop's printer can't do are greyed out and can't be picked (the server refuses them too).
let can = { color: true, duplex: true };
function lockCard(group, value, note) {
  const card = document.querySelector(`.cards[data-group="${group}"] .ocard[data-value="${value}"]`);
  if (!card) return;
  card.classList.add('nocap'); card.disabled = true; card.setAttribute('aria-disabled', 'true');
  card.title = note;
  const sp = card.querySelector('span'); if (sp) { sp.id = ''; sp.textContent = 'Not at this shop'; }
  const row = card.closest('.cards');
  if (!row.nextElementSibling || !row.nextElementSibling.classList.contains('cap-msg')) {
    const m = document.createElement('div'); m.className = 'cap-msg'; m.textContent = note; row.after(m);
  }
}
function applyAbilities(c) {
  if (!c) return;
  can = { color: c.color !== false, duplex: c.duplex !== false, hand: c.hand === true, papers: Array.isArray(c.papers) ? c.papers : [] };
  if (!can.color) {
    lockCard('color', 'color', 'This shop prints black & white only.');
    if (state.colorMode === 'color') setColourMode('bw');
    // Passport photos and photo collages need a colour printer.
    document.querySelectorAll('#modes .mode[data-tool="tool-passport-photo"], #modes .mode[data-tool="tool-photo-collage"]').forEach(b => {
      b.classList.add('nocap'); b.setAttribute('aria-disabled', 'true'); b.title = 'Needs a colour printer. This shop prints black & white only.';
      const sub = b.querySelector('.tsub'); if (sub) sub.textContent = 'Needs colour · not here';
      b.addEventListener('click', e => { e.stopImmediatePropagation(); e.preventDefault(); setStatus('Photo prints need a colour printer. This shop prints black & white only.', 'err'); }, true);
    });
  }
  if (!can.duplex) {
    lockCard('duplex', 'double', 'This shop prints on one side only.');
    if (state.duplex === 'double') { state.duplex = 'single'; document.querySelectorAll('.cards[data-group="duplex"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === 'single')); }
  }
  batch.setAbilities && batch.setAbilities(can);
}
function renderPriceLabels() {
  document.getElementById('priceBw').textContent = rs(prices.bw) + '/page';
  if (can.color) document.getElementById('priceColor').textContent = rs(prices.color) + '/page';
  renderFinishing();
  if (prices.glossy && document.getElementById('priceGlossy')) document.getElementById('priceGlossy').textContent = rs(prices.glossy) + '/page · for photos';
  const dbl = perPage(state.colorMode, true, 'plain');
  const single = perPage(state.colorMode, false, 'plain');
  if (can.duplex) document.getElementById('priceDouble').textContent = can.hand ? (dbl === single ? 'Both sides · shop turns the sheets' : rs(dbl) + '/page · shop turns the sheets') : dbl === single ? 'Both sides · saves paper' : rs(dbl) + '/page · saves paper';
  paintPaperMore();
}

// --- File pick ---
// DPDP: no file is chosen or uploaded until the customer has given consent.
const consentChk = document.getElementById('consentChk');
const consentBox = document.getElementById('consentBox');
document.getElementById('privacyToggle').addEventListener('click', e => {
  e.preventDefault();
  const n = document.getElementById('privacyNote');
  n.style.display = n.style.display === 'none' ? 'block' : 'none';
});
consentChk.addEventListener('change', () => { if (consentChk.checked) { consentBox.classList.remove('need'); setStatus(''); } });
function needConsent() {
  if (consentChk.checked) return false;
  consentBox.classList.add('need');
  setStatus('Please tick the consent box above before choosing a file.', 'err');
  consentBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

dropzone.addEventListener('click', () => { if (!needConsent()) fileInput.click(); });
// Tool panels (photos, passport, service) also need consent before any file is picked.
document.addEventListener('click', e => {
  if (e.target.closest('#photosAdd, #passportPick, #serviceSlots button, #sheetSlots .pick') && needConsent()) { e.stopImmediatePropagation(); e.preventDefault(); }
}, true);
document.getElementById('camBtn').addEventListener('click', () => { if (!needConsent()) camInput.click(); });
['dragover', 'dragenter'].forEach(e => dropzone.addEventListener(e, ev => { ev.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach(e => dropzone.addEventListener(e, ev => { ev.preventDefault(); dropzone.classList.remove('drag'); }));
dropzone.addEventListener('drop', e => { pickFiles(e.dataTransfer.files); });
fileInput.addEventListener('change', e => { pickFiles(e.target.files); e.target.value = ''; });
// Shared from the gallery into the DocuFast app: the app hands the files over once we say we're ready.
// Consent first (DPDP): they wait until the box is ticked.
let sharedFiles = null;
window.addEventListener('df-app-files', e => {
  if (consentChk.checked) return pickFiles(e.detail);
  sharedFiles = e.detail;
  consentBox.classList.add('need');
  // Show which files came in, so the empty "choose files" box doesn't look like nothing arrived.
  const dzB = dropzone.querySelector('.dz-empty b'), dzS = dropzone.querySelector('.dz-empty small');
  if (dzB) dzB.textContent = sharedFiles.length > 1 ? `${sharedFiles.length} files ready to print` : `${sharedFiles[0].name || 'Your file'} is ready`;
  if (dzS) dzS.textContent = 'Tick the box below to add ' + (sharedFiles.length > 1 ? 'them' : 'it');
  setStatus(`${sharedFiles.length} file${sharedFiles.length > 1 ? 's' : ''} from your phone ${sharedFiles.length > 1 ? 'are' : 'is'} ready. Tick the box above to add ${sharedFiles.length > 1 ? 'them' : 'it'}.`, 'ok');
  consentBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
consentChk.addEventListener('change', () => { if (consentChk.checked && sharedFiles) { const f = sharedFiles; sharedFiles = null; pickFiles(f); } });
if (window.dfTellApp) window.dfTellApp({ type: 'ready' });
camInput.addEventListener('change', e => { state.exact = false; if (e.target.files[0]) { if (batch.active || state.blobUrl) pickFiles([e.target.files[0]]); else handleFile(e.target.files[0]); } e.target.value = ''; });

async function handleFile(file, { skipCompress = false, signature = null } = {}) {
  if (needConsent()) return;
  // A password-protected PDF can't be printed as it is: open the Protected PDF tool with it instead.
  if (!signature && await needsUnlock(file)) { batch.reset(); prot.open(file); return; }
  state.signature = signature || null;
  batch.reset();
  next1.disabled = true;
  state.blobUrl = null;
  if (!skipCompress && COMPRESSIBLE_TYPES.includes(file.type)) {
    filenameLabel.textContent = file.name;
    next1.textContent = 'Preparing…'; dfFill(next1, 4);
    setStatus('Compressing image…');
    file = await compressImageIfNeeded(file);
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    setStatus(`That file is too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Max size is ${MAX_UPLOAD_BYTES / 1024 / 1024}MB.`, 'err');
    dfFill(next1, null);
    return;
  }

  state.file = file;
  filenameLabel.textContent = file.name; showFileRow(file.name, 'Uploading…', false);
  pagesField.style.display = 'none';
  next1.textContent = 'Uploading…';
  dfFill(next1, 6);
  setStatus('Uploading file…');

  try {
    const onUploadProgress = ({ percentage }) => { next1.textContent = `Uploading… ${Math.round(percentage)}%`; dfFill(next1, 6 + percentage * 0.74); };
    if (!(await privateUploadsEnabled())) throw new Error('Secure upload is not available right now. Please try again shortly.');
    state.blobUrl = await uploadFile(file, (percentage) => onUploadProgress({ percentage }));
  } catch (err) {
    setStatus('Upload failed: ' + err.message + ' — please try again.', 'err');
    dfFill(next1, null);
    next1.textContent = 'Choose a file to continue';
    return;
  }

  next1.textContent = 'Detecting pages…';
  dfCreep(next1, 80, 98);
  setStatus('Detecting page count…');

  // The server fetches the uploaded file itself to count pages (no request
  // body size limit that way).
  let detected = 0;
  try {
    const res = await fetch('/api/detect-pages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, blobUrl: state.blobUrl }),
    });
    const data = await res.json();
    if (data.problem) {
      // Would fail at the printer after being paid for — stop here and say why.
      setStatus(data.problem, 'err');
      state.blobUrl = null;
      dfFill(next1, null);
      next1.disabled = true;
      next1.textContent = 'Choose a different file';
      return;
    }
    if (data.pages && data.pages > 0) detected = data.pages;
  } catch { /* fall through to manual entry */ }

  if (detected) {
    state.pages = detected;
    pagesInput.value = detected;
    pagesField.style.display = 'none';
    setStatus(`✓ ${file.name} — ${detected} page${detected > 1 ? 's' : ''} detected`, 'ok');
  } else {
    state.pages = 1;
    pagesInput.value = 1;
    pagesField.style.display = 'block';
    document.getElementById('pagesNote').textContent = 'We could not count the pages automatically — please enter how many pages to print.';
    setStatus('✓ Uploaded', 'ok');
  }

  document.getElementById('fileChip').textContent = `${file.name.replace(/\.[a-z0-9]+$/i, '')} · ${state.pages} pg`;
  showFileRow(file.name, `${state.pages} page${state.pages > 1 ? 's' : ''} · ready`, true);
  if (typeof mo !== 'undefined') mo.reset();   // a new file starts with normal options
  dfFillDone(next1);
  next1.disabled = false;
  next1.textContent = `Continue · ${state.pages} page${state.pages > 1 ? 's' : ''}`;
}

// --- Options ---
document.querySelectorAll('.cards').forEach(row => {
  row.querySelectorAll('.ocard').forEach(card => {
    card.addEventListener('click', () => {
      if (card.classList.contains('nocap')) return;   // the shop can't print this
      row.querySelectorAll('.ocard').forEach(o => o.classList.remove('active'));
      card.classList.add('active');
      if (row.dataset.group === 'color') { state.colorMode = card.dataset.value; state.preset = ''; }
      if (row.dataset.group === 'duplex') { state.duplex = card.dataset.value; state.preset = ''; if (state.duplex === 'single' && state.layout) state.layout.booklet = false; }
      if (row.dataset.group === 'paper') setPaper(card.dataset.value);
      if (row.dataset.group === 'nup' || row.dataset.group === 'fit') return;   // run by moreopts.js
      renderPriceLabels();
      updatePrice();
      if (typeof mo !== 'undefined') mo.refresh();
    });
  });
});
pagesInput.addEventListener('input', () => {
  state.pages = Math.max(1, parseInt(pagesInput.value) || 1);
  document.getElementById('fileChip').textContent = `${(state.file?.name || '').replace(/\.[a-z0-9]+$/i, '')} · ${state.pages} pg`;
  showFileRow(state.file?.name || '', `${state.pages} page${state.pages > 1 ? 's' : ''} · ready`, true);
  updatePrice();
});
function setCopies(n) { state.copies = Math.min(500, Math.max(1, n || 1)); copiesInput.value = state.copies; updatePrice(); }
copiesInput.addEventListener('input', () => { state.copies = Math.min(500, Math.max(1, parseInt(copiesInput.value) || 1)); updatePrice(); });
document.getElementById('copiesMinus').addEventListener('click', () => setCopies(state.copies - 1));
document.getElementById('copiesPlus').addEventListener('click', () => setCopies(state.copies + 1));

function updatePrice() {
  if (batch && batch.active) { batch.paintPrice(); return; }
  if (typeof renderFinishing === 'function' && document.getElementById('finishGroup')) renderFinishing();
  // Printed sides and their price after More options (pages to print, pages on one side, booklet, colour on some pages).
  const c = typeof mo !== 'undefined' ? mo.calc() : { sides: state.pages, duplex: state.duplex === 'double', amount: perPage(state.colorMode, state.duplex === 'double') * state.pages * state.copies, error: '' };
  const per = perPage(state.colorMode === 'mixed' ? 'bw' : state.colorMode, c.duplex);
  const fee = state.service ? state.service.fee : 0;
  const discount = state.coupon ? state.coupon.discount : 0;
  const fin = finishOf(c.sides, state.copies, c.duplex, state.paper, state.finishing, c.booklet);
  const printTotal = c.amount + fin.amount + fee - discount;
  state.optionError = c.error || fin.error || state.paperError || '';
  const dFee = delivery ? delivery.fee() : 0;
  const total = printTotal + dFee;
  amountLabel.textContent = '₹' + (total / 100).toFixed(2);
  document.getElementById('priceSub').textContent = state.optionError ? state.optionError :
    (c.mixed ? `${c.mixed.colour} colour + ${c.mixed.bw} B&W page${c.mixed.bw === 1 ? '' : 's'} × ${state.copies}` : `${c.sides} ${c.sides === state.pages ? 'page' : 'printed side'}${c.sides > 1 ? 's' : ''} × ${state.copies} cop${state.copies > 1 ? 'ies' : 'y'} × ${rs(per)}`) + (fin.amount ? ` + ${rs(fin.amount)} finishing` : '') + (fee ? ` + ${rs(fee)} service` : '') + (discount ? ` − ${rs(discount)} coupon` : '') + (dFee ? ` + ${rs(dFee)} delivery` : '');
  const sum = document.getElementById('summary');
  if (sum) {
    const name = (state.file?.name || '—').replace(/\.[a-z0-9]+$/i, '');
    const lay = state.layout || {};
    const how = [state.colorMode === 'color' ? 'Colour' : state.colorMode === 'mixed' ? `Colour on pages ${state.colorPages.trim()}, rest B/W` : 'B/W', c.duplex ? (can.hand ? 'both sides (shop turns the sheets)' : 'both sides') : 'one side', state.paper === 'glossy' ? 'glossy photo paper' : PAPER_LABEL[state.paper] || '',
      lay.booklet ? 'booklet' : lay.nup > 1 ? `${lay.nup} pages on a side` : '', lay.range && lay.range.trim() ? `pages ${lay.range.trim()}` : ''].filter(Boolean).join(', ');
    const lines = [
      [`${name} · ${c.sides} ${lay.nup > 1 || lay.booklet ? 'sides' : 'pg'} × ${state.copies}`, how + (c.mixed ? '' : ' · ' + rs(per) + '/page'), rs(c.amount)],
      ...(state.service ? [[state.service.name, 'Service fee', fee ? rs(fee) : 'Free']] : []),
      ...(fin.books ? [[`Spiral binding × ${fin.books} book${fin.books > 1 ? 's' : ''}`, name, rs(fin.books * prices.spiral)]] : []),
      ...(fin.sheets ? [[`Lamination × ${fin.sheets} sheet${fin.sheets > 1 ? 's' : ''}`, name, rs(fin.sheets * prices.laminate)]] : []),
      ...(fin.staples ? [[`Staple × ${fin.staples}`, name, rs(fin.staples * prices.staple)]] : []),
      ...(fin.covers ? [[`File cover × ${fin.covers}`, name, rs(fin.covers * prices.fileCover)]] : []),
      ...(fin.hard ? [[`Hard binding × ${fin.hard}`, `${state.finishing.hardColour} cover${state.finishing.hardWords.trim() ? ', “' + state.finishing.hardWords.trim() + '”' : ''}`, rs(fin.hard * prices.hardBind)]] : []),
      ...(fin.booklet ? [['Booklet: folded and stapled', name, 'Free']] : []),
      ...(discount ? [['Coupon ' + state.coupon.code, '', '− ' + rs(discount)]] : []),
      ...(delivery && delivery.feeRows ? delivery.feeRows() : []),
    ];
    paintSummary(sum, lines, '₹' + (total / 100).toFixed(2));
  }
  const dOk = !delivery || delivery.ready();
  payBtn.disabled = !state.blobUrl || !dOk || !!state.optionError;
  const n2 = document.getElementById('next2'); if (n2) n2.disabled = !!state.optionError;
  if (state.blobUrl && !dOk) payBtn.textContent = delivery.problem(); else if (!payBtn.textContent.includes('…')) payBtn.textContent = payLabel();
  syncCounter(printTotal);
}

// --- Pay at counter: shown when the shop allows it, for pickup orders up to its limit ---
let testMode = false;
loadConfig().then(c => {
  counterCfg = c.counter || null; syncCounter();
  // Signed in to the owner dashboard in this browser: every order here is a free test order.
  if (c.testMode) {
    testMode = true;
    const b = document.createElement('div'); b.className = 'test-banner';
    b.innerHTML = '<b>TEST MODE</b> No money is charged and nothing is printed. You are signed in to the owner dashboard on this browser. Sign out there to order as a real customer.';
    document.body.prepend(b);
    payBtn.dataset.test = '1'; payBtn.textContent = payLabel();
  }
});
function syncCounter(total) {
  if (typeof total === 'number') counterTotal = total;
  const box = document.getElementById('counterBox');
  const show = !!(counterCfg && counterCfg.available) && !state.account && !(delivery && delivery.on());
  box.style.display = show ? 'block' : 'none';
  document.getElementById('payNowNote').style.display = show ? 'block' : 'none';
  document.getElementById('payNote').style.display = 'block';
  if (!show) return;
  const over = counterTotal > counterCfg.max;
  if (!counterBtn.textContent.includes('…')) counterBtn.disabled = payBtn.disabled || over || counterTotal <= 0;
  document.getElementById('counterNote').textContent = over
    ? `Pay at counter is for orders up to ${rs(counterCfg.max)}. Please pay online for this one.`
    : 'Prints when you reach the shop. Pay there by cash or UPI.';
}
window.dfSyncCounter = syncCounter;
counterBtn.addEventListener('click', () => startOrder('counter'));

function resetPayButtons() {
  payBtn.disabled = false; payBtn.textContent = payLabel();
  counterBtn.innerHTML = window.dfIcon ? window.dfIcon('store') + ' Pay at the counter instead' : 'Pay at the counter instead';
  syncCounter();
}
async function holdAtCounter(codes, tokens) {
  const r = await fetch('/api/jobs/counter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codes, tokens }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Could not place the order');
  return d;
}
window.dfHoldAtCounter = holdAtCounter;
window.dfResetPay = resetPayButtons;

// --- Pay button ---
payBtn.addEventListener('click', () => startOrder('online'));
async function startOrder(mode) {
  if (batch.active) return batch.pay(mode);
  if (!state.blobUrl) return;
  if (state.optionError) { alert(state.optionError); return; }
  // Colour on some pages becomes two print jobs (a B&W part and a colour part): placed as a multi-file order.
  if (state.colorMode === 'mixed') {
    return batch.pay(mode, [{ filename: state.file.name, blobUrl: state.blobUrl, pages: state.pages, copies: state.copies, colorMode: 'mixed', colorPages: state.colorPages, duplex: false,
      layout: mo.payload(), finishing: finishingPayload(), paper: state.paper !== 'plain' ? state.paper : undefined }]);
  }
  // Both sides at a shop that turns the sheets by hand: the front sides and the back sides are two print jobs.
  if (can.hand && mo.calc().duplex) {
    return batch.pay(mode, [{ filename: state.file.name, blobUrl: state.blobUrl, pages: state.pages, copies: state.copies, colorMode: state.colorMode, duplex: true,
      layout: mo.payload(), finishing: finishingPayload(), paper: state.paper !== 'plain' && state.paper !== 'glossy' ? state.paper : undefined }]);
  }
  payBtn.disabled = true; counterBtn.disabled = true;
  if (mode === 'counter') counterBtn.textContent = 'Placing order…'; else payBtn.textContent = 'Creating order…';

  let createData;
  try {
    const res = await window.dfHumanFetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: state.file.name,
        blobUrl: state.blobUrl,
        pages: state.pages,
        copies: state.copies,
        colorMode: state.colorMode,
        duplex: state.duplex === 'double',
        shopSlug,
        serviceId: state.service ? state.service.id : undefined,
        couponCode: state.coupon ? state.coupon.code : undefined,
        consent: consentChk.checked,
        accountCode: state.account ? state.account.code : undefined,
        exactSize: state.exact ? true : undefined,
        paper: state.paper !== 'plain' ? state.paper : undefined,
        finishing: finishingPayload(),
        layout: mo.payload() || undefined,
        appRef,
        delivery: delivery ? delivery.payload() : undefined,
        testMode: testMode || undefined,
        signature: state.signature || undefined,
      }),
    });
    createData = await res.json();
    if (!res.ok) throw new Error(createData.error || 'Could not create order');
    rememberDeleteToken(createData.code, createData.deleteToken);
  } catch (err) {
    alert(err.message);
    resetPayButtons();
    return;
  }

  if (createData.testPaid) { showTicket(createData.job); pollUntilPrinted(createData.job.code); return; }
  if (mode === 'counter' && !createData.accountBilled) {
    try {
      const d = await holdAtCounter([createData.code], { [createData.code]: createData.deleteToken });
      showTicket(d.job);
      pollUntilPrinted(d.job.code);
    } catch (err) { alert(err.message); resetPayButtons(); }
    return;
  }
  if (createData.accountBilled) {
    showTicket(createData.job);
    pollUntilPrinted(createData.job.code);
  } else if (createData.razorpayEnabled) {
    openRazorpayModal(createData);
  } else {
    // Mock fallback
    payBtn.textContent = 'Confirming (mock)…';
    await new Promise(r => setTimeout(r, 800));
    const payRes = await fetch(`/api/jobs/${createData.code}/pay`, { method: 'POST' });
    const payData = await payRes.json();
    if (!payRes.ok) { alert(payData.error); resetPayButtons(); return; }
    showTicket(payData.job);
    pollUntilPrinted(payData.job.code);
  }
}

// --- Razorpay Standard Checkout modal ---
async function openRazorpayModal({ code, amount, razorpayOrderId, razorpayKeyId }) {
  if (window.dfRazorpay && !(await window.dfRazorpay())) { alert('The payment window could not load. Check your internet and try again.'); resetPayButtons(); return; }
  const options = {
    key: razorpayKeyId,
    amount: amount,           // in paise
    currency: 'INR',
    name: 'DocuFast India',
    description: `Print job — ${state.file.name}`,
    order_id: razorpayOrderId,
    webview_intent: true,   // show UPI apps (GPay, PhonePe…) inside the DocuFast app
    handler: async function (response) {
      try { window.DFNative && DFNative.closePayWindow && DFNative.closePayWindow(); } catch (e) { /* not in the app */ }
      // response = { razorpay_payment_id, razorpay_order_id, razorpay_signature }
      // Always verify on the server — never trust this callback alone.
      payBtn.textContent = 'Verifying payment…';
      try {
        const verifyRes = await fetch('/api/verify-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(response),
        });
        const verifyData = await verifyRes.json();
        if (!verifyRes.ok) throw new Error(verifyData.error || 'Payment verification failed');
        showTicket(verifyData.job);
        pollUntilPrinted(verifyData.job.code);
      } catch (err) {
        alert('Payment received but verification failed: ' + err.message + '\nPlease contact us with your payment ID: ' + response.razorpay_payment_id);
        resetPayButtons();
      }
    },
    prefill: { contact: '', email: '' },
    theme: { color: '#0A2E6E' }, // DocuFast navy
    modal: {
      ondismiss: function () {
        // User closed the modal without paying
        resetPayButtons();
      },
    },
  };

  const rzp = new Razorpay(options);
  rzp.on('payment.failed', function (response) {
    alert('Payment failed: ' + response.error.description + '\nPlease try again.');
    resetPayButtons();
  });
  rzp.open();
}

// --- Ticket display ---
// The delete token lets this phone (and only this phone) delete its own upload
// from the status page. Kept per order code; the newest 20 are remembered.
function rememberDeleteToken(code, token) {
  if (!code || !token) return;
  try {
    const m = JSON.parse(localStorage.getItem('df_del') || '{}');
    delete m[code]; m[code] = token;
    const keys = Object.keys(m);
    keys.slice(0, Math.max(0, keys.length - 20)).forEach(k => delete m[k]);
    localStorage.setItem('df_del', JSON.stringify(m));
  } catch { /* storage unavailable — deletion then needs the payment ID */ }
}
function rememberOrder(job) {
  try {
    const list = JSON.parse(localStorage.getItem('df_recent') || '[]').filter(r => r.code !== job.code);
    list.unshift({ code: job.code, filename: job.filename, at: Date.now() });
    localStorage.setItem('df_recent', JSON.stringify(list.slice(0, 20)));
  } catch { /* storage unavailable — history is a convenience only */ }
}

// One "printing soon" panel per ticket card (printer animation + countdown).
let pwait = null, pwaitKey = null;
function printWait(key, sheets) {
  if (pwait && pwaitKey === key) return pwait;
  if (pwait) pwait.stop();
  let box = document.getElementById('printWait');
  if (!box) { box = document.createElement('div'); box.id = 'printWait'; document.querySelector('#ticketCard .stub').insertAdjacentElement('afterend', box); }
  pwaitKey = key; pwait = dfPrintWait(box, { key, pages: sheets });
  return pwait;
}
window.dfTicketWait = printWait;

function showTicket(job) {
  rememberOrder(job);
  if (window.dfTellApp) window.dfTellApp({ type: 'order', code: job.code, status: job.status });
  document.getElementById('uploadCard').style.display = 'none';
  document.getElementById('ticketCard').style.display = 'block';
  document.getElementById('ticketCode').textContent = job.code;
  document.getElementById('trackLink').href = '/status.html?code=' + encodeURIComponent(job.code);
  document.getElementById('ticketFilename').textContent = job.filename;
  document.getElementById('ticketMeta').textContent =
    `${job.pages} page${job.pages > 1 ? 's' : ''} × ${job.copies} ${job.copies > 1 ? 'copies' : 'copy'}, ${job.colorMode === 'color' ? 'color' : 'B&W'} — ₹${(job.amount / 100).toFixed(2)}`;

  const pill = document.getElementById('statusPill');
  const note = document.getElementById('ticketNote');

  let hold = document.getElementById('counterTicket');
  if (job.status === 'on_hold') {
    pill.textContent = 'Pay at counter'; pill.className = 'status-pill hold';
    note.textContent = 'Nothing is printed yet, so your file stays private until you are there.';
    if (!hold) { hold = document.createElement('div'); hold.id = 'counterTicket'; hold.className = 'counter-ticket'; document.querySelector('#ticketCard .stub').insertAdjacentElement('afterend', hold); }
    hold.innerHTML = '<b></b><span></span>';
    hold.querySelector('b').textContent = 'Show code ' + job.code + ' at the shop';
    hold.querySelector('span').textContent = `It prints in seconds when you arrive. Pay ₹${(job.amount / 100).toFixed(2)} there by cash or UPI. Not collected in 24 hours? The order is cancelled and your file is deleted.`;
    const pw = document.getElementById('printWait'); if (pw) pw.style.display = 'none';
    return;
  }
  if (hold) hold.remove();
  const wait = printWait(job.code, job.pages * job.copies);
  const pwBox = document.getElementById('printWait'); if (pwBox) pwBox.style.display = '';
  if (job.status === 'printed' || job.status === 'collected') {
    pill.textContent = '✓ Printed'; pill.className = 'status-pill printed';
    note.textContent = 'Your document is printed — collect it from the counter.';
    wait.set('done');
  } else if (job.status === 'paid' && job.printError) {
    pill.textContent = 'Payment received'; pill.className = 'status-pill error';
    note.textContent = `Payment went through, but printing failed (${job.printError}). Please show this code at the counter.`;
    wait.set('error');
  } else if (job.holdUntil) {
    // Ordered while the shop was closed, on a break or paused: it prints when the shop is back.
    const at = window.dfHoldAt(job.holdUntil);
    pill.textContent = 'Paid — prints at ' + at; pill.className = 'status-pill paid';
    note.textContent = `The shop is closed or busy right now. Your file is safe and prints by itself at ${at}. Keep your code.`;
    wait.set('later', at);
  } else {
    pill.textContent = job.payAtCounter ? 'Printing now — pay at counter' : 'Paid — printing soon'; pill.className = 'status-pill paid';
    note.textContent = job.payAtCounter ? 'Your file has gone to the shop\u2019s printer. Pay at the counter when you collect it.' : 'Payment confirmed. Your file has gone to the shop\u2019s printer.';
    wait.set(job.printAttempts > 0 ? 'printing' : 'waiting');
  }
  if (delivery) delivery.afterPaid();
  // After printing, ask for a review (it shows on the shop's page in the DocuFast app).
  if (job.status === 'printed' && !document.getElementById('rateLink')) {
    const a = document.createElement('a');
    a.id = 'rateLink'; a.className = 'ghost'; a.href = '/status.html?code=' + encodeURIComponent(job.code) + '#review';
    a.style.cssText = 'display:block;text-align:center;text-decoration:none;border-color:#F5C451;background:#FFF8E6;';
    a.textContent = '★ Rate this shop';
    document.getElementById('trackLink').insertAdjacentElement('beforebegin', a);
  }
}

// --- Follow the job until it is printed: live ping, polling only if push is down ---
function pollUntilPrinted(code) {
  let live = null, nudge = null;
  const check = async () => {
    try {
      const res = await fetch(`/api/jobs/${code}`);
      const data = await res.json();
      if (!res.ok) return;
      showTicket(data.job);
      if (data.stage === 'waiting' && pwait) { if (data.job.holdUntil) pwait.set('later', window.dfHoldAt(data.job.holdUntil)); else pwait.set('offline'); }
      if (!live && window.DFPush) live = window.DFPush.live(data.push, check, 5000, ['update']);
      // While paid and not printed, also check every 15s even if the live connection is up:
      // each check lets the server re-send the shop PC's "new order" ping if it was missed.
      if (!nudge) nudge = setInterval(check, 15000);
      if (data.job.status === 'printed' || (data.job.status === 'paid' && data.job.printError)) {
        if (live) live.close();
        clearInterval(nudge);
      }
    } catch { /* network hiccup — next ping or poll retries */ }
  };
  check();
}


// --- Several files in one order (see batch.js) ---
delivery = initDelivery({ shopSlug, loadConfig, onChange: () => updatePrice(), rs });
const batch = initBatch({
  state, shopSlug, consentChk, needConsent, setStatus, updatePrice, rs, perPage, payLabel, finishOf, prices: () => prices,
  compress: compressImageIfNeeded, compressible: COMPRESSIBLE_TYPES, maxBytes: MAX_UPLOAD_BYTES,
  privateUploads: privateUploadsEnabled, uploadFile, rememberDeleteToken, rememberOrder, appRef, delivery,
});
// Quick picks, the tip and More options (public/moreopts.js).
function setSides(v) {
  state.duplex = v === 'double' && can.duplex && state.paper !== 'glossy' ? 'double' : 'single';
  document.querySelectorAll('.cards[data-group="duplex"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === state.duplex));
}
const mo = initMoreOptions({
  state, rs, perPage, prices: () => prices, can: () => can,
  setColour: (m) => { state.colorMode = m === 'color' && !can.color ? 'bw' : m; document.querySelectorAll('.cards[data-group="color"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === state.colorMode)); },
  setSides,
  paintPaper: () => paintPaperMore(),
  changed: () => { renderPriceLabels(); updatePrice(); },
});
loadConfig().then(() => mo.refresh());
// The finishing the customer chose, for the server (null when none).
function finishingPayload() {
  const f = state.finishing;
  if (!['spiral', 'laminate', 'staple', 'cover', 'hard'].some(k => f[k])) return undefined;
  return { spiral: !!f.spiral, laminate: !!f.laminate, staple: !!f.staple, cover: !!f.cover, hard: !!f.hard, hardColour: f.hard ? f.hardColour : undefined, hardWords: f.hard && f.hardWords.trim() ? f.hardWords.trim() : undefined };
}

function pickFiles(files) {
  files = Array.from(files || []);
  if (!files.length) return;
  state.exact = false;
  // One file is already in: more files are added next to it (a list of files, paid together).
  if (!batch.active && state.blobUrl && state.file && !state.service) { files = [state.file, ...files]; }
  if (files.length > 1 || batch.active) { state.blobUrl = null; state.service = null; batch.start(files); }
  else handleFile(files[0]);
}

// --- Document tools (photos -> PDF, passport sheet, service checklists) ---
function setColourMode(mode) {
  state.colorMode = mode;
  document.querySelectorAll('.cards[data-group="color"] .ocard').forEach(o => o.classList.toggle('active', o.dataset.value === mode));
  renderPriceLabels(); updatePrice();
}
const tools = initTools({
  onFile: (file, meta) => {
    state.service = meta.service || null;
    state.exact = !!meta.exact;
    if (meta.forceColour && can.color) setColourMode('color');
    if (meta.forceColour && prices.glossy) setPaper('glossy');   // photo sheets: glossy paper when the shop has it
    filenameLabel.textContent = file.name;
    next1.style.display = '';
    handleFile(file, { skipCompress: true });
  },
  onService: s => { state.service = s; updatePrice(); },
  onError: msg => { dfFill(next1, null); setStatus(msg, 'err'); },
  onBusy: msg => { if (msg) { next1.disabled = true; next1.textContent = msg; dfFill(next1, 'indet'); setStatus(msg); } },
});
// Protected / signed PDFs (public/protected.js): unlocked on the phone, then uploaded like any file.
const prot = initProtected({
  show: () => { const b = document.querySelector('#modes .mode[data-mode="protected"]'); if (b && !b.classList.contains('active')) b.click(); },
  onFile: (file, meta) => {
    state.service = null; state.exact = false;
    filenameLabel.textContent = file.name;
    next1.style.display = '';
    // Passing a signature result (even 'none') marks the file as already unlocked, so it isn't sent back to the tool.
    handleFile(file, { skipCompress: true, signature: meta.signature || { status: 'none' } });
  },
  onError: msg => setStatus(msg, 'err'),
});
fetch('/api/services').then(r => r.json()).then(d => { tools.setServices(d.services || []); tools.setToolServices(d.tools); }).catch(() => {}).finally(() => tools.loaded());


// --- Coupons ---
// The server re-checks the code and recomputes the discount from the shop's
// prices; the number shown here is only what the server told us.
const couponInput = document.getElementById('couponInput');
const couponMsg = document.getElementById('couponMsg');
function setCouponMsg(t, cls) { couponMsg.textContent = t; couponMsg.className = 'note' + (cls ? ' ' + cls : ''); }
async function applyCoupon() {
  const code = couponInput.value.trim();
  if (!code) { state.coupon = null; setCouponMsg(''); updatePrice(); return; }
  setCouponMsg('Checking…');
  try {
    const res = await fetch('/api/coupons/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, shopSlug, items: batch.active ? batch.payload() : undefined, serviceId: state.service ? state.service.id : undefined,
        colorMode: state.colorMode === 'mixed' ? 'bw' : state.colorMode, duplex: mo.calc().duplex, pages: mo.calc().sides, copies: state.copies, paper: state.paper !== 'plain' ? state.paper : undefined, finishing: finishingPayload() }),
    });
    const d = await res.json();
    if (d.valid) { state.coupon = { code: d.code, discount: d.discount }; setCouponMsg(`✓ ${d.code} applied — you save ${rs(d.discount)}`, 'ok'); }
    else { state.coupon = null; setCouponMsg(d.message || 'That code is not valid.', 'err'); }
  } catch { state.coupon = null; setCouponMsg('Could not check the code. Try again.', 'err'); }
  updatePrice();
}
document.getElementById('couponBtn').addEventListener('click', applyCoupon);
couponInput.addEventListener('keydown', e => { if (e.key === 'Enter') applyCoupon(); });
// Any change to the order invalidates an applied discount — re-check it silently.
['back3', 'next2'].forEach(id => document.getElementById(id).addEventListener('click', () => { if (state.coupon) { couponInput.value = state.coupon.code; applyCoupon(); } }));


// --- Business account (monthly billing) ---
(function () {
  const input = document.getElementById('acctInput'), btn = document.getElementById('acctBtn'), msg = document.getElementById('acctMsg');
  if (!input) return;
  const setPay = () => { payBtn.textContent = payLabel(); };
  btn.addEventListener('click', async () => {
    if (state.account) { state.account = null; input.value = ''; input.disabled = false; btn.textContent = 'Use'; msg.textContent = ''; setPay(); return; }
    const code = input.value.trim();
    if (!code) return;
    msg.textContent = 'Checking…'; msg.style.color = '';
    try {
      const r = await fetch('/api/accounts/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Invalid code');
      state.account = { code, name: d.name };
      input.disabled = true; btn.textContent = 'Remove';
      msg.textContent = 'Billing to ' + d.name + ' — no payment needed now.'; msg.style.color = '#0a7a3c';
      setPay();
    } catch (e) { msg.textContent = e.message; msg.style.color = '#b42318'; }
  });
})();


// ---- Finishing: spiral, lamination, staple, file cover, hard binding (only what this shop offers) ----
const FIN_PRICE = { spiral: 'spiral', laminate: 'laminate', staple: 'staple', cover: 'fileCover', hard: 'hardBind' };
const FIN_SUB = {
  spiral: () => `${rs(prices.spiral || 0)} per book · clear front, hard back`,
  laminate: () => `${rs(prices.laminate || 0)} per sheet · certificates, ID copies`,
  staple: () => `${rs(prices.staple || 0)} per copy · top left corner`,
  cover: () => `${rs(prices.fileCover || 0)} per copy · clear file cover`,
  hard: () => `${rs(prices.hardBind || 0)} per book · ready in about ${Math.max(1, Math.round((prices.hardMinutes ?? 1440) / 60))} hours`,
};
function renderFinishing() {
  const g = document.getElementById('finishGroup'); if (!g) return;
  const offer = {}; Object.keys(FIN_PRICE).forEach((k) => { offer[k] = !!prices[FIN_PRICE[k]]; });
  g.style.display = Object.values(offer).some(Boolean) ? '' : 'none';
  const booklet = !!(state.layout && state.layout.booklet);
  Object.keys(FIN_PRICE).forEach((k) => {
    const card = g.querySelector(`[data-fin="${k}"]`); if (!card) return;
    card.style.display = offer[k] ? '' : 'none';
    if (!offer[k]) state.finishing[k] = false;
    const bind = k === 'spiral' || k === 'staple' || k === 'hard';
    card.classList.toggle('nocap', booklet && bind);   // a booklet is stapled in the middle by the shop
    card.classList.toggle('active', !!state.finishing[k]);
    card.setAttribute('aria-pressed', state.finishing[k] ? 'true' : 'false');
    const pr = card.querySelector('[data-fin-price]');
    if (pr) pr.textContent = booklet && bind ? 'Not with a booklet' : FIN_SUB[k]();
  });
  const he = document.getElementById('hardExtra'); if (he) he.style.display = state.finishing.hard ? '' : 'none';
  document.querySelectorAll('#hardColours button').forEach((b) => b.classList.toggle('on', b.dataset.c === state.finishing.hardColour));
  const c = typeof mo !== 'undefined' ? mo.calc() : { sides: state.pages, duplex: state.duplex === 'double' };
  const f0 = finishOf(c.sides, state.copies, c.duplex, state.paper, state.finishing, c.booklet);
  const ex = document.getElementById('spiralExtra');
  if (ex) ex.textContent = state.finishing.spiral && f0.books ? `${f0.books} book${f0.books > 1 ? 's' : ''} (one per copy) · up to ${prices.spiralMaxSheets || 100} sheets each` : '';
  const n = document.getElementById('finishNote');
  if (n) {
    const perCopy = c.duplex && state.paper !== 'glossy' ? Math.ceil(c.sides / 2) : c.sides;
    n.className = 'note' + (f0.error ? ' bad' : '');
    n.textContent = f0.error ? f0.error
      : (state.finishing.spiral || state.finishing.hard) && perCopy < 2 ? 'Binding needs at least 2 sheets.'
      : f0.amount ? (prices.finishMinutes ? `Adds about ${prices.finishMinutes} min. ` : '') + 'Done at the counter, so delivery orders may take a little longer.'
      : 'Finishing is done at the counter, so delivery orders may take a little longer.';
  }
}
document.querySelectorAll('#finishGroup [data-fin]').forEach((card) => card.addEventListener('click', () => {
  if (card.classList.contains('nocap')) return;
  const k = card.dataset.fin; state.finishing[k] = !state.finishing[k];
  // One binding only: choosing staple, spiral or hard binding turns the other two off.
  if (state.finishing[k] && ['spiral', 'staple', 'hard'].includes(k)) ['spiral', 'staple', 'hard'].filter(x => x !== k).forEach(x => { state.finishing[x] = false; });
  state.preset = '';
  renderFinishing(); updatePrice(); if (typeof mo !== 'undefined') mo.refresh();
}));
document.getElementById('hardColours').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-c]'); if (!b) return;
  state.finishing.hardColour = b.dataset.c; renderFinishing(); updatePrice();
});
document.getElementById('hardWords').addEventListener('input', (e) => { state.finishing.hardWords = e.target.value.slice(0, 60); updatePrice(); });

// "Your order": one line per item (title, small detail, amount), then the total.
function paintSummary(box, lines, totalText) {
  box.textContent = '';
  const add = (t, d, a, cls) => {
    const row = document.createElement('div'); row.className = 'row' + (cls ? ' ' + cls : '');
    const l = document.createElement('span'); const b = document.createElement('b'); b.textContent = t; l.append(b);
    if (d) { const sm = document.createElement('small'); sm.textContent = d; l.append(sm); }
    const r = document.createElement('span'); r.textContent = a;
    row.append(l, r); box.append(row);
  };
  lines.forEach(x => add(x[0], x[1], x[2]));
  add('Total', '', totalText.replace(/\.00$/, ''), 'total');
}
window.dfPaintSummary = paintSummary;

// ---- Scan at the shop (replaces "Photos to PDF" where the shop has a scanner switched on) ----
loadConfig().then(cfg => {
  const p = cfg.prices || {};
  if (!p.scan) return;
  const scan = document.querySelector('#modes .mode[data-mode="scan"]');
  const photos = document.querySelector('#modes .mode[data-mode="photos"]');
  if (scan) scan.style.display = '';
  if (photos) photos.style.display = 'none';
  const sp = document.getElementById('scanPrice'); if (sp) sp.textContent = rs(p.scan) + ' per page';
});
document.getElementById('scanStart').addEventListener('click', () => {
  if (needConsent()) return;
  if (window.dfStartScan) return window.dfStartScan();
  setStatus('Scanning is being set up at this shop. Please ask at the counter.', 'err');
});

// "Protected or e-signed PDF" is always the last tile and fills what is left of the last row:
// 3 tiles wide when the row is full, 2 next to one tile, a normal tile next to two. Tiles a shop
// adds (its services, Scan) move it along by themselves.
(function fitProtectedTile() {
  const bar = document.getElementById('modes'); if (!bar) return;
  const fit = () => {
    const prot = bar.querySelector('.prot-tile'); if (!prot) return;
    const n = [...bar.querySelectorAll('.mode')].filter((b) => b !== prot && getComputedStyle(b).display !== 'none').length;
    const span = String(3 - (n % 3));
    if (prot.dataset.span !== span) prot.dataset.span = span;
  };
  new MutationObserver(fit).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
  fit();
})();
