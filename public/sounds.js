// DocuFast sounds, the same ones the DF Shop / DF Rider apps use (files in /sounds/).
// window.DFSound.play(event, set?)  events: new, offer, fail, hold, printed, stopped, accepted,
//   wrongcode, delivered, duty, payment, tune.   sets: docufast (full volume), soft (quieter).
// window.DFSound.ring(event, ms) plays on repeat until the returned stop() is called or ms pass.
(function () {
  const FILE = {
    new: 'order', offer: 'offer', fail: 'problem', hold: 'pay-at-counter', printed: 'printed',
    stopped: 'printing-stopped', accepted: 'accepted', wrongcode: 'wrong-code', delivered: 'delivered',
    duty: 'on-duty', payment: 'payment-done', tune: 'docufast-tune',
  };
  const SETS = {
    docufast: { vol: 1.0, label: 'DocuFast', desc: 'Our sounds, full volume' },
    soft: { vol: 0.4, label: 'Soft', desc: 'Same sounds, quieter for calm shops' },
  };
  let current = 'docufast';
  try { current = localStorage.getItem('df_sound_set') || 'docufast'; } catch (e) { /* private mode */ }
  if (!SETS[current]) current = 'docufast';   // old choices (signature, bell, loud) become DocuFast

  let ctx = null;
  const buffers = {};
  const ac = () => {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  function load(name) {
    if (!buffers[name]) {
      buffers[name] = fetch('/sounds/' + name + '.mp3').then(r => r.arrayBuffer())
        .then(b => new Promise((ok, bad) => ac().decodeAudioData(b, ok, bad)))
        .catch(e => { delete buffers[name]; throw e; });
    }
    return buffers[name];
  }
  // Browsers allow sound only after a tap: wake audio on the first touch and get the sounds ready.
  document.addEventListener('pointerdown', () => {
    try { ac(); Object.values(FILE).forEach(n => load(n).catch(() => {})); } catch (e) { /* no audio */ }
  }, { once: true });
  // Inside the DocuFast apps sound needs no tap: get ready at once, so the first order already rings.
  if (/DocuFastApp\//.test(navigator.userAgent)) {
    try { ac(); ['new', 'hold', 'fail'].forEach(e => load(FILE[e]).catch(() => {})); } catch (e) { /* no audio */ }
  }

  async function play(event, setName) {
    try {
      const set = SETS[setName || current] || SETS.docufast;
      const buf = await load(FILE[event] || FILE.new);
      const c = ac(), src = c.createBufferSource(), g = c.createGain();
      g.gain.value = set.vol; src.buffer = buf; src.connect(g); g.connect(c.destination); src.start();
      return buf.duration;
    } catch (e) { return 0; /* audio unavailable: the screen still shows the alert */ }
  }
  function ring(event, ms) {
    let on = true, timer = null;
    const until = Date.now() + (ms || 90000);
    const again = async () => {
      if (!on || Date.now() > until) return;
      const d = await play(event);
      timer = setTimeout(again, Math.max(1, d) * 1000 + 300);
    };
    again();
    return () => { on = false; clearTimeout(timer); };
  }
  window.DFSound = {
    play, ring,
    // true when sounds can play right now (audio running), so the app can leave ringing to the page
    ready() { return !!(ctx && ctx.state === 'running'); },
    sets: Object.entries(SETS).map(([id, s]) => ({ id, label: s.label, desc: s.desc })),
    get set() { return current; },
    setSet(id) { if (SETS[id]) { current = id; try { localStorage.setItem('df_sound_set', id); } catch (e) { /* ignore */ } } },
  };
})();
