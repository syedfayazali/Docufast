import { isLegacyAgentKey } from '@/lib/auth';
import { ensureSchema } from '@/lib/core/db';
import { listShops, createShop } from '@/lib/shops/shops';
import { api } from '@/lib/api';

async function handler(req, res) {
  await ensureSchema();

  if (req.method === 'GET') {
    const shops = await listShops();
    return res.status(200).json({ shops });
  }

  if (req.method === 'POST') {
    const { name, slug, city, address } = req.body || {};
    if (!name || !slug) return res.status(400).json({ error: 'name and slug are required' });
    if (!/^[a-z0-9-]+$/.test(slug)) return res.status(400).json({ error: 'slug must be lowercase letters, numbers, hyphens only' });
    try {
      const shop = await createShop({ name, slug, city, address });
      return res.status(201).json({ shop });
    } catch (err) {
      if (err.message.includes('unique')) return res.status(409).json({ error: 'A shop with that slug already exists' });
      return res.status(500).json({ error: err.message });
    }
  }
}

export default api({ GET: handler, POST: handler }, { auth: 'owner' });
