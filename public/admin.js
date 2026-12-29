// Shop dashboard — loads jobs for this specific shop only.
// Uses shop code + PIN to authenticate — each shop only sees their own jobs.

const codeInput = document.getElementById('shopCode');
const pinInput = document.getElementById('shopPin');
try { codeInput.value = localStorage.getItem('df_shop_code') || ''; } catch {}
[codeInput, pinInput].forEach(el => el.addEventListener('keydown', e => { if (e.key === 'Enter') loadDashboard(); }));

let liveConn = null, lastPush = null;
let refreshTimer = null;

// Staff sign in with shop code + PIN (the PIN is kept for this tab only, never the agent key).
// Inside the DocuFast desktop app the window is already signed in (the app adds its own session
// headers to our requests), so there is no shop code / PIN screen.
const IN_APP = new URLSearchParams(location.search).get('app') === '1';
if (IN_APP) {
  document.documentElement.classList.add('in-app');
  const st = document.createElement('style');
  st.textContent = '.in-app .login{display:none!important}';
  document.head.appendChild(st);
}
// Email-code / Google sign-in gives a session bound to this browser (a random id kept here).
const ls = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
function machineId() { let m = ls.get('df_portal_mid'); if (!m) { m = 'web-' + Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => b.toString(16).padStart(2, '0')).join(''); ls.set('df_portal_mid', m); } return m; }
let session = ls.get('df_portal_token');
// Inside the DF Shop Android app this phone can print orders itself (Settings > Printing).
const NATIVE_SHOP = (() => { try { return !!window.DFNative && DFNative.platform() === 'android-shop'; } catch { return false; } })();
function authHeaders() {
  if (IN_APP) return {};
  if (session) return { Authorization: 'Bearer ' + session, 'x-machine-id': machineId() };
  return { 'x-staff-slug': codeInput.value.trim().toLowerCase(), 'x-staff-pin': pinInput.value.trim() };
}

async function loadDashboard(viaSession) {
  const slug = codeInput.value.trim();
  if (!viaSession) session = null;
  if (!IN_APP && !session && (!slug || !pinInput.value.trim())) { showError('Enter your shop code and PIN.'); return; }
  if (!IN_APP && !session) ls.set('df_shop_code', slug);
  clearError();

  document.getElementById('loader').style.display = 'flex';

  const res = await fetch('/api/admin/jobs', { headers: authHeaders() });
  if (!res.ok) {
    document.getElementById('loader').style.display = 'none';
    const d = await res.json().catch(() => ({}));
    if (session) { session = null; ls.set('df_portal_token', null); }
    if (viaSession === 'auto') return;   // saved sign-in expired: just show the sign-in screen
    showError(d.error || 'Could not sign in — check your shop code and PIN.');
    return;
  }

  await refresh();
  loadPlan(); loadSettings(); loadProfile(); loadPrinting();
  if (NATIVE_SHOP) { try { DFNative.setShopAuth(JSON.stringify(authHeaders())); } catch {} }
  setTimeout(() => window.dfTour && window.dfTour.maybe(), 600);   // first sign-in on this phone: short tour

  document.getElementById('loader').style.display = 'none';
  document.body.classList.add('signed-in');
  window.dfIcons && window.dfIcons(document.body);

  // Live updates: the server pings this page when an order changes. We only
  // poll (every 10 s) while the live connection is down.
  if (liveConn) liveConn.close();
  liveConn = window.DFPush.live(lastPush, () => refresh(), 10000);
}

// ---- Shop settings (this shop only) ----
const $s = id => document.getElementById(id);
const toR = p => (p === null || p === undefined ? '' : String(p / 100));
const toP = id => { const el = $s(id); const v = el ? el.value.trim() : ''; return v === '' ? null : Math.round(parseFloat(v) * 100); };
const setV = (id, v) => { const el = $s(id); if (el) el.value = v; };   // safe if the page is an older copy without this box
// ---- Save feedback, shown right where the owner tapped ----
// Every Save button: "Saving…" while it works, then "✓ Saved" (or the reason it failed) right under
// the button, plus a short message at the bottom of the screen. Before, several Save buttons shared one
// message far down the page, so on a phone a save looked like nothing happened.
function saveToast(text, ok) {
  let t = document.getElementById('saveToast');
  if (!t) { t = document.createElement('div'); t.id = 'saveToast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = text; t.className = ok ? 'ok show' : 'err show';
  clearTimeout(t._h); t._h = setTimeout(() => { t.className = t.className.replace(' show', ''); }, ok ? 2200 : 4500);
}
function saveNote(btn, text, ok) {
  if (!btn) return;
  const anchor = btn.closest('.row-wrap') || btn;
  let n = anchor.nextElementSibling;
  if (!n || !n.classList.contains('save-note')) { n = document.createElement('div'); n.className = 'save-note'; anchor.after(n); }
  n.textContent = text; n.classList.toggle('err', !ok); n.classList.toggle('ok', ok);
  if (!ok && btn.dataset.label && btn.textContent === '✓ Saved') btn.textContent = btn.dataset.label;
  if (!ok) saveToast(text, false);
}
async function withSave(btn, work) {
  if (btn && !btn.dataset.label) btn.dataset.label = btn.textContent;
  const label = btn ? btn.dataset.label : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  let r;
  try { r = await work(); } catch { r = { ok: false, text: 'No internet. Check the connection and try again.' }; }
  if (btn) {
    btn.disabled = false; btn.textContent = r.ok ? '✓ Saved' : label;
    if (r.ok) setTimeout(() => { if (btn.textContent === '✓ Saved') btn.textContent = label; }, 2200);
  }
  saveNote(btn, r.text, r.ok); if (r.ok) saveToast(r.text, true);
  return r;
}
async function setCall(body, btn, okText = 'Saved.') {
  const r = await withSave(btn, async () => {
    const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    return { ok: res.ok, d, text: res.ok ? okText : (d.error || 'Could not save. Please try again.') };
  });
  if (!btn) { const msg = $s('setMsg'); msg.style.color = r.ok ? '#2E6B4F' : '#C0412B'; msg.textContent = r.text; }
  return r.ok ? (r.d || {}) : null;
}
// Demo shop (app testers who signed in with a Google account that is not linked to a real shop).
function showDemoBanner(on) {
  let b = document.getElementById('demoBanner');
  if (!on) { if (b) b.remove(); return; }
  if (b) return;
  b = document.createElement('div'); b.id = 'demoBanner'; b.setAttribute('role', 'note');
  b.style.cssText = 'margin:10px 12px 0;padding:12px 14px;border-radius:12px;background:#EEF4FF;border:1px solid #C7D7FE;color:#1E3A8A;font-size:14px;line-height:1.45;';
  b.innerHTML = '<b>Demo shop for app testing.</b> This is your own test shop: try every screen, change prices, hours and printer settings. '
    + 'It is not shown to customers and takes no real orders, so no money moves. To run a real shop, ask DocuFast to link your Gmail.';
  (document.querySelector('main.views') || document.body).prepend(b);
}
async function loadSettings() {
  try {
    const res = await fetch('/api/admin/settings', { headers: authHeaders() }); if (!res.ok) return;
    const d = await res.json();
    showDemoBanner(d.demo);
    $s('sBw').value = toR(d.prices.bw); $s('sColor').value = toR(d.prices.color);
    $s('sDuplexBw').value = toR(d.prices.duplexBw); $s('sDuplexColor').value = toR(d.prices.duplexColor); setV('sGlossy', toR(d.prices.glossy)); setV('sSpiral', toR(d.prices.spiral)); setV('sLaminate', toR(d.prices.laminate)); setV('sSpiralMax', d.prices.spiralMaxSheets || ''); setV('sFinishMin', d.prices.finishMinutes ?? ''); setV('sScan', toR(d.prices.scan)); setV('sStaple', toR(d.prices.staple)); setV('sFileCover', toR(d.prices.fileCover)); setV('sHardBind', toR(d.prices.hardBind)); setV('sHardHours', d.prices.hardMinutes != null ? String(Math.round(d.prices.hardMinutes / 60)) : ''); setV('sBond', toR(d.prices.bond)); setV('sBondColor', toR(d.prices.bondColor)); setV('sLegalBw', toR(d.prices.legalBw)); setV('sLegalColor', toR(d.prices.legalColor)); setV('sA3Bw', toR(d.prices.a3Bw)); setV('sA3Color', toR(d.prices.a3Color)); if ($s('sHandOrder')) { $s('sHandOrder').value = d.prices.handOrder === 'normal' ? 'normal' : 'reverse'; $s('sHandTurn').checked = d.prices.handTurn === true; }
    $s('sRetention').value = d.retentionMinutes ?? ''; if ((d.retentionMinutes || 30) !== keepMinutes) { keepMinutes = d.retentionMinutes || 30; boardSig = ''; refresh(); }   // Reprint buttons follow the kept time
    if (d.counter) { $s('sCounterOn').checked = !!d.counter.on; $s('sCounterMax').value = toR(d.counter.max); $s('sCounterAuto').value = d.counter.auto ? toR(d.counter.auto) : '0'; }
    $s('sKey').dataset.k = d.agentKey || '';
    if (window.dfTiming) window.dfTiming.show(d);
    showAbilities(d.abilities);
  } catch { /* optional */ }
}
// ---- What the printer can do (colour, double-sided) ----
function showAbilities(a) {
  if (!a || !$s('sCapColor')) return;
  const det = v => (v === true ? 'yes' : v === false ? 'no' : 'not checked yet');
  $s('sCapColor').value = a.choice.color; $s('sCapDuplex').value = a.choice.duplex;
  $s('sCapColor').options[0].textContent = `Auto (printer says: ${det(a.detected.color)})`;
  $s('sCapDuplex').options[0].textContent = `Auto (printer says: ${det(a.detected.duplex)})`;
  $s('sCapColorNote').textContent = a.color ? 'Customers can choose colour.' : 'Customers see "black & white only". Colour and photo prints are turned off.';
  $s('sCapDuplexNote').textContent = a.hand ? 'Customers can choose both sides. Your printer prints the fronts, you turn the sheets for the backs.' : a.duplex ? 'Customers can choose double-sided.' : 'Customers see "one side only".';
  if ($s('sHandBox')) $s('sHandBox').style.display = $s('sCapDuplex').value === 'hand' ? '' : 'none';
  $s('sCapColorNote').style.color = a.color ? '' : '#9A3E0B'; $s('sCapDuplexNote').style.color = a.duplex ? '' : '#9A3E0B';
}
if ($s('sCapDuplex')) $s('sCapDuplex').addEventListener('change', () => { if ($s('sHandBox')) $s('sHandBox').style.display = $s('sCapDuplex').value === 'hand' ? '' : 'none'; });
if ($s('saveCaps')) $s('saveCaps').onclick = async () => {
  const d = await setCall({ abilities: { color: $s('sCapColor').value, duplex: $s('sCapDuplex').value } }, $s('saveCaps'), 'Saved. Customers now see only what you can print.');
  if (!d) return;
  // Both sides by hand: how this printer takes the turned stack (kept with the prices; other prices stay).
  if ($s('sCapDuplex').value === 'hand') await setCall({ prices: { handOrder: $s('sHandOrder').value, handTurn: $s('sHandTurn').checked } }, $s('saveCaps'), 'Saved. Customers can now choose both sides.');
  showAbilities(d.abilities);
};
$s('savePrices').onclick = () => {
  const prices = { bw: toP('sBw'), color: toP('sColor'), duplexBw: toP('sDuplexBw'), duplexColor: toP('sDuplexColor'), glossy: toP('sGlossy'), spiral: toP('sSpiral'), laminate: toP('sLaminate'), scan: toP('sScan'), staple: toP('sStaple'), fileCover: toP('sFileCover'), hardBind: toP('sHardBind'), bond: toP('sBond'), bondColor: toP('sBondColor'), legalBw: toP('sLegalBw'), legalColor: toP('sLegalColor'), a3Bw: toP('sA3Bw'), a3Color: toP('sA3Color') };
  const bad = Object.entries(prices).find(([, v]) => Number.isNaN(v));
  const maxS = $s('sSpiralMax').value.trim(); const finM = $s('sFinishMin').value.trim();
  if ((maxS && !(+maxS >= 10 && +maxS <= 500)) || (finM && !(+finM >= 0 && +finM <= 600))) { saveNote($s('savePrices'), 'Sheets per book: 10 to 500. Extra time: 0 to 600 minutes.', false); return; }
  prices.spiralMaxSheets = maxS ? Math.round(+maxS) : 100; prices.finishMinutes = finM ? Math.round(+finM) : 15;
  const hardH = $s('sHardHours').value.trim();
  if (hardH && !(+hardH >= 0 && +hardH <= 168)) { saveNote($s('savePrices'), 'Time for hard binding: 0 to 168 hours.', false); return; }
  prices.hardMinutes = hardH ? Math.round(+hardH * 60) : 1440;
  if (prices.bw === null || prices.color === null) { saveNote($s('savePrices'), 'Black & white and colour prices are required.', false); return; }
  if (bad) { saveNote($s('savePrices'), 'Type prices as numbers, for example 2 or 2.50.', false); return; }
  setCall({ prices }, $s('savePrices'), 'Prices saved. Customers see the new prices now.').then(d => {
    if (!d || !d.prices) return;
    // Show exactly what was stored (rounded to paise).
    $s('sBw').value = toR(d.prices.bw); $s('sColor').value = toR(d.prices.color);
    $s('sDuplexBw').value = toR(d.prices.duplexBw); $s('sDuplexColor').value = toR(d.prices.duplexColor); setV('sGlossy', toR(d.prices.glossy)); setV('sSpiral', toR(d.prices.spiral)); setV('sLaminate', toR(d.prices.laminate)); setV('sSpiralMax', d.prices.spiralMaxSheets || ''); setV('sFinishMin', d.prices.finishMinutes ?? ''); setV('sScan', toR(d.prices.scan)); setV('sStaple', toR(d.prices.staple)); setV('sFileCover', toR(d.prices.fileCover)); setV('sHardBind', toR(d.prices.hardBind)); setV('sHardHours', d.prices.hardMinutes != null ? String(Math.round(d.prices.hardMinutes / 60)) : ''); setV('sBond', toR(d.prices.bond)); setV('sBondColor', toR(d.prices.bondColor)); setV('sLegalBw', toR(d.prices.legalBw)); setV('sLegalColor', toR(d.prices.legalColor)); setV('sA3Bw', toR(d.prices.a3Bw)); setV('sA3Color', toR(d.prices.a3Color)); if ($s('sHandOrder')) { $s('sHandOrder').value = d.prices.handOrder === 'normal' ? 'normal' : 'reverse'; $s('sHandTurn').checked = d.prices.handTurn === true; }
  });
};
$s('showKey').onclick = () => { const k = $s('sKey'); const hidden = !k.value; k.value = hidden ? (k.dataset.k || '') : ''; $s('showKey').textContent = hidden ? 'Hide' : 'Show'; };
$s('saveCounter').onclick = () => setCall({ counter: { on: $s('sCounterOn').checked, max: $s('sCounterMax').value.trim() || '200', auto: $s('sCounterAuto').value.trim() || '0' } }, $s('saveCounter'), 'Pay at counter saved.');
// ---- Shop timing: public/shop-timing.js (hours per day, breaks, holidays, pause) ----
// ---- Printing: from phone or PC (one at a time; the server sends orders to one device only) ----
// Not shown inside the Windows app: that app is unchanged.
const ago = t => { if (!t) return ''; const m = Math.round((Date.now() - new Date(t)) / 60000); return m < 2 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
let pmMode = 'pc', pmNext = null;
function paintPrinting(d) {
  pmMode = d.mode;
  $s('printingCard').hidden = false;
  $s('pmPlanName').textContent = d.mode === 'phone' ? 'Printing from phone' : 'Printing from PC';
  for (const [key, el, dev] of [['phone', $s('pmPhone'), d.phone], ['pc', $s('pmPc'), d.pc]]) {
    const on = d.mode === key;
    const locked = !on && !d.unlocked;
    el.classList.toggle('on', on); el.classList.toggle('locked', locked);
    el.querySelector('.pm-active').hidden = !on;
    el.querySelector('.pm-lock').hidden = !locked;
    el.querySelector('.pm-use').hidden = on || locked;
    const dot = el.querySelector('.pm-dot');
    dot.className = 'pm-dot' + (dev && dev.online ? (dev.state === 'error' || dev.state === 'offline' ? ' bad' : ' ok') : '');
    const title = $s(key === 'phone' ? 'pmPhoneTitle' : 'pmPcTitle'), sub = $s(key === 'phone' ? 'pmPhoneSub' : 'pmPcSub');
    if (key === 'phone') {
      title.textContent = dev ? dev.printer : 'No phone set up yet';
      sub.textContent = !dev ? (NATIVE_SHOP ? 'Tap "Set up this phone" to choose your Wi-Fi printer' : 'Needs the DF Shop Android app') : dev.online ? (dev.state === 'ready' ? 'Ready · phone online' : 'Phone online · printer ' + dev.state) : 'Phone offline · last seen ' + ago(dev.lastSeen);
    } else {
      title.textContent = dev ? 'Shop PC · ' + dev.printer : 'Shop PC';
      sub.textContent = !dev ? 'DocuFast Windows app not set up' : !on ? 'Shows orders only' : dev.online ? 'Online · prints new orders automatically' : 'Offline · last seen ' + ago(dev.lastSeen);
    }
  }
  if (NATIVE_SHOP) paintThisPhone();
}
// "See plans" opens the Subscription page (in the DF Shop app too: it shows the plans; buying stays outside the app).
document.querySelectorAll('[data-goplans]').forEach(b => b.onclick = () => openSetPage('sub'));
async function loadPrinting() {
  if (IN_APP) return;
  try { const r = await fetch('/api/admin/printing', { headers: authHeaders() }); if (r.ok) paintPrinting(await r.json()); } catch { /* optional */ }
}
document.querySelectorAll('[data-switch]').forEach(b => b.onclick = () => {
  pmNext = b.dataset.switch;
  $s('pmSheetTitle').textContent = pmNext === 'phone' ? 'Switch to phone printing?' : 'Switch to PC printing?';
  $s('pmSheetBody').textContent = pmNext === 'phone'
    ? 'Orders will print from the DF Shop app on your counter phone. The shop PC keeps showing orders but stops printing. Orders already printing finish first.'
    : 'Orders will print from the DocuFast Windows app on your shop PC. The phone keeps showing orders and alerts but stops printing. Orders already printing finish first.';
  $s('pmSheet').hidden = false; $s('pmConfirm').focus();
});
$s('pmCancel').onclick = () => { $s('pmSheet').hidden = true; };
$s('pmSheet').onclick = e => { if (e.target === $s('pmSheet')) $s('pmSheet').hidden = true; };
$s('pmConfirm').onclick = async () => {
  $s('pmConfirm').disabled = true;
  const patch = () => fetch('/api/admin/printing', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: pmNext }) });
  // In the DF Shop app, wake this phone's printing first so the server sees it online
  const here = NATIVE_SHOP && pmNext === 'phone' && phoneInfo().printer;
  if (here) { try { DFNative.setPhonePrinting(true); } catch {} await new Promise(r => setTimeout(r, 4000)); }
  let r = await patch();
  if (here && r.status === 400) { await new Promise(r2 => setTimeout(r2, 5000)); r = await patch(); }
  const d = await r.json().catch(() => ({}));
  $s('pmConfirm').disabled = false; $s('pmSheet').hidden = true;
  const m = $s('pmMsg');
  if (!r.ok) { m.style.color = '#C0412B'; m.textContent = d.error || 'Could not change.'; return; }
  m.style.color = '#2E6B4F'; m.textContent = d.mode === 'phone' ? 'Now printing from your phone.' : 'Now printing from your shop PC.';
  paintPrinting(d);
};

