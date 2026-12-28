// GET  /api/admin/scans/<code>            — the scan as the shop sees it (pages it sent).
// POST /api/admin/scans/<code> {action}   — join: start scanning for this customer;
//                                            busy {on}: a page is being scanned now (the customer sees "Scanning…");
//                                            finish: all pages scanned (the customer's phone moves on to pay);
//                                            cash: the customer paid at the counter (makes the file and sends it);
//                                            email: send the customer's e-mail again;
//                                            pc-scan {source}: the shop PC scans (glass or feeder); pc-done: the PC reports back.
import { api, fail } from '@/lib/api';
import { scanForShop, join, shopFinish, setBusy, view, getScan, markScanPaid, resendScanEmail, askPc, pcDone } from '@/lib/scans/scans';

async function get(req, res, auth) {
  return view(await scanForShop(req.query.code, auth.shop.id), { forShop: true });
}
async function post(req, res, auth) {
  const s = await scanForShop(req.query.code, auth.shop.id);
  const action = (req.body || {}).action;
  if (action === 'join') { await join(s); return view(await getScan(s.code), { forShop: true }); }
  if (action === 'busy') { await setBusy(s, (req.body || {}).on !== false); return { ok: true }; }
  if (action === 'finish') { await shopFinish(s); return view(await getScan(s.code), { forShop: true }); }
  if (action === 'cash') {
    if (s.status !== 'counter') throw fail(409, s.status === 'paid' || s.status === 'sent' ? 'Already paid.' : 'The customer has not chosen to pay at the counter yet.');
    return view(await markScanPaid(s.code, { provider: 'counter' }), { forShop: true });
  }
  if (action === 'email') { await resendScanEmail(s); return view(await getScan(s.code), { forShop: true }); }
  // DF Shop on a phone: scan with the shop PC's scanner. The PC app reports back with pc-done.
  if (action === 'pc-scan') { const b = req.body || {}; await askPc(s, auth.shop, { source: b.source, color: b.color, dpi: b.dpi }); return view(await getScan(s.code), { forShop: true }); }
  if (action === 'pc-done') { const b = req.body || {}; await pcDone(s, { id: String(b.id || ''), ok: b.ok === true, error: b.error }); return { ok: true }; }
  throw fail(400, 'Unknown action');
}
export default api({ GET: get, POST: post }, { auth: 'shop' });
