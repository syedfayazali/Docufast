import { isLegacyAgentKey } from '@/lib/auth';
import { listRecentJobs, publicView } from '@/lib/orders/jobs';
import { api } from '@/lib/api';

async function handler(req, res) {
  const jobs = (await listRecentJobs({ limit: 200 })).map(publicView);
  return res.status(200).json({ jobs });
}

export default api({ GET: handler }, { auth: 'owner' });