// ---- DF Shop app: choose this phone's Wi-Fi printer, print a test page, turn phone printing on ----
function phoneInfo() { try { return JSON.parse(DFNative.printerInfo()) || {}; } catch { return {}; } }
function paintThisPhone() {
  const info = phoneInfo(), btn = $s('pmSetupBtn');
  btn.hidden = false; $s('pmSetupBtn2').hidden = !!(info.printer && info.on);
  btn.textContent = info.printer ? 'This phone: ' + (info.printer.name || info.printer.host) + (info.on ? ' · on' : ' · off') + ' — change' : 'Set up this phone';
}
let fpPicked = null;
const fpMsg = (t, bad) => { const m = $s('fpMsg'); m.style.color = bad ? '#C0412B' : '#2E6B4F'; m.textContent = t || ''; };
function fpScan() {
  $s('fpList').innerHTML = '<div class="fp-empty">Looking for printers on this Wi-Fi…</div>';
  fpMsg(''); try { DFNative.findPrinters(); } catch { fpMsg('Could not search. Type the address instead.', true); }
}
function fpCheck(p) { fpMsg('Checking ' + (p.name || p.host) + '…'); $s('fpTest').hidden = true; DFNative.checkPrinter(JSON.stringify(p)); }
function fpTest() { $s('fpTestMsg').textContent = 'Printing a test page…'; $s('fpDone').hidden = true; DFNative.testPrint($s('shopName').textContent || 'Your shop'); }
window.dfNativeEvent = ev => {
  if (typeof ev === 'string') { try { ev = JSON.parse(ev); } catch { return; } }
  if (ev && ev.type === 'google') {   // DF Shop app: Android's "Sign in with Google" sheet answered
    const gb = document.getElementById('gNative'); if (gb) gb.disabled = false;
    if (ev.credential) window.dfGoogleSignIn({ credential: ev.credential });
    else if (!ev.cancelled) showError(ev.error || 'Google sign-in did not work. Check your internet and try again.');
    return;
  }
  if (!ev || $s('fpSheet').hidden) return;
  if (ev.type === 'printers') {
    const list = $s('fpList'); list.innerHTML = '';
    if (!ev.printers || !ev.printers.length) { list.innerHTML = '<div class="fp-empty">No printer found. Check it is on and on the same Wi-Fi, or type its address below (print the printer\'s network page to see it).</div>'; return; }
    for (const p of ev.printers) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'fp-item';
      b.innerHTML = '<i class="ic" data-ic="printer"></i><span><b></b><small></small></span>';
      b.querySelector('b').textContent = p.name || 'Printer'; b.querySelector('small').textContent = p.host;
      b.onclick = () => { list.querySelectorAll('.fp-item').forEach(x => x.classList.toggle('on', x === b)); fpCheck(p); };
      list.appendChild(b);
    }
    window.dfIcons && window.dfIcons(list);
  } else if (ev.type === 'printer') {
    if (!ev.ok) { fpMsg(ev.error || 'That printer did not answer.', true); return; }
    fpPicked = ev.printer; DFNative.choosePrinter(JSON.stringify(fpPicked));
    fpMsg((fpPicked.name || fpPicked.host) + ' · ' + (fpPicked.status || 'ready') + (fpPicked.color ? ' · colour' : '') + (fpPicked.duplex ? ' · both sides' : ''));
    $s('fpTest').hidden = false; fpTest();
  } else if (ev.type === 'test') {
    $s('fpTestMsg').textContent = ev.ok ? 'Test page sent. Did it come out of the printer?' : 'Test page failed: ' + (ev.error || 'unknown problem');
    $s('fpDone').hidden = !ev.ok;
  }
};
if (NATIVE_SHOP) {
  $s('pmSetupBtn').onclick = $s('pmSetupBtn2').onclick = () => { $s('fpSheet').hidden = false; $s('fpTest').hidden = true; fpScan(); };
  $s('fpRescan').onclick = fpScan;
  $s('fpClose').onclick = () => { $s('fpSheet').hidden = true; };
  $s('fpCheck').onclick = () => { const a = $s('fpAddr').value.trim(); if (!a) return fpMsg('Type the address first.', true); fpCheck({ host: a }); };
  $s('fpTestAgain').onclick = fpTest;
  $s('fpDone').onclick = () => {
    DFNative.setPhonePrinting(true); $s('fpSheet').hidden = true;
    const m = $s('pmMsg'); m.style.color = '#2E6B4F';
    m.textContent = pmMode === 'phone' ? 'This phone will now print new orders.' : 'Printer saved. Switch to phone printing to start printing from this phone.';
    paintThisPhone(); setTimeout(loadPrinting, 9000);
  };
}

