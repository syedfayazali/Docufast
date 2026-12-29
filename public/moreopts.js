// Print additions on the print page (Dec 2026): quick picks, one tip that fits the file, and
// "More options" (pages on one side, pages to print, colour on some pages, booklet, page fit).
// Finishing (staple, file cover, spiral, hard binding, lamination) also sits in More options; its
// cards are run by app.js. Only what this shop offers is shown. The server works out the same
// numbers again from the file itself (lib/printing/layout.js); the price here is a preview.
const $ = (id) => document.getElementById(id);
const GRID = { 1: [1, 1], 2: [1, 2], 4: [2, 2], 6: [2, 3], 9: [3, 3], 16: [4, 4] };

// The same reading of "2-5, 9" as lib/pageRange.js. -> { pages: [..] | null (all), error }
export function readRange(text, total) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || t === 'all' || t === 'all pages') return { pages: null };
  const parts = t.replace(/[–—]/g, '-').replace(/\s+to\s+/g, '-').replace(/\band\b/g, ',').split(/[,;\s]+/).filter(Boolean);
  const set = new Set();
  for (const p of parts) {
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(p);
    if (!m) return { error: 'Type pages like 2-5 or 1, 3, 7.' };
    let a = +m[1], b = m[2] ? +m[2] : a;
    if (a > b) [a, b] = [b, a];
    if (a < 1) return { error: 'Page numbers start at 1.' };
    if (b > total) return { error: `This file has ${total} page${total === 1 ? '' : 's'}, so page ${b} isn't there.` };
    for (let i = a; i <= b; i++) set.add(i);
  }
  return { pages: set.size ? [...set].sort((x, y) => x - y) : null };
}

