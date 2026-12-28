// Small helpers shared by the scan routes.
// The DocuFast app customer's private reference (app or WhatsApp): opens their own scans on any device.
export const refOf = (req) => String(req.headers['x-scan-ref'] || '').slice(0, 80);
export const tokenOf = (req) => String(req.headers['x-scan-token'] || (req.body && req.body.token) || '').slice(0, 64);
// Reads a raw request body (the page image) with a size cap.
export function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(Object.assign(new Error('too large'), { tooLarge: true })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
