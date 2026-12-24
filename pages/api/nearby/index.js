import { listNearbyShops } from '@/lib/shops/listing';
import { publicCors } from '@/lib/cors';
import { api } from '@/lib/api';

// Public: shops listed in "Print near you". Location (if given) only sorts the list; it is not stored.
async function handler(req, res) {
  if (publicCors(req, res)) return;
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const from = req.query.lat && req.query.lng ? { lat: req.query.lat, lng: req.query.lng } : null;
  const city = typeof req.query.city === 'string' ? req.query.city.slice(0, 40) : null;
  try {
    // Only the shops of the customer's area: near their location, or in the city they picked (lib/nearby areaShops).
    const { shops, area, cities } = await listNearbyShops(from, city);
    res.setHeader('Cache-Control', 'public, max-age=20');
    return res.status(200).json({ shops, area, cities, base: 'https://print.docufastindia.com' });
  } catch (e) {
    console.error('nearby failed:', e.message);
    return res.status(500).json({ error: 'Could not load shops right now.' });
  }
}

export default api({ ANY: handler });
