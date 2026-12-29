// Thin line icons (1.5px stroke, inherit colour). Usage: <i class="ic" data-ic="lock"></i>
(function () {
  var P = {
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    zap: '<path d="M13 3 5 13.5h6L10.5 21 19 10h-6.2z"/>',
    pin: '<path d="M12 21s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0c0 5.4 6.5 11 6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
    upload: '<path d="M12 16V4.5M7.5 9 12 4.5 16.5 9"/><path d="M5 15v2.5A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5V15"/>',
    file: '<path d="M14 3.5H8A2.5 2.5 0 0 0 5.5 6v12A2.5 2.5 0 0 0 8 20.5h8a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3.5V8h4.5"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6"/>',
    image: '<rect x="4" y="5" width="16" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17 4.5-4.2 3.3 3 2.7-2.3 4.5 3.5"/>',
    user: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
    idcard: '<rect x="3.5" y="6" width="17" height="12" rx="2.5"/><circle cx="8.6" cy="11" r="1.7"/><path d="M6 15.5c.4-1.5 1.5-2.2 2.6-2.2s2.2.7 2.6 2.2M14 10h4M14 13h3"/>',
    book: '<path d="M6.5 4.5h10A1.5 1.5 0 0 1 18 6v12.5a1 1 0 0 1-1 1H7a2 2 0 0 1-2-2V6a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="11.5" cy="10" r="2.2"/><path d="M8.5 15.5h6"/>',
    camera: '<path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.3-2h5.4l1.3 2h2a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.3"/>',
    phone: '<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M9 9.5a4.5 4.5 0 0 1 6 0"/><path d="M10.6 11.6a2 2 0 0 1 2.8 0"/>',
    monitor: '<rect x="2.5" y="3.5" width="19" height="13" rx="2"/><path d="M8 20.5h8"/><path d="M12 16.5v4"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    pause: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    shield: '<path d="M12 3.5 19 6v5.5c0 4.4-3 7.7-7 9-4-1.3-7-4.6-7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    printer: '<path d="M7 9V4.5h10V9"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14.5h10V20H7z"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    bellOff: '<path d="M6 16.5V11a6 6 0 0 1 9.5-4.8M18 11v5.5l1.5 1.5h-15"/><path d="M10 20.5a2 2 0 0 0 4 0M4 4l16 16"/>',
    store: '<path d="M4 9.5 5.5 4h13L20 9.5"/><path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0"/><path d="M5.5 12v8h13v-8"/>',
    shield: '<path d="M12 3.5 5 6v5.5c0 4.2 2.9 7.2 7 9 4.1-1.8 7-4.8 7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6"/><path d="M12 17h.01"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    play: '<path d="M8.5 5.5v13l10.5-6.5z" fill="currentColor"/>',
    arrowLeft: '<path d="M19 12H5M10.5 6.5 5 12l5.5 5.5"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5A2 2 0 0 0 13.5 4.5h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    download: '<path d="M12 4.5V16M7.5 11.5 12 16l4.5-4.5"/><path d="M5 17v1.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V17"/>',
    receipt: '<path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2z"/><path d="M9 8.5h6M9 12h6"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/>',
    key: '<circle cx="8" cy="15" r="3.5"/><path d="m10.5 12.5 8-8M15.5 7.5l2.5 2.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M4 12h16"/>',
    refresh: '<path d="M19 8a7.5 7.5 0 0 0-13.5-1.5M5 3.5v3h3M5 16a7.5 7.5 0 0 0 13.5 1.5M19 20.5v-3h-3"/>',
    tag: '<path d="M4 12.2V5.5A1.5 1.5 0 0 1 5.5 4h6.7l7.3 7.3a1.5 1.5 0 0 1 0 2.1l-6.1 6.1a1.5 1.5 0 0 1-2.1 0z"/><circle cx="8.5" cy="8.5" r="1.2"/>',
    briefcase: '<rect x="4" y="7.5" width="16" height="11.5" rx="2.5"/><path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M4 13h16"/>',
    handshake: '<path d="M3.5 11.5 8 7l4 2.5 4-2.5 4.5 4.5-3 3-3.5-1-2 3-3-.5-3-2.5z"/>',
    chart: '<path d="M4.5 19.5h15M7.5 16v-4M12 16V7.5M16.5 16v-6.5"/>',
    list: '<path d="M8.5 7h11M8.5 12h11M8.5 17h11"/><circle cx="4.8" cy="7" r=".6"/><circle cx="4.8" cy="12" r=".6"/><circle cx="4.8" cy="17" r=".6"/>',
    logout: '<path d="M14 4.5H7A2.5 2.5 0 0 0 4.5 7v10A2.5 2.5 0 0 0 7 19.5h7M10.5 12h9M16.5 8.5 20 12l-3.5 3.5"/>',
    truck: '<path d="M3.5 6.5h10v9h-10z"/><path d="M13.5 9.5h3.6l3.4 3.5v2.5h-7"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
    wallet: '<path d="M4.5 7.5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z"/><path d="M4.5 7.5 15 4.5v3"/><circle cx="15.8" cy="13.5" r="1.1"/>',
    more: '<circle cx="6" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18" cy="12" r="1.3"/>',
    qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2.5v2.5H14zM18 18h2M17.5 14v1M20 14v1"/>'
  };
  function paint(root) {
    (root || document).querySelectorAll('i.ic[data-ic]:not([data-done])').forEach(function (el) {
      var p = P[el.getAttribute('data-ic')]; if (!p) return;
      el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
      el.setAttribute('data-done', '1');
    });
  }
  window.dfIcons = paint;
  // The payment window's script loads in the background (async), so pages open without waiting for it.
  // Before opening a payment, wait for it (up to 15 s), adding it again if it failed to load.
  window.dfRazorpay = function () {
    if (window.Razorpay) return Promise.resolve(true);
    return new Promise(function (ok) {
      var src = 'https://checkout.razorpay.com/v1/checkout.js';
      var s = document.querySelector('script[src="' + src + '"]');
      if (!s || s.dataset.failed) { s = document.createElement('script'); s.src = src; s.async = true; document.head.appendChild(s); }
      var done = false, finish = function () { if (!done) { done = true; ok(!!window.Razorpay); } };
      s.addEventListener('load', finish); s.addEventListener('error', function () { s.dataset.failed = '1'; finish(); });
      setTimeout(finish, 15000);
      var t = setInterval(function () { if (window.Razorpay) { clearInterval(t); finish(); } }, 200);
      setTimeout(function () { clearInterval(t); }, 15500);
    });
  };
  // "9:00 AM", "9:00 AM tomorrow", "9:00 AM Friday" (India time): when an order made while the shop
  // was closed or paused will print.
  window.dfHoldAt = function (iso) {
    var d = new Date(new Date(iso).getTime() + 30000); if (isNaN(d)) return '';
    var day = function (ms) { return Math.floor((ms + 19800000) / 86400000); };
    var diff = day(d.getTime()) - day(Date.now());
    var t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).toUpperCase();
    return diff <= 0 ? t : diff === 1 ? t + ' tomorrow' : t + ' ' + d.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' });
  };
  window.dfIcon = function (n, cls) { return '<i class="ic ' + (cls || '') + '" data-ic="' + n + '"></i>'; };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { paint(); });
  else paint();
  new MutationObserver(function () { paint(); }).observe(document.documentElement, { childList: true, subtree: true });
})();

