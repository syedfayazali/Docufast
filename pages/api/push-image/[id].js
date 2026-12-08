import { campaignImage } from '@/lib/notify/campaigns';
import { api } from '@/lib/api';

// The picture of an offer notification. Public: Android fetches it to show in the notification.
export default api({
  GET: async (req, res) => {
    const id = Number(req.query.id);
    const img = Number.isInteger(id) && id > 0 ? await campaignImage(id) : null;
    if (!img) return res.status(404).end();
    res.setHeader('Content-Type', img.image_type);
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(200).end(img.image);
    return res;
  },
}, { noStore: false });
