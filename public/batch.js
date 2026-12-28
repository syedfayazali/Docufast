// Several files in one order. Picking two or more files switches the page into "batch" mode:
// every file is uploaded and page-counted on its own, gets its own colour / sides / copies, and
// the whole lot is paid once. The server prices everything again from the shop's own rates.
const MAX_FILES = 10;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initBatch(ctx) {
  const b = { active: false, items: [], seq: 0 };
  let can = { color: true, duplex: true };   // what the shop can print (set by app.js)
  let glossyOn = false;                      // the shop offers glossy photo paper
  b.setGlossy = (on) => { glossyOn = on; if (!on) b.items.forEach(i => { i.paper = 'plain'; }); };
  b.setAbilities = (c) => { can = c; b.items.forEach(i => { if (!can.color) i.colorMode = 'bw'; if (!can.duplex) i.duplex = false; }); };
  let ticketTimer = null;

  const list = () => b.items;
  const ready = () => b.items.filter(i => i.status === 'ready');
  const busy = () => b.items.some(i => i.status === 'queued' || i.status === 'uploading');
  const finOf = i => ctx.finishOf(i.pages, i.copies, i.duplex, i.paper || 'plain', i.finishing);
  const lineTotal = i => ctx.perPage(i.colorMode, i.duplex, i.paper || 'plain') * i.pages * i.copies + finOf(i).amount;
  const subtotal = () => ready().reduce((a, i) => a + lineTotal(i), 0);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---- start / add ----
  b.start = async function (files) {
    if (ctx.needConsent()) return;
    files = Array.from(files);
    if (!b.active) { b.items = []; b.active = true; }
    const room = MAX_FILES - b.items.length;
    if (files.length > room) ctx.setStatus(`Up to ${MAX_FILES} files per order — the first ${Math.max(room, 0)} were added.`, 'err');
    files = files.slice(0, Math.max(room, 0));
    for (const f of files) {
      b.items.push({ id: ++b.seq, file: f, name: f.name, status: 'queued', pct: 0, pages: 1, copies: 1,
        finishing: { spiral: false, laminate: false }, colorMode: can.color ? ctx.state.colorMode : 'bw', duplex: can.duplex && ctx.state.duplex === 'double' && ctx.state.paper !== 'glossy', paper: glossyOn ? ctx.state.paper : 'plain', error: '' });
    }
    document.body.classList.add('batch-mode');
    $('batchPanel').style.display = 'block';
    $('dropzone').classList.add('compact');
    render();
    pump();
  };
  b.reset = function () {
    if (!b.active) return;
    b.active = false; b.items = [];
    document.body.classList.remove('batch-mode');
    $('batchPanel').style.display = 'none';
    $('dropzone').classList.remove('compact');
    $('batchList').innerHTML = '';
    toggleSingleUi(true);
  };

  // At most three uploads at a time keeps a phone connection usable.
  let running = 0;
  function pump() {
    while (running < 3) {
      const next = b.items.find(i => i.status === 'queued');
      if (!next) break;
      next.status = 'uploading'; running++;
      uploadOne(next).catch(e => { next.status = 'error'; next.error = e.message || 'Upload failed'; })
        .finally(() => { running--; render(); pump(); });
    }
    render();
  }
  async function uploadOne(it) {
    let file = it.file;
    if (ctx.compressible.includes(file.type)) file = await ctx.compress(file);
    if (file.size > ctx.maxBytes) throw new Error(`Too large (${(file.size / 1048576).toFixed(1)}MB, max ${ctx.maxBytes / 1048576}MB)`);
    if (!(await ctx.privateUploads())) throw new Error('Secure upload is not available right now.');
    const { upload } = await import('https://esm.sh/@vercel/blob@2.8.2/client');
    const blob = await upload(file.name, file, {
      access: 'private', handleUploadUrl: '/api/blob-upload-token?private=1',
      onUploadProgress: ({ percentage }) => { it.pct = Math.round(percentage); renderRow(it); fillBtn(); },
    });
    it.blobUrl = blob.url; it.name = file.name;
    const res = await fetch('/api/detect-pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: file.name, blobUrl: blob.url }) });
    const d = await res.json().catch(() => ({}));
    if (d.problem) throw new Error(d.problem);
    it.pages = d.pages > 0 ? d.pages : 1;
    it.guessed = !(d.pages > 0);
    it.status = 'ready';
  }

  // ---- step 1 list ----
  function rowHtml(it) {
    const st = it.status === 'ready' ? `<span class="b-ok">${plural(it.pages, 'page')}${it.guessed ? ' (check count)' : ''}</span>`
      : it.status === 'error' ? `<span class="b-err">${esc(it.error)}</span>`
      : `<span class="b-wait">${it.status === 'queued' ? 'Waiting…' : 'Uploading ' + it.pct + '%'}</span>`;
    return `<div class="b-name">${esc(it.name)}</div><div class="b-st">${st}</div><button type="button" class="b-x" data-rm="${it.id}" aria-label="Remove ${esc(it.name)}">×</button>`;
  }
  function renderRow(it) {
    const el = document.querySelector(`#batchList [data-id="${it.id}"]`);
    if (el) el.innerHTML = rowHtml(it);
  }
  // Fill the Continue button with the overall progress of all files.
  function fillBtn() {
    if (!busy()) return;
    const t = b.items.length || 1;
    const done = b.items.reduce((a, i) => a + (i.status === 'ready' || i.status === 'error' ? 100 : i.status === 'queued' ? 0 : (i.pct || 0) * 0.85), 0);
    dfFill($('next1'), done / t);
  }
  function render() {
    if (!b.active) return;
    const box = $('batchList');
    box.innerHTML = b.items.map(it => `<div class="b-row" data-id="${it.id}">${rowHtml(it)}</div>`).join('');
    const n = ready().length;
    const nxt = $('next1');
    if (busy()) { nxt.disabled = true; nxt.textContent = `Uploading ${b.items.filter(i => i.status === 'ready' || i.status === 'error').length + 1} of ${b.items.length}…`; fillBtn(); }
    else {
      // The last upload just finished: finish the progress fill AND put the button back. (Before, the
      // fill finished but the button kept saying "Uploading 3 of 3…" and stayed off until something
      // else redrew the list.)
      if (nxt.classList.contains('filling')) dfFillDone(nxt);
      if (n === 0) { nxt.disabled = true; nxt.textContent = 'Add a file to continue'; }
      else { nxt.disabled = false; nxt.textContent = `Continue with ${plural(n, 'file')}`; }
    }
    $('batchAdd').style.display = b.items.length >= MAX_FILES ? 'none' : '';
    ctx.setStatus(n ? `${plural(n, 'file')} ready` + (b.items.some(i => i.status === 'error') ? ' — remove the ones that failed' : '') : '', n ? 'ok' : '');
    ctx.updatePrice();
  }
  document.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm && b.active) {
      b.items = b.items.filter(i => String(i.id) !== rm.dataset.rm);
      if (!b.items.length) { b.reset(); dfFill($('next1'), null); $('next1').disabled = true; $('next1').textContent = 'Choose a file to continue'; ctx.setStatus(''); return; }
      render();
    }
  });
  $('batchAdd').addEventListener('click', () => { if (!ctx.needConsent()) $('fileInput').click(); });

  // ---- step 2: per-file options ----
  function toggleSingleUi(show) {
    document.querySelectorAll('#step2 > .group-label, #step2 > .cards, #step2 > .stepper, #fileChip').forEach(el => { el.style.display = show ? '' : 'none'; });
    $('batchOpts').style.display = show ? 'none' : 'block';
  }
  b.enterOptions = function () {
    b.items = b.items.filter(i => i.status === 'ready');
    toggleSingleUi(false);
    renderOptions();
  };
  function renderOptions() {
    $('batchOpts').innerHTML =
      `<div class="b-all"><span>Set all files to</span>
         <button type="button" class="ghost" data-all="bw">Black &amp; white</button>
         <button type="button" class="ghost" data-all="color">Colour</button></div>` +
      b.items.map(it => `<div class="b-card" data-id="${it.id}">
        <div class="b-title">${esc(it.name)}<small>${plural(it.pages, 'page')}</small></div>
        <div class="b-ctl">
          <label>Colour<select data-k="colorMode"><option value="bw"${it.colorMode === 'bw' ? ' selected' : ''}>Black &amp; white</option><option value="color"${it.colorMode === 'color' ? ' selected' : ''}${can.color ? '' : ' disabled'}>Colour${can.color ? '' : ' (not at this shop)'}</option></select></label>
          <label>Sides<select data-k="duplex"><option value="0"${it.duplex ? '' : ' selected'}>Single-sided</option><option value="1"${it.duplex ? ' selected' : ''}${can.duplex && it.paper !== 'glossy' ? '' : ' disabled'}>Double-sided${can.duplex ? '' : ' (not at this shop)'}</option></select></label>${glossyOn ? `
          <label>Paper<select data-k="paper"><option value="plain"${it.paper === 'glossy' ? '' : ' selected'}>Normal</option><option value="glossy"${it.paper === 'glossy' ? ' selected' : ''}>Glossy photo</option></select></label>` : ''}
          ${ctx.prices().spiral ? `<label class="b-fin"><input type="checkbox" data-k="spiral"${it.finishing?.spiral ? ' checked' : ''}> Spiral binding</label>` : ''}${ctx.prices().laminate ? `<label class="b-fin"><input type="checkbox" data-k="laminate"${it.finishing?.laminate ? ' checked' : ''}> Lamination</label>` : ''}
          <label>Copies<span class="b-step"><button type="button" data-cp="-1">−</button><input type="number" min="1" max="500" value="${it.copies}" data-k="copies" inputmode="numeric"><button type="button" data-cp="1">+</button></span></label>
        </div>
        <div class="b-line" data-line>${ctx.rs(lineTotal(it))}</div>
      </div>`).join('');
  }
  $('batchOpts').addEventListener('click', e => {
    const all = e.target.closest('[data-all]');
    if (all) { if (all.dataset.all === 'color' && !can.color) return; b.items.forEach(i => { i.colorMode = all.dataset.all; }); renderOptions(); ctx.updatePrice(); return; }
    const cp = e.target.closest('[data-cp]');
    if (cp) {
      const it = b.items.find(i => String(i.id) === cp.closest('.b-card').dataset.id);
      it.copies = Math.min(500, Math.max(1, it.copies + Number(cp.dataset.cp)));
      cp.parentElement.querySelector('input').value = it.copies; refreshLine(it); ctx.updatePrice();
    }
  });
  $('batchOpts').addEventListener('input', e => {
    const k = e.target.dataset.k; if (!k) return;
    const it = b.items.find(i => String(i.id) === e.target.closest('.b-card').dataset.id);
    if (k === 'copies') it.copies = Math.min(500, Math.max(1, parseInt(e.target.value, 10) || 1));
    else if (k === 'duplex') it.duplex = e.target.value === '1';
    else if (k === 'spiral' || k === 'laminate') it.finishing = { ...(it.finishing || {}), [k]: e.target.checked };
    else if (k === 'paper') { it.paper = e.target.value === 'glossy' ? 'glossy' : 'plain'; if (it.paper === 'glossy') it.duplex = false; renderOptions(); }
    else it.colorMode = e.target.value;
    refreshLine(it); ctx.updatePrice();
  });
  function refreshLine(it) {
    const el = document.querySelector(`#batchOpts [data-id="${it.id}"] [data-line]`);
    if (el) el.textContent = ctx.rs(lineTotal(it));
  }

  // ---- price + review ----
  b.payload = () => ready().map(i => ({ filename: i.name, blobUrl: i.blobUrl, pages: i.pages, copies: i.copies, colorMode: i.colorMode, duplex: i.duplex, paper: i.paper === 'glossy' ? 'glossy' : undefined, finishing: i.finishing && (i.finishing.spiral || i.finishing.laminate) ? i.finishing : undefined }));
  b.totals = function () {
    const discount = ctx.state.coupon ? ctx.state.coupon.discount : 0;
    return { subtotal: subtotal(), discount, total: subtotal() - discount, files: ready().length };
  };
  b.paintPrice = function () {
    const t = b.totals();
    const dFee = ctx.delivery ? ctx.delivery.fee() : 0;
    $('amountLabel').textContent = '₹' + ((t.total + dFee) / 100).toFixed(2);
    const pg = ready().reduce((a, i) => a + i.pages * i.copies, 0);
    $('priceSub').textContent = `${plural(t.files, 'file')} · ${plural(pg, 'sheet side')}` + (t.discount ? ` − ${ctx.rs(t.discount)} coupon` : '') + (dFee ? ` + ${ctx.rs(dFee)} delivery` : '');
    const sum = $('summary');
    if (sum) {
      const rows = ready().map(i => [i.name, `${i.pages}p × ${i.copies} · ${i.colorMode === 'color' ? 'Colour' : 'B&W'}${i.duplex ? ' · 2-sided' : ''}${finOf(i).books ? ` · spiral ×${finOf(i).books}` : ''}${finOf(i).sheets ? ` · laminate ×${finOf(i).sheets}` : ''} · ${ctx.rs(lineTotal(i))}`]);
      if (t.discount) rows.push(['Coupon ' + ctx.state.coupon.code, '− ' + ctx.rs(t.discount)]);
      if (ctx.delivery) rows.push(...ctx.delivery.rows(t.total));
      rows.push(['Total to pay', '₹' + ((t.total + dFee) / 100).toFixed(2)]);
      sum.innerHTML = rows.map(() => '<div class="row"><span></span><span></span></div>').join('');
      sum.querySelectorAll('.row').forEach((row, i) => { row.children[0].textContent = rows[i][0]; row.children[1].textContent = rows[i][1]; if (i === rows.length - 1) row.classList.add('total'); });
    }
    const dOk = !ctx.delivery || ctx.delivery.ready();
    $('payBtn').disabled = !t.files || busy() || !dOk;
    if (t.files && !dOk) $('payBtn').textContent = ctx.delivery.problem(); else if (!$('payBtn').textContent.includes('…')) $('payBtn').textContent = ctx.payLabel();
    if (window.dfSyncCounter) window.dfSyncCounter(t.total);
  };

  // ---- pay ----
  b.pay = async function (mode) {
    const payBtn = $('payBtn');
    const counterBtn = $('counterBtn');
    payBtn.disabled = true; if (counterBtn) counterBtn.disabled = true;
    if (mode === 'counter' && counterBtn) counterBtn.textContent = 'Placing order…'; else payBtn.textContent = 'Creating order…';
    const reset = () => (window.dfResetPay ? window.dfResetPay() : (payBtn.disabled = false, payBtn.textContent = ctx.payLabel()));
    let data;
    try {
      const res = await fetch('/api/jobs/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        items: b.payload(), shopSlug: ctx.shopSlug, consent: ctx.consentChk.checked,
        couponCode: ctx.state.coupon ? ctx.state.coupon.code : undefined,
        accountCode: ctx.state.account ? ctx.state.account.code : undefined,
        appRef: ctx.appRef,
        delivery: ctx.delivery ? ctx.delivery.payload() : undefined,
        testMode: document.querySelector('.test-banner') ? true : undefined,
      }) });
      data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create the order');
      data.jobs.forEach(j => ctx.rememberDeleteToken(j.code, data.tokens[j.code]));
    } catch (err) { alert(err.message); reset(); return; }

    if (mode === 'counter' && !data.accountBilled && window.dfHoldAtCounter) {
      try {
        const d = await window.dfHoldAtCounter(data.jobs.map(j => j.code), data.tokens);
        return b.ticket(d.jobs);
      } catch (err) { alert(err.message); reset(); return; }
    }
    if (data.testPaid) return b.ticket(data.jobs);
    if (data.accountBilled) return b.ticket(data.jobs.map(j => ({ ...j, status: 'paid' })));
    if (data.razorpayEnabled) return razorpay(data);
    payBtn.textContent = 'Confirming (mock)…';
    for (const j of data.jobs) await fetch(`/api/jobs/${j.code}/pay`, { method: 'POST' });
    b.ticket(data.jobs.map(j => ({ ...j, status: 'paid' })));
  };
  function razorpay(data) {
    const payBtn = $('payBtn');
    const rzp = new window.Razorpay({
      key: data.razorpayKeyId, amount: data.amount, currency: 'INR', name: 'DocuFast India', webview_intent: true,
      description: `Print order — ${plural(data.jobs.length, 'file')}`, order_id: data.razorpayOrderId,
      handler: async response => {
        try { window.DFNative && DFNative.closePayWindow && DFNative.closePayWindow(); } catch (e) { /* not in the app */ }
        payBtn.textContent = 'Verifying payment…';
        try {
          const r = await fetch('/api/verify-payment', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(response) });
          const v = await r.json();
          if (!r.ok) throw new Error(v.error || 'Payment verification failed');
          b.ticket(v.jobs || data.jobs);
        } catch (err) {
          alert('Payment received but verification failed: ' + err.message + '\nPlease contact us with your payment ID: ' + response.razorpay_payment_id);
          window.dfResetPay ? window.dfResetPay() : (payBtn.disabled = false, payBtn.textContent = ctx.payLabel());
        }
      },
      theme: { color: '#0A2E6E' },
      modal: { ondismiss: () => { window.dfResetPay ? window.dfResetPay() : (payBtn.disabled = false, payBtn.textContent = ctx.payLabel()); } },
    });
    rzp.on('payment.failed', r => { alert('Payment failed: ' + r.error.description + '\nPlease try again.'); window.dfResetPay ? window.dfResetPay() : (payBtn.disabled = false, payBtn.textContent = ctx.payLabel()); });
    rzp.open();
  }

  // ---- ticket ----
  b.ticket = function (jobs) {
    jobs.forEach(j => ctx.rememberOrder({ code: j.code, filename: j.filename }));
    $('uploadCard').style.display = 'none';
    $('ticketCard').style.display = 'block';
    document.querySelector('#ticketCard .stub').style.display = 'none';
    $('trackLink').style.display = 'none';
    const box = $('batchTickets'); box.style.display = 'block';
    const total = jobs.reduce((a, j) => a + (j.amount || 0), 0);
    const atCounter = jobs.some(j => j.status === 'on_hold' || j.payAtCounter);
    $('ticketNote').textContent = atCounter
      ? `${plural(jobs.length, 'file')} · pay ₹${(total / 100).toFixed(2)} at the counter by cash or UPI. Show any one code below and the shop prints all files. Not collected in 24 hours? The order is cancelled and the files deleted.`
      : `${plural(jobs.length, 'file')} · ₹${(total / 100).toFixed(2)} printing paid. Each file has its own code — show a code at the counter if asked.`;
    if (ctx.delivery && ctx.delivery.on()) $('ticketNote').textContent += ' Doorstep delivery is booked: open a code below to track it and see your 4-digit delivery code.';
    const view = {}; jobs.forEach(j => { view[j.code] = j; });
    const paint = () => {
      box.innerHTML = jobs.map(j => {
        const v = view[j.code] || j;
        const done = v.status === 'printed';
        const bad = v.status === 'paid' && v.printError;
        const held = v.status === 'on_hold';
        return `<a class="b-tix" href="/status.html?code=${encodeURIComponent(j.code)}"><div><b>${esc(j.filename)}</b><small>${plural(j.pages, 'page')} × ${plural(j.copies, 'copy').replace('copys', 'copies')}</small></div><div class="b-code">${esc(j.code)}</div><div class="b-state ${done ? 'ok' : bad ? 'bad' : ''}">${done ? '✓ Printed' : bad ? 'Problem — see counter' : held ? 'Prints when you arrive' : 'Printing soon'}</div></a>`;
      }).join('');
      const all = jobs.every(j => (view[j.code] || j).status === 'printed');
      const anyHeld = jobs.some(j => (view[j.code] || j).status === 'on_hold');
      const pwBox = document.getElementById('printWait');
      if (anyHeld) {
        if (pwBox) pwBox.style.display = 'none';
        $('statusPill').textContent = 'Pay at counter'; $('statusPill').className = 'status-pill hold';
        return false;
      }
      if (pwBox) pwBox.style.display = '';
      if (window.dfTicketWait) {
        const sheets = jobs.reduce((a, j) => a + (j.pages || 1) * (j.copies || 1), 0);
        const w = window.dfTicketWait(jobs.map(j => j.code).join('-'), sheets);
        const anyBad = jobs.some(j => { const v = view[j.code] || j; return v.status === 'paid' && v.printError; });
        w.set(all ? 'done' : anyBad ? 'error' : jobs.some(j => (view[j.code] || j).status === 'printed' || (view[j.code] || j).printAttempts > 0) ? 'printing' : 'waiting');
      }
      const pill = $('statusPill');
      pill.textContent = all ? '✓ All printed' : 'Paid — printing soon';
      pill.className = 'status-pill ' + (all ? 'printed' : 'paid');
      if (all && !document.getElementById('rateLink')) {
        const a = document.createElement('a');
        a.id = 'rateLink'; a.className = 'ghost'; a.href = '/status.html?code=' + encodeURIComponent(jobs[0].code) + '#review';
        a.style.cssText = 'display:block;text-align:center;text-decoration:none;border-color:#F5C451;background:#FFF8E6;';
        a.textContent = '★ Rate this shop';
        box.insertAdjacentElement('afterend', a);
      }
      return all;
    };
    paint();
    let tries = 0;
    clearInterval(ticketTimer);
    ticketTimer = setInterval(async () => {
      if (++tries > 240) return clearInterval(ticketTimer);
      for (const j of jobs) {
        const cur = view[j.code] || j;
        if (cur.status === 'printed') continue;
        try { const r = await fetch(`/api/jobs/${j.code}`); const d = await r.json(); if (r.ok) view[j.code] = { ...j, ...d.job }; } catch { /* retry next tick */ }
      }
      if (paint()) clearInterval(ticketTimer);
    }, 5000);
  };

  return b;
}
