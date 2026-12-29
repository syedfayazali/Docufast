// Circuit breaker for outside services (Razorpay, WhatsApp, Brevo).
// If a service fails 3 times within a minute (down, timing out, 5xx), stop calling it for 60 seconds
// and answer at once with a clear "try again in a minute", instead of every customer waiting
// for a timeout. One test call goes through after the pause; if it works, normal again.
// Kept per server instance (no shared store needed).
const S = new Map();
const LIMIT = 3, WINDOW = 60e3, PAUSE = 60e3;

export class ServiceDown extends Error {
  constructor(name) { super(`${name} is not reachable right now. Please try again in a minute.`); this.service = name; this.status = 503; }
}

const st = (name) => { if (!S.has(name)) S.set(name, { fails: [], openUntil: 0 }); return S.get(name); };
export const isOpen = (name, now = Date.now()) => st(name).openUntil > now;

export function recordFailure(name, now = Date.now()) {
  const s = st(name);
  s.fails = s.fails.filter((t) => now - t < WINDOW); s.fails.push(now);
  if (s.fails.length >= LIMIT) { s.openUntil = now + PAUSE; s.fails = []; console.error(`[breaker] ${name}: paused for ${PAUSE / 1000}s after ${LIMIT} failures`); }
}
export function recordSuccess(name) { const s = st(name); s.fails = []; s.openUntil = 0; }

/** Runs fn() unless the service is paused. Network errors and timeouts count as failures. */
export async function guarded(name, fn) {
  if (isOpen(name)) throw new ServiceDown(name);
  try { const out = await fn(); recordSuccess(name); return out; }
  catch (e) { if (!(e instanceof ServiceDown) && !(e && e.status && e.status < 500)) recordFailure(name); throw e; }
}

/** fetch() with a time limit and the breaker: 5xx and network errors count, 4xx answers do not. */
export async function guardedFetch(name, url, init = {}, timeoutMs = 10000) {
  if (isOpen(name)) throw new ServiceDown(name);
  let r;
  try { r = await fetch(url, { ...init, signal: init.signal || AbortSignal.timeout(timeoutMs) }); }
  catch (e) { recordFailure(name); throw e; }
  if (r.status >= 500) recordFailure(name); else recordSuccess(name);
  return r;
}

export function _reset() { S.clear(); }