$s('saveRetention').onclick = async () => { if (await setCall({ retentionMinutes: $s('sRetention').value.trim() === '' ? null : Number($s('sRetention').value) }, $s('saveRetention'), 'Saved.')) loadSettings(); };
$s('savePin').onclick = async () => {
  const pin = $s('sNewPin').value.trim();
  if (await setCall({ newPin: pin }, $s('savePin'), 'PIN changed. Use the new PIN next time you sign in.')) { pinInput.value = pin; $s('sNewPin').value = ''; }
};
// Orders report (PDF). The server gives a 5-minute link that needs no sign-in headers, so the phone app can
// hand it to Chrome to save (a file made inside the page can't leave the app), and a browser simply downloads it.
$s('expBtn').onclick = () => busy($s('expBtn'), 'Making your PDF…', async () => {
  const msg = $s('setMsg'); msg.textContent = ''; msg.style.color = '';
  const body = {}; if ($s('expFrom').value) body.from = $s('expFrom').value; if ($s('expTo').value) body.to = $s('expTo').value;
  const res = await fetch('/api/admin/export', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = res ? await res.json().catch(() => ({})) : {};
  if (!res || !res.ok || !d.url) { msg.style.color = '#C0412B'; msg.textContent = !res ? 'No internet. Check the connection and try again.' : (d.error || 'Download failed. Please try again.'); return; }
  location.assign(d.url);
  msg.textContent = NATIVE_SHOP ? 'Your PDF opens in Chrome and saves to Downloads.' : 'Your PDF is downloading.';
});

// How long printed files are kept (minutes): a printed order can be reprinted only within this time.
let keepMinutes = 30;
// A button that is working shows it and can't be tapped again until the server answers.
async function busy(btn, label, work) {
  if (!btn || btn.disabled) return;
  const was = btn.textContent; btn.disabled = true; btn.textContent = label;
  try { return await work(); } finally { if (btn.isConnected) { btn.disabled = false; btn.textContent = was; } }
}

// ---- Plan & renewal ----
let planData = null;
const rsn = n => '₹' + n.toLocaleString('en-IN');
async function loadPlan() {
  const card = document.getElementById('planCard');
  try {
    const res = await fetch('/api/admin/plan', { headers: authHeaders() });
    if (!res.ok) { paintSubUnknown(); return; }
    planData = await res.json();
    const b = planData.billing;
    paintSubscription(planData);
    if (b.state === 'free') { card.style.display = 'none'; return; }   // own shop: no plan
    paintExtras();
    loadReferrals();
    const pick = document.getElementById('planPick');
    const fam = { mobile: 'Mobile (phone printing)', pc: 'PC (Windows app)' };
    pick.innerHTML = Object.keys(fam).map(f => `<optgroup label="${fam[f]}">` + planData.plans.filter(p => p.family === f).map(p => `<option value="${p.id}"${p.id === b.plan ? ' selected' : ''}>${p.name}</option>`).join('') + '</optgroup>').join('');
    const paint = () => {
      const p = planData.plans.find(x => x.id === pick.value) || planData.plans[0];
      const auto = planData.auto.on;
      pick.disabled = auto;
      document.getElementById('payMonthly').textContent = auto ? `Auto-renew is ON (${planData.auto.term})` : `Subscribe ${rsn(p.monthly)} / month · AutoPay`;
      document.getElementById('payYearly').textContent = auto ? 'Stop auto-renew' : `Subscribe ${rsn(p.yearly)} / year · AutoPay (save ${Math.round((1 - p.yearly / (p.monthly * 12)) * 100)}%)`;
      document.getElementById('payMonthly').disabled = auto;
      document.getElementById('payOnce').style.display = auto ? 'none' : '';
      markPickedPlan(p.id);
    };
    pick.onchange = paint; paint();
    document.getElementById('planTitle').textContent = planData.auto.on ? 'Auto-renew is on' : b.state === 'active' ? 'Renew or change your plan' : 'Subscribe';
    document.getElementById('planInfo').textContent = planData.auto.on ? 'Your plan renews by itself. To change plan, stop auto-renew first.' : 'Pick a plan above, then pay by UPI, card or net banking. AutoPay renews it by itself; you can stop it any time.';
    // DF Shop Android app: no buying inside the app (Google Play billing rules). The plan shows
    // here; renewals and changes happen outside the app with DocuFast India.
    if (NATIVE_SHOP) {
      card.querySelector('.row-wrap').style.display = 'none';
      document.getElementById('planTitle').textContent = b.state === 'active' ? 'Renew or change your plan' : 'How to subscribe';
      document.getElementById('planInfo').textContent = '';
      document.getElementById('planMsg').textContent = 'To subscribe, renew or change your plan, contact DocuFast India.';
    }
    document.getElementById('payMonthly').onclick = () => payPlan('monthly');
    document.getElementById('payYearly').onclick = () => planData.auto.on ? stopAuto() : payPlan('yearly');
    document.getElementById('payOnce').onclick = async () => { const plan = await dfChoose('Pay once for which plan?', [{ label: 'Monthly', value: 'monthly' }, { label: 'Yearly', value: 'yearly' }]); if (plan) payPlan(plan, 'once'); };
    card.style.display = 'block';
    const bar = document.getElementById('planBar');
    const soon = b.state === 'trial' || b.state === 'active' ? b.daysLeft <= 5 : true;
    bar.className = 'planbar' + (b.state === 'expired' ? ' bad' : '');
    const renew = NATIVE_SHOP ? 'Contact DocuFast India to renew.' : 'Tap to renew.';
    bar.textContent = b.state === 'expired' ? 'Your plan has ended, so new customer orders are paused. ' + renew :
      b.state === 'grace' ? 'Your plan has ended. ' + (NATIVE_SHOP ? 'Contact DocuFast India to renew' : 'Tap to renew') + ' so customer orders do not stop.' :
      `Your ${b.state === 'trial' ? 'trial' : 'plan'} ends in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'}. ${renew}`;
    bar.style.display = soon ? 'block' : 'none';
    bar.onclick = () => openSetPage('sub');
    scheduleSubNudge(b);
  } catch { paintSubUnknown(); }
}

// ---- Subscription page: where the shop stands, days left, and the plans ----
const escH = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDay = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const daysTxt = n => (n <= 0 ? 'Ends today' : `${n} day${n === 1 ? '' : 's'} left`);
function paintSubUnknown() {
  if ($s('subHeroTitle').textContent !== 'Checking your plan…') return;   // keep what we already showed
  $s('subHeroTitle').textContent = 'Your plan'; $s('subHeroSub').textContent = 'Could not load. Open to try again.';
  $s('subPill').textContent = 'Plan'; $s('subPlanName').textContent = 'Could not load your plan';
  $s('subLine').textContent = 'Check your internet, then come back to this page.';
}
function paintSubscription(d) {
  const b = d.billing, plan = d.plans.find(x => x.id === b.plan);
  const name = plan ? plan.name : (b.plan ? String(b.plan).toUpperCase() : '');
  const until = b.until ? fmtDay(b.until) : '';
  const tone = b.state === 'free' || b.state === 'active' ? 'ok' : b.state === 'trial' ? (b.daysLeft <= 7 ? 'warn' : 'trial') : b.state === 'grace' ? 'warn' : 'bad';
  // Settings menu: the first row
  const hero = $s('subHero'); hero.className = 'sub-hero ' + tone;
  const heroTitle = { free: 'Everything unlocked', trial: `Free trial · ${name}`, active: `Subscribed · ${name}`, grace: 'Your plan has ended', expired: 'Your shop is paused' }[b.state];
  const heroSub = { free: 'No subscription needed for this shop', trial: `Ends ${until}. Subscribe to keep getting orders.`, active: d.auto.on ? `Renews by itself on ${until}` : `Valid till ${until}`, grace: 'Subscribe now so customer orders don\'t stop', expired: 'New customer orders are paused. Subscribe to restart.' }[b.state];
  $s('subHeroTitle').textContent = heroTitle; $s('subHeroSub').textContent = heroSub;
  const showDays = b.state === 'trial' || b.state === 'active';
  $s('subHeroDays').hidden = !showDays; $s('subHeroDays').textContent = showDays ? daysTxt(b.daysLeft) : '';
  // Subscription page: status card
  $s('subStatus').className = 'card set-card sub-status ' + tone;
  $s('subPill').textContent = { free: 'Owner account', trial: 'Free trial', active: 'Subscribed', grace: 'Plan ended', expired: 'Paused' }[b.state];
  $s('subPlanName').textContent = b.state === 'free' ? 'All features' : name;
  $s('subDays').hidden = !showDays;
  if (showDays) { $s('subDaysNum').textContent = Math.max(0, b.daysLeft); $s('subDaysLbl').textContent = b.daysLeft === 1 ? 'day left' : 'days left'; }
  $s('subLine').textContent = {
    free: 'Every feature is unlocked for this shop and there is nothing to pay.',
    trial: `Your free trial ends on ${until}. Everything works during the trial. Subscribe before then so customer orders don't stop.`,
    active: `Your plan is valid till ${until}.`,
    grace: `Your plan ended on ${until}. Orders keep coming for a few more days. Subscribe now so they don't stop.`,
    expired: `Your plan ended on ${until}. New customer orders are paused; orders already paid still print. Subscribe to start again.`,
  }[b.state];
  const autoEl = $s('subAuto');
  autoEl.textContent = b.state === 'free' ? '' : d.auto.on ? `Auto-renew is on (${d.auto.term}).` : b.state === 'active' ? `Auto-renew is off. Renew before ${until} to keep your shop open.` : '';
  autoEl.hidden = !autoEl.textContent;
  // The plans, grouped by how the shop prints
  const wrap = $s('subPlansWrap');
  if (b.state === 'free' || !d.plans.length) { wrap.hidden = true; return; }
  const fams = [['mobile', 'Mobile · print from a phone'], ['pc', 'PC · print from a shop computer']];
  $s('subPlansHead').textContent = b.state === 'active' ? 'All plans' : 'Choose a plan';
  $s('subPlans').innerHTML = fams.map(([f, label]) => {
    const list = d.plans.filter(p => p.family === f); if (!list.length) return '';
    return `<div class="sub-fam">${escH(label)}</div>` + list.map(p => {
      const save = p.yearly && p.monthly ? Math.round((1 - p.yearly / (p.monthly * 12)) * 100) : 0;
      return `<button type="button" class="card sub-plan${p.id === b.plan ? ' current' : ''}" data-plan="${escH(p.id)}">
        <span class="sp-top"><b>${escH(p.name)}</b>${p.id === b.plan ? '<em>Your plan</em>' : ''}</span>
        ${p.blurb ? `<small class="sp-blurb">${escH(p.blurb)}</small>` : ''}
        <span class="sp-price"><b>${rsn(p.monthly)}</b> / month<span class="sp-year">or ${rsn(p.yearly)} / year${save > 0 ? ` · save ${save}%` : ''}</span></span>
        ${(p.features || []).length ? `<ul>${p.features.slice(0, 5).map(x => `<li>${escH(x)}</li>`).join('')}</ul>` : ''}
      </button>`;
    }).join('');
  }).join('');
  wrap.hidden = false;
  $s('subPlans').querySelectorAll('[data-plan]').forEach(el => el.onclick = () => {
    const pick = $s('planPick');
    if (!pick.disabled && [...pick.options].some(o => o.value === el.dataset.plan)) { pick.value = el.dataset.plan; pick.onchange && pick.onchange(); }
    else markPickedPlan(el.dataset.plan);
    if (!NATIVE_SHOP && !planData.auto.on) $s('planCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  markPickedPlan(b.plan);
}
function markPickedPlan(id) { document.querySelectorAll('#subPlans [data-plan]').forEach(el => el.classList.toggle('picked', el.dataset.plan === id)); }

// Ask to subscribe, after the shop has explored: only on a trial in its last 7 days, or when the plan
// has ended; only after 90 seconds in the app; at most once a day on this phone or computer.
let subNudgeTimer = null;
function scheduleSubNudge(b) {
  clearTimeout(subNudgeTimer);
  if (!b || !['trial', 'grace', 'expired'].includes(b.state) || (b.state === 'trial' && b.daysLeft > 7)) return;
  const key = 'df_sub_nudge', today = new Date().toLocaleDateString('en-CA');
  if (ls.get(key) === today) return;
  subNudgeTimer = setTimeout(() => {
    if (ls.get(key) === today || setHash() === 'sub' || document.querySelector('.pm-sheet:not([hidden])')) return;
    $s('subNudgeTitle').textContent = b.state === 'trial' ? (b.daysLeft <= 0 ? 'Your free trial ends today' : `Your free trial ends in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'}`) : b.state === 'grace' ? 'Your plan has ended' : 'Your shop is paused';
    $s('subNudgeBody').textContent = b.state === 'trial' ? 'We hope DocuFast is helping your shop. Subscribe to keep getting customer orders after the trial.'
      : b.state === 'grace' ? 'Customer orders keep coming for a few more days. Subscribe now so they don\'t stop.'
      : 'New customer orders are paused until you subscribe. Orders already paid still print.';
    $s('subNudge').hidden = false;
    ls.set(key, today);
  }, 90000);
}
$s('subNudgeLater').onclick = () => { $s('subNudge').hidden = true; };
$s('subNudgeGo').onclick = () => { $s('subNudge').hidden = true; openSetPage('sub'); };
$s('subNudge').onclick = e => { if (e.target === $s('subNudge')) $s('subNudge').hidden = true; };
async function loadReferrals() {
  const res = await fetch('/api/admin/referrals', { headers: authHeaders() }).catch(() => null);
  if (!res || !res.ok) return;
  const d = await res.json();
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  document.getElementById('refSub').textContent = `They get ${d.trialDays} days free. You get ${d.rewardDays} free days when they pay.`;
  document.getElementById('refLink').textContent = d.link.replace('https://', '');
  document.getElementById('refDays').textContent = d.freeDays;
  document.getElementById('refCount').textContent = d.invited;
  const ST = { asked: ['Asked for a call', 'muted'], trial: ['On free trial', 'warn'], paid: ['Paid · reward in a few days', 'ok'], rewarded: [null, 'ok'], rejected: ['Not counted', 'muted'] };
  document.getElementById('refList').innerHTML = d.list.length ? d.list.map(r => {
    const [t, c] = ST[r.status] || ['', 'muted'];
    return `<div><span>${esc(r.name)}</span><span class="${c}">${r.status === 'rewarded' ? (r.days ? `Paid · +${r.days} days` : 'Paid · yearly limit reached') : t}</span></div>`;
  }).join('') : '<p class="hint">No shops yet. Share your link with print shops you know.</p>';
  document.getElementById('refRule').textContent = `Every ${d.featuredEvery} paid shops also make your shop Featured for ${d.featuredDays} days. Up to ${d.yearlyCap} free months a year.`;
  document.getElementById('refCopy').onclick = async () => { try { await navigator.clipboard.writeText(d.link); document.getElementById('refCopy').textContent = 'Copied'; } catch { dfPrompt('Copy your link', d.link, { ok: 'Done', cancel: 'Close' }); } };
  const msg = `Hi! I use DocuFast at my shop: customers send prints from their phone and pay by UPI. Try it free for ${d.trialDays} days with my link:\n${d.link}\n\nనమస్తే! నా షాప్‌లో DocuFast వాడుతున్నాను. కస్టమర్లు ఫోన్ నుంచే ప్రింట్స్ పంపి UPI తో చెల్లిస్తారు. నా లింక్‌తో ${d.trialDays} రోజులు ఉచితంగా వాడండి.`;
  document.getElementById('refShare').onclick = () => window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank');
  document.getElementById('refCard').style.display = 'block';
}
function paintExtras() {
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const box = document.getElementById('extrasList');
  if (!planData.extras?.length || !planData.payEnabled || NATIVE_SHOP) return;   // no buying inside the Android app
  const fu = planData.featuredUntil ? new Date(planData.featuredUntil) : null;
  const fmt = d => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  box.innerHTML = planData.extras.map(x => {
    const on = x.id === 'featured' && fu;
    const what = x.id === 'featured' ? (on ? `Featured until ${fmt(fu)}. Buying again adds 30 more days.` : x.blurb) : x.blurb;
    const btn = x.id === 'featured' ? (on ? `Add 30 days · ${rsn(x.price)}` : `Get Featured · ${rsn(x.price)} / 30 days`) : `Book setup · ${rsn(x.price)} once`;
    return `<div class="extra${on ? ' on' : ''}"><div><b>${esc(x.name)}${on ? ' <span class="xon">ON</span>' : ''}</b><small>${esc(what)}</small></div>
      <button class="btn${x.id === 'featured' ? ' primary' : ''}" type="button" data-extra="${x.id}">${btn}</button></div>`;
  }).join('');
  box.querySelectorAll('[data-extra]').forEach(b => b.onclick = () => buyExtra(b.dataset.extra));
  document.getElementById('extrasCard').style.display = 'block';
}
async function buyExtra(id) {
  const msg = document.getElementById('extrasMsg'); msg.textContent = '';
  const res = await fetch('/api/admin/plan', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ extra: id }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) { msg.textContent = d.error || 'Could not start payment.'; return; }
  if (!(await window.dfRazorpay())) { msg.textContent = 'Payment window could not load. Check your internet and try again.'; return; }
  new window.Razorpay({
    key: d.razorpayKeyId, name: 'DocuFast India', description: d.description, amount: d.amount, currency: 'INR', order_id: d.razorpayOrderId,
    handler: async response => {
      msg.textContent = 'Confirming payment…';
      const v = await fetch('/api/admin/plan-verify', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(response) });
      const vd = await v.json().catch(() => ({}));
      msg.textContent = !v.ok ? (vd.error || 'We received your payment but could not confirm it yet. It will show up shortly; contact us if not.')
        : id === 'featured' ? 'Thank you! Your shop is now Featured in the DocuFast app.' : 'Thank you! We will call you to book the setup visit.';
      loadPlan();
    },
    theme: { color: '#0B2160' },
  }).open();
}
async function stopAuto() {
  if (!(await dfConfirm('Stop auto-renew?\nYour plan keeps working until its end date, then it pauses unless you renew.', { ok: 'Stop auto-renew', cancel: 'Keep it', danger: true }))) return;
  const msg = document.getElementById('planMsg');
  const res = await fetch('/api/admin/plan', { method: 'DELETE', headers: authHeaders() });
  const d = await res.json().catch(() => ({}));
  msg.textContent = res.ok ? 'Auto-renew stopped.' : (d.error || 'Could not stop auto-renew.');
  loadPlan();
}
async function payPlan(term, mode) {
  const msg = document.getElementById('planMsg'); msg.textContent = '';
  const res = await fetch('/api/admin/plan', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: document.getElementById('planPick').value, term, mode: mode || 'auto' }) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) { msg.textContent = d.error || 'Could not start payment.'; return; }
  if (!(await window.dfRazorpay())) { msg.textContent = 'Payment window could not load. Check your internet and try again.'; return; }
  new window.Razorpay({
    key: d.razorpayKeyId, name: 'DocuFast India', description: d.description,
    ...(d.autopay ? { subscription_id: d.razorpaySubscriptionId } : { amount: d.amount, currency: 'INR', order_id: d.razorpayOrderId }),
    handler: async response => {
      msg.textContent = 'Confirming payment…';
      const v = await fetch('/api/admin/plan-verify', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(response) });
      const vd = await v.json().catch(() => ({}));
      msg.textContent = v.ok ? (d.autopay ? 'Thank you! Auto-renew is on.' : 'Thank you! Your plan is renewed.') : (vd.error || 'We received your payment but could not confirm it yet. It will show up shortly; contact us if not.');
      loadPlan();
    },
    theme: { color: '#0B2160' },
  }).open();
}

async function refresh() {
  try {
    const res = await fetch('/api/admin/jobs', {
      headers: authHeaders()
    });
    if (!res.ok) return;
    const data = await res.json();
    lastPush = data.push || null;

    // Today's totals (shop-scoped views get exact India-time numbers from the server)
    const t = data.today;
    document.getElementById('kpiJobs').textContent = t ? t.jobs : data.jobs.length;
    document.getElementById('kpiPages').textContent = t ? t.pages : '—';
    if (window.dfTiming) window.dfTiming.board(data.shopState);   // Paused / closed banner on the orders board
    document.getElementById('kpiRevenue').textContent = '₹' + (((t ? t.money : data.revenueToday) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });   // ₹1,250 fits the tile; paise only when there are some
    document.getElementById('kpiPending').textContent = data.jobs.filter(j => j.status === 'paid' && !j.printError).length;

    const badge = document.getElementById('printerBadge');
    if (t) {
      const on = t.printersOnline > 0;
      badge.className = 'printer-badge ' + (on ? 'on' : 'off');
      badge.lastElementChild.textContent = t.printersTotal === 0 ? 'No printer' : on ? 'Printer online' : 'Printer offline';
    }

    notifyNewPaid(data.jobs);

    // Shop name
    if (data.shopName) {
      document.getElementById('shopName').textContent = data.shopName;
      paintAvatar(data.shopName, null);
    }

    // Shop link + QR (only shown for shop-scoped views, not the owner-key view)
    if (data.shopSlug) {
      const link = `${/vercel\.app$/.test(location.hostname) ? 'https://print.docufastindia.com' : location.origin}/?shop=${encodeURIComponent(data.shopSlug)}`;
      document.getElementById('shopLinkInput').value = link;

      // Shop-specific QR — encodes this shop's own link, so scans route
      // straight to their queue instead of the unrouted shared link.
      document.getElementById('custLink').href = link;
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=600x600&data=${encodeURIComponent(link)}`;
      const qrImg = document.getElementById('shopQrImg');
      if (qrImg.dataset.u !== qrUrl) { qrImg.dataset.u = qrUrl; qrImg.src = qrUrl; }   // set once, not on every refresh

      const downloadBtn = document.getElementById('downloadQrBtn');
      downloadBtn.href = qrUrl;
      downloadBtn.download = `docufast-qr-${data.shopSlug}.png`;
      // The QR image is served cross-origin, so a plain `download` attribute
      // won't trigger a save in most browsers — fetch it as a blob instead.
      downloadBtn.onclick = async (e) => {
        e.preventDefault();
        try {
          const resp = await fetch(qrUrl);
          const blob = await resp.blob();
          const objectUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objectUrl;
          a.download = `docufast-qr-${data.shopSlug}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Fall back to just opening the image if the fetch/blob path fails.
          window.open(qrUrl, '_blank');
        }
      };

      document.getElementById('posterLink').href = `/signage.html?shop=${encodeURIComponent(data.shopSlug)}`;

      document.getElementById('shopLinkCard').style.display = 'block';
    }

    shopFinishing = !!data.finishing;
    renderBoard(data.jobs);
    if (window.dfScanRequests) window.dfScanRequests();
  } catch (err) {
    console.error('Refresh error:', err);
  }
}

