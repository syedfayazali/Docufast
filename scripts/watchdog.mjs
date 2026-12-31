// Every 2 minutes (docufast-watchdog.timer): is the print server answering on this machine?
// 2 failed checks in a row -> restart it and e-mail ALERT_EMAIL; still down after that -> one more e-mail;
// back up -> "it's back" e-mail. Also restarts Caddy if it has stopped, and warns once a day when the disk is
// over 90% full. A whole-server outage (machine off, network down) is caught by Cloudflare's
// "Passive Origin Monitoring" notification instead, since this script dies with the machine.
import fs from 'fs';
import { execFileSync } from 'child_process';

const env = k => (process.env[k] || '').trim().replace(/^["']|["']$/g, '');
const STATE = (process.env.STATE_DIRECTORY || '/var/lib/docufast-watchdog') + '/state.json';
let s = { fails: 0, alerted: false, diskWarned: '' };
try { s = { ...s, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch {}
const save = () => { try { fs.writeFileSync(STATE, JSON.stringify(s)); } catch {} };
const now = () => new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

async function mail(subject, text) {
  const key = env('BREVO_API_KEY'), to = env('ALERT_EMAIL');
  if (!key || !to) { console.log('watchdog: (no mail settings) ' + subject); return; }
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name: 'DocuFast alerts', email: env('MAIL_FROM_EMAIL') || 'login@docufastindia.com' },
        to: [{ email: to }], subject, textContent: text + '\n\n' + now() + ' (IST), docufast-print server' }),
    });
    console.log('watchdog: mail', subject, r.status);
  } catch (e) { console.log('watchdog: mail failed', String(e.message || e).slice(0, 100)); }
}
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 60000 }).trim(); } catch (e) { return String(e.stdout || '').trim(); } };

async function healthy() {
  try { const r = await fetch('http://127.0.0.1:3000/api/config', { signal: AbortSignal.timeout(10000) }); return r.ok; }
  catch { return false; }
}

// Caddy (the web front door) should always be running.
if (sh('systemctl', ['is-active', 'caddy']) !== 'active') {
  sh('systemctl', ['restart', 'caddy']);
  if (Date.now() - (s.caddyMailAt || 0) > 3600e3) { s.caddyMailAt = Date.now(); await mail('DocuFast: web server (Caddy) was stopped, restarted it', 'Caddy was not running, so print. and software. were unreachable. The watchdog restarted it. Now: ' + sh('systemctl', ['is-active', 'caddy'])); }
}

if (await healthy()) {
  if (s.alerted) await mail('DocuFast: print server is back', 'The print server is answering again after ' + s.fails + ' failed checks (about ' + s.fails * 2 + ' minutes).');
  s.fails = 0; s.alerted = false;
} else {
  s.fails++;
  console.log('watchdog: check failed', s.fails);
  if (s.fails === 2) {
    sh('systemctl', ['restart', 'docufast-print']);
    s.alerted = true;
    await mail('DocuFast: print server stopped answering, restarted it', 'The print server did not answer twice in a row (about 4 minutes). The watchdog restarted it. You will get another e-mail if it is still down, and one when it is back.');
  } else if (s.fails === 5) {
    const log = sh('journalctl', ['-u', 'docufast-print', '-n', '15', '--no-pager', '-o', 'cat']).replace(/postgres(ql)?:\/\/\S+/g, '[url]').slice(-1500);
    await mail('DocuFast: print server is STILL DOWN', 'Restarting did not help. Shops cannot receive orders. Last log lines:\n\n' + log);
  }
}

// Disk over 90% full: warn once a day.
const pct = parseInt((sh('df', ['--output=pcent', '/']).split('\n')[1] || '0').replace('%', ''), 10);
const today = new Date().toISOString().slice(0, 10);
if (pct >= 90 && s.diskWarned !== today) { s.diskWarned = today; await mail('DocuFast: server disk ' + pct + '% full', 'The Oracle server disk is ' + pct + '% full. Old builds (/opt/docufast-print.old) and logs can be removed.'); }
save();
