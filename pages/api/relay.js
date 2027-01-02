// The Oracle server's door to things only this Vercel copy can do (it holds the Vercel sign-in):
//   fcm: phone notifications through Google Firebase (DF Shop, DF Rider, the DocuFast app)
//   app: a message to the customer app's /api/print-push (rider scans, print-order updates)
// Only requests signed with DF_RELAY_SECRET (lib/notify/relay.js) are accepted. Nothing else is
// reachable through here: no addresses, no other paths, no database.
export const config = { api: { bodyParser: false } };

import { verifyRelay, postToApp } from '@/lib/notify/relay';
import { deliverList } from '@/lib/notify/push';

const MAX_BYTES = 4 * 1024 * 1024;   // pictures for WhatsApp fit; Vercel refuses more than 4.5 MB anyway

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > MAX_BYTES) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  if (!process.env.VERCEL) return res.status(404).json({ error: 'Not here' });   // only the Vercel copy relays
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  let raw;
  try { raw = await readRaw(req); } catch { return res.status(413).json({ error: 'Too big' }); }
  if (!verifyRelay(req.headers, raw)) return res.status(401).json({ error: 'Not signed' });
  let b; try { b = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Bad JSON' }); }
  const p = b?.payload;
  try {
    if (b?.kind === 'fcm') {
      const list = Array.isArray(p?.list) ? p.list.filter(x => x && typeof x.token === 'string' && x.msg && typeof x.msg === 'object').slice(0, 1000) : [];
      if (!list.length) return res.status(200).json({ sent: 0 });
      return res.status(200).json({ sent: await deliverList(list) });
    }
    if (b?.kind === 'app') {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return res.status(400).json({ error: 'Bad payload' });
      return res.status(200).json({ status: await postToApp(p, 9000) });
    }
    return res.status(400).json({ error: 'Unknown kind' });
  } catch (e) {
    console.warn('relay failed:', e.message);
    return res.status(502).json({ error: 'Relay failed' });
  }
}
