// Download route for the PRINT AGENT. The agent is given a link to this route
// (not a blob URL). The link is signed and expires in 10 minutes, so a leaked
// or logged link stops working almost immediately and the file itself never
// has a public address.
import { Readable } from 'stream';
import { getJob, logFileAccess } from '@/lib/orders/jobs';
import { privateEnabled, readPrivate, verifyFileLink, isBlobUrl } from '@/lib/privateBlob';
import { api } from '@/lib/api';
import { isEncryptedPdf, unlockPdf } from '@/lib/pdfUnlock';

// Big scans take a while to stream to the shop; raise the function time limit.
export const config = { api: { responseLimit: false }, maxDuration: 60 };

async function handler(req, res) {

  const { code, e, s } = req.query;
  if (!verifyFileLink(code, e, s)) return res.status(403).json({ error: 'Link expired or invalid' });

  const job = await getJob(code);
  if (!job || !job.blob_url) {
    if (job) await logFileAccess({ code, shopId: job.shop_id, actor: 'agent', outcome: 'not_found' });
    return res.status(404).json({ error: 'File not found' });
  }

  // Access log (who opened which file, when). Only signed, unexpired links
  // reach this point, so unauthenticated traffic cannot fill the table.
  await logFileAccess({
    code, shopId: job.shop_id, actor: 'agent', outcome: 'opened',
    ip: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || null,
    userAgent: req.headers['user-agent'],
  });

  if (privateEnabled()) {
    const f = await readPrivate(job.blob_url);
    if (f && /\.pdf$/i.test(job.filename || '')) {
      // Restricted PDFs (admit cards etc.) carry "no printing" flags that make
      // printer software refuse them. They open without a password, so hand the
      // shop a normal, unlocked copy. Everything else is sent byte-for-byte.
      const bytes = Buffer.from(await new Response(f.stream).arrayBuffer());
      let out = bytes;
      if (isEncryptedPdf(bytes)) {
        const r = await unlockPdf(bytes, '');
        if (r.ok) out = r.buffer;
        else console.warn('[files] restricted PDF could not be unlocked', code, r.error || 'needs password');
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', String(out.length));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).send(out);
    }
    if (f) {
      res.setHeader('Content-Type', f.contentType);
      if (f.size) res.setHeader('Content-Length', String(f.size));
      res.setHeader('Cache-Control', 'no-store');
      return Readable.fromWeb(f.stream).pipe(res);
    }
  }

  // Older upload that still lives in the public store: send the agent there.
  if (isBlobUrl(job.blob_url)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, job.blob_url);
  }
  return res.status(404).json({ error: 'File not found' });
}

export default api({ GET: handler });
