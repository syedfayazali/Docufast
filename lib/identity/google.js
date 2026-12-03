import { settings } from '@/lib/settings';

// Checks a Google sign-in ID token (from the website's Google button or the apps' native
// "Sign in with Google" sheet, both made for our web client ID). Google checks the signature;
// we require it was issued for OUR client, is current, and the email is verified.
// -> { email, name } or throws.
export async function verifyGoogleIdToken(credential) {
  const clientId = settings.googleClientId();
  if (!clientId) throw Object.assign(new Error('Google sign-in is not set up'), { status: 404 });
  const cred = String(credential || '');
  if (!cred || cred.length > 4096) throw Object.assign(new Error('Missing details.'), { status: 400 });
  if (settings.testGoogle() && cred.startsWith('test:')) return { email: cred.slice(5).toLowerCase(), name: null };   // tests only, never in production
  let info;
  try {
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cred), { signal: AbortSignal.timeout(8000) });
    info = await r.json();
    if (!r.ok) throw new Error('invalid');
  } catch { throw Object.assign(new Error('Google sign-in failed. Please try again.'), { status: 401 }); }
  const issOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
  if (info.aud !== clientId || !issOk || String(info.email_verified) !== 'true' || Number(info.exp) * 1000 < Date.now()) {
    throw Object.assign(new Error('Google sign-in failed. Please try again.'), { status: 401 });
  }
  return { email: String(info.email).trim().toLowerCase(), name: String(info.name || '').slice(0, 80) || null };
}
