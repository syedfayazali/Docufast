import { listShopLeads, setLeadStatus } from '@/lib/owner/owner';
import { api } from '@/lib/api';

// Owner-only: software trial requests from the landing page.
async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ leads: await listShopLeads() });
  if (req.method === 'PATCH') {
    try {
      const l = await setLeadStatus(Number(req.body?.id), String(req.body?.status || ''));
      return l ? res.status(200).json({ lead: l }) : res.status(404).json({ error: 'Not found' });
    } catch (e) { return res.status(400).json({ error: e.message }); }
  }
}

export default api({ GET: handler, PATCH: handler }, { auth: 'owner' });
