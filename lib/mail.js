import { settings } from '@/lib/settings';
// Sends the sign-in code. Preferred: Brevo (set BREVO_API_KEY, MAIL_FROM_EMAIL = a verified sender/domain
// address such as login@docufastindia.com, optional MAIL_FROM_NAME). Resend also works (RESEND_API_KEY + MAIL_FROM).
export function mailConfigured() { return !!(settings.brevoApiKey() || settings.resendApiKey()); }

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
// Same look as the DocuFast app e-mails (navy header, gold accent, footer with help + business details).
function codeEmail(code) {
  const c = String(code).replace(/[^0-9A-Za-z]/g, '');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only"><title>DocuFast India sign-in code</title></head>
<body style="margin:0;padding:0;background-color:#EEF1F8;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#EEF1F8;font-size:1px;line-height:1px;">Your sign-in code is ${c}. It works for 10 minutes.&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#EEF1F8" style="background-color:#EEF1F8;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;border-radius:18px;overflow:hidden;background-color:#ffffff;">
  <tr><td bgcolor="#0A1D4D" style="background-color:#0A1D4D;padding:24px 32px 0 32px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="font-family:${FONT};font-size:22px;font-weight:800;color:#ffffff;">DocuFast India<sup style="color:#FFA600;font-size:11px;">&trade;</sup></td>
    <td align="right" style="font-family:${FONT};font-size:12px;color:#B9C4E6;">Documents made easy, Delivered to you.</td></tr></table></td></tr>
  <tr><td bgcolor="#0A1D4D" style="background-color:#0A1D4D;padding:24px 32px 30px 32px;">
    <span style="display:inline-block;background-color:#FFA600;color:#0A1D4D;font-family:${FONT};font-size:11px;font-weight:800;letter-spacing:1.4px;text-transform:uppercase;padding:6px 12px;border-radius:999px;">Sign in</span>
    <div style="font-family:${FONT};font-size:26px;font-weight:800;color:#ffffff;padding-top:14px;">Your sign-in code</div></td></tr>
  <tr><td height="5" bgcolor="#FFA600" style="background-color:#FFA600;font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td style="padding:28px 32px 8px 32px;font-family:${FONT};font-size:15px;line-height:1.6;color:#5B6580;">Enter this code in the DocuFast app to sign in.</td></tr>
  <tr><td style="padding:8px 32px 0 32px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td align="center" bgcolor="#FFF4DB" style="background-color:#FFF4DB;border:2px dashed #FFA600;border-radius:14px;padding:22px 12px;">
      <div style="font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:1.4px;text-transform:uppercase;color:#5B6580;">Sign-in code</div>
      <div style="font-family:'SFMono-Regular',Consolas,'Courier New',monospace;font-size:44px;line-height:1.2;font-weight:800;letter-spacing:12px;color:#0A1D4D;padding:8px 0 2px 12px;">${c}</div>
    </td></tr></table></td></tr>
  <tr><td style="padding:22px 32px 30px 32px;font-family:${FONT};font-size:14px;line-height:1.6;color:#5B6580;">
    The code works for 10 minutes. If you did not try to sign in, you can safely ignore this e-mail &mdash; nobody can sign in without the code.<br><br>
    <strong style="color:#1B2440;">Never share this code with anyone.</strong> Our team will never ask for it.</td></tr>
  <tr><td style="padding:22px 32px;border-top:1px solid #E3E8F4;font-family:${FONT};font-size:13px;line-height:1.7;color:#5B6580;">
    <strong style="color:#1B2440;">Need help?</strong> Email <a href="mailto:help@docufastindia.com" style="color:#0A1D4D;font-weight:600;">help@docufastindia.com</a>
    or WhatsApp <a href="https://wa.me/918374968022" style="color:#0A1D4D;font-weight:600;">+91 83749 68022</a><br><span style="color:#8A93AD;">Mon&ndash;Sat, 10:00 AM &ndash; 9:00 PM IST</span></td></tr>
  <tr><td bgcolor="#F6F8FD" style="background-color:#F6F8FD;padding:18px 32px 22px;font-family:${FONT};font-size:11px;line-height:1.7;color:#8A93AD;">
    DocuFast India &middot; Mahabubnagar, Telangana, India &ndash; 509001<br>Udyam Reg. No. UDYAM-TS-05-0067577<br>
    You received this e-mail because someone asked to sign in to DocuFast India with this address.</td></tr>
</table></td></tr></table></body></html>`;
}

export async function sendLoginCode(to, code) {
  const html = codeEmail(code);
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
        textContent: `Your DocuFast India sign-in code is ${code}.\n\nIt works for 10 minutes. Never share it with anyone; our team will never ask for it.\n\nNeed help? help@docufastindia.com · WhatsApp +91 83749 68022`,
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
