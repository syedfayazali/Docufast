import { settings } from '@/lib/settings';
import { api } from '@/lib/api';

// Public: what sign-in options the shop portal shows. The Google client ID is public by design.
export default api({ ANY: () => ({ googleClientId: settings.googleClientId() || null }) });
