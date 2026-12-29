// One wrapper for every API route. It does what each route used to copy by hand:
// - answers 405 for methods the route doesn't handle,
// - checks who is calling (auth: 'owner' | 'shop'),
// - marks the answer as not cacheable (a route can still set its own Cache-Control),
// - turns a thrown HttpError into { error } with its status, and any other crash
//   into a logged 500 JSON reply instead of an HTML error page.
//
//   export default api({ GET: list, POST: create }, { auth: 'shop' });
//   async function list(req, res, auth) { return { jobs: ... }; }   // returned value -> 200 JSON
import { ServiceDown } from '@/lib/core/breaker';
import { isOwner, appAdminOf } from '@/lib/auth';
import { authStaff } from '@/lib/staff';
import { actorOf, writeAudit } from '@/lib/audit';

export class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
// throw fail(400, 'Enter the name.')
export const fail = (status, message, extra) => new HttpError(status, message, extra);

const GUARDS = {
  owner: async (req) => {
    if (isOwner(req)) return { owner: true };
    const viaApp = await appAdminOf(req);
    if (viaApp) return { owner: true, appAdmin: viaApp };
    throw fail(401, 'Unauthorized');
  },
  shop: async (req) => { const a = await authStaff(req); if (!a.shop) throw fail(a.status || 401, a.error); return a; },
};

export function api(methods, { auth = null, noStore = true } = {}) {
  if (auth && !GUARDS[auth]) throw new Error('Unknown auth: ' + auth);
  return async function handler(req, res) {
    const fn = methods[req.method] || methods.ANY;
    if (!fn) return res.status(405).json({ error: 'Method not allowed' });
    if (noStore) res.setHeader('Cache-Control', 'no-store');
    try {
      const who = auth ? await GUARDS[auth](req) : null;
      let out;
      try {
        out = await fn(req, res, who);
      } finally {
        // Every change made by the owner or a shop goes into the admin audit log (reads are not logged).
        if (who && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
          await writeAudit(req, { actor: actorOf(who), shopId: who.shop?.id || null,
            status: res.headersSent ? res.statusCode : null, detail: { query: req.query, body: req.body } });
        }
      }
      // Only a plain value is sent as JSON. Routes that answer themselves (res.json, a redirect,
      // or a file streamed into res, which returns the stream or res) are left alone.
      const answered = res.headersSent || res.writableEnded || out === res
        || (out && typeof out === 'object' && (typeof out.pipe === 'function' || typeof out.on === 'function'));
      if (out !== undefined && !answered) res.status(200).json(out);
    } catch (e) {
      if (res.headersSent) return;
      if (e instanceof HttpError) return res.status(e.status).json({ error: e.message, ...(e.extra || {}) });
      if (e instanceof ServiceDown) return res.status(503).json({ error: e.message });
      console.error(`API ${req.method} ${String(req.url).split('?')[0]} failed:`, e);
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  };
}
