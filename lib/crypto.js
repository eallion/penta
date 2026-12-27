import { randomBytes, scrypt as scryptCallback, timingSafeEqual as nodeTimingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const encoder = new TextEncoder();

export async function sha256Hex(text) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export async function hashPassword(password) {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${Buffer.from(derived).toString('base64url')}`;
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || !stored) return { valid: false, needsRehash: false };

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 6) return { valid: false, needsRehash: false };
    const [, N, r, p, saltB64, hashB64] = parts;
    try {
      const salt = Buffer.from(saltB64, 'base64url');
      const expected = Buffer.from(hashB64, 'base64url');
      const derived = Buffer.from(await scrypt(password, salt, expected.length, { N: Number(N), r: Number(r), p: Number(p) }));
      return {
        valid: derived.length === expected.length && nodeTimingSafeEqual(derived, expected),
        needsRehash: false,
      };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  if (stored.startsWith('sha256$')) {
    const expected = stored.slice('sha256$'.length);
    const actual = await sha256Hex(password);
    return { valid: timingSafeEqual(actual, expected), needsRehash: true };
  }

  return { valid: false, needsRehash: false };
}
