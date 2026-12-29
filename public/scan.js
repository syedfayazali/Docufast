// Scan at the shop: the customer's screens on the print page.
//  1 Scan  — show the code at the counter, wait for the shop to start
//  2 Pages — pages arrive live; delete an unclear one; "All pages done"
//  3 Send  — PDF or JPG, file name, e-mail / WhatsApp / My Documents / download, then pay
//  done    — the files (or, paying at the counter, wait for the shop to take the money)
// The scan's secret stays on this phone (sessionStorage), so a reload carries on where it was.
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const shop = new URLSearchParams(location.search).get('shop') || '';
// Opened from My prints in the DocuFast app (or the WhatsApp link): ?scan=<code> and the customer's
// private reference (the #hash, kept by app.js for this tab) open their scan on any device.
const askScan = (/^S[A-Z0-9]{5}$/.exec(String(new URLSearchParams(location.search).get('scan') || '').toUpperCase()) || [])[0] || null;
const myRef = () => {
  try { const m = /(?:^|[#&])ref=([A-Za-z0-9_-]{24,80})/.exec(location.hash); return (m && m[1]) || sessionStorage.getItem('df_app_ref') || ''; } catch { return ''; }
};
const KEY = 'df_scan_' + shop;
const inApp = () => !!window.dfInApp;

let st = null;          // { code, token }
let scan = null;        // last view from the server
let view = 'code';      // code | pages | send | counter | done
let timer = null, cfg = null, busy = false, lastSig = '', backToPages = false;
let seen = null;        // page ids already shown: a page that arrives after that fills in from the top
const srcs = {};
const send = { format: 'pdf', fileName: '', email: '', useEmail: false, whatsapp: false, myDocs: true, download: true };

const ICON = {
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M4 12h16"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  img: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  wa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20l1.2-4.2A8.5 8.5 0 1 1 20 11.5z"/><path d="M9 9.5c.3 1.8 1.7 3.4 3.5 4.1l1.2-1.1 1.8.9"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9V3h10v6M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="7" rx="1"/></svg>',
};

// Inside the DocuFast app the browser's own confirm box doesn't show (it answers "no" at once): use DocuFast's dialog.
const ask = (m, o) => (window.dfConfirm ? window.dfConfirm(m, o) : Promise.resolve(window.confirm(m)));
async function call(method, path, body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-Scan-Token': st?.token || '', ...(st?.ref || myRef() ? { 'X-Scan-Ref': st?.ref || myRef() } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Please try again.'), { status: r.status });
  return d;
}
function save() { try { st ? sessionStorage.setItem(KEY, JSON.stringify(st)) : sessionStorage.removeItem(KEY); } catch { /* private mode */ } }
function setSub(t) { const s = $('hdSub'); if (s) s.textContent = t; }
function setTitle(t) { const h = $('hdTitle'); if (h) h.textContent = t; }

// ---- open / close the scan screens ----
function open() {
  $('uploadCard').style.display = 'none';
  $('scanCard').style.display = '';
  setTitle('Scan');
  window.scrollTo({ top: 0 });
}
function close() {
  stopPoll(); st = null; scan = null; paidSeen = 0; save();
  $('scanCard').style.display = 'none';
  $('uploadCard').style.display = '';
  if (cfg?.shopName) setTitle('Print at ' + cfg.shopName);
  setSub('Step 1 · add what you want to print');
}

async function begin() {
  if (busy) return;
  const consent = $('consentChk');
  if (!consent || !consent.checked) {
    $('consentBox')?.classList.add('need'); $('consentBox')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  busy = true; const b = $('scanStart'); const t0 = b.textContent; b.textContent = 'Starting…'; b.disabled = true;
  try {
    let appRef = ''; try { appRef = sessionStorage.getItem('df_app_ref') || ''; } catch { /* private mode */ }
    const r = await window.dfHumanFetch('/api/scans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shop, consent: true, ...(appRef ? { appRef } : {}) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Could not start the scan.');
    st = { code: d.code, token: d.token }; save();
    view = 'code'; open(); await refresh(); startPoll();
  } catch (e) { alert(e.message); }
  finally { busy = false; b.textContent = t0; b.disabled = false; }
}

// ---- live updates ----
function startPoll() { stopPoll(); timer = setInterval(refresh, 2500); }
// After paying, the e-mail can still be on its way: keep asking (up to 90 seconds) until it went or failed.
let paidSeen = 0;
const mailWaitOver = () => paidSeen && Date.now() - paidSeen > 90000;
function mailPending() {
  if (!paidSeen) paidSeen = Date.now();
  return !!scan.emailTo && !scan.emailedTo && !scan.emailError && !mailWaitOver();
}
function stopPoll() { if (timer) clearInterval(timer); timer = null; }
async function refresh() {
  if (!st) return;
  try { scan = await call('GET', `/api/scans/${st.code}`); }
  catch (e) { if (e.status === 404) { stopPoll(); alert('This scan has expired. Please start a new one.'); close(); } return; }
  // Keep each page's first image link (valid an hour) so the phone doesn't download it again every poll.
  for (const p of scan.pages) { if (srcs[p.id]) p.src = srcs[p.id]; else srcs[p.id] = p.src; }
  const before = view;
  if (scan.paid && seenUnpaid === st.code) paidHere = st.code; // paid while this page was open (e.g. at the counter)
  if (!scan.paid) seenUnpaid = st.code;
  if (scan.paid) { view = 'done'; if (!mailPending()) stopPoll(); }
  else if (scan.status === 'counter') view = 'counter';
  // Finished (the shop tapped Finish, or this phone tapped All pages done): on to "how do you want it",
  // unless the customer went back to look at the pages themselves.
  else if (scan.status === 'done') { if (view !== 'send' && !(view === 'pages' && backToPages)) view = 'send'; stopPoll(); }
  else if (view === 'code' && (scan.status !== 'waiting' || scan.count)) view = 'pages';
  // Redraw only when something changed (never while the customer is typing on the Send step).
  const sig = [view, scan.status, scan.count, scan.amount, scan.busy, scan.pages.map((p) => p.id).join(','), scan.emailedTo, scan.emailError, mailWaitOver()].join('|');
  if (sig === lastSig && before === view) return;
  lastSig = sig;
  render();
}

// ---- screens ----
function steps(n) {
  const li = (i, t) => `<li class="${i === n ? 'on' : i < n ? 'done' : ''}"><span>${i}</span>${t}</li>`;
  return `<ol class="steps">${li(1, 'Scan')}${li(2, 'Pages')}${li(3, 'Send')}</ol>`;
}
function render() {
  const box = $('scanCard'); if (!box || !scan) return;
  if (view === 'code') { setSub(`Step 1 · show this code at the counter`); box.innerHTML = steps(1) + codeHtml(); }
  else if (view === 'pages') { setSub('Step 2 · your pages, live from the shop'); box.innerHTML = steps(2) + pagesHtml(); }
  else if (view === 'send') { setSub('Step 3 · how do you want it?'); box.innerHTML = steps(3) + sendHtml(); }
  else if (view === 'counter') { setSub('Pay at the counter'); box.innerHTML = steps(3) + counterHtml(); }
  else { setSub('Scan sent'); box.innerHTML = doneHtml(); afterDone(); }
  wire();
  seen = new Set((scan.pages || []).map((p) => p.id));
}
function codeHtml() {
  const started = scan.status !== 'waiting';
  return `<div class="sc-code"><small>SHOW THIS CODE AT THE COUNTER</small><b>${esc(scan.code)}</b><span>${rs(scan.price)} per page</span></div>
  <ol class="sc-tips">
    <li><b>Hand your papers to the shop</b><span>Loose pages work best. Remove staples if you can.</span></li>
    <li><b>Watch pages arrive here</b><span>Delete a bad page and ask for it again.</span></li>
    <li><b>Choose PDF or photos and send</b><span>E-mail, WhatsApp${inApp() ? ', My Documents' : ''} or download.</span></li>
  </ol>
  <div class="sc-wait">${started ? 'The shop has started' : '<i class="sc-dot"></i> Waiting for the shop to start scanning…'}</div>
  <button class="primary" type="button" data-act="pages" ${started ? '' : 'disabled'}>${started ? 'See pages' : 'Waiting for the shop…'}</button>
  <button class="ghost" type="button" data-act="cancel">Cancel scan</button>`;
}
function pagesHtml() {
  const scanning = scan.status === 'scanning' || scan.status === 'waiting';
  const fresh = scan.pages.filter((p) => seen && !seen.has(p.id));
  const tiles = scan.pages.map((p) => `<div class="sc-page${seen && !seen.has(p.id) ? ' sc-in' : ''}" data-big="${esc(p.src)}"><img src="${esc(p.src)}" alt="Page ${p.n}" loading="lazy"><i class="sc-n">${p.n}</i><button type="button" class="sc-del" data-del="${esc(p.id)}" aria-label="Delete page ${p.n}">${ICON.trash}</button></div>`).join('');
  const next = !scanning ? ''
    : scan.busy ? `<div class="sc-page sc-now" aria-hidden="true"><b>Scanning<br>page ${scan.count + 1}…</b></div>`
    : `<div class="sc-page sc-next">${ICON.scan}<b>Waiting for<br>page ${scan.count + 1}</b></div>`;
  const status = !scanning ? '' : scan.busy ? `<span class="sc-status" role="status">Scanning page ${scan.count + 1}…</span>`
    : fresh.length ? `<span class="sc-status ok" role="status">✓ Page ${fresh[fresh.length - 1].n} is here</span>` : '';
  return `<div class="sc-head"><b>${plural(scan.count, 'page')} so far</b>${scanning ? '<span class="sc-live"><i class="sc-dot"></i> Live from the shop</span>' : ''}</div>
  <div class="sc-grid">${tiles}${next}</div>${status}
  <p class="sc-hint">Tap a page to see it big.</p>
  <div class="sc-card sc-row">${ICON.scan}<div><b>Page not clear?</b><span>Delete it and ask the shop to scan it again</span></div></div>
  <div class="price-bar sc-bar"><div class="pb-txt"><div class="label">So far</div><div class="amount">${rs(scan.amount)}</div><div class="sub">${plural(scan.count, 'page')} × ${rs(scan.price)}</div></div>
  <button class="primary" type="button" data-act="done" ${scan.count ? '' : 'disabled'}>All pages done</button></div>`;
}
function tog(key, on, icon, title, sub, extra = '') {
  return `<div class="sc-opt"><span class="sc-ico">${icon}</span><div class="sc-ot"><b>${title}</b><span>${sub}</span>${extra}</div>
  <button type="button" class="sc-tog${on ? ' on' : ''}" data-tog="${key}" aria-pressed="${on}" aria-label="${title}"></button></div>`;
}
function sendHtml() {
  const n = scan.count;
  if (!send.fileName) send.fileName = 'Scan ' + new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const counterOk = !!(cfg?.counter && cfg.counter.available && cfg.counter.max >= scan.amount);
  const fin = scan.doneBy === 'shop' ? `<div class="sc-card sc-row">${ICON.check}<div><b>The shop finished scanning</b><span>${plural(n, 'page')} ready. Choose how you want them, then pay.</span></div></div>` : '';
  return `${fin}<div class="sc-card"><h3>Get it as</h3>
    <div class="cards">
      <button type="button" class="ocard ${send.format === 'pdf' ? 'active' : ''}" data-fmt="pdf"><i class="hico">${ICON.pdf}</i><b>PDF</b><span>All ${plural(n, 'page')} in one file</span></button>
      <button type="button" class="ocard ${send.format === 'jpg' ? 'active' : ''}" data-fmt="jpg"><i class="hico">${ICON.img}</i><b>Photos (JPG)</b><span>One image per page</span></button>
    </div>
    <label class="fld-label" for="scName">File name</label>
    <input class="dl-in" id="scName" maxlength="60" value="${esc(send.fileName)}" autocomplete="off">
  </div>
  <div class="sc-card"><h3>Send it to</h3>
    ${tog('useEmail', send.useEmail, ICON.mail, 'Email', send.useEmail ? 'We send it as soon as you pay' : 'Get it in your inbox', send.useEmail ? `<input class="dl-in" id="scEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" value="${esc(send.email)}">` : '')}
    ${tog('whatsapp', send.whatsapp, ICON.wa, 'WhatsApp', 'After paying, tap once and our WhatsApp sends it to you')}
    ${inApp() ? tog('myDocs', send.myDocs, ICON.folder, 'Save in My Documents', 'Use it in any application later') : ''}
    ${tog('download', send.download, ICON.down, 'Download to this phone', 'Saved in your Downloads')}
  </div>
  <div class="note err" id="scErr"></div>
  <div class="price-bar sc-bar sc-pay"><div class="pb-txt"><div class="label">Total</div><div class="amount">${rs(scan.amount)}</div><div class="sub">${plural(n, 'page')}</div></div>
    <div class="sc-paycol"><button class="primary" id="scPay" type="button" data-act="pay">Pay &amp; send</button>
    ${counterOk ? `<button type="button" class="sc-counter" data-act="counter">Pay at the counter</button>` : ''}</div></div>
  <button class="ghost" type="button" data-act="back-pages">Back to pages</button>`;
}
function counterHtml() {
  return `<div class="sc-code"><small>PAY AT THE COUNTER</small><b>${rs(scan.amount)}</b><span>Show code <b>${esc(scan.code)}</b> · ${plural(scan.count, 'page')}</span></div>
  <div class="sc-wait"><i class="sc-dot"></i> Waiting for the shop to confirm your payment…</div>
  <p class="sc-hint">Pay by cash or UPI at the counter. Your file comes here as soon as the shop taps "Got cash".</p>`;
}
function doneHtml() {
  const f = scan.files || {};
  const name = esc(scan.fileName || 'Scan');
  const rows = [];
  const to = scan.emailTo || (send.useEmail && send.email) || '';
  if (scan.emailedTo) rows.push(`<div class="sc-opt"><span class="sc-ico ok">${ICON.check}</span><div class="sc-ot"><b>Sent to ${esc(scan.emailedTo)}</b><span>Check your inbox (and spam)</span></div></div>`);
  else if (to && (scan.emailError || mailWaitOver())) rows.push(`<div class="sc-opt"><span class="sc-ico bad">${ICON.mail}</span><div class="sc-ot"><b>The e-mail to ${esc(to)} did not go</b><span>${esc(scan.emailError ? 'Sorry, ' + scan.emailError : 'It is taking too long.')} Download your file below, or ask the shop to send the e-mail again.</span></div></div>`);
  else if (to) rows.push(`<div class="sc-opt"><span class="sc-ico">${ICON.mail}</span><div class="sc-ot"><b>E-mail to ${esc(to)}</b><span>Sending… it can take a minute</span></div></div>`);
  if (scan.whatsapp) rows.push(`<div class="sc-opt"><span class="sc-ico">${ICON.wa}</span><div class="sc-ot"><b>WhatsApp</b><span>Tap Send in WhatsApp; the file comes back to you</span></div><a class="ghost sc-mini" href="${esc(scan.whatsapp)}" target="_blank" rel="noopener">Open</a></div>`);
  if (inApp()) {
    const code = st?.code;
    const saving = !savedToDocs(code) && send.myDocs && paidHere === code && !delivered(code);
    const msg = savedToDocs(code) ? 'Saved' : saving ? 'Saving…' : 'Not saved';
    rows.push(`<div class="sc-opt" id="scDocRow"><span class="sc-ico">${ICON.folder}</span><div class="sc-ot"><b>My Documents</b><span id="scDocMsg">${msg}</span></div>${saving || savedToDocs(code) ? '' : '<button type="button" class="ghost sc-mini" data-act="savedoc">Save</button>'}</div>`);
  }
  const dl = scan.format === 'jpg'
    ? (f.jpg || []).map((u, i) => `<a class="ghost sc-dl" href="${esc(u)}" download>${ICON.down} Page ${i + 1} (JPG)</a>`).join('')
    : `<a class="ghost sc-dl" href="${esc(f.pdf)}" download>${ICON.down} Download ${name}.pdf</a>`;
  return `<div class="sc-done"><span class="sc-big-ok">${ICON.check}</span><h3>Scan sent</h3><b>${name}${scan.format === 'jpg' ? '' : '.pdf'}</b><span>${plural(scan.count, 'page')} · paid ${rs(scan.amount)}</span></div>
  <div class="sc-card">${rows.join('') || '<p class="sc-hint">Download your file below.</p>'}</div>
  <div class="sc-dls">${dl}</div>
  <button class="primary" type="button" data-act="print">${ICON.print} Print it too</button>
  <p class="sc-hint">The shop no longer sees your pages. Our copy is deleted within 24 hours${inApp() ? '; the one in My Documents stays until you delete it' : ''}.</p>
  <button class="ghost" type="button" data-act="new">Done</button>`;
}

// ---- actions ----
function wire() {
  const box = $('scanCard');
  box.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => act(b.dataset.act, b)));
  box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); delPage(b.dataset.del); }));
  box.querySelectorAll('[data-big]').forEach((t) => t.addEventListener('click', () => big(t.dataset.big)));
  box.querySelectorAll('[data-fmt]').forEach((b) => b.addEventListener('click', () => { keepInputs(); send.format = b.dataset.fmt; render(); }));
  box.querySelectorAll('[data-tog]').forEach((b) => b.addEventListener('click', () => { keepInputs(); send[b.dataset.tog] = !send[b.dataset.tog]; render(); if (b.dataset.tog === 'useEmail' && send.useEmail) $('scEmail')?.focus(); }));
}
function keepInputs() { if ($('scName')) send.fileName = $('scName').value; if ($('scEmail')) send.email = $('scEmail').value.trim(); }
function err(t) { const e = $('scErr'); if (e) e.textContent = t || ''; }

