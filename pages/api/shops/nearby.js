import { listNearbyShops } from '@/lib/db';

// Public. GET /api/shops/nearby?lat=..&lng=.. -> shops with a map pin, printable-now first, then nearest.
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const num = (v) => (typeof v === 'string' && v.trim() !== '' ? Number(v) : null);
  const lat = num(req.query.lat), lng = num(req.query.lng);
  if ((lat === null) !== (lng === null)) return res.status(400).json({ error: 'Send both lat and lng, or neither.' });
  try {
    const shops = await listNearbyShops(lat, lng, 20);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ located: lat !== null, shops });
  } catch (e) {
    console.error('nearby failed:', e.message);
    return res.status(500).json({ error: 'Could not load shops right now.' });
  }
}
