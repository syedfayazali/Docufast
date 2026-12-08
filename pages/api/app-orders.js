import { listAppOrders, listAppLive } from '@/lib/orders/appOrders';
import { offersFor } from '@/lib/notify/campaigns';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { api } from '@/lib/api';

// The DocuFast India app shows a user's print orders. The private reference is the
// user's own secret (random, 64 characters), sent in the body, never in the URL.
async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!(await rateLimit('apporders:' + clientIp(req), 120, 600))) return res.status(429).json({ error: 'Too many requests' });
  const ref = String((req.body || {}).ref || '');
  if (!/^[A-Za-z0-9_-]{24,80}$/.test(ref)) return res.status(400).json({ error: 'Missing reference' });
  try {
    if ((req.body || {}).live) return res.status(200).json({ live: await listAppLive(ref) });   // home-screen live card
    if ((req.body || {}).offers) return res.status(200).json({ offers: await offersFor(ref), base: 'https://print.docufastindia.com' });   // Notifications page
    return res.status(200).json({ orders: await listAppOrders(ref), base: 'https://print.docufastindia.com' });
  } catch (e) {
    console.error('app-orders failed:', e.message);
    return res.status(500).json({ error: 'Could not load your prints right now.' });
  }
}

export default api({ ANY: handler });
