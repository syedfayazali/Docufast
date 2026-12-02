// Hashing for PINs, passwords and one-time codes.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { settings } from '@/lib/settings';

export function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(String(pin), salt, 32).toString('hex')}`;
}

export function checkPin(pin, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = scryptSync(String(pin), salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const sha = v => createHash('sha256').update(String(v)).digest('hex');

export const otpHash = (email, code) => sha(`${email}|${code}|${settings.sessionSecret() || settings.ownerKey() || 'df'}`);
