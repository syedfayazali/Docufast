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
  st.textContent = '.in-app header, .in-app .key-bar{display:none!important}';
  document.head.appendChild(st);
}
function authHeaders() {
  if (IN_APP) return {};
  return { 'x-staff-slug': codeInput.value.trim().toLowerCase(), 'x-staff-pin': pinInput.value.trim() };
}

async function loadDashboard() {
  const slug = codeInput.value.trim();
  if (!IN_APP && (!slug || !pinInput.value.trim())) { showError('Enter your shop code and PIN.'); return; }
  if (!IN_APP) { try { localStorage.setItem('df_shop_code', slug); } catch {} }
  clearError();

  document.getElementById('loader').style.display = 'block';
  document.getElementById('content').style.display = 'none';

  const res = await fetch('/api/admin/jobs', { headers: authHeaders() });
  if (!res.ok) {
    document.getElementById('loader').style.display = 'none';
    const d = await res.json().catch(() => ({}));
    showError(d.error || 'Could not sign in — check your shop code and PIN.');
    return;
  }

  await refresh();
  loadPlan(); loadSettings();

  document.getElementById('loader').style.display = 'none';
  document.getElementById('content').style.display = 'block';
  document.body.classList.add('board-app');   // fixed shell: only the columns scroll

  // Live updates: the server pings this page when an order changes. We only
  // poll (every 10 s) while the live connection is down.
  if (liveConn) liveConn.close();
  liveConn = window.DFPush.live(lastPush, () => refresh(), 10000);
}