// ---- queue board ----
const seenPaid = new Set();
let firstLoad = true;
let soundOn = ls.get('df_sound') !== 'off';
let vibrateOn = ls.get('df_vibrate') !== 'off';
const soundBtn = document.getElementById('soundBtn');
function paintSoundBtn() {
  soundBtn.innerHTML = window.dfIcon(soundOn ? 'bell' : 'bellOff'); soundBtn.classList.toggle('muted', !soundOn);
  soundBtn.title = soundOn ? 'Sounds on (tap to mute)' : 'Sounds off (tap to turn on)';
  window.dfIcons && window.dfIcons(soundBtn);
  const a = document.getElementById('sSound'); if (a) a.checked = soundOn;
}
function setSound(on) { soundOn = on; ls.set('df_sound', on ? 'on' : 'off'); paintSoundBtn(); if (on) alertSound('new'); tellAppAboutSound(); }
// DF Shop app 1.6+: while this page can ring by itself, the phone doesn't ring a second time for the same order.
function tellAppAboutSound() {
  try { if (window.DFNative && DFNative.setPageSounds) DFNative.setPageSounds(!!(soundOn && window.DFSound && window.DFSound.ready && window.DFSound.ready())); } catch {}
}
setInterval(tellAppAboutSound, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(tellAppAboutSound, 500); });
setTimeout(tellAppAboutSound, 1500);
paintSoundBtn();
soundBtn.addEventListener('click', () => setSound(!soundOn));

const VIBES = { new: [120, 60, 120], hold: [80, 80, 80, 80, 200], fail: [400, 100, 400] };
function alertSound(kind) {
  if (vibrateOn && navigator.vibrate) { try { navigator.vibrate(VIBES[kind] || 120); } catch {} }
  if (soundOn && window.DFSound) window.DFSound.play(kind === 'glossy' || kind === 'later' ? 'hold' : kind);
}
function beep() { alertSound('new'); }

// Alerts: the first time we see an order in a state after the page loaded —
// newly paid (blue chime), newly waiting at the counter (orange knocks), newly failed (red warning).
const seenHold = new Set(), seenFail = new Set();
const ALERT = {
  new:  { icon: 'printer', title: n => 'New paid order' + (n > 1 ? 's' : ''), sub: 'Printing automatically' },
  hold: { icon: 'store', title: n => 'Pay-at-counter order' + (n > 1 ? 's' : ''), sub: 'Prints when the customer gives the code' },
  fail: { icon: 'bell', title: () => 'Print problem', sub: 'Check the printer, then tap Retry print' },
  glossy: { icon: 'printer', title: n => 'Glossy paper order' + (n > 1 ? 's' : ''), sub: 'Load glossy photo paper, then press Print on the order' },
  paper: { icon: 'printer', title: n => 'Order' + (n > 1 ? 's' : '') + ' on other paper', sub: 'Load the paper shown on the order (bond, Legal or A3), then press Paper loaded' },
  later: { icon: 'clock', title: n => 'New paid order' + (n > 1 ? 's' : ''), sub: 'Came in while you were closed or paused. Prints when you are back, or press Print now' },
};
let toastTimer = null;
function showAlert(kind, codes) {
  const a = ALERT[kind], b = document.getElementById('newBanner');
  b.className = 'toast t-' + kind;
  b.innerHTML = `<span class="tic">${window.dfIcon(a.icon)}</span><span><span class="tt"></span><small></small></span>`;
  b.querySelector('.tt').textContent = a.title(codes.length) + ': ' + codes.join(', ');
  b.querySelector('small').textContent = a.sub;
  window.dfIcons && window.dfIcons(b);
  void b.offsetWidth; b.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => b.classList.remove('show'), 7000);
  alertSound(kind);
  if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification(a.title(codes.length), { body: codes.join(', ') + ' — ' + a.sub, icon: '/brand-icon.png', tag: 'df-' + kind }); } catch {}
  }
  const old = document.title.replace(/^\(\d+\) /, ''); document.title = '(' + codes.length + ') ' + old;
  setTimeout(() => { document.title = old; }, 9000);
}
function notifyNewPaid(jobs) {
  const fresh = { new: [], hold: [], fail: [] };
  jobs.forEach(j => {
    if (j.status === 'paid' && !seenPaid.has(j.code)) { seenPaid.add(j.code); fresh.new.push(j.code); }
    if (j.status === 'on_hold' && !seenHold.has(j.code)) { seenHold.add(j.code); fresh.hold.push(j.code); }
    if (j.status === 'paid' && j.printError && !seenFail.has(j.code)) { seenFail.add(j.code); fresh.fail.push(j.code); }
  });
  document.getElementById('navDot').classList.toggle('show', jobs.some(j => j.status === 'on_hold' || j.waitingForPaper || (j.waitingForTurn && j.frontPrinted) || (j.status === 'paid' && j.printError)));
  if (firstLoad) { firstLoad = false; return; }
  fresh.new = fresh.new.filter(c => !fresh.fail.includes(c));
  newCodes = new Set([...fresh.new, ...fresh.hold]);
  // most urgent first; one sound per refresh
  if (fresh.fail.length) showAlert('fail', fresh.fail);
  else if (fresh.new.some(c => jobs.find(j => j.code === c && j.waitingForPaper))) { const w = fresh.new.filter(c => jobs.find(j => j.code === c && j.waitingForPaper)); showAlert(w.every(c => jobs.find(j => j.code === c).paper === 'glossy') ? 'glossy' : 'paper', w); }
  else if (fresh.new.length && fresh.new.every(c => jobs.find(j => j.code === c && j.holdUntil))) showAlert('later', fresh.new);
  else if (fresh.new.length) showAlert('new', fresh.new);
  else if (fresh.hold.length) showAlert('hold', fresh.hold);
}
let newCodes = new Set();

// Paper the shop loads by hand for an order (glossy has its own button and photo-printer rules).
const PAPER_TAG = { bond: 'BOND PAPER', legal: 'LEGAL SIZE PAPER', a3: 'A3 PAPER' };
function jobCard(job, kind) {
  const div = document.createElement('div');
  div.className = 'jcard' + (newCodes.has(job.code) ? ' new' : '') + (kind === 'hold' ? ' jhold' : '');
  const code = document.createElement('div'); code.className = 'jcode'; code.textContent = job.code;
  const file = document.createElement('div'); file.className = 'jfile'; file.textContent = job.filename; file.title = job.filename;
  const meta = document.createElement('div'); meta.className = 'jmeta';
  meta.textContent = `${job.pages} pg × ${job.copies} · ${job.colorMode === 'color' ? 'Colour' : 'B&W'}${job.duplex ? ' · Double-sided' : ''} · ₹${(job.amount / 100).toFixed(2)}`;
  const cash = '₹' + (job.amount / 100).toFixed(2);
  // Labels, always in the same order and one row: money first, then where it came from, then paper and extras.
  const tags = document.createElement('div'); tags.className = 'jtags';
  const tag = (cls, text, title) => { const t = document.createElement('span'); t.className = 'jtag' + (cls ? ' ' + cls : ''); t.textContent = text; if (title) t.title = title; tags.append(t); return t; };
  if (kind === 'hold') tag('', 'PAY AT COUNTER · waiting for customer');
  else if (job.payAtCounter && !job.collectedAt && (kind === 'queue' || kind === 'printed')) tag('cash', 'COLLECT ' + cash + ' AT COUNTER');
  if (job.source === 'whatsapp') {
    // Sent to this shop by the DocuFast WhatsApp bot (paid online).
    const t = tag('wa', 'WHATSAPP ORDER · from DocuFast', 'The customer ordered on the DocuFast WhatsApp number');
    t.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.6.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2s.2-1.1.2-1.2-.2-.2-.4-.3z"/></svg>');
  }
  if (job.spiralBooks) tag('spiral', `SPIRAL × ${job.spiralBooks} BOOK${job.spiralBooks > 1 ? 'S' : ''}`, 'Spiral bind after printing (one book per copy)');
  if (job.laminateSheets) tag('lam', `LAMINATE ${job.laminateSheets} SHEET${job.laminateSheets > 1 ? 'S' : ''}`, 'Laminate every printed sheet');
  if (job.staples) tag('spiral', `STAPLE × ${job.staples} SET${job.staples > 1 ? 'S' : ''}`, 'One staple in the top left corner of each copy');
  if (job.covers) tag('spiral', `FILE COVER × ${job.covers}`, 'Put each copy in a file cover');
  if (job.hardBooks) tag('spiral', `HARD BIND × ${job.hardBooks}${job.hardColour ? ' · ' + job.hardColour.toUpperCase() : ''}`, job.hardWords ? `Cover words: ${job.hardWords}` : 'Hard binding, one book per copy');
  if (job.booklets) tag('spiral', `BOOKLET × ${job.booklets} · fold and staple`, 'Fold the printed sheets in half and staple in the middle');
  if (job.layoutWords) tag('svc', job.layoutWords.toUpperCase(), 'Already arranged in the file. Print it as it is.');
  if (job.holdUntil && kind === 'queue') tag('cash', 'PRINTS AT ' + (window.dfTiming ? window.dfTiming.when(job.holdUntil).toUpperCase() : 'OPENING') + ' · came in while you were away', 'Prints by itself when the shop opens. Press Print now if you are here.');
  if (job.paper === 'glossy') tag('glossy', job.waitingForPaper ? 'GLOSSY PHOTO PAPER · load it, then press Print' : 'GLOSSY PHOTO PAPER');
  if (PAPER_TAG[job.paper]) tag('glossy', job.waitingForPaper ? `${PAPER_TAG[job.paper]} · load it, then press Paper loaded` : PAPER_TAG[job.paper]);
  if (job.waitingForTurn && kind === 'queue') tag('cash', job.frontPrinted ? 'TURN THE SHEETS · then press Print back sides' : 'BACK SIDES · print after the front sides', 'Both sides by hand: the back sides wait for the printed fronts');
  if (job.delivery) tag('cash', job.delivery === 'delivered' ? 'DELIVERED HOME' : job.delivery === 'picked_up' ? 'COLLECTED BY DOCUFAST EXECUTIVE' : 'HOME DELIVERY · keep aside for executive');
  if (job.serviceName) tag('svc', job.serviceName);
  if (job.sigStatus) {
    // Checked on the customer's phone before upload (Protected PDF tool).
    const ok = job.sigStatus === 'valid', bad = job.sigStatus === 'changed';
    tag(ok ? 'ok' : bad ? 'bad' : 'cash', (ok ? 'Signature valid' : bad ? 'Signature broken' : job.sigStatus === 'added' ? 'Changed after signing' : job.sigStatus === 'untrusted' ? 'Signer not confirmed' : 'Signature not checked') + (job.sigSigner ? ' · ' + job.sigSigner : ''),
      'Digital signature checked on the customer\'s phone before upload');
  }
  if (job.isTest) tag('test', 'TEST ORDER · no money');
  div.append(code);
  if (tags.childElementCount) div.append(tags);
  div.append(file, meta);
  if (job.paper === 'glossy' && job.waitingForPaper && kind === 'queue') {
    const b = document.createElement('button'); b.className = 'retry-btn go-btn'; b.textContent = 'Glossy paper loaded — print now';
    b.addEventListener('click', async () => {
      if (!(await dfConfirm(`Is glossy photo paper loaded in the printer?\n${job.code} will print now.`, { ok: 'Yes, print now' }))) return;
      await busy(b, 'Sending to printer…', async () => {
        const r = await fetch(`/api/admin/jobs/${encodeURIComponent(job.code)}/paper-ready`, { method: 'POST', headers: authHeaders() }).catch(() => null);
        if (!r || !r.ok) { const d = r ? await r.json().catch(() => ({})) : {}; dfAlert(d.error || (r ? 'Could not start printing.' : 'No internet. Check the connection and try again.')); return; }
        await refresh();
      });
    });
    div.appendChild(b);
  }
  if (PAPER_TAG[job.paper] && job.waitingForPaper && kind === 'queue') {
    const name = PAPER_TAG[job.paper].toLowerCase();
    const b = document.createElement('button'); b.className = 'retry-btn go-btn'; b.textContent = 'Paper loaded — print now';
    b.addEventListener('click', async () => {
      if (!(await dfConfirm(`Is ${name} loaded in the printer?\n${job.code} will print now.`, { ok: 'Yes, print now' }))) return;
      await busy(b, 'Sending to printer…', async () => {
        const r = await fetch(`/api/admin/jobs/${encodeURIComponent(job.code)}/paper-ready`, { method: 'POST', headers: authHeaders() }).catch(() => null);
        if (!r || !r.ok) { const d = r ? await r.json().catch(() => ({})) : {}; dfAlert(d.error || (r ? 'Could not start printing.' : 'No internet. Check the connection and try again.')); return; }
        await refresh();
      });
    });
    div.appendChild(b);
  }
  if (job.waitingForTurn && kind === 'queue') {
    // Both sides by hand: the fronts printed as their own order; now the backs.
    const b = document.createElement('button'); b.className = 'retry-btn go-btn';
    b.textContent = job.frontPrinted ? 'Sheets turned — print back sides' : 'Waiting for the front sides to print';
    b.disabled = !job.frontPrinted;
    b.addEventListener('click', async () => {
      if (!(await dfConfirm(`Put the printed sheets of ${job.handOf || 'the front sides'} back in the tray, to print on the blank side.\nThe back sides of ${job.code} will print now.`, { ok: 'Print back sides' }))) return;
      await busy(b, 'Sending to printer…', async () => {
        const r = await fetch(`/api/admin/jobs/${encodeURIComponent(job.code)}/turned`, { method: 'POST', headers: authHeaders() }).catch(() => null);
        if (!r || !r.ok) { const d = r ? await r.json().catch(() => ({})) : {}; dfAlert(d.error || (r ? 'Could not start printing.' : 'No internet. Check the connection and try again.')); return; }
        await refresh();
      });
    });
    div.appendChild(b);
  }
  if (job.holdUntil && kind === 'queue') {
    const b = document.createElement('button'); b.className = 'retry-btn go-btn'; b.textContent = 'Print now';
    b.addEventListener('click', async () => {
      if (!(await dfConfirm(`Print ${job.code} now?\nIt came in while you were closed or paused, and would print when you are back.`, { ok: 'Print now' }))) return;
      await busy(b, 'Sending to printer…', async () => {
        const r = await fetch(`/api/admin/jobs/${encodeURIComponent(job.code)}/print-now`, { method: 'POST', headers: authHeaders() }).catch(() => null);
        if (!r || !r.ok) { const d = r ? await r.json().catch(() => ({})) : {}; dfAlert(d.error || (r ? 'Could not start printing.' : 'No internet. Check the connection and try again.')); return; }
        await refresh();
      });
    });
    div.appendChild(b);
  }
  if (kind === 'hold') {
    const b = document.createElement('button'); b.className = 'retry-btn go-btn'; b.textContent = 'Customer here — print';
    b.addEventListener('click', async () => { if (await dfConfirm(`Print ${job.code} now?\nCheck the code on the customer's phone and collect ${cash}.`, { ok: 'Print now' })) busy(b, 'Sending to printer…', () => markCollected(job.code)); });
    div.appendChild(b);
    return div;
  }
  if (kind === 'finish') {
    // A tick per book / lamination batch, so nothing is missed; Ready works once all are ticked.
    const items = [];
    for (let i = 1; i <= (job.spiralBooks || 0); i++) items.push(`Spiral bind book ${i} of ${job.spiralBooks}`);
    if (job.laminateSheets) items.push(`Laminate all ${job.laminateSheets} sheet${job.laminateSheets > 1 ? 's' : ''}`);
    if (job.staples) items.push(`Staple ${job.staples} set${job.staples > 1 ? 's' : ''} (top left corner)`);
    if (job.covers) items.push(`Put ${job.covers} cop${job.covers > 1 ? 'ies' : 'y'} in a file cover`);
    for (let i = 1; i <= (job.hardBooks || 0); i++) items.push(`Hard bind book ${i} of ${job.hardBooks}${job.hardColour ? `, ${job.hardColour} cover` : ''}${job.hardWords ? `, words: ${job.hardWords}` : ''}`);
    if (job.booklets) items.push(`Fold and staple ${job.booklets} booklet${job.booklets > 1 ? 's' : ''} in the middle`);
    const ul = document.createElement('ul'); ul.className = 'fin-list';
    const b = document.createElement('button'); b.className = 'retry-btn fin-btn';
    const upd = () => { const left = ul.querySelectorAll('input:not(:checked)').length; b.disabled = left > 0; b.textContent = left ? `Tick ${left} more to mark ready` : (job.delivery ? 'Done — ready for the executive' : 'Done — ready to collect'); };
    items.forEach((t) => { const li = document.createElement('li'); const c = document.createElement('input'); c.type = 'checkbox'; c.addEventListener('change', upd); const sp = document.createElement('span'); sp.textContent = t; li.append(c, sp); ul.append(li); });
    b.addEventListener('click', () => busy(b, 'Saving…', async () => {
      const r = await fetch(`/api/admin/jobs/${encodeURIComponent(job.code)}/finished`, { method: 'POST', headers: authHeaders() }).catch(() => null);
      if (!r || !r.ok) { const d = r ? await r.json().catch(() => ({})) : {}; dfAlert(d.error || 'No internet. Check the connection and try again.'); return; }
      await refresh();
    }));
    div.append(ul, b); upd();
    return div;
  }
  if (kind === 'failed') {
    const err = document.createElement('div'); err.className = 'jerr'; err.textContent = job.printError || 'Print failed';
    div.appendChild(err);
  }
  if (kind === 'printed') {
    const hv = document.createElement('div'); hv.className = 'jmeta';
    if (job.collectedAt) { hv.style.cssText = 'font-weight:700;color:#2E6B4F;'; hv.textContent = '✓ Collected ' + new Date(job.collectedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); div.appendChild(hv); }
    else if (!job.delivery) { const b = document.createElement('button'); b.className = 'retry-btn ok-btn'; b.textContent = job.payAtCounter ? 'Paid ' + cash + ' & collected' : 'Collected'; b.addEventListener('click', async () => { if (await dfConfirm(job.payAtCounter ? `Customer paid ${cash} and took ${job.code}?` : 'Hand over ' + job.code + '?\nCheck the code on the customer\'s phone first.', { ok: job.payAtCounter ? 'Yes, paid & collected' : 'Hand over' })) busy(b, 'Saving…', () => markCollected(job.code)); }); div.appendChild(b); }
  }
  // Reprint only while the file is still kept (Settings > Orders & files); after that the button would only fail.
  const canReprint = kind === 'printed' && (!job.printedAt || Date.now() - new Date(job.printedAt).getTime() < keepMinutes * 60000);
  if (kind === 'failed' || canReprint) {
    const btn = document.createElement('button'); btn.className = 'retry-btn';
    btn.textContent = kind === 'failed' ? 'Retry print' : 'Reprint';
    btn.addEventListener('click', () => kind === 'failed' ? busy(btn, 'Sending to printer…', () => retryPrint(job.code)) : reprintJob(job.code, btn));
    div.appendChild(btn);
  }
  return div;
}

