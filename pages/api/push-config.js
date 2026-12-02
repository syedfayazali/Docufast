import { settings } from '@/lib/settings';
import { pushConfigured } from '@/lib/notify/push';
import { api } from '@/lib/api';

// What the DF Shop / DF Rider apps need to sign up for push alerts. None of it is secret: the
// same values ship inside every copy of a Firebase app. Kept on the server so they can be
// changed without a new app.
export default api({
  GET: (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    const apiKey = settings.firebaseAndroidApiKey(), projectId = settings.firebaseProjectId(), number = settings.gcpProjectNumber();
    if (!apiKey || !projectId || !number || !pushConfigured()) return { enabled: false };
    return { enabled: true, apiKey, projectId, senderId: number };
  },
});
