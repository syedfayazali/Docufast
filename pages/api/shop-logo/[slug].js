import { getShopLogoBySlug } from '@/lib/shops/profile';
import { api } from '@/lib/api';

// Public shop logo. The URL carries ?v=<version>, so a new logo gets a new URL and this can cache for long.
async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  const logo = await getShopLogoBySlug(req.query.slug).catch(() => null);
  if (!logo) return res.status(404).end();
  res.setHeader('Content-Type', logo.mime);
  res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(logo.data);
}

export default api({ ANY: handler });