async function act(a, btn) {
  if (a === 'pages') { view = 'pages'; render(); }
  else if (a === 'cancel' || a === 'new') { if (a === 'cancel' && !(await ask('Cancel this scan?', { ok: 'Cancel scan', cancel: 'Keep it', danger: true }))) return; close(); }
  else if (a === 'done') {
    if (scan.status === 'done') { backToPages = false; view = 'send'; render(); return; }
    btn.disabled = true; btn.textContent = 'Please wait…';
    try { scan = await call('POST', `/api/scans/${st.code}/done`); view = 'send'; stopPoll(); render(); }
    catch (e) { alert(e.message); btn.disabled = false; btn.textContent = 'All pages done'; }
  }
  else if (a === 'back-pages') { keepInputs(); backToPages = true; view = 'pages'; render(); }
  else if (a === 'pay' || a === 'counter') await checkout(a === 'counter' ? 'counter' : 'online', btn);
  else if (a === 'print') printToo(btn);
  else if (a === 'savedoc') { send.myDocs = true; saveToDocs(); }
}
async function delPage(id) {
  if (!(await ask('Delete this page?\nYou can ask the shop to scan it again.', { ok: 'Delete', danger: true }))) return;
  try { scan = await call('DELETE', `/api/scans/${st.code}/pages/${id}`); for (const p of scan.pages) { if (srcs[p.id]) p.src = srcs[p.id]; } lastSig = ''; render(); } catch (e) { alert(e.message); }
}
function big(src) {
  const d = document.createElement('div'); d.className = 'sc-lightbox';
  d.innerHTML = `<img src="${esc(src)}" alt="Scanned page"><button type="button" aria-label="Close">×</button>`;
  d.addEventListener('click', () => d.remove()); document.body.append(d);
}