let boardSig = '';
let shopFinishing = false;   // the shop has a spiral or lamination price (from /api/admin/jobs)
function renderBoard(jobs) {
  const sig = (shopFinishing ? 'F' : '') + JSON.stringify(jobs.map(j => [j.code, j.status, j.printError || '', j.printedAt || '', j.attempts || 0, j.delivery || '', j.collectedAt || '', j.waitingForPaper ? 1 : 0, j.toFinish ? 1 : 0, j.waitingForTurn ? (j.frontPrinted ? 2 : 1) : 0]));
  if (sig === boardSig) return;   // nothing changed: don't rebuild or flash the cards
  boardSig = sig;
  const cols = {
    queue: jobs.filter(j => j.status === 'paid' && !j.printError).reverse(),
    hold: jobs.filter(j => j.status === 'on_hold'),
    failed: jobs.filter(j => j.status === 'paid' && j.printError),
    finish: jobs.filter(j => j.toFinish),
    printed: jobs.filter(j => j.status === 'printed' && !j.toFinish).slice(0, 12),
  };
  const ids = { queue: ['colQueue', 'cntQueue'], finish: ['colFinish', 'cntFinish'], failed: ['colFailed', 'cntFailed'], printed: ['colPrinted', 'cntPrinted'] };
  // The To finish column shows whenever the shop offers binding / lamination (or has such an order).
  const showFin = shopFinishing || cols.finish.length > 0;
  document.getElementById('colFinishWrap').hidden = !showFin;
  document.getElementById('segFinishBtn').hidden = !showFin;
  document.getElementById('board').classList.toggle('has-finish', showFin);
  if (!showFin && document.getElementById('board').dataset.show === 'finish') document.querySelector('#boardSeg button[data-col=queue]').click();
  Object.entries(cols).forEach(([k, list]) => {
    if (k === 'hold') return;
    const body = document.getElementById(ids[k][0]); body.innerHTML = '';
    document.getElementById(ids[k][1]).textContent = list.length + (k === 'queue' && cols.hold.length ? ' + ' + cols.hold.length + ' at counter' : '');
    if (k === 'queue') cols.hold.forEach(j => body.appendChild(jobCard(j, 'hold')));
    if (!list.length && !(k === 'queue' && cols.hold.length)) {
      const e = document.createElement('div'); e.className = 'empty-col';
      e.textContent = k === 'queue' ? 'Nothing waiting' : k === 'failed' ? 'All good' : k === 'finish' ? 'Nothing to bind or laminate' : 'Nothing printed yet';
      body.appendChild(e);
    }
    list.forEach(j => body.appendChild(jobCard(j, k)));
  });
  document.getElementById('segQueue').textContent = cols.queue.length + cols.hold.length;
  document.getElementById('segFailed').textContent = cols.failed.length;
  document.getElementById('segPrinted').textContent = cols.printed.length;
  document.getElementById('segFinish').textContent = cols.finish.length;
  newCodes = new Set();
}

async function reprintJob(code, btn) {
  if (!(await dfConfirm(`Print order ${code} again?\nThis works for ${keepMinutes >= 120 ? Math.round(keepMinutes / 60) + ' hours' : keepMinutes + ' minutes'} after printing, while the file is kept.`, { ok: 'Reprint' }))) return;
  await busy(btn, 'Sending to printer…', async () => {
    const res = await fetch(`/api/admin/jobs/${code}/retry?reprint=1`, { method: 'POST', headers: authHeaders() }).catch(() => null);
    if (!res || !res.ok) {
      const d = res ? await res.json().catch(() => ({})) : {};
      dfAlert(d?.error || (res ? 'Could not reprint. The file may already be deleted.' : 'No internet. Check the connection and try again.'));
      return;
    }
    await refresh();
  });
}

async function retryPrint(code) {
  const res = await fetch(`/api/admin/jobs/${code}/retry`, {
    method: 'POST',
    headers: authHeaders()
  }).catch(() => null);
  if (!res || !res.ok) {
    const d = res ? await res.json().catch(() => ({})) : {};
    dfAlert(d?.error || (res ? 'Could not retry. Check the printer and try again.' : 'No internet. Check the connection and try again.'));
    return;
  }
  await refresh();
}

async function copyShopLink() {
  const input = document.getElementById('shopLinkInput');
  const btn = document.getElementById('copyLinkBtn');
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    // Clipboard API can fail (older browser, non-HTTPS) — fall back to a manual select
    input.select();
    document.execCommand('copy');
  }
  const original = btn.textContent;
  btn.textContent = 'Copied!';
  setTimeout(() => { btn.textContent = original; }, 1500);
}

function statusClass(job) {
  if (job.printError) return 'error';
  if (job.status === 'printed') return 'printed';
  if (job.status === 'paid') return 'paid';
  return 'pending';
}

function showError(msg) {
  const el = document.getElementById('statusMsg');
  el.textContent = msg;
  el.style.display = 'block';
}

function clearError() {
  document.getElementById('statusMsg').style.display = 'none';
}