// ---- Button that fills while work is going on ----
// dfFill(btn, 0..100) fills from the left; dfFill(btn, 'indet') shows moving
// stripes when we cannot tell how far along we are; dfFill(btn, null) clears.
(function () {
  window.dfFill = function (btn, v) {
    if (!btn) return;
    if (btn._creep) { clearInterval(btn._creep); btn._creep = null; }
    if (v == null) { btn.classList.remove('filling', 'indet'); btn.style.removeProperty('--fill'); return; }
    btn.classList.add('filling');
    if (v === 'indet') { btn.classList.add('indet'); btn.style.setProperty('--fill', '100%'); return; }
    btn.classList.remove('indet');
    btn.style.setProperty('--fill', Math.max(3, Math.min(100, v)) + '%');
  };
  // Creep slowly towards `to` (never reaching it) for steps of unknown length.
  window.dfCreep = function (btn, from, to) {
    window.dfFill(btn, from);
    var cur = from;
    btn._creep = setInterval(function () {
      cur += (to - cur) * 0.08;
      btn.style.setProperty('--fill', cur.toFixed(1) + '%');
    }, 250);
  };
  // Finish: jump to 100%, then clear once the bar has visibly completed.
  window.dfFillDone = function (btn) {
    window.dfFill(btn, 100);
    setTimeout(function () { if (btn.style.getPropertyValue('--fill') === '100%') window.dfFill(btn, null); }, 550);
  };
})();

