import { pushToCustomer, CH } from '@/lib/notify/push';
import { isVercelProject } from '@/lib/core/vercelOidc';
import { verifyAppJwt } from '@/lib/identity/appJwt';
import { api, fail } from '@/lib/api';

// POST { ref, title, body, url, tag }  -> { sent }
// Called only by the customer website (the "docufast-app" Vercel project) for its own updates:
// document service applications, appointments, payments and parcel deliveries. It sends them as the
// DocuFast app's own notification ("Order updates") to the customer's phones; when sent is 0 the
// website falls back to its browser notification.
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
export default api({
  POST: async (req) => {
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!(await isVercelProject(token, process.env.CUSTOMER_PROJECT_NAME || 'docufast-app')) && !(await verifyAppJwt(token))) throw fail(401, 'Not allowed');
    const b = req.body || {};
    const ref = String(b.ref || '');
    if (!/^[a-f0-9]{32,80}$/.test(ref) || !b.title) throw fail(400, 'Invalid request');
    const url = /^\/[\w\-/?=&%.]*$/.test(String(b.url || '')) ? b.url : '/home';
    const sent = await pushToCustomer(ref, { channel: CH.custUpdates, title: clean(b.title, 80), body: clean(b.body, 200), url, tag: clean(b.tag, 60) || undefined });
    return { sent };
  },
});
