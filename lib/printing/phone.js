// Where a shop's orders print: 'pc' (the DocuFast Windows app) or 'phone' (the DF Shop
// Android app on a Wi-Fi printer). Exactly one prints: the server only hands orders to
// the device of the shop's current mode, so an order can never print twice.
// A phone registers as one of the shop's printers (printers.kind = 'phone'). Every "is this shop
// online / can it print" check counts only devices of the shop's current mode: a DF Shop phone
// that is merely open does not make a PC-printing shop look online (and the other way round).
import { createHash } from 'crypto';
import { query } from '@/lib/core/db';
import { getJob } from '@/lib/orders/jobs';
import { registerPrinter, recordAgentInfo } from '@/lib/printing/printers';
import { listPendingPrintJobs, assignPrinter, reportPrintResult } from '@/lib/printing/queue';
import { signFileLink } from '@/lib/privateBlob';
import { allowedModes, getPlan } from '@/lib/plans';

export const PRINT_MODES = ['pc', 'phone'];
const ONLINE_SECONDS = 120;

export async function getPrintMode(shopId) {
  const { rows } = await query(`SELECT print_mode FROM shops WHERE id=$1`, [shopId]);
  return rows[0]?.print_mode || 'pc';
}

export async function setPrintMode(shopId, mode) {
  if (!PRINT_MODES.includes(mode)) throw new Error('Choose phone or PC printing.');
  const { rows: sh } = await query(`SELECT plan, acct_type, print_mode FROM shops WHERE id=$1`, [shopId]);
  if (sh[0] && sh[0].print_mode !== mode && !allowedModes(sh[0]).includes(mode)) {
    const p = getPlan(sh[0].plan);
    throw new Error(`Your ${p ? p.name : ''} plan prints from ${mode === 'phone' ? 'a PC' : 'a phone'}. Upgrade to use ${mode === 'phone' ? 'phone' : 'PC'} printing.`);
  }
  // Never switch to a phone that isn't there: orders would stop printing.
  if (mode === 'phone') {
    const { rows: ph } = await query(`SELECT 1 FROM printers WHERE shop_id=$1 AND kind='phone' AND last_seen > now() - ($2 || ' seconds')::interval LIMIT 1`, [shopId, String(ONLINE_SECONDS)]);
    if (!ph[0]) throw new Error('Set up the DF Shop app on your counter phone first. Phone printing starts once it has found your printer.');
  }
  const { rows } = await query(
    `UPDATE shops SET print_mode=$2, print_mode_changed_at = CASE WHEN print_mode IS DISTINCT FROM $2 THEN now() ELSE print_mode_changed_at END
     WHERE id=$1 RETURNING print_mode`, [shopId, mode]);
  if (!rows[0]) throw new Error('Shop not found');
  return rows[0].print_mode;
}

// For the shop's Printing screen: the mode and how each kind of device is doing.
export async function getPrintingStatus(shopId) {
  const { rows: s } = await query(`SELECT print_mode, print_mode_changed_at, acct_type, plan FROM shops WHERE id=$1`, [shopId]);
  const { rows } = await query(
    `SELECT DISTINCT ON (kind) kind, name, printer_state, last_seen, (last_seen > now() - ($2 || ' seconds')::interval) AS online
     FROM printers WHERE shop_id=$1 ORDER BY kind, last_seen DESC NULLS LAST`, [shopId, String(ONLINE_SECONDS)]);
  const dev = k => { const r = rows.find(x => x.kind === k); return r ? { online: !!r.online, printer: r.name, state: r.printer_state || 'unknown', lastSeen: r.last_seen } : null; };
  // Each plan allows some modes (lib/plans.js); owner / test accounts may use both (still only one prints at a time).
  const allowed = allowedModes(s[0]);
  const unlocked = allowed.includes('pc') && allowed.includes('phone');
  return { mode: s[0]?.print_mode || 'pc', changedAt: s[0]?.print_mode_changed_at || null, unlocked, allowed, pc: dev('pc'), phone: dev('phone') };
}

// The phone checks in: registers (or refreshes) itself as this shop's phone printer.
export async function phoneHeartbeat(shop, { deviceId, printerName, printerState, version, papers }) {
  const dev = String(deviceId || '').slice(0, 100);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(dev)) throw new Error('Missing device id');
  const id = 'ph_' + createHash('sha256').update(shop.id + '|' + dev).digest('hex').slice(0, 24);
  const name = String(printerName || 'Wi-Fi printer').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 80) || 'Wi-Fi printer';
  await registerPrinter({ shopId: shop.id, printerId: id, name });
  await query(`UPDATE printers SET kind='phone' WHERE id=$1`, [id]);
  // DF Shop 1.7+: paper sizes besides A4 the Wi-Fi printer takes, so Legal / A3 orders can be offered.
  if (Array.isArray(papers)) {
    const list = [...new Set(papers.filter((x) => x === 'legal' || x === 'a3'))];
    await query(`UPDATE printers SET caps = COALESCE(caps, '{}'::jsonb) || jsonb_build_object('papers', $2::jsonb) WHERE id=$1`, [id, JSON.stringify(list)]).catch(() => {});
  }
  await recordAgentInfo(id, { version, printerState });
  return { printerId: id, mode: shop.print_mode || 'pc' };
}

// Orders for the phone to print. Empty unless the shop is in phone mode.
export async function phonePending(shop, printerId, origin) {
  if ((shop.print_mode || 'pc') !== 'phone') return { mode: shop.print_mode || 'pc', jobs: [] };
  const jobs = await listPendingPrintJobs(shop.id);
  if (printerId) await Promise.all(jobs.map(j => assignPrinter(j.code, printerId)));
  return {
    mode: 'phone',
    jobs: jobs.map(j => ({
      code: j.code, filename: j.filename, pages: j.pages, copies: j.copies, colorMode: j.color_mode, duplex: j.duplex,
      exactSize: !!j.exact_size, attempt: (j.print_attempts || 0) + 1,
      paper: ['legal', 'a3', 'bond', 'glossy'].includes(j.paper) ? j.paper : null,
      url: signFileLink(origin, j.code),   // 10-minute signed download link, same as the shop PC gets
    })),
  };
}

export async function phoneResult(shop, code, { success, error }) {
  const job = await getJob(code);
  if (!job || job.shop_id !== shop.id) return null;
  return reportPrintResult(job, { success, error });
}
