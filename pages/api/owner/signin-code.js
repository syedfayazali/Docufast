// The owner's emailed sign-in code (second step after the password). Signed-in owner only.
//   GET                              -> { on, email }   (email is masked)
//   POST { action: 'send', email }   -> emails a code to that address, to check it reaches the owner
//   POST { action: 'confirm', code } -> switches the second step on for that address
//   POST { action: 'off', password } -> switches it off (needs the owner password again)
import { ownerCodeStatus, sendOwnerCode, checkOwnerCode, setOwnerCodeEmail, validEmail, normEmail } from '@/lib/owner/signinCode';
import { verifyOwnerPassword } from '@/lib/owner/owner';
import { clientIp, rateLimit } from '@/lib/core/rateLimit';
import { api, fail } from '@/lib/api';

async function status() { return ownerCodeStatus(); }

async function change(req) {
  const b = req.body || {};
  if (b.action === 'send') {
    const email = normEmail(b.email);
    if (!validEmail(email)) throw fail(400, 'Enter a valid email address.');
    if (!(await rateLimit('ownercode:' + clientIp(req), 5, 900))) throw fail(429, 'Too many codes asked for. Please wait a few minutes.');
    try { await sendOwnerCode(email, email); }
    catch (e) { console.error('[owner] test code not sent:', e.message); throw fail(503, 'We could not email the code right now. Please try again shortly.'); }
    return { sent: true };
  }
  if (b.action === 'confirm') {
    const c = await checkOwnerCode(b.code);
    if (!c.ok) throw fail(400, c.error);
    if (!c.pendingEmail) throw fail(400, 'Ask for a code first.');
    await setOwnerCodeEmail(c.pendingEmail);
    return ownerCodeStatus();
  }
  if (b.action === 'off') {
    const p = await verifyOwnerPassword(b.password, clientIp(req));
    if (!p.ok) throw fail(p.status || 401, p.error === 'Wrong password' ? 'Your password is wrong.' : p.error);
    await setOwnerCodeEmail(null);
    return ownerCodeStatus();
  }
  throw fail(400, 'Unknown action');
}

export default api({ GET: status, POST: change }, { auth: 'owner' });