async function checkout(mode, btn) {
  keepInputs(); err('');
  if (send.useEmail && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(send.email)) { err('Please enter your e-mail address, or turn e-mail off.'); return; }
  const t0 = btn.textContent; btn.disabled = true; btn.textContent = mode === 'counter' ? 'Please wait…' : 'Opening payment…';
  try {
    const d = await call('POST', `/api/scans/${st.code}/checkout`, { mode, format: send.format, fileName: send.fileName, email: send.useEmail ? send.email : '', whatsapp: send.whatsapp });
    scan = d.scan;
    if (mode === 'counter') { view = 'counter'; render(); startPoll(); return; }
    await pay(d);
  } catch (e) { err(e.message); }
  finally { if (document.body.contains(btn)) { btn.disabled = false; btn.textContent = t0; } }
}
async function pay(d) {
  if (window.dfRazorpay) await window.dfRazorpay();
  return new Promise((resolve) => {
    if (!window.Razorpay) { err('Payment could not load. Check your internet and try again.'); return resolve(); }
    const rzp = new window.Razorpay({
      key: d.razorpayKeyId, amount: d.amount, currency: 'INR', name: 'DocuFast India', description: `Scan ${st.code} · ${plural(scan.count, 'page')}`,
      order_id: d.order.orderId, webview_intent: true, theme: { color: '#0A2E6E' },
      prefill: { email: send.useEmail ? send.email : '' },
      handler: async (resp) => {
        try { window.DFNative && window.DFNative.closePayWindow && window.DFNative.closePayWindow(); } catch { /* not in the app */ }
        try { paidHere = st.code; scan = await call('POST', `/api/scans/${st.code}/paid`, resp); view = 'done'; render(); }
        catch (e) { err('Payment received but not confirmed yet: ' + e.message + '. It will show here in a minute.'); startPoll(); }
        resolve();
      },
      modal: { ondismiss: () => resolve() },
    });
    rzp.on('payment.failed', (r) => { err('Payment failed: ' + (r.error?.description || 'please try again.')); resolve(); });
    rzp.open();
  });
}