// ---- Shop settings (this shop only) ----
const $s = id => document.getElementById(id);
const toR = p => (p === null || p === undefined ? '' : String(p / 100));
const toP = id => { const v = $s(id).value.trim(); return v === '' ? null : Math.round(parseFloat(v) * 100); };
async function setCall(body) {
  const msg = $s('setMsg'); msg.style.color = '';
  const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await res.json().catch(() => ({}));
  msg.style.color = res.ok ? '#2E6B4F' : '#C0412B';
  msg.textContent = res.ok ? 'Saved.' : (d.error || 'Could not save.');
  return res.ok;
}
async function loadSettings() {
  try {
    const res = await fetch('/api/admin/settings', { headers: authHeaders() }); if (!res.ok) return;
    const d = await res.json();
    $s('sBw').value = toR(d.prices.bw); $s('sColor').value = toR(d.prices.color);
    $s('sDuplexBw').value = toR(d.prices.duplexBw); $s('sDuplexColor').value = toR(d.prices.duplexColor);
    $s('sRetention').value = d.retentionMinutes ?? '';
    if (d.counter) { $s('sCounterOn').checked = !!d.counter.on; $s('sCounterMax').value = toR(d.counter.max); $s('sCounterAuto').value = d.counter.auto ? toR(d.counter.auto) : '0'; }
    $s('sKey').dataset.k = d.agentKey || '';
  } catch { /* optional */ }
}
$s('savePrices').onclick = () => {
  const prices = { bw: toP('sBw'), color: toP('sColor'), duplexBw: toP('sDuplexBw'), duplexColor: toP('sDuplexColor') };
  if (prices.bw === null || prices.color === null || Number.isNaN(prices.bw) || Number.isNaN(prices.color)) { $s('setMsg').style.color = '#C0412B'; $s('setMsg').textContent = 'Black & white and colour prices are required.'; return; }
  setCall({ prices });
};
$s('showKey').onclick = () => { const k = $s('sKey'); const hidden = !k.value; k.value = hidden ? (k.dataset.k || '') : ''; $s('showKey').textContent = hidden ? 'Hide' : 'Show'; };
$s('saveCounter').onclick = () => setCall({ counter: { on: $s('sCounterOn').checked, max: $s('sCounterMax').value.trim() || '200', auto: $s('sCounterAuto').value.trim() || '0' } });
$s('saveRetention').onclick = () => setCall({ retentionMinutes: $s('sRetention').value.trim() === '' ? null : Number($s('sRetention').value) });
$s('savePin').onclick = async () => {
  const pin = $s('sNewPin').value.trim();
  if (await setCall({ newPin: pin })) { pinInput.value = pin; $s('sNewPin').value = ''; $s('setMsg').textContent = 'PIN changed. Use the new PIN next time you sign in.'; }
};
$s('expBtn').onclick = async () => {
  const q = new URLSearchParams(); if ($s('expFrom').value) q.set('from', $s('expFrom').value); if ($s('expTo').value) q.set('to', $s('expTo').value);
  const res = await fetch('/api/admin/export?' + q, { headers: authHeaders() });
  if (!res.ok) { $s('setMsg').style.color = '#C0412B'; $s('setMsg').textContent = 'Download failed.'; return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = 'orders.csv';
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
};

// ---- Plan & renewal ----
let planData = null;
const rsn = n => '₹' + n.toLocaleString('en-IN');
async function loadPlan() {
  const card = document.getElementById('planCard');
  try {
    const res = await fetch('/api/admin/plan', { headers: authHeaders() });
    if (!res.ok) return;
    planData = await res.json();
    const b = planData.billing;
    if (b.state === 'free') { card.style.display = 'none'; return; }   // own shop: no plan
    const label = { trial: 'Free trial', active: 'Plan active', grace: 'Plan ended — renew now', expired: 'Plan paused — renew to take orders' }[b.state];
    const until = new Date(b.until).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    document.getElementById('planTitle').textContent = `${label} · ${b.plan.toUpperCase()}`;
    document.getElementById('planInfo').textContent = b.daysLeft >= 0 ? `Until ${until} (${b.daysLeft} days left)` : `Ended ${until}`;
    const pick = document.getElementById('planPick');
    pick.innerHTML = planData.plans.map(p => `<option value="${p.id}"${p.id === b.plan ? ' selected' : ''}>${p.name}</option>`).join('');
    const paint = () => {
      const p = planData.plans.find(x => x.id === pick.value);
      const auto = planData.auto.on;
      pick.disabled = auto;
      document.getElementById('payMonthly').textContent = auto ? `Auto-renew is ON (${planData.auto.term})` : `Subscribe ${rsn(p.monthly)} / month · AutoPay`;
      document.getElementById('payYearly').textContent = auto ? 'Stop auto-renew' : `Subscribe ${rsn(p.yearly)} / year · AutoPay (2 free)`;
      document.getElementById('payMonthly').disabled = auto;
      document.getElementById('payOnce').style.display = auto ? 'none' : '';
    };
    pick.onchange = paint; paint();
    document.getElementById('payMonthly').onclick = () => payPlan('monthly');
    document.getElementById('payYearly').onclick = () => planData.auto.on ? stopAuto() : payPlan('yearly');
    document.getElementById('payOnce').onclick = () => payPlan(prompt('Pay once for: type "monthly" or "yearly"', 'monthly') === 'yearly' ? 'yearly' : 'monthly', 'once');
    card.style.display = 'block';
    const bar = document.getElementById('planBar');
    const soon = b.state === 'trial' || b.state === 'active' ? b.daysLeft <= 5 : true;
    bar.className = 'planbar' + (b.state === 'expired' ? ' bad' : '');
    bar.textContent = b.state === 'expired' ? 'Your plan has ended, so new customer orders are paused. Tap to renew.' :
      b.state === 'grace' ? 'Your plan has ended. Tap to renew so customer orders do not stop.' :
      `Your ${b.state === 'trial' ? 'trial' : 'plan'} ends in ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'}. Tap to renew.`;
    bar.style.display = soon ? 'block' : 'none';
    bar.onclick = () => document.querySelector('#viewTabs [data-view=settings]').click();
  } catch { /* plan card is optional */ }
}
async function stopAuto() {
  if (!confirm('Stop auto-renew? Your plan keeps working until its end date, then it pauses unless you renew.')) return;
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
  if (!window.Razorpay) { msg.textContent = 'Payment window could not load. Check your internet and try again.'; return; }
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
    document.getElementById('kpiRevenue').textContent = '₹' + (((t ? t.money : data.revenueToday) || 0) / 100).toFixed(2);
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
    }

    // Shop link + QR (only shown for shop-scoped views, not the owner-key view)
    if (data.shopSlug) {
      const link = `${/vercel\.app$/.test(location.hostname) ? 'https://print.docufastindia.com' : location.origin}/?shop=${encodeURIComponent(data.shopSlug)}`;
      document.getElementById('shopLinkInput').value = link;

      // Shop-specific QR — encodes this shop's own link, so scans route
      // straight to their queue instead of the unrouted shared link.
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

    renderBoard(data.jobs);
  } catch (err) {
    console.error('Refresh error:', err);
  }
}

