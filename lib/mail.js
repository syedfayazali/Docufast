import { settings } from '@/lib/settings';
// Sends the sign-in code. Preferred: Brevo (set BREVO_API_KEY, MAIL_FROM_EMAIL = a verified sender/domain
// address such as login@docufastindia.com, optional MAIL_FROM_NAME). Resend also works (RESEND_API_KEY + MAIL_FROM).
export function mailConfigured() { return !!(settings.brevoApiKey() || settings.resendApiKey()); }

export async function sendLoginCode(to, code) {
  const { html } = localMail('signin_code', paramsFrom({}, { code: String(code) }));
  if (!mailConfigured()) {
    if (settings.isProduction()) throw new Error('mail not configured');
    console.log(`[dev] sign-in code for ${to}: ${code}`);
    return;
  }
  if (settings.brevoApiKey()) {
    const r = await brevoMail('signin_code', to, { code: String(code) });
    if (!r.ok) throw new Error('brevo failed: ' + r.error);
    return;
  }
  const r = await guardedFetch('Resend', 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + settings.resendApiKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: settings.mailFrom() || 'DocuFast India <onboarding@resend.dev>', to: [to], subject: `${code} is your DocuFast sign-in code`, html, text: `Your DocuFast sign-in code is ${code}. It works for 10 minutes.` }),
  });
  if (!r.ok) throw new Error('mail failed: ' + r.status + ' ' + (await r.text()).slice(0, 200));
}

// A plain alert email to the owner (ALERT_EMAIL). Never throws: an alert must not break anything.
export async function sendAlert(subject, text) {
  const to = (settings.alertEmail() || '').trim();
  if (!to || !settings.brevoApiKey()) return false;
  try {
    const r = await brevoMail('staff_alert', to, { subject, lines: String(text).split(/\n{2,}/) }, { senderName: 'DocuFast alerts' });
    return r.ok;
  } catch { return false; }
}

// The customer's scan, attached (PDF, or one JPG per page). Returns { ok } or { ok: false, error }. Never throws.
// Brevo first, Resend as the fallback, the same as sign-in codes.
export async function sendScanEmail(to, { name, files, format, link = null, shop = 'DocuFast India' }) {
  if (!mailConfigured()) return { ok: false, error: 'E-mail is not set up on the server.' };
  const what = format === 'jpg' ? `${files.length} photo${files.length > 1 ? 's' : ''} (one per page)` : 'one PDF';
  const key = link ? 'scan_link' : 'scan_attached';
  const params = { file_name: name, shop, what, button: link ? { url: link, label: 'Download the PDF' } : null };
  const attachment = files.length ? files.map((f) => ({ name: f.name, content: Buffer.from(f.content).toString('base64') })) : undefined;
  const { html, text } = localMail(key, paramsFrom({}, params));
  const subject = subjectFor(key, params);
  // The mail service's own answer when it refuses, so the shop and the customer can see why.
  const why = async (svc, r) => `${svc} ${r.status}: ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`;
  try {
    if (settings.brevoApiKey()) {
      return await brevoMail(key, to, params, { attachment });
    }
    const r = await guardedFetch('Resend', 'https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: 'Bearer ' + settings.resendApiKey(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: settings.mailFrom() || 'DocuFast India <onboarding@resend.dev>', to: [to], subject, html, text,
        ...(files.length ? { attachments: files.map((f) => ({ filename: f.name, content: Buffer.from(f.content).toString('base64') })) } : {}) }),
    });
    return r.ok ? { ok: true } : { ok: false, error: await why('Resend', r) };
  } catch (e) { return { ok: false, error: 'mail error: ' + String(e.message || e).slice(0, 200) }; }
}

// ---- Brevo templates (lib/mailTemplates.js, the same file as the DocuFast app's) ----
import { guardedFetch } from '@/lib/core/breaker';
import { TEMPLATE_IDS, localMail, subjectFor, paramsFrom } from '@/lib/mailTemplates';

// Sends one of the shared templates through Brevo: as the Brevo template when it is set up there,
// otherwise (or if Brevo refuses it) as the identical built-in copy. { ok } or { ok: false, error }.
async function brevoMail(key, to, vars, { attachment, senderName } = {}) {
  const api = settings.brevoApiKey().trim().replace(/^["']|["']$/g, '');
  const params = paramsFrom({}, vars);
  if (vars.lines) params.lines = vars.lines;
  if (vars.button) params.button = vars.button;
  const sender = { name: senderName || settings.mailFromName() || 'DocuFast India', email: settings.mailFromEmail() || 'login@docufastindia.com' };
  const post = (body) => guardedFetch('Brevo', 'https://api.brevo.com/v3/smtp/email', {
    method: 'POST', headers: { 'api-key': api, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender, to: [{ email: to }], ...(attachment ? { attachment } : {}), ...body }),
  });
  const why = async (r) => `Brevo ${r.status}: ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)}`;
  try {
    const id = TEMPLATE_IDS[key];
    if (id) {
      const r = await post({ templateId: id, params, tags: ['tpl-' + key] });
      if (r.ok) return { ok: true };
      console.warn('brevo template', key, id, await why(r));   // the built-in copy goes instead
    }
    const { html, text } = localMail(key, params);
    const r = await post({ subject: subjectFor(key, params), htmlContent: html, textContent: text });
    return r.ok ? { ok: true } : { ok: false, error: await why(r) };
  } catch (e) { return { ok: false, error: 'mail error: ' + String(e.message || e).slice(0, 200) }; }
}
