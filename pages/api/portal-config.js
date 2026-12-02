// Public: what sign-in options the shop portal shows. The Google client ID is public by design.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ googleClientId: process.env.GOOGLE_CLIENT_ID || null });
}