export function initMoreOptions(ctx) {
  const { state } = ctx;
  state.layout = { nup: 1, range: '', fit: 'auto', booklet: false };
  state.colorPages = '';
  state.preset = 'normal';
  let open = false;

  const isPdf = () => /\.pdf$/i.test(state.file?.name || '');

  // Printed sides and the money for them, from the file's pages and the choices (before finishing).
  function calc() {
    const total = state.pages || 1;
    const out = { selected: total, sides: total, duplex: state.duplex === 'double', booklet: false, mixed: null, error: '', amount: 0, mode: state.colorMode };
    if (!isPdf()) {
      out.amount = ctx.perPage(state.colorMode === 'mixed' ? 'color' : state.colorMode, out.duplex) * total * state.copies;
      return out;
    }
    const r = readRange(state.layout.range, total);
    if (r.error) out.error = r.error;
    const chosen = r.pages || Array.from({ length: total }, (_, i) => i + 1);
    out.selected = chosen.length;
    if (state.colorMode === 'mixed') {
      const c = readRange(state.colorPages, total);
      const col = (c.pages || []).filter((p) => chosen.includes(p));
      if (c.error) out.error = out.error || 'Colour pages: ' + c.error;
      else if (!state.colorPages.trim()) out.error = out.error || 'Type which pages should print in colour.';
      else if (!col.length) out.error = out.error || 'None of the colour pages are among the pages you chose.';
      out.mixed = { colour: col.length, bw: chosen.length - col.length };
      out.duplex = false; out.sides = chosen.length;
      out.amount = (out.mixed.bw * ctx.perPage('bw', false) + out.mixed.colour * ctx.perPage('color', false)) * state.copies;
      return out;
    }
    if (state.layout.booklet) {
      out.booklet = true; out.duplex = true;
      out.sides = Math.ceil(chosen.length / 4) * 2;
    } else out.sides = Math.ceil(chosen.length / (state.layout.nup || 1));
    out.amount = ctx.perPage(state.colorMode, out.duplex) * out.sides * state.copies;
    return out;
  }

  // What goes to the server: null for a file that isn't a PDF.
  function payload() {
    if (!isPdf()) return null;
    return { nup: state.layout.nup, range: state.layout.range.trim() || undefined, fit: state.layout.fit, booklet: state.layout.booklet || undefined };
  }

  // ---- quick picks ----
  const PICKS = {
    normal: () => ({ colorMode: 'bw', duplex: 'single', nup: 1, fin: {} }),
    notes: () => ({ colorMode: 'bw', duplex: ctx.can().duplex ? 'double' : 'single', nup: 2, fin: {} }),
    apply: () => ({ colorMode: 'bw', duplex: 'single', nup: 1, fin: { staple: true } }),
    project: () => ({ colorMode: 'bw', duplex: 'single', nup: 1, fin: { spiral: true } }),
  };
  function pickAvailable(p) {
    const pr = ctx.prices();
    if (p === 'apply') return !!pr.staple;
    if (p === 'project') return !!pr.spiral;
    return true;
  }
  $('quickPicks').addEventListener('click', (e) => {
    const b = e.target.closest('.qp'); if (!b) return;
    const p = b.dataset.p, v = PICKS[p]();
    state.preset = p;
    ctx.setColour(v.colorMode); ctx.setSides(v.duplex);
    state.layout.nup = v.nup; state.layout.booklet = false;
    for (const k of ['spiral', 'laminate', 'staple', 'cover', 'hard']) state.finishing[k] = !!v.fin[k];
    refresh(); ctx.changed();
  });

  // ---- More options ----
  $('moreBtn').addEventListener('click', () => {
    open = !open;
    $('moreDrawer').hidden = !open;
    $('moreBtn').setAttribute('aria-expanded', String(open));
    $('moreArrow').textContent = open ? '▴' : '▾';
  });
  document.querySelector('.cards[data-group="nup"]').addEventListener('click', (e) => {
    const c = e.target.closest('.ocard'); if (!c) return;
    state.layout.nup = +c.dataset.value; if (state.layout.nup > 1) state.layout.booklet = false;
    state.preset = ''; refresh(); ctx.changed();
  });
  document.querySelector('.cards[data-group="fit"]').addEventListener('click', (e) => {
    const c = e.target.closest('.ocard'); if (!c) return;
    state.layout.fit = c.dataset.value === 'actual' ? 'actual' : 'auto';
    refresh(); ctx.changed();
  });
  $('rangeInput').addEventListener('input', () => { state.layout.range = $('rangeInput').value; state.preset = ''; refresh(); ctx.changed(); });
  $('colorPagesInput').addEventListener('input', () => { state.colorPages = $('colorPagesInput').value; refresh(); ctx.changed(); });
  $('mixedCard').addEventListener('click', () => {
    if ($('mixedCard').classList.contains('nocap')) return;
    if (state.colorMode === 'mixed') ctx.setColour('bw');
    else { ctx.setColour('mixed'); ctx.setSides('single'); state.layout.nup = 1; state.layout.booklet = false; }
    state.preset = ''; refresh(); ctx.changed();
  });
  $('bookletCard').addEventListener('click', () => {
    if ($('bookletCard').classList.contains('nocap')) return;
    state.layout.booklet = !state.layout.booklet;
    if (state.layout.booklet) {
      state.layout.nup = 1;
      if (state.colorMode === 'mixed') ctx.setColour('bw');
      for (const k of ['spiral', 'staple', 'hard']) state.finishing[k] = false;   // the booklet is stapled in the middle
    }
    state.preset = ''; refresh(); ctx.changed();
  });

  // Paints everything from the state. Called on every change.
  function refresh() {
    if (ctx.paintPaper) ctx.paintPaper();   // bond / Legal / A3 (app.js): first, so More options knows it shows
    const pdf = isPdf(), can = ctx.can(), pr = ctx.prices();
    const c = calc();
    // Quick picks: PDFs only, and only the picks this shop can do.
    let shown = 0;
    document.querySelectorAll('#quickPicks .qp').forEach((b) => {
      const ok = pickAvailable(b.dataset.p); b.style.display = ok ? '' : 'none'; if (ok) shown++;
      b.classList.toggle('on', state.preset === b.dataset.p);
    });
    $('qpNotesSub').textContent = can.duplex ? '2 pages on a side, both sides' : '2 pages on a side';
    $('quickCard').style.display = pdf && shown > 1 ? '' : 'none';
    // More options
    $('nupGroup').style.display = pdf ? '' : 'none';
    $('rangeGroup').style.display = pdf ? '' : 'none';
    $('layoutGroup').style.display = pdf ? '' : 'none';
    const finShown = ['spiral', 'laminate', 'staple', 'cover', 'hard'].some((k) => pr[k === 'cover' ? 'fileCover' : k === 'hard' ? 'hardBind' : k]);
    const paperShown = $('paperMore') && $('paperMore').style.display !== 'none';
    $('moreBtn').style.display = pdf || finShown || paperShown ? '' : 'none';
    document.querySelectorAll('.cards[data-group="nup"] .ocard').forEach((o) => {
      o.classList.toggle('active', +o.dataset.value === state.layout.nup);
      const off = state.colorMode === 'mixed' || state.layout.booklet;
      o.disabled = off && o.dataset.value !== '1';
    });
    document.querySelectorAll('.cards[data-group="fit"] .ocard').forEach((o) => o.classList.toggle('active', o.dataset.value === state.layout.fit));
    $('fitNote').textContent = state.layout.fit === 'actual' ? 'Prints exactly as the file is. Wide or odd-sized pages may come out small or cut.' : 'A4 pages print as they are. Wide pages are turned, and other sizes are fitted to A4.';
    // pages on one side preview
    const [cols, rows] = GRID[state.layout.nup] || [1, 1];
    const sh = $('nupSheet');
    sh.style.gridTemplateColumns = `repeat(${cols},1fr)`; sh.style.gridTemplateRows = `repeat(${rows},1fr)`;
    sh.innerHTML = '<div></div>'.repeat(state.layout.nup);
    const sheets = c.duplex ? Math.ceil(c.sides / 2) : c.sides;
    $('nupInfo').innerHTML = `<b>${c.sides} printed side${c.sides === 1 ? '' : 's'}, ${sheets} sheet${sheets === 1 ? '' : 's'}</b><br>${c.selected} page${c.selected === 1 ? '' : 's'}${state.layout.nup > 1 ? `, ${state.layout.nup} on each side` : ''}`
      + (state.layout.nup >= 9 ? '<br><span class="warn">Text gets very small. Best for slides.</span>' : '');
    // pages to print
    const rr = readRange(state.layout.range, state.pages || 1);
    $('rangeInput').classList.toggle('bad', !!rr.error);
    $('rangeNote').className = 'note' + (rr.error ? ' bad' : '');
    $('rangeNote').textContent = rr.error || (rr.pages ? `${rr.pages.length} of ${state.pages} pages will print.` : 'Leave empty to print every page.');
    // colour on some pages
    const mixedOn = state.colorMode === 'mixed';
    $('mixedCard').classList.toggle('nocap', !can.color);
    $('mixedSub').textContent = can.color ? 'The rest prints black & white' : 'Not at this shop: black & white only';
    $('mixedCard').classList.toggle('active', mixedOn);
    $('mixedCard').setAttribute('aria-pressed', String(mixedOn));
    $('mixedExtra').style.display = mixedOn ? '' : 'none';
    $('mixedNote').className = 'note' + (mixedOn && c.error ? ' bad' : '');
    $('mixedNote').textContent = mixedOn ? (c.error || `${c.mixed.colour} colour page${c.mixed.colour === 1 ? '' : 's'}, ${c.mixed.bw} black & white. Prints on one side, and the shop puts the pages in order.`) : '';
    // booklet: needs both-sides printing at this shop
    const bookletOk = can.duplex && !can.hand;   // a booklet needs a printer that prints both sides itself
    $('bookletCard').classList.toggle('nocap', !bookletOk);
    $('bookletCard').querySelector('small').textContent = bookletOk ? 'Folded A5, pages in order, stapled in the middle' : can.hand ? 'Not at this shop: it turns the sheets by hand' : 'Not at this shop: it prints one side only';
    if (!bookletOk && state.layout.booklet) state.layout.booklet = false;
    $('bookletCard').classList.toggle('active', state.layout.booklet);
    $('bookletCard').setAttribute('aria-pressed', String(state.layout.booklet));
    // "More options · 2 chosen"
    const chosen = [state.layout.nup > 1, !!state.layout.range.trim(), mixedOn, state.layout.booklet, state.layout.fit === 'actual', ['bond', 'legal', 'a3'].includes(state.paper),
      ...['spiral', 'laminate', 'staple', 'cover', 'hard'].map((k) => !!state.finishing[k])].filter(Boolean).length;
    $('moreTxt').textContent = chosen ? `More options · ${chosen} chosen` : 'More options';
    paintTip(c);
  }

  // One tip, only when it fits the file. Tapping its button does what it says.
  let tipAction = null;
  function paintTip(c) {
    const tip = $('optTip'); const pr = ctx.prices();
    tipAction = null;
    let html = '';
    if (isPdf() && state.layout.nup === 1 && !state.layout.booklet && state.colorMode !== 'mixed' && c.selected >= 10 && !c.error) {
      const per = ctx.perPage(state.colorMode, c.duplex);
      const now = per * c.sides * state.copies, half = per * Math.ceil(c.selected / 2) * state.copies;
      if (half < now) { html = `<span><b>Tip:</b> put 2 pages on a side and pay ${ctx.rs(half)} instead of ${ctx.rs(now)}.</span><button type="button">2 on a side</button>`; tipAction = () => { state.layout.nup = 2; state.preset = ''; }; }
    } else if (pr.staple && !Object.values(state.finishing).some((v) => v === true) && !state.layout.booklet) {
      const sheets = c.duplex ? Math.ceil(c.sides / 2) : c.sides;
      if (sheets >= 2 && sheets <= 50) { html = `<span><b>Tip:</b> add a staple for ${ctx.rs(pr.staple)}${state.copies > 1 ? ' a copy' : ''}.</span><button type="button">Add staple</button>`; tipAction = () => { state.finishing.staple = true; }; }
    }
    tip.innerHTML = html;
    tip.style.display = html ? '' : 'none';
  }
  $('optTip').addEventListener('click', (e) => {
    if (!e.target.closest('button') || !tipAction) return;
    tipAction(); refresh(); ctx.changed();
  });

  // A new file starts with every choice back at normal.
  function reset() {
    state.layout = { nup: 1, range: '', fit: 'auto', booklet: false };
    state.colorPages = ''; state.preset = 'normal';
    $('rangeInput').value = ''; $('colorPagesInput').value = '';
    if (state.colorMode === 'mixed') ctx.setColour('bw');
    refresh();
  }

  return { calc, payload, refresh, reset, isPdf };
}
