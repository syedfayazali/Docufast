import { pushConfigured } from '@/lib/notify/push';
import { AUDIENCES, audienceCounts, createCampaign, listCampaigns, cancelCampaign, dispatchDue } from '@/lib/notify/campaigns';
import { api, fail } from '@/lib/api';

// Owner: offer & news notifications to DocuFast app customers.
// GET                 -> list, audiences with phone counts, whether push is set up (also sends any that are due)
// POST { title, body, url, audience, sendAt?, image?, imageType? }  -> create (sent now, or at sendAt)
// DELETE { id }       -> cancel a scheduled one
export const config = { api: { bodyParser: { sizeLimit: '2mb' } } };
export default api({
  GET: async () => {
    await dispatchDue().catch(() => 0);
    return { configured: pushConfigured(), audiences: AUDIENCES, counts: await audienceCounts(), campaigns: await listCampaigns() };
  },
  POST: async (req) => {
    let id;
    try { id = await createCampaign(req.body || {}); } catch (e) { throw fail(400, e.message); }
    const sent = await dispatchDue({ force: true }).catch(() => 0);
    return { id, sent };
  },
  DELETE: async (req) => {
    const id = Number((req.body || {}).id);
    if (!(await cancelCampaign(id))) throw fail(400, 'Only a scheduled notification that has not gone out can be cancelled.');
    return { ok: true };
  },
}, { auth: 'owner' });
