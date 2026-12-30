// Gives the customer's browser a 15-minute link to upload ONE file straight to the private R2 bucket
// (the file bytes never pass through this server). Size and type are checked here and fixed in the
// signature, so R2 refuses anything else. Used when R2 is on (/api/config says storage: 'r2');
// otherwise the browser uses /api/blob-upload-token (Vercel Blob) as before.
import crypto from 'crypto';
import { r2Enabled, presignPut } from '@/lib/r2';
import { rateLimit, clientIp } from '@/lib/core/rateLimit';
import { api } from '@/lib/api';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED_TYPES = [
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/tiff',
];

async function handler(req, res) {
  if (!r2Enabled()) return res.status(503).json({ error: 'Secure storage is not configured' });
  const { filename, type, size } = req.body || {};
  const n = Number(size);
  if (!ALLOWED_TYPES.includes(type)) return res.status(400).json({ error: 'This file type cannot be printed.' });
  if (!(n > 0) || n > MAX_UPLOAD_BYTES) return res.status(400).json({ error: 'File is too large (max 25MB).' });
  if (!(await rateLimit('upl:' + clientIp(req), 40, 600))) {
    return res.status(429).json({ error: 'Too many uploads from this connection. Please wait a few minutes.' });
  }
  const name = String(filename || 'file').replace(/[\u0000-\u001f/\\]/g, ' ').replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
  const key = `u/${crypto.randomUUID()}-${name}`;
  const signed = await presignPut(key, { contentType: type, size: n });
  return res.status(200).json(signed);
}

export default api({ POST: handler });