// ---- Settings: a short menu; each row opens its own page ----
// Opening a page adds "#set-<page>" to the address, so the phone's Back button (and the browser's)
// returns to the menu instead of leaving the app.
const SET_PAGES = ['sub', 'timing', 'holidays', 'profile', 'prices', 'printing', 'alerts', 'account', 'data', 'help', 'feedback'];
const setHash = () => { const m = location.hash.match(/^#set-(\w+)$/); return m && SET_PAGES.includes(m[1]) ? m[1] : null; };
const clearSetHash = () => { if (location.hash.startsWith('#set-')) history.replaceState(null, '', location.pathname + location.search); };
clearSetHash();   // a reload never lands inside a page before sign-in
function showSetPage(page) {
  const p = SET_PAGES.includes(page) ? page : null;
  $s('setHome').hidden = !!p;
  document.querySelectorAll('#viewSettings .set-page').forEach(el => { el.hidden = el.dataset.page !== p; });
  window.scrollTo({ top: 0 });
}
function openSetPage(page) {
  const tab = document.querySelector('#viewTabs [data-view=settings]');
  if (tab && !tab.classList.contains('on')) tab.click();
  if (setHash() !== page) history.pushState({ setPage: page }, '', '#set-' + page);
  showSetPage(page);
}
document.querySelectorAll('#setHome button[data-page]').forEach(b => b.addEventListener('click', () => openSetPage(b.dataset.page)));
document.querySelectorAll('#viewSettings .set-back').forEach(b => b.addEventListener('click', () => { if (setHash()) history.back(); else showSetPage(null); }));
window.addEventListener('popstate', () => { if (document.querySelector('#viewTabs [data-view=settings]')?.classList.contains('on')) showSetPage(setHash()); });

// ---- Lists behind the home totals (tap Orders today, Pages printed or Collected today) ----
// Same rules as the totals: orders = paid or printed; pages and money = printed orders only (India time).
// A day strip picks today, yesterday, earlier days, the last 7 days, this month or any date.
// Opening one adds "#day-<kind>" so the phone's Back button returns to the board.
const DAY_KINDS = ['orders', 'pages', 'money'];
const DAY_TITLES = { orders: ['Orders today', 'Orders'], pages: ['Pages printed today', 'Pages printed'], money: ['Collected today', 'Collected'] };
const dayHash = () => { const m = location.hash.match(/^#day-(\w+)$/); return m && DAY_KINDS.includes(m[1]) ? m[1] : null; };
const clearDayHash = () => { if (location.hash.startsWith('#day-')) history.replaceState(null, '', location.pathname + location.search); };
clearDayHash();
let dayOrders = null, dayFilter = 'all', dayKind = null, daySel = 'today', dayLoadId = 0;
const escD = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rsD = paise => '\u20B9' + (Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const SRC_D = { whatsapp: 'WhatsApp', app: 'DocuFast app', web: 'QR scan' };
const timeD = iso => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
// Dates as YYYY-MM-DD in India time
const istDay = d => new Date(new Date(d).getTime() + 19800000).toISOString().slice(0, 10);
const addDays = (ymd, n) => { const t = new Date(ymd + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const MON_D = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WK_D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], WK_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const dParts = ymd => { const t = new Date(ymd + 'T00:00:00Z'); return { d: t.getUTCDate(), m: t.getUTCMonth(), w: t.getUTCDay() }; };
const dShort = ymd => { const p = dParts(ymd); return `${p.d} ${MON_D[p.m]}`; };
const dWeek = ymd => { const p = dParts(ymd); return `${WK_D[p.w]} ${p.d} ${MON_D[p.m]}`; };
const dLong = ymd => { const p = dParts(ymd); return `${WK_LONG[p.w]}, ${p.d} ${MON_LONG[p.m]}`; };
// What a selection covers: one day, the last 7 days or this month so far
function dayRange(sel) {
  const t = istDay(Date.now());
  if (sel === 'week') return { from: addDays(t, -6), to: t, kind: 'week', label: `Last 7 days, ${dShort(addDays(t, -6))} to ${dShort(t)}` };
  if (sel === 'month') return { from: t.slice(0, 8) + '01', to: t, kind: 'month', label: `${MON_LONG[dParts(t).m]} so far, ${dShort(t.slice(0, 8) + '01')} to ${dShort(t)}` };
  const d = sel === 'today' ? t : sel === 'yday' ? addDays(t, -1) : /^\d{4}-\d{2}-\d{2}$/.test(sel) ? sel : t;
  return { from: d, to: d, kind: 'day', label: dLong(d) + (d === t ? ' (today)' : '') };
}
const selFor = d => { const t = istDay(Date.now()); return d === t ? 'today' : d === addDays(t, -1) ? 'yday' : d; };
function dayStrip() {
  const t = istDay(Date.now());
  const chips = [['today', 'Today', dShort(t)], ['yday', 'Yesterday', dShort(addDays(t, -1))]];
  for (let i = 2; i <= 4; i++) { const d = addDays(t, -i); chips.push([d, WK_D[dParts(d).w], dShort(d)]); }
  chips.push(['week', '7 days', `${dShort(addDays(t, -6))} to ${dShort(t)}`], ['month', 'This month', MON_LONG[dParts(t).m]]);
  if (/^\d{4}-\d{2}-\d{2}$/.test(daySel) && !chips.some(c => c[0] === daySel)) chips.splice(2, 0, [daySel, WK_D[dParts(daySel).w], dShort(daySel)]);
  return `<div class="day-strip" role="group" aria-label="Pick a day">${chips.map(([k, a, b]) =>
    `<button type="button" class="day-pick${daySel === k ? ' on' : ''}" data-sel="${k}" aria-pressed="${daySel === k}"><b>${escD(a)}</b><small>${escD(b)}</small></button>`).join('')}
    <label class="day-cal" title="Pick any date"><i class="ic" data-ic="calendar"></i><span class="sr">Pick any date</span><input type="date" id="dayCal" max="${t}" value="${/^\d{4}-\d{2}-\d{2}$/.test(daySel) ? daySel : ''}"></label></div>`;
}
function dayWhat(j) {
  const sides = j.pages > 1 ? (j.duplex ? ' · both sides' : ' · one side') : '';
  const kind = j.serviceName || (j.colorMode === 'color' ? 'Colour' : 'Black and white');
  return `${kind} · ${plural(j.pages, 'page')} × ${j.copies}${sides}${j.paper === 'glossy' ? ' · glossy paper' : PAPER_TAG[j.paper] ? ' · ' + PAPER_TAG[j.paper].toLowerCase() : ''}`;
}
function dayStatus(j) {
  if (j.status === 'printed') return j.collectedAt ? ['Collected', 'st-done'] : ['Printed', 'st-ok'];
  if (j.printError) return ['Needs attention', 'st-bad'];
  if (j.waitingForPaper) return [j.paper === 'glossy' ? 'Waiting for glossy paper' : 'Waiting for paper to be loaded', 'st-wait'];
  if (j.waitingForTurn) return ['Back sides: waiting for the sheets to be turned', 'st-wait'];
  return ['To print', 'st-new'];
}
const dayPaid = j => j.isTest ? 'Test' : j.payAtCounter ? 'At counter' : 'Online';
const dayPages = j => (j.pages || 0) * (j.copies || 1);
const daySheets = j => (j.duplex ? Math.ceil((j.pages || 0) / 2) : (j.pages || 0)) * (j.copies || 1);
function dayChips(list) {
  return `<div class="day-chips" role="group" aria-label="Show">${list.map(([id, label]) =>
    `<button type="button" class="day-chip${dayFilter === id ? ' on' : ''}" data-f="${id}" aria-pressed="${dayFilter === id}">${escD(label)}</button>`).join('')}</div>`;
}
function dayRow(j, right, sub, showDate) {
  const [st, cls] = dayStatus(j);
  return `<div class="card day-row"><div class="day-row-main"><div class="day-row-top"><b>${escD(j.code)}</b><span class="day-t">${showDate ? dShort(istDay(j.createdAt)) + ', ' : ''}${timeD(j.createdAt)}</span><span class="src src-${j.source}">${SRC_D[j.source] || 'QR scan'}</span>${sub === 'status' ? `<span class="st ${cls}">${st}</span>` : ''}</div>
    <div class="day-what">${escD(dayWhat(j))}</div></div><div class="day-amt">${right}</div></div>`;
}
function bar(label, val, max, text, cls) {
  return `<div class="mixrow ${cls || ''}"><span class="lab">${label}</span><span class="track"><i style="width:${max ? Math.round(val / max * 100) : 0}%"></i></span><span class="val">${text}</span></div>`;
}
// A range's breakdown: each day for the last 7 days, each week (1-7, 8-14, ...) for the month. Newest first.
function dayBreakdown(r, all, value, text) {
  const groups = [];
  if (r.kind === 'week') { for (let d = r.to; d >= r.from; d = addDays(d, -1)) groups.push({ label: dWeek(d), from: d, to: d, day: d }); }
  else { const last = dParts(r.to).d; for (let s = 1; s <= last; s += 7) { const a = r.from.slice(0, 8) + String(s).padStart(2, '0'), e = Math.min(s + 6, last), b = r.from.slice(0, 8) + String(e).padStart(2, '0'); groups.unshift({ label: s === e ? dShort(a) : `${s} to ${dShort(b)}`, from: a, to: b }); } }
  groups.forEach(g => { const l = all.filter(j => { const d = istDay(j.createdAt); return d >= g.from && d <= g.to; }); g.v = value(l); g.t = text(l, g.v); });
  const max = Math.max(1, ...groups.map(g => g.v));
  return `<div class="card ins-card"><h4>${r.kind === 'week' ? 'Day by day' : 'Week by week'}</h4>${groups.map(g =>
    `<button type="button" class="day-brk"${g.day ? ` data-day="${g.day}"` : ''}><span class="lab">${g.label}</span><span class="track"><i style="width:${Math.round(g.v / max * 100)}%"></i></span><span class="val">${g.t}</span></button>`).join('')}
    <p class="ins-note">${r.kind === 'week' ? 'Tap a day to see its list.' : 'Tap 7 days or a date above to see single days.'}</p></div>`;
}
function renderDay() {
  const body = $s('dayBody'); if (!dayKind) return;
  const r = dayRange(daySel);
  $s('dayTitle').textContent = DAY_TITLES[dayKind][daySel === 'today' ? 0 : 1];
  const strip = dayStrip();
  if (!dayOrders) { body.innerHTML = strip + '<p class="hint">Loading…</p>'; wireDay(); return; }
  const inRange = j => { const d = istDay(j.createdAt); return d >= r.from && d <= r.to; };
  const all = dayOrders.filter(inRange), printed = all.filter(j => j.status === 'printed');
  const isDay = r.kind === 'day', isToday = daySel === 'today';
  const bySrc = (list, f) => ['whatsapp', 'app', 'web'].map(s => [s, list.filter(j => j.source === s)]).map(([s, l]) => [s, l, f(l)]);
  const sum = (l, f) => l.reduce((a, j) => a + f(j), 0);
  const when = `<small class="day-when">${escD(r.label)}</small>`;
  let html = strip;
  if (dayKind === 'money') {
    const total = sum(printed, j => j.amount), online = sum(printed.filter(j => !j.payAtCounter && !j.isTest), j => j.amount), counter = sum(printed.filter(j => j.payAtCounter), j => j.amount);
    let diff = '';
    if (isDay) {   // compare with the day before (loaded with it)
      const prevDay = addDays(r.from, -1), prev = sum(dayOrders.filter(j => j.status === 'printed' && istDay(j.createdAt) === prevDay), j => j.amount);
      if (prev || total) diff = `<span class="day-diff ${total >= prev ? 'up' : 'down'}">${total >= prev ? '\u25B2' : '\u25BC'} ${rsD(Math.abs(total - prev))} vs day before</span>`;
    }
    const src = bySrc(printed, l => sum(l, j => j.amount)), max = Math.max(1, ...src.map(x => x[2]));
    const list = printed.filter(j => dayFilter === 'all' || j.source === dayFilter);
    const waiting = isToday ? all.filter(j => j.status !== 'printed') : [];
    html += `<div class="card day-hero">${when}<div class="day-big-row"><span class="day-big">${rsD(total)}</span>${diff}</div><small>From ${plural(printed.length, 'printed order')}</small>
      <div class="day-split"><div class="ds-on"><small>Paid online</small><b>${rsD(online)}</b><em>DocuFast pays you on Sunday</em></div><div class="ds-ct"><small>At your counter</small><b>${rsD(counter)}</b><em>Already with you</em></div></div></div>
      <div class="card ins-card"><h4>Where the money came from</h4>${src.map(([s, l, v]) => bar(SRC_D[s], v, max, `${rsD(v)} · ${l.length}`, s === 'whatsapp' ? 'wa' : '')).join('')}</div>`;
    if (isDay) html += `${dayChips([['all', 'All ' + printed.length], ['whatsapp', 'WhatsApp'], ['app', 'App'], ['web', 'QR scan']])}
      ${list.map(j => dayRow(j, `<b>${rsD(j.amount)}</b><small>${dayPaid(j)}</small>`)).join('') || '<p class="hint">No payments on this day.</p>'}
      ${waiting.length ? `<p class="hint">Not counted until they print: ${waiting.map(j => `${escD(j.code)} ${rsD(j.amount)}`).join(', ')}.</p>` : ''}`;
    else html += dayBreakdown(r, printed, l => sum(l, j => j.amount), (l, v) => `${rsD(v)} · ${l.length}`);
  } else if (dayKind === 'orders') {
    const total = sum(all, j => j.amount);
    const groups = { queue: all.filter(j => ['st-new', 'st-wait'].includes(dayStatus(j)[1])), failed: all.filter(j => dayStatus(j)[1] === 'st-bad'), printed: all.filter(j => dayStatus(j)[1] === 'st-ok'), collected: all.filter(j => dayStatus(j)[1] === 'st-done') };
    const list = dayFilter === 'all' ? all : (groups[dayFilter] || []);
    html += `<div class="card day-hero">${when}<div class="day-hero-row"><div><div class="day-big">${all.length}</div><small>${plural(all.length, 'order')}, ${rsD(total)} in all</small></div>
      <div class="day-src">${bySrc(all, l => l.length).map(([s, l]) => `<div class="src-box src-${s}"><b>${l.length}</b><small>${s === 'app' ? 'App' : SRC_D[s]}</small></div>`).join('')}</div></div></div>`;
    if (isDay) html += `${dayChips([['all', 'All ' + all.length], ['queue', 'To print ' + groups.queue.length], ['failed', 'Attention ' + groups.failed.length], ['printed', 'Printed ' + groups.printed.length], ['collected', 'Collected ' + groups.collected.length]])}
      ${list.map(j => dayRow(j, `<b>${rsD(j.amount)}</b>`, 'status')).join('') || '<p class="hint">No orders here.</p>'}`;
    else html += dayBreakdown(r, all, l => l.length, (l, v) => `${plural(v, 'order')}`);
  } else {
    const plain = printed.filter(j => j.paper !== 'glossy'), glossy = printed.filter(j => j.paper === 'glossy');
    const bw = sum(plain.filter(j => j.colorMode !== 'color'), dayPages), col = sum(plain.filter(j => j.colorMode === 'color'), dayPages), gl = sum(glossy, dayPages);
    const pages = bw + col + gl, sheets = sum(printed, daySheets), plainSheets = sum(plain, daySheets), glossySheets = sum(glossy, daySheets);
    const duplexPages = sum(plain.filter(j => j.duplex), dayPages), saved = sum(plain.filter(j => j.duplex), j => dayPages(j) - daySheets(j));
    const pct = v => pages ? (v / pages * 100).toFixed(1) : 0;
    const glossyByKind = {}; glossy.forEach(j => { const k = j.serviceName || (j.colorMode === 'color' ? 'Colour photos' : 'Black and white photos'); glossyByKind[k] = (glossyByKind[k] || 0) + dayPages(j); });
    html += `<div class="card day-hero">${when}<div class="day-big">${pages}</div><small>${plural(pages, 'page')} on ${plural(sheets, 'sheet')} of paper</small>
      <div class="day-stack"><i style="width:${pct(bw)}%" class="p-bw"></i><i style="width:${pct(col)}%" class="p-col"></i><i style="width:${pct(gl)}%" class="p-gl"></i></div>
      <div class="day-key"><span><i class="p-bw"></i>Black and white ${bw}</span><span><i class="p-col"></i>Colour ${col}</span><span><i class="p-gl"></i>Glossy ${gl}</span></div></div>
      <div class="card day-paper"><div class="dp-head"><b>Normal paper</b><span class="pill">${plural(plainSheets, 'sheet')} used</span></div>
        <div class="dp-row"><span>Black and white</span><b>${plural(bw, 'page')}</b></div><div class="dp-row"><span>Colour</span><b>${plural(col, 'page')}</b></div>
        ${duplexPages ? `<div class="dp-row dp-note"><span>Printed on both sides</span><span>${plural(duplexPages, 'page')}, saved ${plural(saved, 'sheet')}</span></div>` : ''}</div>
      <div class="card day-paper dp-gloss"><div class="dp-head"><b>Glossy photo paper</b><span class="pill">${plural(glossySheets, 'sheet')} used</span></div>
        ${Object.keys(glossyByKind).length ? Object.entries(glossyByKind).map(([k, v]) => `<div class="dp-row"><span>${escD(k)}</span><b>${plural(v, 'page')}</b></div>`).join('') : '<div class="dp-row"><span>None</span><b>0</b></div>'}</div>`;
    if (isDay) html += `<h3 class="day-h3">Printed orders</h3>
      ${printed.map(j => dayRow(j, `<b>${plural(dayPages(j), 'page')}</b><small class="${j.paper === 'glossy' ? 'gl' : ''}">${j.paper === 'glossy' ? 'Glossy' : 'Normal'}</small>`)).join('') || '<p class="hint">Nothing printed on this day.</p>'}`;
    else html += dayBreakdown(r, printed, l => sum(l, dayPages), (l, v) => plural(v, 'page'));
  }
  body.innerHTML = html;
  wireDay();
}
function wireDay() {
  const body = $s('dayBody');
  window.dfIcons && window.dfIcons(body);
  body.querySelectorAll('.day-chip').forEach(b => b.onclick = () => { dayFilter = b.dataset.f; renderDay(); });
  body.querySelectorAll('.day-pick').forEach(b => b.onclick = () => pickDay(b.dataset.sel));
  body.querySelectorAll('.day-brk[data-day]').forEach(b => b.onclick = () => pickDay(selFor(b.dataset.day)));
  const cal = $s('dayCal'); if (cal) cal.onchange = () => { if (/^\d{4}-\d{2}-\d{2}$/.test(cal.value)) pickDay(selFor(cal.value)); };
  const on = body.querySelector('.day-pick.on'); if (on && on.scrollIntoView) { try { on.scrollIntoView({ block: 'nearest', inline: 'center' }); } catch {} }
}
function pickDay(sel) { daySel = sel; dayFilter = 'all'; dayOrders = null; renderDay(); loadDay(); }
async function loadDay() {
  const r = dayRange(daySel), id = ++dayLoadId;
  const q = r.kind === 'day' ? `from=${addDays(r.from, -1)}&to=${r.to}` : `from=${r.from}&to=${r.to}`;   // one day also loads the day before, to compare
  const res = await fetch('/api/admin/jobs?' + q, { headers: authHeaders() }).catch(() => null);
  if (id !== dayLoadId) return;   // a newer pick is loading
  if (!res || !res.ok) { if (dayKind) $s('dayBody').innerHTML = dayStrip() + '<p class="hint">Could not load this list. Check the internet and tap the day again.</p>'; wireDay(); return; }
  dayOrders = (await res.json()).orders || [];
  renderDay();
}
function showDayPage(kind) {
  dayKind = DAY_KINDS.includes(kind) ? kind : null;
  $s('ordHome').hidden = !!dayKind; $s('dayPage').hidden = !dayKind;
  if (dayKind) { daySel = 'today'; dayFilter = 'all'; dayOrders = null; renderDay(); loadDay(); }
  window.scrollTo({ top: 0 });
}
function openDayPage(kind) {
  if (dayHash() !== kind) history.pushState({ dayPage: kind }, '', '#day-' + kind);
  showDayPage(kind);
}
document.querySelectorAll('#viewOrders .kpi-tap').forEach(b => b.addEventListener('click', () => openDayPage(b.dataset.day)));
$s('dayBack').addEventListener('click', () => { if (dayHash()) history.back(); else showDayPage(null); });
window.addEventListener('popstate', () => { if (document.querySelector('#viewTabs [data-view=orders]')?.classList.contains('on')) showDayPage(dayHash()); });

// Orders / Insights / Plan & settings tabs
document.getElementById('viewTabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-view]'); if (!b) return;
  clearSetHash(); showSetPage(null);   // a tab always opens at its start (settings: the menu)
  clearDayHash(); showDayPage(null);   // orders: the board, not a day list
  document.querySelectorAll('#viewTabs button').forEach(x => x.classList.toggle('on', x === b));
  const v = b.dataset.view;
  document.getElementById('viewOrders').style.display = v === 'orders' ? 'block' : 'none';
  window.scrollTo({ top: 0 });
  document.getElementById('viewInsights').style.display = v === 'insights' ? 'block' : 'none';
  document.getElementById('viewSettings').style.display = v === 'settings' ? 'block' : 'none';
  document.getElementById('viewReviews').style.display = v === 'reviews' ? 'block' : 'none';
  document.getElementById('viewPayouts').style.display = v === 'payouts' ? 'block' : 'none';
  if (v === 'payouts') loadPayouts();
  if (v === 'insights') loadInsights();
  if (v === 'reviews') loadReviews();
  if (v === 'settings' && window.ShopPhotos) window.ShopPhotos.mount(document.getElementById('shopPhotosBox'), { headers: authHeaders });
});
document.getElementById('insDays').addEventListener('change', loadInsights);

// ---- Insights: peak hours, busy days, orders and revenue ----
const rsIns = paise => '\u20B9' + Math.round(paise / 100).toLocaleString('en-IN');
const hourLabel = h => { const x = h % 12 || 12; return x + (h < 12 ? 'am' : 'pm'); };
const hourRange = h => hourLabel(h) + ' to ' + hourLabel((h + 1) % 24);
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function insBars(host, values, labels, opts) {
  host.textContent = '';
  const max = Math.max(1, ...values);
  const topIdx = values.some(v => v > 0) ? values.indexOf(Math.max(...values)) : -1;
  values.forEach((v, i) => {
    const b = document.createElement('div'); b.className = 'ibr' + (i === topIdx ? ' top' : '');
    b.title = (labels && labels[i] ? labels[i] + ': ' : '') + v + ' orders';
    if (opts && opts.numbers && v > 0) { const em = document.createElement('em'); em.textContent = v; b.append(em); }
    const bar = document.createElement('i'); bar.style.height = Math.max(v ? 4 : 2, Math.round(v / max * 100)) + '%'; b.append(bar);
    if (opts && opts.under) { const sp = document.createElement('span'); sp.textContent = opts.under[i]; b.append(sp); }
    host.append(b);
  });
}
function delta(now, before) {
  if (!before) return now ? '<span class="up">new</span>' : '';
  const pct = Math.round((now - before) / before * 100);
  return `<span class="${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct}% vs the period before</span>`;
}
async function loadInsights() {
  const days = document.getElementById('insDays').value;
  const ie = document.getElementById('insEmpty');
  const res = await fetch('/api/admin/analytics?days=' + encodeURIComponent(days), { headers: authHeaders() }).catch(() => null);
  if (!res || !res.ok) { ie.textContent = 'Could not load your numbers. Check the internet, then open Insights again.'; ie.style.display = 'block'; return; }
  const a = await res.json();
  const empty = !a.orders;
  ie.textContent = 'No orders in this period yet. Once customers start ordering, your busy hours and trends appear here.';
  ie.style.display = empty ? 'block' : 'none';
  const k = document.getElementById('insKpis');
  k.innerHTML = `
    <div class="kpi"><div class="lbl">Orders</div><div class="num">${a.orders}</div><div class="sub">${delta(a.orders, a.previous.orders)}</div></div>
    <div class="kpi"><div class="lbl">Collected</div><div class="num">${rsIns(a.revenue)}</div><div class="sub">${delta(a.revenue, a.previous.revenue)}</div></div>
    <div class="kpi"><div class="lbl">Average order</div><div class="num">${a.avgOrder ? rsIns(a.avgOrder) : '-'}</div></div>
    <div class="kpi"><div class="lbl">Pages printed</div><div class="num">${a.pages.toLocaleString('en-IN')}</div></div>`;
  document.getElementById('insPeakNote').textContent = a.peakHour === null ? '' : 'Peak: ' + hourRange(a.peakHour) + (a.peakDay === null ? '' : ', most on ' + DAY_LONG[a.peakDay] + 's');
  insBars(document.getElementById('insHours'), a.hourly, a.hourly.map((_, h) => hourRange(h)));
  const axis = document.getElementById('insHoursAxis'); axis.textContent = '';
  a.hourly.forEach((_, h) => { const sp = document.createElement('span'); sp.textContent = h % 3 === 0 ? hourLabel(h) : ''; axis.append(sp); });
  insBars(document.getElementById('insWeek'), a.weekday, DAY_LONG, { numbers: true, under: DAY_NAMES });
  // one bar per calendar day, even days with no orders
  const byDay = new Map(a.daily.map(d => [d.d, d.orders]));
  const vals = [], lab = [], under = [];
  const n = Math.min(a.days, 30);
  for (let i = n - 1; i >= 0; i--) {
    const t = new Date(Date.now() + 5.5 * 3600 * 1000 - i * 86400000).toISOString().slice(0, 10);
    vals.push(byDay.get(t) || 0); lab.push(t); under.push(i % 5 === 0 ? t.slice(8) : '');
  }
  insBars(document.getElementById('insDaily'), vals, lab, { under });
  document.getElementById('insDailyNote').textContent = a.days > 30 ? 'Showing the last 30 days.' : '';
  const total = Math.max(1, a.colorOrders + a.bwOrders);
  const mix = [['Black & white', a.bwOrders, total], ['Colour', a.colorOrders, total], ['Double-sided', a.duplexOrders, Math.max(1, a.orders)]];
  const host = document.getElementById('insMix'); host.textContent = '';
  mix.forEach(([name, n2, of]) => {
    const row = document.createElement('div'); row.className = 'mixrow';
    const l = document.createElement('span'); l.className = 'lab'; l.textContent = name;
    const t = document.createElement('span'); t.className = 'track'; const i = document.createElement('i'); i.style.width = Math.round(n2 / of * 100) + '%'; t.append(i);
    const v = document.createElement('span'); v.className = 'val'; v.textContent = n2 + ' (' + Math.round(n2 / of * 100) + '%)';
    row.append(l, t, v); host.append(row);
  });
  // Where orders came from (WhatsApp and app orders are sent to the shop by DocuFast).
  const s = a.sources || { whatsapp: 0, app: 0, web: 0 };
  const sTotal = Math.max(1, s.whatsapp + s.app + s.web);
  const sHost = document.getElementById('insSrc'); if (!sHost) return; sHost.textContent = '';
  [['WhatsApp (DocuFast)', s.whatsapp, 'wa'], ['DocuFast app', s.app, ''], ['Your page / QR', s.web, '']].forEach(([name, n2, cls]) => {
    const row = document.createElement('div'); row.className = 'mixrow' + (cls ? ' ' + cls : '');
    const l = document.createElement('span'); l.className = 'lab'; l.textContent = name;
    const t = document.createElement('span'); t.className = 'track'; const i = document.createElement('i'); i.style.width = Math.round(n2 / sTotal * 100) + '%'; t.append(i);
    const v = document.createElement('span'); v.className = 'val'; v.textContent = n2 + ' (' + Math.round(n2 / sTotal * 100) + '%)';
    row.append(l, t, v); sHost.append(row);
  });
  const dfOrders = s.whatsapp + s.app;
  document.getElementById('insSrcNote').textContent = dfOrders
    ? `${dfOrders} order${dfOrders === 1 ? '' : 's'} came to you through DocuFast` + (s.whatsapp ? `, ${s.whatsapp} of them on WhatsApp` + (s.whatsappRevenue ? ` (${rsIns(s.whatsappRevenue)} printed)` : '') : '') + '.'
    : 'Orders customers place on the DocuFast WhatsApp number and app show up here too.';
}

if (IN_APP) loadDashboard();


// ---- Reviews: read and reply (the shop can never edit or delete one) ----
const escR = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);
async function loadReviews() {
  const sum = document.getElementById('revSummary'), list = document.getElementById('revList');
  const res = await fetch('/api/admin/reviews', { headers: authHeaders() }).catch(() => null);
  if (!res || !res.ok) { sum.innerHTML = '<p class="hint">Could not load reviews. Check the internet, then open Reviews again.</p>'; return; }
  const { reviews, orderRatings = [] } = await res.json();
  const avg = reviews.length ? reviews.reduce((a, r) => a + r.rating, 0) / reviews.length : 0;
  const waiting = reviews.filter(r => !r.reply).length;
  sum.innerHTML = reviews.length
    ? `<div class="card rev-head"><div class="rev-avg">${avg.toFixed(1)}</div><div><div class="rev-stars">${stars(Math.round(avg))}</div><small>${reviews.length} review${reviews.length > 1 ? 's' : ''}${waiting ? ` · ${waiting} without your reply` : ' · all replied'}</small></div></div>`
    : '<div class="card rev-head"><div><b>No reviews yet</b><small>Customers who paid through DocuFast can leave one after their order.</small></div></div>';
  list.innerHTML = reviews.map(r => `<div class="card rev-card">
    <div class="rev-top"><span class="rev-stars">${stars(r.rating)}</span><span class="rev-who">${escR(r.name || 'Customer')} · ${new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></div>
    ${r.body ? `<p class="rev-body">${escR(r.body)}</p>` : '<p class="rev-body muted">No comment, stars only.</p>'}
    ${r.reply ? `<div class="rev-reply"><small>Your reply</small>${escR(r.reply)}</div>` : ''}
    <div class="rev-form"><label class="rev-lbl" for="rep-${r.id}">${r.reply ? 'Change your reply' : 'Reply as the shop'}</label><textarea class="sin rev-text" id="rep-${r.id}" maxlength="500" rows="4" placeholder="Write your reply. Customers see it under the review.">${escR(r.reply || '')}</textarea>
    <div class="rev-count"><span>The box grows as you type</span><span id="repc-${r.id}">${(r.reply || '').length} / 500</span></div>
    <button class="btn block${r.reply ? '' : ' primary'}" type="button" data-reply="${r.id}">${r.reply ? 'Update reply' : 'Save reply'}</button></div></div>`).join('');
  list.querySelectorAll('[data-reply]').forEach(b => b.onclick = () => saveReply(Number(b.dataset.reply), b));
  // Each reply box grows with its text, so a long reply is easy to read before saving.
  list.querySelectorAll('.rev-text').forEach(t => {
    const grow = () => { t.style.height = 'auto'; t.style.height = Math.max(120, t.scrollHeight + 2) + 'px'; const c = document.getElementById('repc-' + t.id.slice(4)); if (c) c.textContent = t.value.length + ' / 500'; };
    t.addEventListener('input', grow); grow();
  });
  if (orderRatings.length) {
    const oa = (orderRatings.reduce((a, r) => a + r.rating, 0) / orderRatings.length).toFixed(1);
    list.insertAdjacentHTML('beforeend', `<div class="card rev-card"><b>Order ratings (private)</b>
      <p class="hint">${oa} ★ from ${orderRatings.length} repeat order${orderRatings.length > 1 ? 's' : ''}. Only you see these.</p>
      ${orderRatings.slice(0, 20).map(r => `<div class="rev-private"><span class="rev-stars">${stars(r.rating)}</span> <span class="rev-who">${new Date(r.at).toLocaleDateString('en-IN')}</span>${r.body ? `<div>${escR(r.body)}</div>` : ''}</div>`).join('')}</div>`);
  }
}
async function saveReply(id, btn) {
  const reply = document.getElementById('rep-' + id).value;
  await busy(btn, 'Saving…', async () => {
    const res = await fetch('/api/admin/reviews', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ id, reply }) }).catch(() => null);
    if (!res || !res.ok) { saveToast(res ? 'Could not save the reply. Please try again.' : 'No internet. Check the connection and try again.', false); return; }
    saveToast('Reply saved. Customers see it under the review.', true);
    await loadReviews();
  });
}
window.saveReply = saveReply;


