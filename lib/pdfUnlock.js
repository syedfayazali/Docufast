// Locked PDFs come in two kinds:
//   1. "Restricted" PDFs (most admit cards, hall tickets, govt certificates):
//      they open WITHOUT a password but carry flags like "no copying / no
//      printing" and are stored encrypted with an empty user password.
//   2. Password PDFs (e-Aadhaar, bank statements): nothing opens without it.
// We unlock kind 1 automatically (empty password) so the customer never sees
// an error, and the shop's printer gets a normal copy. Kind 2 still needs the
// customer's password. Passwords are never stored.
import { PDFDocument } from '@cantoo/pdf-lib';

// Cheap check: the trailer of an encrypted PDF names an /Encrypt dictionary.
export function isEncryptedPdf(buffer) {
  if (!buffer || buffer.length < 8) return false;
  const tail = buffer.subarray(Math.max(0, buffer.length - 4096)).toString('latin1');
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(tail) || /\/Encrypt\s*<</.test(tail)) return true;
  // Files written with an xref stream can keep the trailer near the start (linearized).
  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('latin1');
  return /\/Encrypt\s+\d+\s+\d+\s+R/.test(head);
}

/**
 * Unlock a PDF.
 * @returns {Promise<{ok:true, buffer:Buffer} | {ok:false, needsPassword:true, wrongPassword?:boolean} | {ok:false, error:string}>}
 */
export async function unlockPdf(buffer, password = '') {
  try {
    const doc = await PDFDocument.load(buffer, { password: String(password ?? ''), updateMetadata: false });
    const out = await doc.save({ useObjectStreams: false });
    return { ok: true, buffer: Buffer.from(out) };
  } catch (e) {
    const msg = String(e?.message || e);
    if (/NEEDS PASSWORD/i.test(msg)) return { ok: false, needsPassword: true };
    if (/password incorrect/i.test(msg)) return { ok: false, needsPassword: true, wrongPassword: !!password };
    return { ok: false, error: msg.slice(0, 200) };
  }
}

export const PASSWORD_PDF_MESSAGE =
  'This PDF needs a password to open. Tap “Protected PDF” on the upload page to unlock it on your phone with its password, then print.';

/**
 * For order creation: returns { buffer } to bill and check (unlocked when it
 * was only restricted), or { error } when the PDF truly needs a password.
 * Anything we can't unlock for another reason is passed through unchanged
 * (the printer may still manage), so a parser quirk never blocks a customer.
 */
export async function prepareOrderPdf(buffer) {
  if (!isEncryptedPdf(buffer)) return { buffer, unlocked: false };
  const r = await unlockPdf(buffer, '');
  if (r.ok) return { buffer: r.buffer, unlocked: true };
  if (r.needsPassword) return { error: PASSWORD_PDF_MESSAGE, needsPassword: true };
  console.warn('[pdf-unlock] could not unlock restricted PDF, passing through:', r.error);
  return { buffer, unlocked: false };
}
