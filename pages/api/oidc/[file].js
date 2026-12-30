// /.well-known/openid-configuration and /.well-known/df-jwks.json (see next.config.js rewrites).
// Public on purpose: Google and the DocuFast app read the print server's PUBLIC key here to check
// the tokens it signs (lib/identity/printKey.js). Empty key list on Vercel.
import { printJwks, issuer } from '@/lib/identity/printKey';

export default function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  if (req.query.file === 'config') {
    const iss = issuer();
    return res.status(200).json({
      issuer: iss, jwks_uri: `${iss}/.well-known/df-jwks.json`,
      response_types_supported: ['id_token'], subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'], claims_supported: ['sub', 'aud', 'exp', 'iat', 'iss'],
    });
  }
  if (req.query.file === 'jwks') return res.status(200).json(printJwks());
  return res.status(404).json({ error: 'Not found' });
}
