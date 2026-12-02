import { settings } from '@/lib/settings';
// Sends the sign-in code. Preferred: Brevo (set BREVO_API_KEY, MAIL_FROM_EMAIL = a verified sender/domain
// address such as login@docufastindia.com, optional MAIL_FROM_NAME). Resend also works (RESEND_API_KEY + MAIL_FROM).
export function mailConfigured() { return !!(settings.brevoApiKey() || settings.resendApiKey()); }

export async function sendLoginCode(to, code) {
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:420px;margin:auto;padding:24px;border:1px solid #E2E6EE;border-radius:14px">
  <div style="font-size:22px;font-weight:700;color:#0A2E6E">Docu<span style="color:#F4B000">Fast</span> India</div>
  <p style="color:#14213D;font-size:15px;margin:18px 0 6px">Your sign-in code</p>
  <div style="font-size:34px;letter-spacing:8px;font-weight:700;color:#0A2E6E;background:#E7ECF7;border-radius:10px;padding:14px;text-align:center">${code}</div>
  <p style="color:#5B6478;font-size:13px;margin-top:16px">Enter this in the DocuFast app. It works for 10 minutes. If you did not ask for it, ignore this email.</p></div>`;
  if (!mailConfigured()) {
    if (settings.isProduction()) throw new Error('mail not configured');
    console.log(`[dev] sign-in code for ${to}: ${code}`);
    return;
  }
  if (settings.brevoApiKey()) {
    // Pasted keys often carry spaces, line breaks or quotes: clean them.
    const key = settings.brevoApiKey().trim().replace(/^["']|["']$/g, '');
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: settings.mailFromName() || 'DocuFast India', email: settings.mailFromEmail() || 'login@docufastindia.com' },
        to: [{ email: to }], subject: `${code} is your DocuFast sign-in code`, htmlContent: html,
        textContent: `Your DocuFast sign-in code is ${code}. It works for 10 minutes.`,
      }),
    });
    if (!r.ok) throw new Error('brevo failed: ' + r.status + ' ' + (await r.text()).slice(0, 200) + ` (key starts "${key.slice(0, 8)}", length ${key.length}; an API key starts "xkeysib-")`);
    return;
  }
  const r = await fetch('https://api.resend.com/emails', {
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
    const key = settings.brevoApiKey().trim().replace(/^["']|["']$/g, '');
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'DocuFast alerts', email: settings.mailFromEmail() || 'login@docufastindia.com' }, to: [{ email: to }], subject, textContent: text }),
    });
    return r.ok;
  } catch { return false; }
}