// ---- queue board ----
const seenPaid = new Set();
let firstLoad = true;
let soundOn = true;
try { soundOn = localStorage.getItem('df_sound') !== 'off'; } catch {}
const soundBtn = document.getElementById('soundBtn');
function paintSoundBtn() { soundBtn.innerHTML = (soundOn ? window.dfIcon('bell') + ' Sound on' : window.dfIcon('bellOff') + ' Sound off'); window.dfIcons && window.dfIcons(soundBtn); }
paintSoundBtn();
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn; paintSoundBtn();
  try { localStorage.setItem('df_sound', soundOn ? 'on' : 'off'); } catch {}
  if (soundOn) beep();
});

let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [880, 1175].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = f; o.type = 'sine';
      o.connect(g); g.connect(audioCtx.destination);
      const t0 = audioCtx.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.35, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      o.start(t0); o.stop(t0 + 0.18);
    });
  } catch { /* audio unavailable — the flash still shows */ }
}

// A job is "new" the first time we see it paid after the page has loaded.
function notifyNewPaid(jobs) {
  const fresh = [];
  jobs.forEach(j => {
    if (j.status === 'paid' && !seenPaid.has(j.code)) { seenPaid.add(j.code); fresh.push(j.code); }
  });
  if (firstLoad) { firstLoad = false; return; }
  if (!fresh.length) return;
  const b = document.getElementById('newBanner');
  b.innerHTML = window.dfIcon('bell') + ' '; b.appendChild(document.createTextNode('New paid order' + (fresh.length > 1 ? 's' : '') + ': ' + fresh.join(', '))); window.dfIcons && window.dfIcons(b);
  b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
  newCodes = new Set(fresh);
  if (soundOn) beep();
  const old = document.title; document.title = '(New) order — DocuFast';
  setTimeout(() => { document.title = old; b.classList.remove('show'); }, 8000);
}
let newCodes = new Set();

