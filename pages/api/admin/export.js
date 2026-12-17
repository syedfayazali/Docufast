import crypto from 'crypto';
import { listJobsForExport } from '@/lib/orders/jobs';
import { ordersReportPdf } from '@/lib/reports/ordersPdf';
import { authStaff } from '@/lib/staff';
import { settings } from '@/lib/settings';
import { query } from '@/lib/core/db';
import { api, fail } from '@/lib/api';

// The shop's own printed orders as a PDF report (never other shops').
//   POST (signed in)          -> { url }: a link that works for 5 minutes without sign-in headers,
//                                so the DF Shop phone app can hand it to Chrome to save the file.
//   GET  (signed in, or with that link's e & s) -> the PDF.
const okDay = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
function range(q) {
  const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  let from = okDay(q.from) ? q.from : today.slice(0, 8) + '01';
  let to = okDay(q.to) ? q.to : today;
  if (from > to) [from, to] = [to, from];
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > 366) throw fail(400, 'Pick dates up to one year apart.');
  return { from, to };
}
const secret = () => settings.fileLinkSecret() || settings.legacyAgentKey() || '';
const mac = (shop, from, to, e) => crypto.createHmac('sha256', secret()).update(`report.${shop}.${from}.${to}.${e}`).digest('hex');
function verified(q) {
  if (!secret() || !q.shop || !q.s) return false;
  const e = parseInt(q.e, 10);
  if (!e || e < Math.floor(Date.now() / 1000) || !okDay(q.from) || !okDay(q.to)) return false;
  const a = Buffer.from(String(q.s)), b = Buffer.from(mac(String(q.shop), q.from, q.to, e));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function link(req) {
  const auth = await authStaff(req);
  if (!auth.shop) throw fail(auth.status || 401, auth.error);
  if (!secret()) throw fail(500, 'Downloads are not set up yet. Please contact DocuFast India.');
  const { from, to } = range(req.body || {});
  const e = Math.floor(Date.now() / 1000) + 300;
  const q = new URLSearchParams({ shop: String(auth.shop.id), from, to, e: String(e), s: mac(String(auth.shop.id), from, to, e) });
  return { url: '/api/admin/export?' + q, filename: `orders-${from}-to-${to}.pdf` };
}

async function download(req, res) {
  let shopId, shopName;
  if (req.query.s) {
    if (!verified(req.query)) throw fail(403, 'This download link has expired. Go back to the app and tap Download again.');
    shopId = req.query.shop;
    const { rows } = await query('SELECT name FROM shops WHERE id=$1', [shopId]);
    if (!rows.length) throw fail(404, 'Shop not found.');
    shopName = rows[0].name;
  } else {
    const auth = await authStaff(req);
    if (!auth.shop) throw fail(auth.status || 401, auth.error);
    shopId = auth.shop.id; shopName = auth.shop.name;
  }
  const { from, to } = range(req.query);
  const rows = await listJobsForExport(from, to, shopId);
  const pdf = await ordersReportPdf({ shopName, from, to, rows });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="orders-${from}-to-${to}.pdf"`);
  res.setHeader('Content-Length', pdf.length);
  return res.status(200).send(pdf);
}

export default api({ GET: download, POST: link });