// ---- "Printing soon" panel: printer animation + countdown ----
// dfPrintWait(box, {key, pages}).set('waiting'|'printing'|'done'|'error')
(function () {
  function fmt(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  window.dfPrintWait = function (box, o) {
    o = o || {};
    // Rough estimate: ~12s to reach the printer + 3s a sheet (+20s per order ahead), capped at 5 minutes.
    var total = Math.min(300, 12 + 3 * Math.max(1, o.pages || 1) + 20 * (o.ahead || 0));
    var sk = 'df_pw_' + (o.key || 'x'), start;
    try { start = +sessionStorage.getItem(sk); if (!start) { start = Date.now(); sessionStorage.setItem(sk, start); } } catch (e) { start = Date.now(); }
    box.className = 'pwait';
    box.innerHTML =
      '<div class="pw-art" aria-hidden="true"><svg viewBox="0 0 96 80">' +
      '<rect class="pw-paper-in" x="30" y="6" width="36" height="22" rx="2"/>' +
      '<rect class="pw-body" x="10" y="24" width="76" height="32" rx="7"/>' +
      '<circle class="pw-led" cx="74" cy="34" r="3"/>' +
      '<rect class="pw-slot" x="24" y="48" width="48" height="4" rx="2"/>' +
      '<g class="pw-sheet"><rect x="28" y="50" width="40" height="26" rx="2"/><path d="M34 58h28M34 64h22M34 70h25"/></g>' +
      '<path class="pw-tick" d="M36 64l8 8 16-17"/>' +
      '</svg></div>' +
      '<div class="pw-text"><b class="pw-title"></b><span class="pw-sub"></span>' +
      '<div class="pw-bar" role="progressbar" aria-label="Time left"><i></i></div>' +
      (o.steps === false ? '' : '<ol class="pw-steps"><li data-s="paid">Paid</li><li data-s="printing">Printing</li><li data-s="done">Ready</li></ol>') + '</div>';
    var title = box.querySelector('.pw-title'), sub = box.querySelector('.pw-sub'), bar = box.querySelector('.pw-bar i');
    var stage = 'waiting', timer = null, laterAt = '';
    function steps() {
      var order = { waiting: 1, offline: 1, later: 1, printing: 1, done: 3, error: 1 }[stage];
      box.querySelectorAll('.pw-steps li').forEach(function (li, i) { li.className = i < order ? 'on' : (i === order ? 'now' : ''); });
    }
    function tick() {
      if (stage === 'done' || stage === 'error') return;
      if (stage === 'offline' || stage === 'later') {
        title.textContent = stage === 'later' ? 'Prints when the shop is back' : 'Waiting for the shop';
        sub.textContent = stage === 'later' ? 'The shop is closed or busy right now. Your order is paid and safe' + (laterAt ? '; it prints by itself at ' + laterAt + '.' : '; it prints by itself when the shop is back.')
          : 'The shop\u2019s printer is offline right now. Your order is paid and safe; it prints as soon as it is back.';
        box.classList.add('pw-late'); return;
      }
      var left = total - (Date.now() - start) / 1000;
      bar.style.width = Math.max(0, left / total * 100) + '%';
      if (left > 0) {
        title.textContent = stage === 'printing' ? 'Printing now' : 'Printing soon';
        sub.textContent = 'About ' + fmt(left) + ' left';
      } else if (left > -90) {
        title.textContent = 'Almost there';
        sub.textContent = 'The printer is finishing up…';
      } else {
        title.textContent = 'Waiting for the printer';
        sub.textContent = 'Taking longer than usual. Your order is paid and safe; it prints as soon as the shop’s printer is ready.';
      }
      box.classList.toggle('pw-late', left <= 0);
    }
    var api = {
      set: function (s, at) {
        if (s === 'later') laterAt = at || '';   // ordered while the shop was closed or paused: when it prints
        if (s === stage && timer) return api;
        stage = s;
        box.classList.remove('pw-done', 'pw-error');
        if (s === 'done') {
          box.classList.add('pw-done'); clearInterval(timer); timer = null;
          title.textContent = 'Printed'; sub.textContent = 'Collect it from the counter.'; bar.style.width = '0%';
          try { sessionStorage.removeItem(sk); } catch (e) {}
        } else if (s === 'error') {
          box.classList.add('pw-error'); clearInterval(timer); timer = null;
          title.textContent = 'Printing problem'; sub.textContent = 'Your payment is safe. Please show your code at the counter.';
        } else if (!timer) { tick(); timer = setInterval(tick, 1000); }
        steps(); tick();
        return api;
      },
      stop: function () { clearInterval(timer); timer = null; },
    };
    return api;
  };
})();

// ---- Shown inside the DocuFast India app ----
// The app opens these pages in a frame with ?embed=1. We hide our own header (the app has one),
// keep links inside the frame, and tell the app when an order is paid so it can refresh My Orders.
(function () {
  var embedded = false;
  try {
    if (/[?&]embed=1\b/.test(location.search)) sessionStorage.setItem('df_embed', '1');
    embedded = sessionStorage.getItem('df_embed') === '1' && window.parent !== window;
  } catch (e) {}
  if (!embedded) { document.documentElement.classList.remove('df-embed'); return; }
  document.documentElement.classList.add('df-embed');
  window.dfEmbedded = true;
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var u;
    try { u = new URL(a.getAttribute('href'), location.href); } catch (err) { return; }
    if (u.origin !== location.origin) return;           // maps, WhatsApp etc. open outside as before
    if (!u.searchParams.has('embed')) { u.searchParams.set('embed', '1'); a.setAttribute('href', u.pathname + u.search + u.hash); }
    if (a.target === '_blank') a.removeAttribute('target');
  }, true);
  // Only ever talk to the DocuFast app, never to whoever else might frame the page.
  var APP = ['https://app.docufastindia.com', 'https://docufast-app.vercel.app', 'http://localhost:5173'];
  var parentOrigin = '';
  try { parentOrigin = (location.ancestorOrigins && location.ancestorOrigins[0]) || new URL(document.referrer).origin; } catch (e) {}
  window.dfInApp = APP.indexOf(parentOrigin) >= 0;
  window.dfTellApp = function (msg) {
    if (APP.indexOf(parentOrigin) < 0) return;
    try { window.parent.postMessage(Object.assign({ source: 'docufast-print' }, msg), parentOrigin); } catch (e) {}
  };
  // Files the customer shared to the DocuFast app from their gallery ("Share -> DocuFast").
  // Only the DocuFast app may hand files in; the print page treats them like files picked by hand.
  window.addEventListener('message', function (e) {
    if (APP.indexOf(e.origin) < 0 || e.source !== window.parent) return;
    var d = e.data || {};
    if (d.source !== 'docufast-app' || d.type !== 'files' || !Array.isArray(d.files)) return;
    var files = d.files.filter(function (f) { return f instanceof Blob; }).slice(0, 10);
    if (files.length) window.dispatchEvent(new CustomEvent('df-app-files', { detail: files }));
  });
})();