// ---- Counter handover: the customer's code marks the order collected ----
async function markCollected(code) {
  const msg = document.getElementById('handMsg');
  msg.style.color = 'var(--slate)'; msg.textContent = 'Checking…';
  try {
    const res = await fetch('/api/admin/collect', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { msg.style.color = '#B3261E'; msg.textContent = d.error || 'Could not update.'; return false; }
    msg.style.color = '#2E6B4F';
    msg.textContent = d.released
      ? `✓ Printing now: ${d.files.map(f => f.code).join(', ')}. Collect ₹${(d.amount / 100).toFixed(2)} from the customer.`
      : '✓ Handed over: ' + d.files.map(f => `${f.code} (${f.filename})`).join(', ');
    if (typeof refresh === 'function') refresh();
    return true;
  } catch { msg.style.color = '#B3261E'; msg.textContent = 'Network problem. Try again.'; return false; }
}
window.markCollected = markCollected;
document.getElementById('handForm').addEventListener('submit', async e => {
  e.preventDefault();
  const inp = document.getElementById('handCode');
  if (!inp.value.trim()) { const m = document.getElementById('handMsg'); m.style.color = '#B3261E'; m.textContent = 'Type the order code from the customer\'s phone.'; inp.focus(); return; }
  const sc = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^S[A-Z0-9]{5}$/.test(sc) && window.dfOpenScan) { inp.value = ''; document.getElementById('handMsg').textContent = ''; return window.dfOpenScan(sc); }
  await busy(e.target.querySelector('button[type=submit]'), 'Checking…', async () => { if (await markCollected(inp.value)) inp.value = ''; });
});


// ---- Payouts: what DocuFast owes this shop, where to pay it, and every payment with its UTR ----
const rsPo = p => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const dPo = d => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
function nextSunday() { const d = new Date(); d.setDate(d.getDate() + ((7 - d.getDay()) % 7 || 7)); return d; }
function renderPayouts(s) {
  document.getElementById('poOff').style.display = s && s.payoutsOn ? 'none' : 'block';
  document.getElementById('poOn').style.display = s && s.payoutsOn ? 'block' : 'none';
  if (!s || !s.payoutsOn) return;
  document.getElementById('poDue').textContent = rsPo(Math.max(0, s.due));
  document.getElementById('poDue').previousElementSibling.textContent = s.due < 0 ? 'You owe DocuFast' : 'Next payout';
  if (s.due < 0) document.getElementById('poDue').textContent = rsPo(-s.due);
  document.getElementById('poWhen').textContent = s.due < 0
    ? 'This is DocuFast\u2019s fee on pay-at-counter orders (and any refunds). It comes off your next online earnings, or pay it by UPI at the end of the month.'
    : s.due > 0 ? (s.upi ? 'We pay every Sunday by UPI. Expected on ' + dPo(nextSunday()) + '.' : 'Add your UPI ID below so we can pay you.')
    : 'You are fully paid' + (s.lastPaidAt ? ' up to ' + dPo(s.lastPaidAt) : '') + '.';
  const n = s.sinceLast;
  document.getElementById('poBreak').innerHTML = (n.orders || n.counterOrders) ?
    `<tr><td>${n.orders} online order${n.orders === 1 ? '' : 's'} since ${s.lastPaidAt ? 'last payout' : 'you joined'}</td><td>${rsPo(n.gross)}</td></tr>` +
    `<tr><td>Payment gateway fee (${s.feePct}%)</td><td>− ${rsPo(n.fees)}</td></tr>` +
    `<tr><td>DocuFast fee (${s.commPct}%, max ${rsPo(s.commCap)} per order)</td><td>− ${rsPo(n.comm)}</td></tr>` +
    (n.counterOrders ? `<tr><td>DocuFast fee on ${n.counterOrders} pay-at-counter order${n.counterOrders === 1 ? '' : 's'} (${rsPo(n.counterGross)} you collected) · ${s.counterPct}%</td><td>− ${rsPo(n.counterComm)}</td></tr>` : '') +
    (s.due !== n.net ? `<tr><td>${s.due < n.net ? 'Extra paid earlier / refunds' : 'Unpaid from earlier'}</td><td>${s.due < n.net ? '− ' : '+ '}${rsPo(Math.abs(s.due - n.net))}</td></tr>` : '') +
    `<tr class="t"><td>${s.due < 0 ? 'You owe DocuFast' : 'Next payout'}</td><td>${rsPo(Math.abs(s.due))}</td></tr>` : '';
  document.getElementById('poRates').textContent = 'Online orders: we collect the money and pay you every Sunday. Pay-at-counter orders: you keep the cash, and our small fee comes off your payout. A refunded order is taken off the next payout.';
  const upi = document.getElementById('poUpi'), nm = document.getElementById('poName');
  if (document.activeElement !== upi) upi.value = s.upi || '';
  if (document.activeElement !== nm) nm.value = s.upiName || '';
  const h = document.getElementById('poHist');
  h.innerHTML = s.payouts.length ? '' : '<p>No payments yet. Your first payout will show here with its UPI reference number.</p>';
  s.payouts.forEach(p => {
    const r = document.createElement('div'); r.className = 'po-h';
    const l = document.createElement('div'); l.innerHTML = '<b></b><br><code></code>';
    l.querySelector('b').textContent = dPo(p.at); l.querySelector('code').textContent = 'UTR ' + (p.utr || '—') + (p.upi ? ' · to ' + p.upi : '');
    const a = document.createElement('b'); a.textContent = rsPo(p.amount); a.style.color = 'var(--ok, #0F7A4A)';
    r.append(l, a); h.appendChild(r);
  });
}
async function loadPayouts() {
  try {
    const res = await fetch('/api/admin/payouts', { headers: authHeaders() }); if (!res.ok) return;
    renderPayouts(await res.json());
  } catch { /* offline — keep what is shown */ }
}
document.getElementById('poSave').addEventListener('click', e => busy(e.currentTarget, 'Saving…', async () => {
  const msg = document.getElementById('poMsg'); msg.textContent = ''; msg.style.color = '';
  try {
    const res = await fetch('/api/admin/payouts', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ upi: document.getElementById('poUpi').value, name: document.getElementById('poName').value }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { msg.textContent = d.error || 'Could not save'; msg.style.color = '#B42318'; saveToast(d.error || 'Could not save', false); return; }
    renderPayouts(d); msg.textContent = 'Saved'; msg.style.color = '#0F7A4A'; saveToast('UPI ID saved.', true);
  } catch { msg.textContent = 'No internet. Try again.'; msg.style.color = '#B42318'; }
}));


// ---- Board on phones: one column at a time ----
document.getElementById('boardSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-col]'); if (!b) return;
  document.querySelectorAll('#boardSeg button').forEach(x => x.classList.toggle('on', x === b));
  document.getElementById('board').dataset.show = b.dataset.col;
});

// ---- Header avatar: the shop's logo, or its initials ----
let logoUrl = null;
function paintAvatar(name, logo) {
  if (logo !== null) logoUrl = logo || null;
  const img = document.getElementById('shopLogoImg'), ini = document.getElementById('shopInitials');
  ini.textContent = String(name || 'S').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'S';
  if (logoUrl) { if (img.getAttribute('src') !== logoUrl) img.src = logoUrl; img.hidden = false; ini.hidden = true; }
  else { img.hidden = true; ini.hidden = false; }
}

