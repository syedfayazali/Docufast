import { listFeedback, markFeedbackSeen } from '@/lib/feedback';
import { api } from '@/lib/api';

// Owner: feedback from DF Shop, DF Rider, the DocuFast app and the WhatsApp bot.
// GET -> newest first. PATCH { seen: [ids] } -> marks them read.
export default api({
  GET: async () => ({ feedback: await listFeedback(200) }),
  PATCH: async (req) => ({ ok: true, marked: await markFeedbackSeen(req.body?.seen) }),
}, { auth: 'owner' });
