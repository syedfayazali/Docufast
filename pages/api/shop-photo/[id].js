import { getShopPhoto } from '@/lib/local';

// Public shop photo (shown in "Print near you"). Photos never change once added, so they cache for long.
export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  const id = parseInt(req.query.id, 10);
  if (!(id > 0)) return res.status(404).end();
  const p = await getShopPhoto(id).catch(() => null);
  if (!p) return res.status(404).end();
  res.setHeader('Content-Type', p.mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  return res.status(200).send(p.data);
}
