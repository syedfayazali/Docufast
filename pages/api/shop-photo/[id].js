import { getShopPhoto } from '@/lib/shops/listing';
import { api } from '@/lib/api';

// Public shop photo (shown in "Print near you"). Photos never change once added, so they cache for long.
// ?w=320|480|800 returns a smaller copy for cards and galleries (the original when resizing is unavailable).
const WIDTHS = [320, 480, 800];
let sharpMod;
async function loadSharp() {
  if (sharpMod === undefined) sharpMod = await import('sharp').then(m => m.default || m).catch(() => null);
  return sharpMod;
}

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end();
  const id = parseInt(req.query.id, 10);
  if (!(id > 0)) return res.status(404).end();
  const p = await getShopPhoto(id).catch(() => null);
  if (!p) return res.status(404).end();
  let body = p.data, mime = p.mime;
  const w = WIDTHS.find(x => x === parseInt(req.query.w, 10));
  if (w) {
    const sharp = await loadSharp();
    if (sharp) {
      try {
        body = await sharp(p.data).rotate().resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 72, mozjpeg: true }).toBuffer();
        mime = 'image/jpeg';
      } catch { body = p.data; }
    }
  }
  res.setHeader('Content-Type', mime);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  return res.status(200).send(body);
}

export default api({ ANY: handler });
