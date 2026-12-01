// Checkout choice: collect from the shop (printing charges only) or doorstep delivery
// (fee by distance, added to the same payment). The server works the fee out again.
const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initDelivery({ shopSlug, loadConfig, onChange, rs }) {
  const box = document.getElementById('dlvChoice');
  const st = { mode: 'pickup', quote: null, point: null, rules: null, busy: false };
  const api = {
    on: () => st.mode === 'door',
    fee: () => (st.mode === 'door' && st.quote ? st.quote.fee : 0),
    ready: () => st.mode === 'pickup' || (!!st.quote && detailsOk()),
    problem: () => (st.mode === 'door' && !st.quote ? 'Share your location to see the delivery fee' : st.mode === 'door' && !detailsOk() ? 'Enter name, mobile and address for delivery' : ''),
    payload: () => (st.mode === 'door' ? { name: val('dlName'), phone: val('dlPhone'), address: val('dlAddr'), lat: st.point.lat, lng: st.point.lng } : undefined),
    // Price breakdown rows for the summary and a short line for the price bar.
    rows: printTotal => st.mode === 'door' && st.quote
      ? [['Printing charges', rs(printTotal)], [`Doorstep delivery (${st.quote.km} km)`, rs(st.quote.fee)]]
      : [['Printing charges', rs(printTotal)], ['Collect from the shop', 'Free']],
    afterPaid() {
      if (st.mode !== 'door') return;
      const note = document.getElementById('ticketNote');
      if (note) note.textContent = 'Doorstep delivery booked. A DocuFast executive will bring it to you. Open the order page to track it and see your 4-digit delivery code.';
      const meta = document.getElementById('ticketMeta');
      if (meta && st.quote && !meta.textContent.includes('delivery')) meta.textContent += ` + ${rs(st.quote.fee)} delivery`;
      const tl = document.getElementById('trackLink'); if (tl && tl.getAttribute('href') !== '#') tl.style.display = 'block';
    },
  };
  function val(id) { const e = document.getElementById(id); return e ? e.value.trim() : ''; }
  function detailsOk() { return val('dlName').length >= 2 && val('dlPhone').replace(/\D/g, '').length >= 10 && val('dlAddr').length >= 8; }

  function paint() {
    if (!st.rules || !st.rules.available) { box.innerHTML = ''; st.mode = 'pickup'; return; }
    const r = st.rules;
    box.innerHTML = `
      <div class="fld-label" style="margin-top:2px;">How do you want it?</div>
      <div class="cards">
        <button type="button" class="ocard ${st.mode === 'pickup' ? 'active' : ''}" data-mode="pickup"><b>Collect from the shop</b><span>Printing charges only</span></button>
        <button type="button" class="ocard ${st.mode === 'door' ? 'active' : ''}" data-mode="door"><b>Doorstep delivery</b><span>₹${r.baseRupees} up to ${r.baseKm} km, then ₹${r.perKmRupees}/km</span></button>
      </div>
      <div id="dlForm" style="display:${st.mode === 'door' ? 'block' : 'none'};margin-top:10px;">
        <input class="dl-in" id="dlName" placeholder="Your name" autocomplete="name">
        <input class="dl-in" id="dlPhone" placeholder="Mobile number" inputmode="numeric" autocomplete="tel">
        <textarea class="dl-in" id="dlAddr" rows="2" placeholder="House no., street, area, landmark"></textarea>
        <button type="button" class="ghost" id="dlLoc" style="margin-top:8px;">📍 ${st.quote ? 'Location set · update' : 'Use my current location'}</button>
        <div class="note" id="dlMsg">${st.quote ? `About ${st.quote.km} km from the shop · delivery ${rs(st.quote.fee)}` : `${esc(r.town)} town only. A DocuFast executive collects it after printing.`}</div>
      </div>`;
    box.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { keep(); st.mode = b.dataset.mode; paint(); onChange(); });
    const loc = document.getElementById('dlLoc');
    if (loc) loc.onclick = locate;
    ['dlName', 'dlPhone', 'dlAddr'].forEach(id => { const e = document.getElementById(id); if (e) { e.value = saved[id] || ''; e.oninput = () => { saved[id] = e.value; onChange(); }; } });
  }
  const saved = {};
  function keep() { ['dlName', 'dlPhone', 'dlAddr'].forEach(id => { const e = document.getElementById(id); if (e) saved[id] = e.value; }); }

  function locate() {
    const msg = document.getElementById('dlMsg');
    if (!navigator.geolocation) { msg.textContent = 'Location is not available on this phone.'; return; }
    msg.textContent = 'Finding you…';
    navigator.geolocation.getCurrentPosition(async pos => {
      st.point = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      try {
        const res = await fetch('/api/delivery-quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shopSlug, ...st.point }) });
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || 'Delivery is not available to this location.');
        st.quote = j;
      } catch (e) { st.quote = null; keep(); paint(); document.getElementById('dlMsg').textContent = e.message; onChange(); return; }
      keep(); paint(); onChange();
    }, () => { msg.textContent = 'Please allow location so we can work out the distance and fee.'; }, { enableHighAccuracy: true, timeout: 15000 });
  }

  loadConfig().then(cfg => { st.rules = cfg.delivery || { available: false }; paint(); onChange(); });
  return api;
}
