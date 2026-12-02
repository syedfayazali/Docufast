import { getPublicShop } from '@/lib/shops/listing';
import { publicCors } from '@/lib/cors';
import { api } from '@/lib/api';

// Public: one listed shop with its prices and reviews.
async function handler(req, res) {
  if (publicCors(req, res)) return;
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const shop = await getPublicShop(String(req.query.slug || '').slice(0, 80));
    if (!shop) return res.status(404).json({ error: 'Shop not found' });
    res.setHeader('Cache-Control', 'public, max-age=20');
    return res.status(200).json({ shop, printUrl: `https://print.docufastindia.com/?shop=${encodeURIComponent(shop.slug)}` });
  } catch (e) {
    console.error('nearby shop failed:', e.message);
    return res.status(500).json({ error: 'Could not load this shop right now.' });
  }
}

export default api({ ANY: handler });
