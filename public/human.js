// Bot check before an order or a scan (Cloudflare Turnstile). Most people never see it; a suspicious
// visitor gets a small box at the bottom of the screen. window.dfHuman() -> headers to add to the request.
// Nothing happens while the bot check is switched off on the server (no keys yet).
(() => {
  let siteKey = null, pass = '', passUntil = 0, busy = null, widget = null, box = null;
  const cfg = () => (siteKey !== null ? Promise.resolve(siteKey)
    : fetch('/api/human').then((r) => r.json()).then((d) => (siteKey = d.siteKey || '')).catch(() => (siteKey = '')));

  const loadTs = () => window.turnstile ? Promise.resolve(window.turnstile) : new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'; s.async = true;
    s.onload = () => resolve(window.turnstile); s.onerror = () => reject(new Error('load'));
    document.head.append(s);
  });

  function token(key) {
    return loadTs().then((ts) => new Promise((resolve) => {
      if (!box) {
        box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483000';
        document.body.append(box);
      }
      const done = (t) => { resolve(t || ''); };
      if (widget != null) { try { ts.reset(widget); } catch { /* */ } }
      widget = ts.render(box, { sitekey: key, appearance: 'interaction-only', callback: done, 'error-callback': () => done(''), 'timeout-callback': () => done('') });
      setTimeout(() => done(''), 60000);
    }));
  }

  async function getPass() {
    const key = await cfg();
    if (!key) return '';
    if (pass && Date.now() < passUntil) return pass;
    const t = await token(key).catch(() => '');
    const r = await fetch('/api/human', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'The security check did not pass. Please try again.');
    pass = d.pass || ''; passUntil = Date.now() + 25 * 60 * 1000;
    try { if (widget != null) window.turnstile.remove(widget); } catch { /* */ } widget = null;
    return pass;
  }

  /** Headers for an order or scan request: {} when the check is off. */
  window.dfHuman = async () => {
    if (!busy) busy = getPass().finally(() => { busy = null; });
    const p = await busy;
    return p ? { 'X-Human': p } : {};
  };
  /** The server said the pass is missing or old: forget it so the next try checks again. */
  window.dfHumanReset = () => { pass = ''; passUntil = 0; };
  /** fetch() with the pass added; if the server says the pass is missing or old, check again once and retry. */
  window.dfHumanFetch = async (url, opts = {}) => {
    const go = async () => fetch(url, { ...opts, headers: { ...(opts.headers || {}), ...(await window.dfHuman()) } });
    let r = await go();
    if (r.status === 403) {
      const d = await r.clone().json().catch(() => ({}));
      if (d.botCheck) { window.dfHumanReset(); r = await go(); }
    }
    return r;
  };
  cfg();   // know early whether the check is on
})();