function jobCard(job, kind) {
  const div = document.createElement('div');
  div.className = 'jcard' + (newCodes.has(job.code) ? ' new' : '') + (kind === 'hold' ? ' jhold' : '');
  const code = document.createElement('div'); code.className = 'jcode'; code.textContent = job.code;
  const file = document.createElement('div'); file.className = 'jfile'; file.textContent = job.filename; file.title = job.filename;
  const meta = document.createElement('div'); meta.className = 'jmeta';
  meta.textContent = `${job.pages} pg × ${job.copies} · ${job.colorMode === 'color' ? 'Colour' : 'B&W'}${job.duplex ? ' · Double-sided' : ''} · ₹${(job.amount / 100).toFixed(2)}`;
  div.append(code);
  if (job.delivery) { const dv = document.createElement('div'); dv.className = 'jmeta'; dv.style.cssText = 'font-weight:700;color:#7a5600;background:#FFF4D6;border-radius:6px;padding:2px 6px;display:inline-block;margin:2px 0;'; dv.textContent = job.delivery === 'delivered' ? 'Delivered home' : job.delivery === 'picked_up' ? 'Collected by DocuFast executive' : 'HOME DELIVERY · keep aside for executive'; div.append(dv); }
  if (job.serviceName) { const sv = document.createElement('div'); sv.className = 'jmeta'; sv.style.fontWeight = '700'; sv.style.color = 'var(--navy)'; sv.textContent = job.serviceName; div.append(sv); }
  div.append(file, meta);
  const cash = '₹' + (job.amount / 100).toFixed(2);
  if (kind === 'hold') {
    const t = document.createElement('div'); t.className = 'jtag'; t.textContent = 'PAY AT COUNTER · waiting for customer'; div.insertBefore(t, div.children[1] || null);
    const b = document.createElement('button'); b.className = 'retry-btn go-btn'; b.textContent = 'Customer here — print';
    b.addEventListener('click', () => { if (confirm(`Print ${job.code} now? Check the code on the customer's phone and collect ${cash}.`)) markCollected(job.code); });
    div.appendChild(b);
    return div;
  }
  if (job.payAtCounter && !job.collectedAt && (kind === 'queue' || kind === 'printed')) {
    const t = document.createElement('div'); t.className = 'jtag cash'; t.textContent = 'COLLECT ' + cash + ' AT COUNTER'; div.insertBefore(t, div.children[1] || null);
  }
  if (kind === 'failed') {
    const err = document.createElement('div'); err.className = 'jerr'; err.textContent = job.printError || 'Print failed';
    div.appendChild(err);
  }
  if (kind === 'printed') {
    const hv = document.createElement('div'); hv.className = 'jmeta';
    if (job.collectedAt) { hv.style.cssText = 'font-weight:700;color:#2E6B4F;'; hv.textContent = '✓ Collected ' + new Date(job.collectedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }); div.appendChild(hv); }
    else if (!job.delivery) { const b = document.createElement('button'); b.className = 'retry-btn'; b.style.marginRight = '6px'; b.textContent = job.payAtCounter ? 'Paid ' + cash + ' & collected' : 'Collected'; b.addEventListener('click', () => { if (confirm(job.payAtCounter ? `Customer paid ${cash} and took ${job.code}?` : 'Hand over ' + job.code + '? Check the code on the customer\'s phone first.')) markCollected(job.code); }); div.appendChild(b); }
  }
  if (kind === 'failed' || kind === 'printed') {
    const btn = document.createElement('button'); btn.className = 'retry-btn';
    btn.textContent = kind === 'failed' ? 'Retry print' : 'Reprint';
    btn.addEventListener('click', () => kind === 'failed' ? retryPrint(job.code) : reprintJob(job.code));
    div.appendChild(btn);
  }
  return div;
}

let boardSig = '';
function renderBoard(jobs) {
  const sig = JSON.stringify(jobs.map(j => [j.code, j.status, j.printError || '', j.printedAt || '', j.attempts || 0, j.delivery || '', j.collectedAt || '']));
  if (sig === boardSig) return;   // nothing changed: don't rebuild or flash the cards
  boardSig = sig;
  const cols = {
    queue: jobs.filter(j => j.status === 'paid' && !j.printError).reverse(),
    hold: jobs.filter(j => j.status === 'on_hold'),
    failed: jobs.filter(j => j.status === 'paid' && j.printError),
    printed: jobs.filter(j => j.status === 'printed').slice(0, 12),
  };
  const ids = { queue: ['colQueue', 'cntQueue'], failed: ['colFailed', 'cntFailed'], printed: ['colPrinted', 'cntPrinted'] };
  Object.entries(cols).forEach(([k, list]) => {
    if (k === 'hold') return;
    const body = document.getElementById(ids[k][0]); body.innerHTML = '';
    document.getElementById(ids[k][1]).textContent = list.length + (k === 'queue' && cols.hold.length ? ' + ' + cols.hold.length + ' at counter' : '');
    if (k === 'queue') cols.hold.forEach(j => body.appendChild(jobCard(j, 'hold')));
    if (!list.length && !(k === 'queue' && cols.hold.length)) {
      const e = document.createElement('div'); e.className = 'empty-col';
      e.textContent = k === 'queue' ? 'Nothing waiting' : k === 'failed' ? 'All good' : 'Nothing printed yet';
      body.appendChild(e);
    }
    list.forEach(j => body.appendChild(jobCard(j, k)));
  });
  newCodes = new Set();
}

