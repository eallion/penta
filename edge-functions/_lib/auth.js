import { KEYS } from './data.js';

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

export async function getAdminConfig(kv) {
  return (await kv.get(KEYS.admin, 'json')) || {};
}

export async function expectedPasswordHash(kv, env) {
  if (env?.ADMIN_PASSWORD) return sha256Hex(env.ADMIN_PASSWORD);
  const config = await getAdminConfig(kv);
  return config.passwordHash || sha256Hex('penta');
}

export async function isAdminRequest(kv, request) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return false;
  const config = await getAdminConfig(kv);
  return !!config.tokenValue && timingSafeEqual(token, config.tokenValue);
}

export function adminAuth(kv) {
  return async (c, next) => {
    if (!(await isAdminRequest(kv, c.req.raw))) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  };
}
