// DocuFast sound kit. One signature motif — three rising notes, "Do-cu-Fast" (G, C, E) —
// varied per event, so shops and riders learn it by ear. Made live with Web Audio: no files.
// window.DFSound.play(event, set?) · events: new, hold, fail, offer, delivered · sets: signature, bell, soft, loud
(function () {
  let ctx = null;
  const ac = () => {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };
  // Browsers allow sound only after a tap: wake audio on the first touch.
  document.addEventListener('pointerdown', () => { try { ac(); } catch (e) { /* no audio */ } }, { once: true });

  const N = { G4: 392, C5: 523.25, E5: 659.25, G5: 783.99, C6: 1046.5, E6: 1318.5, G6: 1567.98 };
  // One note. kind: 'pluck' (sine + soft octave), 'bell' (inharmonic partials, long ring), 'buzz' (triangle).
  function note(freq, at, len, vol, kind) {
    const c = ac(), t0 = c.currentTime + at;
    const parts = kind === 'bell' ? [[1, 1], [2.76, 0.35], [5.4, 0.16]] : kind === 'buzz' ? [[1, 1]] : [[1, 1], [2, 0.18]];
    parts.forEach(([mult, amp]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = kind === 'buzz' ? 'triangle' : 'sine';
      o.frequency.value = freq * mult;
      o.connect(g); g.connect(c.destination);
      const peak = vol * amp, end = t0 + (kind === 'bell' ? len * 2.4 : len);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(peak, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, end);
      o.start(t0); o.stop(end + 0.05);
    });
  }
  // [note, start s, length s] per event — every one is built from the same G-C-E motif.
  const MOTIF = {
    new: [['G5', 0, .16], ['C6', .14, .16], ['E6', .28, .42]],                                   // signature, rising
    offer: [['G5', 0, .12], ['C6', .1, .12], ['E6', .2, .3], ['G5', .62, .12], ['C6', .72, .12], ['E6', .82, .45]], // signature twice: "new job!"
    hold: [['E6', 0, .22], ['E6', .3, .5]],                                                      // counter bell, ding-ding
    fail: [['E5', 0, .2], ['C5', .2, .2], ['G4', .4, .5]],                                       // motif falling
    delivered: [['C6', 0, .12], ['E6', .11, .12], ['G6', .22, .14], ['C6', .36, .5]],             // bright finish
  };
  const SETS = {
    signature: { kind: 'pluck', vol: 0.3, repeat: 1, label: 'DocuFast signature', desc: 'Three rising notes, our sound' },
    bell: { kind: 'bell', vol: 0.22, repeat: 1, label: 'Counter bell', desc: 'Bright ringing bell' },
    soft: { kind: 'pluck', vol: 0.12, repeat: 1, label: 'Soft', desc: 'Quiet, for calm shops' },
    loud: { kind: 'buzz', vol: 0.32, repeat: 2, label: 'Loud for busy shops', desc: 'Played twice, cuts through noise' },
  };
  let current = 'signature';
  try { current = localStorage.getItem('df_sound_set') || 'signature'; } catch (e) { /* private mode */ }
  if (!SETS[current]) current = 'signature';

  function play(event, setName) {
    try {
      const set = SETS[setName || current] || SETS.signature, m = MOTIF[event] || MOTIF.new;
      const span = Math.max(...m.map(x => x[1] + x[2])) + 0.25;
      for (let r = 0; r < set.repeat; r++) {
        m.forEach(([n, at, len]) => note(N[n], at + r * span, len, event === 'fail' && set.kind === 'pluck' ? set.vol * 0.9 : set.vol, event === 'fail' && set.kind !== 'bell' ? 'buzz' : (event === 'hold' && set.kind !== 'buzz' ? 'bell' : set.kind)));
      }
    } catch (e) { /* audio unavailable: the screen still shows the alert */ }
  }
  window.DFSound = {
    play,
    sets: Object.entries(SETS).map(([id, s]) => ({ id, label: s.label, desc: s.desc })),
    get set() { return current; },
    setSet(id) { if (SETS[id]) { current = id; try { localStorage.setItem('df_sound_set', id); } catch (e) { /* ignore */ } } },
  };
})();