async function reprintJob(code) {
  if (!confirm('Print order ' + code + ' again? (Only works for 30 minutes after printing.)')) return;
  const res = await fetch(`/api/admin/jobs/${code}/retry?reprint=1`, { method: 'POST', headers: authHeaders() });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    alert(d?.error || 'Reprint failed.');
    return;
  }
  refresh();
}

async function retryPrint(code) {
  const res = await fetch(`/api/admin/jobs/${code}/retry`, {
    method: 'POST',
    headers: authHeaders()
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    alert(d?.error || 'Retry failed — check your PIN.');
    return;
  }
  refresh();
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



// Orders / Insights / Plan & settings tabs
document.getElementById('viewTabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-view]'); if (!b) return;
  document.querySelectorAll('#viewTabs button').forEach(x => x.classList.toggle('on', x === b));
  const v = b.dataset.view;
  document.getElementById('viewOrders').style.display = v === 'orders' ? 'flex' : 'none';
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
  const res = await fetch('/api/admin/analytics?days=' + encodeURIComponent(days), { headers: authHeaders() });
  if (!res.ok) return;
  const a = await res.json();
  const empty = !a.orders;
  document.getElementById('insEmpty').style.display = empty ? 'block' : 'none';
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
}

if (IN_APP) loadDashboard();


// ---- Reviews: read and reply (the shop can never edit or delete one) ----
const escR = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function loadReviews() {
  const res = await fetch('/api/admin/reviews', { headers: authHeaders() });
  if (!res.ok) return;
  const { reviews } = await res.json();
  const avg = reviews.length ? (reviews.reduce((a, r) => a + r.rating, 0) / reviews.length).toFixed(1) : null;
  document.getElementById('revSummary').textContent = avg ? `${avg} ★ from ${reviews.length} review${reviews.length > 1 ? 's' : ''}` : 'No reviews yet.';
  document.getElementById('revList').innerHTML = reviews.map(r => `<div class="card" style="padding:14px 18px;margin-top:10px;">
    <div style="display:flex;justify-content:space-between;gap:8px;"><b style="color:#F5A400;">${'★'.repeat(r.rating)}<span style="color:#C9CEDB;">${'★'.repeat(5 - r.rating)}</span></b><span style="font-size:12px;color:var(--slate);">${escR(r.name || 'Customer')} · ${new Date(r.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></div>
    ${r.body ? `<div style="font-size:14px;margin-top:6px;">${escR(r.body)}</div>` : ''}
    <div style="display:flex;gap:8px;margin-top:10px;"><input class="sin" id="rep-${r.id}" maxlength="500" style="flex:1;margin:0;" placeholder="Reply as the shop" value="${escR(r.reply || '')}"><button class="retry-btn" type="button" onclick="saveReply(${r.id})">${r.reply ? 'Update reply' : 'Reply'}</button></div></div>`).join('');
}
async function saveReply(id) {
  const reply = document.getElementById('rep-' + id).value;
  const res = await fetch('/api/admin/reviews', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ id, reply }) });
  if (!res.ok) { alert('Could not save the reply.'); return; }
  loadReviews();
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
  if (await markCollected(inp.value)) inp.value = '';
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
document.getElementById('poSave').addEventListener('click', async () => {
  const msg = document.getElementById('poMsg'); msg.textContent = 'Saving…'; msg.style.color = '';
  try {
    const res = await fetch('/api/admin/payouts', { method: 'PATCH', headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ upi: document.getElementById('poUpi').value, name: document.getElementById('poName').value }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { msg.textContent = d.error || 'Could not save'; msg.style.color = '#B42318'; return; }
    renderPayouts(d); msg.textContent = 'Saved'; msg.style.color = '#0F7A4A';
  } catch { msg.textContent = 'No internet. Try again.'; msg.style.color = '#B42318'; }
});
