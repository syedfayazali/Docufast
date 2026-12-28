// DF Shop: scan a customer's papers. Pages go straight to the customer's phone.
//
// Scanner, in order of preference:
//   - DF Shop phone app: the printer's scanner over Wi-Fi (eSCL / AirScan), DFNative.scanFind / scanPage
//   - DocuFast PC app:   Windows scanner (WIA, USB or network), asked through the PC app window
//   - any device:        the camera (a photo of the page, cleaned up)
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rs = (p) => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const H = () => (typeof authHeaders === 'function' ? authHeaders() : {});
  // The DF Shop app and the PC app don't show the browser's own confirm box (it answers "no" at once),
  // so ask with DocuFast's own dialog (dialog.js), like the rest of the shop page.
  const ask = (m, o) => (window.dfConfirm ? window.dfConfirm(m, o) : Promise.resolve(window.confirm(m)));
  const icons = (el) => { if (window.dfIcons) window.dfIcons(el); };

  // ---------------------------------------------------------------- scanner bridge
  const cbs = {}; let cbN = 0;
  const cb = (fn) => { const id = 'sc' + (++cbN); cbs[id] = fn; setTimeout(() => { if (cbs[id]) { delete cbs[id]; fn({ ok: false, error: 'The scanner did not answer in time.' }); } }, 120000); return id; };
  // Android answers through window.dfScanResult(id, json); the PC app through postMessage.
  // DF Shop phone app answers through dfNativeEvent({type:'scan', id, ...}).
  const prevNative = window.dfNativeEvent;
  window.dfNativeEvent = (ev) => {
    let e = ev; if (typeof e === 'string') { try { e = JSON.parse(e); } catch { e = null; } }
    if (e && e.type === 'scan' && e.id) return window.dfScanResult(e.id, e);
    if (prevNative) return prevNative(ev);
  };
  window.dfScanResult = (id, res) => { if (typeof res === 'string') { try { res = JSON.parse(res); } catch { res = { ok: false, error: 'Bad answer from the scanner' }; } } const f = cbs[id]; delete cbs[id]; if (f) f(res || {}); };
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (e.source !== window.parent || d.source !== 'docufast-pc' || !d.id) return;
    window.dfScanResult(d.id, d.res);
  });
  const IN_PC = /[?&]app=1\b/.test(location.search) && window.parent !== window;
  const android = () => { try { return !!(window.DFNative && DFNative.scanFind); } catch { return false; } };
  // DF Shop before 1.5 has no scanner bridge: say so, instead of "needs the DF Shop app" (it IS the DF Shop app).
  const oldShopApp = () => { try { return !!window.DFNative && !DFNative.scanFind && DFNative.platform && DFNative.platform() === 'android-shop'; } catch { return false; } };
  const shopAppVersion = () => { try { return DFNative.version ? String(DFNative.version()) : ''; } catch { return ''; } };
  const UPDATE_MSG = () => `This DF Shop${shopAppVersion() ? ' ' + shopAppVersion() : ''} can't use a scanner yet. Update DF Shop to version 1.5 or newer to scan with your printer. Until then you can scan with the phone camera.`;
  const scanner = {
    kind: () => (android() ? 'android' : IN_PC ? 'pc' : null),
    find() {
      return new Promise((resolve) => {
        const k = scanner.kind();
        if (!k) return resolve({ ok: false, error: oldShopApp() ? UPDATE_MSG() : 'Scanning with a scanner needs the DF Shop phone app or the DocuFast PC app.' });
        const id = cb(resolve);
        if (k === 'android') DFNative.scanFind(id);
        else window.parent.postMessage({ source: 'docufast-portal', type: 'scan-find', id }, '*');
      });
    },
    scan(opts) {
      return new Promise((resolve) => {
        const k = scanner.kind(); const id = cb(resolve);
        if (k === 'android') DFNative.scanPage(JSON.stringify(opts), id);
        else window.parent.postMessage({ source: 'docufast-portal', type: 'scan-page', id, opts }, '*');
      });
    },
  };
  const b64ToBlob = (b64) => { const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type: 'image/jpeg' }); };

  // A camera photo -> a clean JPEG page (max 2200 px on the long side, brighter whites).
  async function cleanPhoto(file, bw) {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
    if (!img) throw new Error('Could not read the photo.');
    const k = Math.min(1, 2200 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const x = c.getContext('2d');
    x.filter = bw ? 'grayscale(1) contrast(1.45) brightness(1.12)' : 'contrast(1.2) brightness(1.08) saturate(1.05)';
    x.drawImage(img, 0, 0, c.width, c.height);
    return fitJpeg(c);
  }
  async function fitJpeg(c) {
    for (const q of [0.85, 0.75, 0.62, 0.5]) {
      const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
      if (b && b.size < 3.6 * 1024 * 1024) return b;
    }
    throw new Error('The page is too large.');
  }

  // ---------------------------------------------------------------- scan requests on the board
  let reqs = [];
  async function loadRequests() {
    const host = $('scanReqs'); if (!host) return;
    try {
      const r = await fetch('/api/admin/scans', { headers: H() });
      if (!r.ok) return;
      reqs = (await r.json()).scans || [];
    } catch { return; }
    host.innerHTML = reqs.map((s) => {
      if (s.status === 'counter') return `<div class="scr-card pay"><div class="scr-top"><b class="scr-code">${esc(s.code)}</b><span class="scr-tag">SCAN · PAY AT COUNTER</span></div>
        <p>Collect <b>${rs(s.amount)}</b> for ${plural(s.pages, 'page')}. The file goes to the customer when you tap Got cash.</p>
        <button class="btn primary" type="button" data-cash="${esc(s.code)}">Got cash · ${rs(s.amount)}</button></div>`;
      const fresh = s.status === 'waiting';
      return `<div class="scr-card"><div class="scr-top"><b class="scr-code">${esc(s.code)}</b>${fresh ? '<span class="scr-new">NEW</span>' : ''}<span class="scr-tag">SCAN REQUEST · CUSTOMER AT COUNTER</span></div>
        <b class="scr-h">${fresh ? 'Scan papers for the customer' : plural(s.pages, 'page') + ' scanned' + (s.status === 'done' ? ' · finished' : '')}</b>
        <p>${s.status === 'done' ? 'The customer is choosing PDF or photos and paying.' : rs(s.price) + ' per page · they choose PDF or photos'}</p>
        <button class="btn primary" type="button" data-open="${esc(s.code)}"><i class="ic" data-ic="scan"></i> ${fresh ? 'Start scanning' : 'Open'}</button></div>`;
    }).join('');
    icons(host);
    host.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => openScan(b.dataset.open));
    host.querySelectorAll('[data-cash]').forEach((b) => b.onclick = () => gotCash(b.dataset.cash, b));
  }
  async function gotCash(code, btn) {
    if (!(await ask(`Did the customer pay at the counter for scan ${code}?`, { ok: 'Yes, got cash' }))) return;
    btn.disabled = true; const t = btn.textContent; btn.textContent = 'Sending the file…';
    try {
      const r = await fetch(`/api/admin/scans/${code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cash' }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not update.');
      btn.textContent = d.email && d.email.error ? '✓ Paid. The e-mail did not go.' : '✓ Paid. File sent to the customer.';
      setTimeout(loadRequests, 1500);
      if (cur && cur.code === code) { cur = d; paint(); }
      // The customer asked for an e-mail and it didn't go: say why and offer to send it again.
      if (d.email && d.email.error && !(cur && cur.code === code)) {
        if (await ask(`Paid. The customer can download the file on their phone, but the e-mail to ${d.email.to} did not go: ${d.email.error}\nSend the e-mail again?`, { ok: 'Send again' })) resendEmail(code);
      }
    } catch (e) { alert(e.message); btn.disabled = false; btn.textContent = t; }
  }
  // Sends the customer's scan e-mail again (after a failure, or when the customer says it never came).
  async function resendEmail(code, btn) {
    const t = btn && btn.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Sending the e-mail…'; }
    try {
      const r = await fetch(`/api/admin/scans/${code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'email' }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not send the e-mail.');
      if (cur && cur.code === code) { cur = d; paint(); }
      else (window.dfAlert ? window.dfAlert('E-mail sent to the customer.') : alert('E-mail sent to the customer.'));
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = t; }
      window.dfAlert ? window.dfAlert(e.message) : alert(e.message);
    }
  }
  const emailLine = (d) => !d.email ? '' : d.email.sent
    ? `<br>E-mail sent to ${esc(d.email.to)}. <button class="btn sp-mail" type="button" id="spMail">Send e-mail again</button>`
    : d.email.error ? `<br><b>The e-mail to ${esc(d.email.to)} did not go:</b> ${esc(d.email.error)} <button class="btn primary sp-mail" type="button" id="spMail">Send e-mail again</button>`
    : `<br>Sending the e-mail to ${esc(d.email.to)}…`;

  // ---------------------------------------------------------------- the scanning page
  let cur = null, poll = null, src = 'camera', colour = true, found = null, scanning = false, feed = false, pcAsked = false;
  // Live scanning look: the page being scanned shows in a frame with a moving line and what is
  // happening now; a page that has just arrived fills in from the top. Pages already there don't.
  let phase = 'start', phaseTimer = null, seen = null;
  const PHASE = { start: 'Starting scan…', scan: 'Scanning…', camera: 'Preparing the photo…', send: 'Sending to customer…' };
  const setPhase = (p) => { phase = p; const el = $('spPhase'); if (el) el.textContent = PHASE[p]; };
  const busy = (on) => cur && fetch(`/api/admin/scans/${cur.code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'busy', on }) }).catch(() => {});
  const pref = (() => { try { return localStorage.getItem('df_scan_src'); } catch { return null; } })();

  async function openScan(code) {
    seen = null;
    $('ordHome').hidden = true; $('scanPage').hidden = false; $('spTitle').textContent = 'Scanning ' + code;
    $('spBody').innerHTML = '<p class="hint">Opening…</p>';
    window.scrollTo({ top: 0 });
    try {
      const r = await fetch(`/api/admin/scans/${code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'join' }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'No scan with this code at your shop.');
      cur = d;
    } catch (e) { $('spBody').innerHTML = `<p class="cb-msg" style="color:#B3261E">${esc(e.message)}</p>`; return; }
    if (scanner.kind()) {
      src = pref === 'camera' ? 'camera' : 'scanner';
      if (!found) scanner.find().then((f) => { found = f; if (!f.ok && src === 'scanner' && pref !== 'scanner') src = 'camera'; paint(); });
    } else src = cur.pcScanner && pref !== 'camera' ? 'pc' : 'camera';
    if (pref === 'pc' && cur.pcScanner && scanner.kind() !== 'pc') src = 'pc';
    paint();
    clearInterval(poll); poll = setInterval(reload, 3000);
  }
  function closeScan() { clearInterval(poll); poll = null; cur = null; $('scanPage').hidden = true; $('ordHome').hidden = false; loadRequests(); }
  async function reload() {
    if (!cur || scanning) return;
    try {
      const r = await fetch(`/api/admin/scans/${cur.code}`, { headers: H() });
      if (!r.ok) return;
      const d = await r.json();
      const was = cur.remote && cur.remote.state;
      if (sig(d) !== sig(cur)) {
        keepSrc(d); cur = d; paint();
        const now = d.remote && d.remote.state;
        if (pcAsked && was !== now && now === 'done') { pcAsked = false; msg('✓ The PC sent the pages to the customer.'); }
        if (pcAsked && was !== now && now === 'failed') { pcAsked = false; msg(d.remote.error || 'The PC scan did not work.', true); }
      }
    } catch { /* offline for a moment */ }
  }
  const imgs = {};
  const sig = (d) => [d.status, d.count, d.pages.map((p) => p.id).join(','), d.email ? `${d.email.sent}${d.email.error}` : '', d.remote ? d.remote.state : '', d.pcScanner ? d.pcScanner.name + d.pcScanner.feeder : ''].join('|');
  const pcBusy = () => !!(cur && cur.remote && ['asked', 'scanning'].includes(cur.remote.state));
  const keepSrc = (d) => { for (const p of d.pages) { if (imgs[p.id]) p.src = imgs[p.id]; else imgs[p.id] = p.src; } };

  function paint() {
    if (!cur) return;
    keepSrc(cur);
    const open = ['waiting', 'scanning'].includes(cur.status);
    const kind = scanner.kind();
    const pc = kind === 'pc' ? null : cur.pcScanner;   // on the PC itself, its scanner is the 'Shop scanner'
    if (src === 'pc' && !pc) src = kind ? 'scanner' : 'camera';
    const hasFeeder = src === 'pc' ? !!(pc && pc.feeder) : src === 'scanner' ? !!(found && found.ok && found.feeder) : false;
    if (!hasFeeder) feed = false;
    const remote = pcBusy();
    const working = scanning || remote;
    const sName = found && found.ok ? (found.name || 'Scanner') + ' ready' : found ? (found.error || 'No scanner found') : 'Looking for a scanner…';
    const head = cur.status === 'counter' ? `<div class="sp-note pay">The customer chose <b>pay at the counter</b>: collect ${rs(cur.amount)} and tap Got cash.<br><button class="btn primary" type="button" id="spCash">Got cash · ${rs(cur.amount)}</button></div>`
      : cur.paid ? `<div class="sp-note ${cur.email && cur.email.error ? 'warn' : 'ok'}">Paid. The customer has the file on their phone. Pages disappear from this screen now.${emailLine(cur)}</div>`
      : cur.status === 'done' ? `<div class="sp-note">${cur.doneBy === 'shop' ? 'Scanning finished.' : 'The customer tapped <b>All pages done</b>.'} The customer now chooses PDF or photos and pays. For more pages, they start a new scan.</div>` : '';
    $('spBody').innerHTML = `${head}
    ${open ? `<div class="card sp-card"><div class="sp-lbl">SCAN WITH</div>
      <div class="sp-src">
        ${kind ? `<button type="button" class="sp-opt ${src === 'scanner' ? 'on' : ''}" data-src="scanner"><i class="ic" data-ic="printer"></i><b>Shop scanner</b><small class="${found && found.ok ? 'ok' : ''}">${found && found.ok ? '● ' : ''}${esc(sName)}</small></button>` : ''}
        ${pc ? `<button type="button" class="sp-opt ${src === 'pc' ? 'on' : ''}" data-src="pc"><i class="ic" data-ic="printer"></i><b>PC scanner</b><small class="ok">● ${esc(pc.name)}</small></button>` : ''}
        <button type="button" class="sp-opt ${src === 'camera' ? 'on' : ''}" data-src="camera"><i class="ic" data-ic="camera"></i><b>Phone camera</b><small>Clean, bright pages</small></button>
      </div>
      ${!kind && oldShopApp() ? `<p class="hint">${esc(UPDATE_MSG())}</p>` : ''}
      <div class="sp-chips"><button type="button" class="${colour ? 'on' : ''}" data-col="1">Colour</button><button type="button" class="${colour ? '' : 'on'}" data-col="0">Black &amp; white</button>${src !== 'camera' ? '<span>300 dpi</span>' : ''}</div>
      ${hasFeeder ? `<div class="sp-chips"><button type="button" class="${feed ? '' : 'on'}" data-feed="0">Glass · 1 page</button><button type="button" class="${feed ? 'on' : ''}" data-feed="1">Document feeder · all pages</button></div>` : ''}
    </div>` : ''}
    ${remote ? `<div class="sp-live"><div class="sp-frame" aria-hidden="true"><span>${cur.remote.source === 'feeder' ? 'The PC is scanning the document feeder' : 'The PC is scanning page ' + (cur.count + 1)}</span></div><b class="sp-chip" role="status">${cur.remote.state === 'asked' ? 'Asking the PC…' : 'PC is scanning…'}</b></div>` : ''}
    ${scanning ? `<div class="sp-live"><div class="sp-frame" aria-hidden="true"><span>Page ${cur.count + 1} is coming from the ${src === 'scanner' ? 'scanner' : 'camera'}</span></div><b class="sp-chip" id="spPhase" role="status">${PHASE[phase]}</b></div>` : ''}
    <div class="sp-head"><b>Sent to customer</b><span>${plural(cur.count, 'page')}</span></div>
    <div class="sp-grid">${cur.pages.map((p) => `<div class="sp-page${seen && !seen.has(p.id) ? ' sp-in' : ''}"><img src="${esc(p.src)}" alt="Page ${p.n}" loading="lazy"><i>${p.n}</i>${open ? `<button type="button" data-del="${esc(p.id)}" aria-label="Delete page ${p.n}"><i class="ic" data-ic="trash"></i></button>` : ''}</div>`).join('')}
</div>
    <p class="hint">${open ? (feed ? 'Put all the pages in the document feeder, face up, and tap Scan. Every page goes to the customer.' : src !== 'camera' ? 'Put the next page on the glass and tap Scan.' : 'Hold the phone over the page, fill the screen with it, and take the photo.') + ' The customer can delete a page and ask again. When all pages are in, tap Finish.' : ''}</p>
    <p class="cb-msg" id="spMsg"></p>
    <div class="sp-bar"><button class="btn" type="button" id="spFinish" ${working ? 'disabled' : ''}>${open ? 'Finish' : 'Close'}</button>${open ? `<button class="btn primary" type="button" id="spScan" ${working ? 'disabled' : ''}><i class="ic" data-ic="${src !== 'camera' ? 'scan' : 'camera'}"></i> ${working ? 'Scanning…' : feed ? 'Scan all pages' : (src !== 'camera' ? 'Scan page ' : 'Photo of page ') + (cur.count + 1)}</button>` : ''}</div>
    <input type="file" id="spCam" accept="image/*" capture="environment" hidden>`;
    icons($('spBody'));
    seen = new Set(cur.pages.map((p) => p.id));
    const body = $('spBody');
    body.querySelectorAll('[data-src]').forEach((b) => b.onclick = () => { src = b.dataset.src; try { localStorage.setItem('df_scan_src', src); } catch { /* */ } if (src === 'scanner' && !(found && found.ok)) scanner.find().then((f) => { found = f; paint(); }); paint(); });
    body.querySelectorAll('[data-feed]').forEach((b) => b.onclick = () => { feed = b.dataset.feed === '1'; paint(); });
    body.querySelectorAll('[data-col]').forEach((b) => b.onclick = () => { colour = b.dataset.col === '1'; paint(); });
    body.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => delPage(b.dataset.del));
    $('spFinish').onclick = finishScan;
    if ($('spCash')) $('spCash').onclick = (e) => gotCash(cur.code, e.currentTarget);
    if ($('spMail')) $('spMail').onclick = (e) => resendEmail(cur.code, e.currentTarget);
    if ($('spScan')) $('spScan').onclick = () => (src === 'pc' ? askPc() : src === 'scanner' ? scanPage() : $('spCam').click());
    $('spCam').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; await sendPage(() => cleanPhoto(f, !colour)); };
  }
  // Finish: all pages are in. The customer's phone moves on to "PDF or photos" and paying.
  async function finishScan() {
    if (!cur || scanning || pcBusy()) return;
    if (!['waiting', 'scanning'].includes(cur.status)) return closeScan();
    if (!cur.count) {
      if (await ask('No pages scanned yet.\nClose this screen? The customer keeps waiting, and you can open it again from the board.', { ok: 'Close' })) closeScan();
      return;
    }
    if (!(await ask(`Finish scanning?\n${plural(cur.count, 'page')} go to the customer to choose PDF or photos and pay.`, { ok: 'Finish' }))) return;
    const b = $('spFinish'); if (b) { b.disabled = true; b.textContent = 'Finishing…'; }
    try {
      const r = await fetch(`/api/admin/scans/${cur.code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'finish' }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not finish. Please try again.');
      closeScan();
    } catch (e) { if (b) { b.disabled = false; b.textContent = 'Finish'; } msg(e.message, true); }
  }
  const msg = (t, bad) => { const m = $('spMsg'); if (m) { m.style.color = bad ? '#B3261E' : '#2E6B4F'; m.textContent = t || ''; } };

  async function scanPage() {
    await sendPage(async () => {
      const r = await scanner.scan({ color: colour, dpi: 300, source: feed ? 'feeder' : 'glass' });
      if (!r || !r.ok || !r.jpeg) throw new Error(r && r.error ? r.error : 'The scanner did not send a page.');
      return (r.jpegs && r.jpegs.length ? r.jpegs : [r.jpeg]).map(b64ToBlob);
    });
  }
  // The shop PC scans (glass or feeder) and sends the pages itself; this phone just watches.
  async function askPc() {
    if (!cur || pcBusy()) return;
    try {
      const r = await fetch(`/api/admin/scans/${cur.code}`, { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pc-scan', source: feed ? 'feeder' : 'glass', color: colour, dpi: 300 }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not reach the PC.');
      keepSrc(d); cur = d; pcAsked = true; paint(); msg('Asked the PC. It starts in a few seconds.');
      clearInterval(poll); poll = setInterval(async () => { await reload(); if (!pcBusy()) { clearInterval(poll); poll = setInterval(reload, 3000); } }, 1500);
    } catch (e) { msg(e.message, true); }
  }
  async function sendPage(make) {
    if (scanning || !cur) return;
    scanning = true; phase = src === 'scanner' ? 'start' : 'camera'; paint(); busy(true);
    clearTimeout(phaseTimer); if (src === 'scanner') phaseTimer = setTimeout(() => setPhase('scan'), 1500);
    try {
      const made = await make();
      const blobs = Array.isArray(made) ? made : [made];
      clearTimeout(phaseTimer); setPhase('send');
      for (const blob of blobs) {
        const r = await fetch(`/api/admin/scans/${cur.code}/pages`, { method: 'POST', headers: { ...H(), 'Content-Type': 'image/jpeg' }, body: blob });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'Could not send the page.');
        cur = d.scan;
      }
      scanning = false; paint(); msg(blobs.length > 1 ? `✓ ${blobs.length} pages sent to the customer.` : '✓ Page ' + cur.count + ' sent to the customer.');
    } catch (e) { clearTimeout(phaseTimer); scanning = false; busy(false); paint(); msg(e.message, true); }
  }
  async function delPage(id) {
    if (!(await ask('Delete this page?\nThe customer stops seeing it.', { ok: 'Delete', danger: true }))) return;
    try {
      const r = await fetch(`/api/admin/scans/${cur.code}/pages/${id}`, { method: 'DELETE', headers: H() });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not delete.');
      cur = d; paint();
    } catch (e) { msg(e.message, true); }
  }
  $('spBack') && ($('spBack').onclick = closeScan);

  // ---------------------------------------------------------------- Settings: Test scanner
  function testCard() {
    if (!$('scanTestCard')) return;
    const k = scanner.kind();
    $('stWhere').textContent = oldShopApp() ? UPDATE_MSG() : k === 'android' ? 'This phone looks for a scanner on the shop Wi-Fi (most printers with a scanner: HP, Canon, Epson, Brother).'
      : k === 'pc' ? 'This PC uses the scanners Windows knows (USB or network). Install the printer maker\'s scanner driver first.'
      : 'Open DF Shop on your phone, or the DocuFast PC app, to use a scanner. On any device you can scan with the camera.';
    $('stFind').hidden = !k;
    const st = (t, bad) => { $('stMsg').style.color = bad ? '#B3261E' : '#2E6B4F'; $('stMsg').textContent = t; };
    $('stFind').onclick = async () => {
      st('Looking for a scanner…'); $('stScan').hidden = true; $('stImg').hidden = true;
      found = await scanner.find();
      if (found.ok) { st('Found: ' + (found.name || 'Scanner') + '. Put a page on the glass and tap Test scan.'); $('stScan').hidden = false; }
      else st(found.error || 'No scanner found. Check it is on and on the same Wi-Fi (or connected to this PC).', true);
    };
    $('stScan').onclick = async () => {
      st('Scanning… this takes 10 to 30 seconds.'); $('stScan').disabled = true;
      const r = await scanner.scan({ color: true, dpi: 300 });
      $('stScan').disabled = false;
      if (!r.ok || !r.jpeg) { st(r.error || 'The scan did not work.', true); return; }
      const u = URL.createObjectURL(b64ToBlob(r.jpeg)); $('stImg').src = u; $('stImg').hidden = false;
      st('✓ Scanner works. This is the page it scanned (nothing was sent anywhere).');
    };
  }

  window.dfOpenScan = openScan;
  window.dfScanRequests = loadRequests;
  testCard();
})();
