import { query } from '@/lib/core/db';
import { pushConfigured, sendPush } from '@/lib/notify/push';
import { api } from '@/lib/api';

// Owner: send one test alert to every phone signed up for alerts (DF Shop and DF Rider),
// to check push works end to end. GET shows how many phones are signed up.
async function phones() {
  const { rows } = await query(`SELECT kind, count(*)::int AS n FROM push_tokens GROUP BY kind`);
  return Object.fromEntries(rows.map(r => [r.kind, r.n]));
}
export default api({
  GET: async () => ({ configured: pushConfigured(), phones: await phones() }),
  POST: async () => {
    const { rows } = await query(`SELECT token FROM push_tokens`);
    const sent = await sendPush(rows.map(r => r.token), { channel: 'orders', tag: 'test', title: 'DocuFast test alert', body: 'Push alerts work on this phone.' });
    return { configured: pushConfigured(), phones: rows.length, sent };
  },
}, { auth: 'owner' });
