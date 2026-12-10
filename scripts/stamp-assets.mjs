// Runs before every build (npm "prebuild"). Gives our own script and style links in the HTML pages a
// version (?v=<commit>), so a phone app or browser never mixes a new page with an old script or the
// other way round (that silently broke Save buttons once). Only our own /file.js and /file.css links, and module imports.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const dir = new URL('../public/', import.meta.url).pathname;
let v = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 10);
if (!v) { try { v = execSync('git rev-parse --short=10 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { v = String(Date.now()); } }

let changed = 0;
for (const f of readdirSync(dir).filter(n => n.endsWith('.html'))) {
  const p = dir + f, s = readFileSync(p, 'utf8');
  const out = s.replace(/((?:src|href)=")(\/[\w.-]+\.(?:js|css))(?:\?v=[\w-]*)?(")/g, `$1$2?v=${v}$3`);
  if (out !== s) { writeFileSync(p, out); changed++; }
}
// Module scripts load other modules by name (import ... from '/batch.js'): version those too.
for (const f of readdirSync(dir).filter(n => n.endsWith('.js'))) {
  const p = dir + f, s = readFileSync(p, 'utf8');
  const out = s.replace(/(from\s+['"])(\.?\/[\w.-]+\.js)(?:\?v=[\w-]*)?(['"])/g, `$1$2?v=${v}$3`);
  if (out !== s) { writeFileSync(p, out); changed++; }
}
console.log(`stamp-assets: ${changed} file(s) now load scripts/styles version ${v}`);