// After paying: download if asked, save to My Documents in the app.
// Only once per scan, and only right after it was paid on this page. Opening a paid scan later
// (from Orders or a notification) just shows it, with its own Download buttons.
let paidHere = '', seenUnpaid = '';
const inList = (key, code) => { try { return JSON.parse(localStorage.getItem(key) || '[]').includes(code); } catch { return false; } };
const addToList = (key, code) => { try { const l = JSON.parse(localStorage.getItem(key) || '[]').filter((c) => c !== code); l.push(code); localStorage.setItem(key, JSON.stringify(l.slice(-50))); } catch { /* private mode */ } };
const delivered = (code) => inList('df_scan_delivered', code);   // the automatic download/save already ran
const savedToDocs = (code) => inList('df_scan_saved', code);      // it is in My Documents
function markDelivered(code) { addToList('df_scan_delivered', code); }
function afterDone() {
  const code = st?.code;
  if (!code || paidHere !== code || delivered(code)) return;
  markDelivered(code);
  if (send.download && scan.files) {
    const urls = scan.format === 'jpg' ? scan.files.jpg : [scan.files.pdf];
    urls.slice(0, 10).forEach((u, i) => setTimeout(() => { const a = document.createElement('a'); a.href = u; a.download = ''; document.body.append(a); a.click(); a.remove(); }, i * 400));
  }
  if (inApp() && send.myDocs) saveToDocs();
}
function saveToDocs() {
  if (!scan?.files?.pdf || !window.dfTellApp || savedToDocs(st?.code)) return;
  window.dfTellApp({ type: 'saveScan', url: new URL(scan.files.pdf, location.origin).href, name: scan.fileName || 'Scan' });
  const m = $('scDocMsg'); if (m) m.textContent = 'Saving…';
}
window.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.source !== 'docufast-app' || d.type !== 'scanSaved' || e.source !== window.parent) return;
  if (d.ok && st?.code) addToList('df_scan_saved', st.code);
  const m = $('scDocMsg'); if (m) m.textContent = d.ok ? 'Saved' : 'Could not save. Try again from Downloads.';
});
// "Print it too": the PDF goes into the normal print flow as a file.
async function printToo(btn) {
  btn.disabled = true;
  try {
    const r = await fetch(scan.files.pdf); if (!r.ok) throw new Error('Could not get the file.');
    const f = new File([await r.blob()], (scan.fileName || 'Scan') + '.pdf', { type: 'application/pdf' });
    close();
    window.dispatchEvent(new CustomEvent('df-app-files', { detail: [f] }));
  } catch (e) { alert(e.message); btn.disabled = false; }
}

// ---- start ----
fetch('/api/config?shop=' + encodeURIComponent(shop)).then((r) => r.json()).then((c) => { cfg = c; }).catch(() => {});
window.dfStartScan = begin;
try { st = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { st = null; }
if (askScan && (!st || st.code !== askScan) && myRef()) { st = { code: askScan, token: '', ref: myRef() }; save(); }
if (askScan) { try { const u = new URL(location.href); u.searchParams.delete('scan'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch { /* old browser */ } }
if (st && st.code && (st.token || st.ref)) {
  view = 'code';
  open(); refresh().then(() => { if (scan && !scan.paid) startPoll(); });
}