// ---- Shop profile: name and logo ----
async function profileCall(method, body) {
  const res = await fetch('/api/admin/profile', { method, headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await res.json().catch(() => ({}));
  return { ok: res.ok, d };
}
function paintProfile(p) {
  if (!p) return;
  document.getElementById('pName').value = p.name || '';
  document.getElementById('shopName').textContent = p.name || 'Your shop';
  paintAvatar(p.name, p.logoUrl || '');
  const pv = document.getElementById('logoPreview');
  if (p.logoUrl) { pv.src = p.logoUrl; pv.hidden = false; document.getElementById('logoEmpty').hidden = true; }
  else { pv.hidden = true; document.getElementById('logoEmpty').hidden = false; }
  document.getElementById('removeLogo').hidden = !p.logoUrl;
}
async function loadProfile() { const r = await profileCall('GET'); if (r.ok) paintProfile(r.d); loadEmails(); }
function profileMsg(t, ok) { const m = document.getElementById('profileMsg'); m.textContent = t; m.style.color = ok ? '#11703A' : '#B42318'; }
document.getElementById('saveName').onclick = async () => {
  const r = await profileCall('PATCH', { name: document.getElementById('pName').value });
  if (!r.ok) { saveToast(r.d.error || 'Could not save.', false); return profileMsg(r.d.error || 'Could not save.'); }
  paintProfile(r.d); profileMsg('Name saved. Customers see it right away.', true); saveToast('Name saved.', true);
};
// Logo: cropped to a centred square and shrunk to 256 px in the browser before upload.
function squareLogo(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight), out = 256;
      const c = document.createElement('canvas'); c.width = c.height = out;
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, out, out);
      URL.revokeObjectURL(img.src);
      let data = c.toDataURL('image/png');
      if (data.length > 380000) data = c.toDataURL('image/jpeg', 0.85);
      resolve(data);
    };
    img.onerror = () => reject(new Error('Could not read that image. Try a PNG or JPEG.'));
    img.src = URL.createObjectURL(file);
  });
}
document.getElementById('logoFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  profileMsg('Uploading logo…', true);
  try {
    const r = await profileCall('POST', { logo: await squareLogo(f) });
    if (!r.ok) return profileMsg(r.d.error || 'Could not upload.');
    paintProfile(r.d); profileMsg('Logo saved.', true);
  } catch (err) { profileMsg(err.message); }
};
document.getElementById('removeLogo').onclick = async () => {
  if (!(await dfConfirm('Remove your shop logo?', { ok: 'Remove', danger: true }))) return;
  const r = await profileCall('DELETE'); if (r.ok) { paintProfile(r.d); profileMsg('Logo removed.', true); }
};

// ---- Sign-in emails (email code / Google) ----
let linkPending = null;
function paintEmails(list) {
  const box = document.getElementById('emailList'); box.textContent = '';
  if (!list.length) { const p = document.createElement('span'); p.className = 'hint'; p.style.margin = '0'; p.textContent = 'No email linked yet. Add one so you can sign in without the PIN.'; box.append(p); return; }
  list.forEach(em => {
    const c = document.createElement('span'); c.className = 'email-chip'; c.textContent = em;
    const x = document.createElement('button'); x.type = 'button'; x.title = 'Remove'; x.textContent = '×';
    x.onclick = async () => {
      if (!(await dfConfirm('Stop ' + em + ' from opening this shop?', { ok: 'Remove access', danger: true }))) return;
      const r = await fetch('/api/admin/signin-emails', { method: 'DELETE', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ email: em }) });
      const d = await r.json().catch(() => ({})); if (r.ok) paintEmails(d.emails);
    };
    c.append(x); box.append(c);
  });
}
async function loadEmails() {
  if (IN_APP) return;
  const r = await fetch('/api/admin/signin-emails', { headers: authHeaders() }); if (!r.ok) return;
  const d = await r.json(); paintEmails(d.emails || []);
  document.getElementById('gsiNote').style.display = d.google ? '' : 'none';
}
document.getElementById('linkBtn').onclick = async () => {
  const msg = document.getElementById('linkMsg'), btn = document.getElementById('linkBtn');
  const email = document.getElementById('linkEmail').value.trim(), codeEl = document.getElementById('linkCode');
  msg.style.color = ''; msg.textContent = '';
  const r = await fetch('/api/admin/signin-emails', { method: linkPending ? 'PUT' : 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(linkPending ? { email: linkPending, code: codeEl.value.trim() } : { email }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { msg.style.color = '#B42318'; msg.textContent = d.error || 'Something went wrong.'; return; }
  if (!linkPending) {
    linkPending = email; codeEl.style.display = ''; codeEl.focus(); btn.textContent = 'Confirm';
    msg.textContent = 'We emailed a 6-digit code to ' + email + '. Enter it here.';
  } else {
    linkPending = null; codeEl.value = ''; codeEl.style.display = 'none'; btn.textContent = 'Send code';
    document.getElementById('linkEmail').value = '';
    msg.style.color = '#11703A'; msg.textContent = 'Linked. You can now sign in with this email.';
    paintEmails(d.emails || []);
  }
};

// ---- Alerts settings ----
document.getElementById('sSound').checked = soundOn;
document.getElementById('sSound').onchange = e => setSound(e.target.checked);
document.getElementById('sVibrate').checked = vibrateOn;
document.getElementById('sVibrate').onchange = e => { vibrateOn = e.target.checked; ls.set('df_vibrate', vibrateOn ? 'on' : 'off'); if (vibrateOn && navigator.vibrate) navigator.vibrate(120); };
document.querySelectorAll('[data-test]').forEach(b => b.onclick = () => window.DFSound && window.DFSound.play(b.dataset.test));
// Sound set picker (DocuFast signature, counter bell, soft, loud)
(function () {
  const box = document.getElementById('soundSets'); if (!box || !window.DFSound) return;
  const paint = () => {
    box.textContent = '';
    window.DFSound.sets.forEach(st => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'snd-set' + (st.id === window.DFSound.set ? ' on' : '');
      b.innerHTML = '<span class="pl"></span><span><b></b><small></small></span>';
      b.querySelector('b').textContent = st.label; b.querySelector('small').textContent = st.desc;
      b.onclick = () => { window.DFSound.setSet(st.id); window.DFSound.play('new'); paint(); };
      box.append(b);
    });
  };
  paint();
})();
function paintNotifBtn() {
  const b = document.getElementById('notifBtn');
  if (!('Notification' in window)) { b.style.display = 'none'; return; }
  if (Notification.permission === 'granted') { b.disabled = true; b.textContent = '✓ Background alerts are on'; }
  if (Notification.permission === 'denied') { b.disabled = true; b.textContent = 'Background alerts are blocked in this browser'; }
}
document.getElementById('notifBtn').onclick = async () => { try { await Notification.requestPermission(); } catch {} paintNotifBtn(); };
paintNotifBtn();

// ---- Sign-in screen: PIN or emailed code, and Google when set up ----
document.getElementById('loginSeg').addEventListener('click', e => {
  const b = e.target.closest('button[data-l]'); if (!b) return;
  document.querySelectorAll('#loginSeg button').forEach(x => x.classList.toggle('on', x === b));
  document.getElementById('pinForm').style.display = b.dataset.l === 'pin' ? '' : 'none';
  document.getElementById('emailForm').style.display = b.dataset.l === 'email' ? '' : 'none';
  clearError();
});
let loginStep = 'send';
document.getElementById('emailBtn').onclick = async () => {
  const email = document.getElementById('loginEmail').value.trim(), btn = document.getElementById('emailBtn');
  clearError();
  if (loginStep === 'send') {
    btn.disabled = true; btn.textContent = 'Sending…';
    const r = await fetch('/api/app/auth/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    const d = await r.json().catch(() => ({})); btn.disabled = false;
    if (!r.ok) { btn.textContent = 'Send me a code'; return showError(d.error || 'Could not send the code.'); }
    loginStep = 'verify'; btn.textContent = 'Sign in';
    document.getElementById('loginCodeWrap').style.display = ''; document.getElementById('loginCode').focus();
    return;
  }
  btn.disabled = true; btn.textContent = 'Checking…';
  const r = await fetch('/api/app/auth/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code: document.getElementById('loginCode').value.trim(), machineId: machineId(), machineName: 'Web browser' }) });
  const d = await r.json().catch(() => ({})); btn.disabled = false; btn.textContent = 'Sign in';
  if (!r.ok) return showError(d.error || 'That code did not work.');
  if (!d.hasShop) return showError(email + ' is not linked to a shop yet. Sign in with your shop code and PIN, then add this email in Settings → Sign-in.');
  startSession(d.token);
};
function startSession(token) { session = token; ls.set('df_portal_token', token); loadDashboard('session'); }
window.dfGoogleSignIn = async resp => {
  clearError();
  const r = await fetch('/api/app/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: resp.credential, machineId: machineId(), machineName: 'Web browser' }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return showError(d.error || 'Google sign-in failed.');
  startSession(d.token);
};
// DF Shop app: Google blocks its sign-in page inside apps, so Android's own sheet is used.
if (NATIVE_SHOP && window.DFNative.googleSignIn) {
  document.getElementById('gsiBtn').innerHTML = '<button class="btn block gbtn" type="button" id="gNative"><img src="/g-logo.svg" alt="" width="20" height="20"><span>Continue with Google</span></button>';
  document.getElementById('gsiBox').style.display = '';
  document.getElementById('gNative').onclick = () => { clearError(); document.getElementById('gNative').disabled = true; try { DFNative.googleSignIn(); } catch { document.getElementById('gNative').disabled = false; } };
}
else if (!IN_APP) fetch('/api/portal-config').then(r => r.json()).then(c => {
  if (!c.googleClientId) return;
  const s2 = document.createElement('script'); s2.src = 'https://accounts.google.com/gsi/client'; s2.async = true;
  s2.onload = () => {
    window.google.accounts.id.initialize({ client_id: c.googleClientId, callback: window.dfGoogleSignIn });
    window.google.accounts.id.renderButton(document.getElementById('gsiBtn'), { theme: 'outline', size: 'large', shape: 'pill', text: 'continue_with', width: 300 });
    document.getElementById('gsiBox').style.display = '';
  };
  document.head.appendChild(s2);
}).catch(() => {});

// ---- Sign out ----
document.getElementById('signOutBtn').onclick = async () => {
  if (!(await dfConfirm('Sign out of this shop on this device?', { ok: 'Sign out' }))) return;
  if (NATIVE_SHOP) { try { DFNative.clearShopAuth(); } catch {} }
  session = null; ls.set('df_portal_token', null); location.reload();
};
if (IN_APP) document.getElementById('signOutBtn').style.display = 'none';

// Signed in earlier with email or Google on this device: open straight away.
if (!IN_APP && session) loadDashboard('auto');


// ---- First-run tour (once per phone, again from Settings > App tour) ----
(function () {
  const STEPS = [
    { ic: 'printer', t: 'Orders arrive here', b: 'Customers send files from the DocuFast app, the website or WhatsApp. Every new order rings and shows under To print.' },
    { ic: 'zap', t: 'Printing is automatic', b: 'Set up your printer once in Settings → Printing. This phone or the DocuFast PC app then prints paid orders by itself.' },
    { ic: 'store', t: 'Customer at the counter?', b: 'Type the order code from their phone. Pay-at-counter orders print after you collect the money; printed ones are handed over.' },
    { ic: 'wallet', t: 'Get paid and grow', b: 'Online payments reach your UPI every Sunday (Payouts). Insights show your busy hours; Reviews come from paying customers.' },
  ];
  const KEY = 'df_shop_tour_done';
  const el = id => document.getElementById(id);
  const box = el('tour'); if (!box) return;
  let i = 0;
  function draw() {
    const st = STEPS[i];
    el('tourArt').innerHTML = '<i class="ic" data-ic="' + st.ic + '"></i>';
    el('tourTitle').textContent = st.t;
    el('tourBody').textContent = st.b;
    el('tourDots').innerHTML = STEPS.map((_, k) => '<i class="' + (k === i ? 'on' : '') + '"></i>').join('');
    el('tourNext').textContent = i === STEPS.length - 1 ? 'Get started' : 'Next';
    el('tourSkip').style.visibility = i === STEPS.length - 1 ? 'hidden' : 'visible';
    window.dfIcons && window.dfIcons(box);
  }
  function open() { i = 0; draw(); box.hidden = false; document.body.classList.add('tour-on'); el('tourNext').focus(); }
  function close() { box.hidden = true; document.body.classList.remove('tour-on'); ls.set(KEY, '1'); }
  el('tourNext').addEventListener('click', () => { if (i < STEPS.length - 1) { i++; draw(); } else close(); });
  el('tourSkip').addEventListener('click', close);
  // swipe left / right on a phone
  let x0 = null;
  box.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', e => {
    if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (dx < -50 && i < STEPS.length - 1) { i++; draw(); } else if (dx > 50 && i > 0) { i--; draw(); }
  });
  el('tourAgain') && el('tourAgain').addEventListener('click', open);
  window.dfTour = { open, close, isOpen: () => !box.hidden, maybe: () => { if (!ls.get(KEY) && document.body.classList.contains('signed-in')) open(); } };
})();

// ---- Help page: buttons that open another settings page ----
document.querySelectorAll('#viewSettings [data-goto]').forEach(b => b.addEventListener('click', () => openSetPage(b.dataset.goto)));

// ---- Send feedback (goes to the DocuFast team; the owner reads it on the owner page) ----
(function () {
  let rating = 0;
  const stars = document.querySelectorAll('#fbStars button');
  const paint = () => stars.forEach(b => b.classList.toggle('on', +b.dataset.r <= rating));
  stars.forEach(b => b.addEventListener('click', () => { rating = +b.dataset.r; paint(); }));
  const send = $s('fbSend'); if (!send) return;
  send.addEventListener('click', async () => {
    const message = $s('fbText').value.trim();
    if (message.length < 3) { saveNote(send, 'Please write a few words first.', false); $s('fbText').focus(); return; }
    const v = (navigator.userAgent.match(/DocuFastApp\/([\d.]+)/) || [])[1], appVersion = v ? 'android ' + v : (IN_APP ? 'pc app' : 'web');
    const r = await withSave(send, async () => {
      const res = await fetch('/api/feedback', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, rating: rating || null, contact: $s('fbContact').value.trim() || null, appVersion }) });
      const d = await res.json().catch(() => ({}));
      return { ok: res.ok, text: res.ok ? 'Thank you! Your feedback reached the DocuFast team.' : (d.error || 'Could not send. Please try again.') };
    });
    if (r.ok) { $s('fbText').value = ''; rating = 0; paint(); send.textContent = 'Send feedback'; }
  });
})();

// ---- Phone Back button inside DF Shop (the app asks window.dfBack first) ----
// true = handled here, 'exit' = this is the main screen (the app asks "Exit DF Shop?"), false = let the page go back.
window.dfBack = function () {
  if (window.dfTour && window.dfTour.isOpen()) { window.dfTour.close(); return true; }
  const sheet = [...document.querySelectorAll('.pm-sheet')].find(x => !x.hidden);
  if (sheet) { const c = sheet.querySelector('#pmCancel, #fpClose, #subNudgeLater, .pm-sheet-btns .btn:not(.primary)'); if (c) c.click(); else sheet.hidden = true; return true; }
  if (!document.body.classList.contains('signed-in')) return 'exit';
  if (setHash() || dayHash()) return false;            // a settings page or day list: the page history goes back to the menu / board
  const tab = document.querySelector('#viewTabs button.on');
  if (tab && tab.dataset.view !== 'orders') { document.querySelector('#viewTabs [data-view=orders]').click(); return true; }
  if (!$s('dayPage').hidden) { showDayPage(null); return true; }
  return 'exit';
};
