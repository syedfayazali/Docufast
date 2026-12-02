// Owner-only audit view for one job: every status change and every time its
// file was opened. GET /api/owner/audit?code=ABC123
import { getJob, getJobHistory, getFileAccessLog } from '@/lib/orders/jobs';
import { api } from '@/lib/api';

async function handler(req, res) {
  const code = String(req.query.code || '').trim().toUpperCase();
  const job = await getJob(code);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    code,
    consentAt: job.consent_at,
    deletedAt: job.deleted_at,
    history: await getJobHistory(code),
    fileAccess: await getFileAccessLog(code),
  });
}

export default api({ GET: handler }, { auth: 'owner' });
