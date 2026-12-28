// DF Shop: shop timing. Hours for each day, breaks, holidays, what happens to orders while closed,
// last order time, and Pause new orders. The server works out Open / Busy / Closed
// (lib/shops/timing.js) and the DocuFast app, the WhatsApp bot, the print website and the PC app
// all read the same answer, so a change here shows everywhere at once.
//
// Every change saves by itself. "Saved" is shown only after the server has stored it and sent back
// the new status; if saving fails the screen goes back to what is really stored and says why.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const H = () => (typeof authHeaders === 'function' ? authHeaders() : {});
  const ask = (m, o) => (window.dfConfirm ? window.dfConfirm(m, o) : Promise.resolve(window.confirm(m)));
  const icons = (el) => { if (window.dfIcons) window.dfIcons(el); };
  if (!$('tmWeek')) return;

  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];   // shown Monday first
  const SHORT = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  const LONG = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  const JS_DAY = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const IST = 5.5 * 3600000;
  const todayKey = () => JS_DAY[new Date(Date.now() + IST).getUTCDay()];
  const todayIso = () => new Date(Date.now() + IST).toISOString().slice(0, 10);

  let timing = null, status = null, saving = false;
  const blank = () => ({ week: Object.fromEntries(DAYS.map((k) => [k, null])), holidays: [], afterHours: 'queue', lastOrder: 0 });

  // "09:00" -> "9:00 AM"
  const t12 = (t) => {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    if (h === 24 || (h === 0 && m === 0 && t === '24:00')) return '12:00 AM';
    return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const range = (d) => (d.open === '00:00' && d.close === '24:00' ? 'Open 24 hours' : `${t12(d.open)} – ${d.close === '24:00' || d.close === '00:00' ? 'midnight' : t12(d.close)}`);
  // ISO time -> "9:00 AM", "9:00 AM tomorrow", "9:00 AM Friday" (India time)
  function when(iso) {
    const d = new Date(new Date(iso).getTime() + 30000); if (isNaN(d)) return '';   // round to the minute, like the server
    const day = (ms) => Math.floor((ms + IST) / 86400000);
    const diff = day(d.getTime()) - day(Date.now());
    const ist = new Date(d.getTime() + IST);
    const tm = `${(ist.getUTCHours() % 12) || 12}:${String(ist.getUTCMinutes()).padStart(2, '0')} ${ist.getUTCHours() < 12 ? 'AM' : 'PM'}`;
    if (diff <= 0) return tm;
    if (diff === 1) return tm + ' tomorrow';
    if (diff < 7) return tm + ' ' + LONG[JS_DAY[ist.getUTCDay()]];
    return tm + ' ' + ist.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  // ---------------------------------------------------------------- status (top of Settings, timing page, badge)
  const LOOK = {
    open: { dot: 'ok', title: 'Open · taking orders', pill: 'Taking orders' },
    last: { dot: 'warn', title: 'Last orders taken', pill: 'Closing' },
    busy: { dot: 'warn', title: 'Paused · new orders wait', pill: 'Paused' },
    break: { dot: 'warn', title: 'On a break', pill: 'Break' },
    closed: { dot: 'off', title: 'Closed', pill: 'Closed' },
    holiday: { dot: 'off', title: 'Closed today', pill: 'Holiday' },
  };
  function paintStatus() {
    if (!status) return;
    const look = LOOK[status.state] || LOOK.open;
    const paused = status.state === 'busy';
    const sub = status.known === false ? 'No hours set yet. Customers can order any time.' : (status.label || '');
    // Settings home
    $('tmNow').hidden = false;
    $('tmNow').dataset.state = look.dot;
    $('tmNowTitle').textContent = paused && status.afterHours === 'refuse' ? 'Paused · not taking orders' : look.title;
    $('tmNowSub').textContent = sub;
    $('tmNowBtn').querySelector('span').textContent = paused ? 'Resume' : 'Pause';
    $('tmNowBtn').classList.toggle('resume', paused);
    $('tmNowBtn').hidden = !(paused || status.state === 'open' || status.state === 'last');
    // Settings list badge
    const b = $('tmBadge'); b.hidden = false; b.textContent = look.pill; b.className = 'tm-badge ' + look.dot;
    // Timing page
    $('tmStTitle').textContent = status.state === 'open' ? 'Open now' : look.title;
    $('tmStSub').textContent = sub;
    $('tmStPill').textContent = look.pill; $('tmStPill').className = 'tm-pill ' + look.dot;
    $('tmStIc').className = 'tm-status-ic ' + look.dot;
    $('tmPauseBox').hidden = paused || !(status.state === 'open' || status.state === 'last');
    $('tmResumeBox').hidden = !paused;
    if (paused) $('tmResume').textContent = status.pausedUntil ? `Resume now (paused till ${when(status.pausedUntil)})` : 'Resume orders now';
    $('tmPauseRule').textContent = (timing && timing.afterHours === 'refuse') ? 'are turned away until you are back' : 'wait and print when you are back';
  }

  // ---------------------------------------------------------------- weekly hours
  function paintWeek() {
    const t = timing || blank();
    const tk = todayKey();
    $('tmWeek').innerHTML = DAYS.map((k) => {
      const d = t.week[k];
      return `<button type="button" class="tm-day${d ? '' : ' off'}" data-day="${k}">
        <span class="tm-day-name">${SHORT[k]}</span>
        <span class="tm-day-h"><b>${d ? range(d) : 'Closed'}</b>${d && d.breakFrom ? `<small>Break ${t12(d.breakFrom)} – ${t12(d.breakTo)}</small>` : ''}</span>
        ${k === tk ? '<em class="tm-today">TODAY</em>' : ''}<i class="ic tm-edit" data-ic="edit"></i></button>`;
    }).join('');
    icons($('tmWeek'));
    $('tmWeek').querySelectorAll('[data-day]').forEach((b) => b.onclick = () => openSheet(b.dataset.day));
    // one line on the profile page and the holidays link
    const lines = DAYS.filter((k) => t.week[k]).length;
    $('tmProfileLine').textContent = !timing ? 'Not set yet. Set your hours so customers know when you are open.' : lines === 7 ? 'Open every day' : `Open ${lines} days a week`;
    const next = (t.holidays || []).find((h) => h.date >= todayIso());
    $('tmHolLine').textContent = next ? `Next: ${next.name}, ${new Date(next.date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })} · ${next.open ? range(next) : 'closed'}` : 'Festivals, short days, last order time';
  }

  // ---------------------------------------------------------------- one day (bottom sheet)
  let sheetDay = null;
  function openSheet(day, copyAll = false) {
    const t = timing || blank();
    const d = t.week[day];
    sheetDay = day;
    $('tmSheetTitle').textContent = copyAll ? 'Every day' : LONG[day];
    $('tmDayOpen').checked = copyAll ? true : !!d;
    $('tmDayFrom').value = d ? d.open : '09:00';
    $('tmDayTo').value = d ? (d.close === '24:00' ? '23:59' : d.close) : '21:00';
    $('tmBreakOn').checked = !!(d && d.breakFrom);
    $('tmBreakFrom').value = d && d.breakFrom ? d.breakFrom : '13:30';
    $('tmBreakTo').value = d && d.breakTo ? d.breakTo : '14:30';
    $('tmDayCopy').innerHTML = DAYS.map((k) => `<button type="button" data-k="${k}" class="${k === day || copyAll ? 'on' : ''}" ${k === day && !copyAll ? 'disabled' : ''} aria-pressed="${k === day || copyAll}">${SHORT[k].slice(0, 2)}</button>`).join('');
    $('tmDayCopy').querySelectorAll('button:not([disabled])').forEach((b) => b.onclick = () => { b.classList.toggle('on'); b.setAttribute('aria-pressed', b.classList.contains('on')); });
    $('tmSheetMsg').textContent = '';
    $('tmSheetSave').textContent = copyAll ? 'Save for chosen days' : `Save ${LONG[day]}`;
    paintSheet();
    $('tmSheet').hidden = false;
    document.body.classList.add('tm-sheet-open');
  }
  function paintSheet() {
    $('tmDayTimes').hidden = !$('tmDayOpen').checked;
    $('tmBreakTimes').hidden = !$('tmBreakOn').checked;
  }
  function closeSheet() { $('tmSheet').hidden = true; document.body.classList.remove('tm-sheet-open'); sheetDay = null; }
  $('tmDayOpen').onchange = paintSheet; $('tmBreakOn').onchange = paintSheet;
  $('tmSheetCancel').onclick = closeSheet;
  $('tmSheet').addEventListener('click', (e) => { if (e.target === $('tmSheet')) closeSheet(); });
  $('tmSheetSave').onclick = async () => {
    let day = null;
    if ($('tmDayOpen').checked) {
      const close = $('tmDayTo').value === '23:59' ? '24:00' : $('tmDayTo').value;
      if (!$('tmDayFrom').value || !close) { $('tmSheetMsg').textContent = 'Choose an opening and a closing time.'; return; }
      day = { open: $('tmDayFrom').value, close };
      if ($('tmBreakOn').checked) { day.breakFrom = $('tmBreakFrom').value; day.breakTo = $('tmBreakTo').value; }
    }
    const days = [...$('tmDayCopy').querySelectorAll('button.on')].map((b) => b.dataset.k);
    if (!days.includes(sheetDay)) days.push(sheetDay);
    const next = JSON.parse(JSON.stringify(timing || blank()));
    days.forEach((k) => { next.week[k] = day ? { ...day } : null; });
    const ok = await save(next, $('tmSheetSave'), $('tmSheetMsg'));
    if (ok) closeSheet();
  };
  $('tmAll').onclick = () => openSheet('mon', true);

  // ---------------------------------------------------------------- holidays, after closing, last order
  function paintHolidays() {
    const t = timing || blank();
    const list = (t.holidays || []).filter((h) => h.date >= todayIso());
    $('tmHolList').innerHTML = list.length ? list.map((h) => {
      const d = new Date(h.date + 'T00:00:00Z');
      return `<div class="tm-hol"><span class="tm-hol-date"><b>${d.getUTCDate()}</b><small>${d.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' }).toUpperCase()}</small></span>
        <span class="tm-hol-txt"><b>${esc(h.name)}</b><small>${d.toLocaleDateString('en-IN', { weekday: 'long', timeZone: 'UTC' })} · ${h.open ? range(h) : 'Closed all day'}</small></span>
        <span class="tm-pill ${h.open ? 'warn' : 'red'}">${h.open ? 'Short day' : 'Closed'}</span>
        <button type="button" class="icon-btn tm-hol-del" data-date="${h.date}" aria-label="Remove ${esc(h.name)}"><i class="ic" data-ic="trash"></i></button></div>`;
    }).join('') : '<p class="tm-hint tm-empty">No holidays added. Add festivals and days off so customers aren\'t sent to a closed shop.</p>';
    icons($('tmHolList'));
    $('tmHolList').querySelectorAll('.tm-hol-del').forEach((b) => b.onclick = async () => {
      const h = (timing.holidays || []).find((x) => x.date === b.dataset.date);
      if (!h || !(await ask(`Remove ${h.name}?\nCustomers will see your normal hours that day.`, { ok: 'Remove', danger: true }))) return;
      const next = JSON.parse(JSON.stringify(timing));
      next.holidays = next.holidays.filter((x) => x.date !== h.date);
      save(next, null, null, 2);
    });
    document.querySelectorAll('input[name=tmAfter]').forEach((r) => { r.checked = r.value === (t.afterHours || 'queue'); });
    $('tmLast').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.m) === Number(t.lastOrder || 0)));
  }
  let holKind = 'closed';
  $('tmHolAdd').onclick = () => { $('tmHolForm').hidden = false; $('tmHolDate').min = todayIso(); $('tmHolDate').focus(); };
  $('tmHolCancel').onclick = () => { $('tmHolForm').hidden = true; };
  $('tmHolKind').querySelectorAll('button').forEach((b) => b.onclick = () => {
    holKind = b.dataset.k; $('tmHolKind').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    $('tmHolTimes').hidden = holKind !== 'short';
  });
  $('tmHolSave').onclick = async () => {
    const date = $('tmHolDate').value, name = $('tmHolName').value.trim();
    if (!date) { flash(2, 'Choose the date.', true); return; }
    if (date < todayIso()) { flash(2, 'Choose today or a later date.', true); return; }
    const next = JSON.parse(JSON.stringify(timing || blank()));
    next.holidays = (next.holidays || []).filter((h) => h.date !== date && h.date >= todayIso());
    const h = { date, name: name || 'Holiday' };
    if (holKind === 'short') { h.open = $('tmHolOpen').value; h.close = $('tmHolClose').value; }
    next.holidays.push(h);
    if (await save(next, $('tmHolSave'), null, 2)) { $('tmHolForm').hidden = true; $('tmHolName').value = ''; $('tmHolDate').value = ''; }
  };
  document.querySelectorAll('input[name=tmAfter]').forEach((r) => r.onchange = () => {
    const next = JSON.parse(JSON.stringify(timing || blank())); next.afterHours = r.value; save(next, null, null, 2);
  });
  $('tmLast').querySelectorAll('button').forEach((b) => b.onclick = () => {
    const next = JSON.parse(JSON.stringify(timing || blank())); next.lastOrder = Number(b.dataset.m); save(next, null, null, 2);
  });

  // ---------------------------------------------------------------- saving
  const SAVED = '✓ Saved · live in the DocuFast app, WhatsApp and the PC app';
  function flash(which, text, bad) {
    const el = $(which === 2 ? 'tmSaved2' : 'tmSaved');
    el.className = 'tm-saved' + (bad ? ' bad' : ''); el.textContent = text;
  }
  async function patch(body) {
    const r = await fetch('/api/admin/settings', { method: 'PATCH', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!r) throw new Error('No internet. Nothing was changed; try again when you are back online.');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Could not save. Please try again.');
    return d;
  }
  async function save(next, btn, msgEl, page = 1) {
    if (saving) return false;
    saving = true;
    const t = btn && btn.textContent; if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    flash(page, 'Saving…');
    try {
      const d = await patch({ timing: next });
      apply(d);
      flash(page, SAVED);
      return true;
    } catch (e) {
      if (msgEl) { msgEl.textContent = e.message; msgEl.style.color = '#B42318'; }
      flash(page, e.message, true);
      render();   // back to what is really stored
      return false;
    } finally { saving = false; if (btn) { btn.disabled = false; btn.textContent = t; } }
  }
  async function pause(p, btn) {
    const t = btn && btn.innerHTML; if (btn) { btn.disabled = true; }
    try {
      const d = await patch({ pause: p });
      apply(d);
      flash(1, p ? `✓ Paused · customers see "${d.status.label}"` : '✓ Orders back on · customers see you as open');
      if (typeof refresh === 'function') refresh();
    } catch (e) { flash(1, e.message, true); if (window.dfAlert) window.dfAlert(e.message); }
    finally { if (btn) { btn.disabled = false; btn.innerHTML = t; } }
  }
  async function pauseAsk(btn) {
    if (status && status.state === 'busy') return pause(0, btn);
    // Settings home: one tap opens the timing page with the pause choices
    if (typeof openSetPage === 'function') openSetPage('timing');
  }
  $('tmPause').querySelectorAll('button').forEach((b) => b.onclick = () => pause(b.dataset.p === 'today' ? 'today' : Number(b.dataset.p), b));
  $('tmResume').onclick = (e) => pause(0, e.currentTarget);
  $('tmNowBtn').onclick = (e) => pauseAsk(e.currentTarget);
  $('tmNow').querySelector('[data-goto]').onclick = () => { if (typeof openSetPage === 'function') openSetPage('timing'); };

  function apply(d) {
    if (d.timing !== undefined) timing = d.timing;
    if (d.status) status = d.status;
    render();
  }
  function render() { paintStatus(); paintWeek(); paintHolidays(); }

  // ---------------------------------------------------------------- the orders board banner
  function board(st) {
    const el = $('tmBanner'); if (!el) return;
    if (!st || st.state === 'open' || !st.known && st.state !== 'busy') { el.hidden = true; return; }
    const paused = st.state === 'busy';
    el.hidden = false;
    el.className = 'tm-banner ' + (paused ? 'warn' : 'off');
    el.innerHTML = `<i class="ic" data-ic="${paused ? 'pause' : 'clock'}"></i><span><b>${paused ? 'New orders paused' : esc((LOOK[st.state] || LOOK.closed).title)}</b><small>${esc(st.label)}</small></span>${paused ? '<button type="button" class="btn primary" id="tmBannerGo">Resume</button>' : '<button type="button" class="link-btn" id="tmBannerGo">Timing</button>'}`;
    icons(el);
    $('tmBannerGo').onclick = (e) => (paused ? pause(0, e.currentTarget) : (typeof openSetPage === 'function' && openSetPage('timing')));
    // keep the Settings status in step when the board refreshes
    if (status && status.state !== st.state) { status = { ...status, state: st.state, label: st.label, pausedUntil: st.pausedUntil }; paintStatus(); }
  }

  // The status changes with the clock (break starts, closing time): refresh while a timing screen is open.
  setInterval(async () => {
    const v = $('viewSettings'); if (!v || v.style.display === 'none' || document.hidden) return;
    try { const r = await fetch('/api/admin/settings', { headers: H() }); if (r.ok) { const d = await r.json(); if (!saving) apply(d); } } catch { /* next time */ }
  }, 60000);

  window.dfTiming = { show: apply, board, when };
})();
