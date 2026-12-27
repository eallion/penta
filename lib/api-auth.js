import { randomToken, sha256Hex, timingSafeEqual } from './crypto.js';
import { getPublicOrigin } from './http.js';
import { getApiConfig, getTurnstileConfig, isTurnstileEnabled } from './settings.js';

export const DEFAULT_API_CONFIG = {
  enabled: false,
  keyHash: '',
  keyPrefix: '',
  bypassTurnstile: true,
};

export function normalizeApiConfig(input = {}, existing = {}) {
  const source = { ...existing, ...input };
  return {
    enabled: source.enabled === true,
    keyHash: typeof source.keyHash === 'string' ? source.keyHash : '',
    keyPrefix: typeof source.keyPrefix === 'string' ? source.keyPrefix : '',
    bypassTurnstile: source.bypassTurnstile !== false,
  };
}

export function publicApiConfig(config = {}) {
  const normalized = normalizeApiConfig(config);
  return {
    enabled: normalized.enabled,
    keyPrefix: normalized.keyPrefix,
    hasKey: !!normalized.keyHash,
    bypassTurnstile: normalized.bypassTurnstile,
  };
}

export async function generateApiKey() {
  const key = `penta_${randomToken(24)}`;
  return {
    key,
    keyHash: await sha256Hex(key),
    keyPrefix: key.slice(0, 12),
  };
}

export async function verifyApiKey(key, config) {
  if (!key || !config?.keyHash) return false;
  const hash = await sha256Hex(key);
  return timingSafeEqual(hash, config.keyHash);
}

export function getApiKeyFromRequest(c) {
  const direct = c.req.header('x-api-key');
  if (direct && direct.trim()) return direct.trim();
  const auth = c.req.header('authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return '';
}

export function isSameOriginApiRequest(c) {
  const publicOrigin = getPublicOrigin(c);
  const origin = c.req.header('origin');
  if (origin && origin === publicOrigin) return true;
  const referer = c.req.header('referer');
  if (referer) {
    try {
      return new URL(referer).origin === publicOrigin;
    } catch {
      return false;
    }
  }
  return false;
}

export function isPublicApiPath(path, basePath = '/api') {
  if (!path.startsWith(`${basePath}/`)) return false;
  const rest = path.slice(basePath.length);
  if (rest === '/admin' || rest.startsWith('/admin/')) return false;
  if (rest === '/auth' || rest.startsWith('/auth/')) return false;
  return true;
}

export function getTurnstileSecret(c, config) {
  return c.env?.TURNSTILE_SECRET_KEY || config?.secretKey || '';
}

export async function verifyTurnstileToken(secret, token, remoteip = '') {
  if (!secret || !token) return false;
  const body = new URLSearchParams({ secret, response: token });
  if (remoteip) body.set('remoteip', remoteip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data?.success === true;
  } catch {
    return false;
  }
}

export function createApiAuthMiddleware({ basePath = '/api' } = {}) {
  return async (c, next) => {
    if (c.req.method === 'OPTIONS' || !isPublicApiPath(c.req.path, basePath)) {
      return next();
    }

    const apiConfig = await getApiConfig(c.get('db'));
    if (apiConfig.enabled) {
      const sameOrigin = isSameOriginApiRequest(c);
      if (!sameOrigin) {
        const key = getApiKeyFromRequest(c);
        if (!(await verifyApiKey(key, apiConfig))) {
          c.header('Cache-Control', 'no-store');
          return c.json({ error: 'api key required' }, 401);
        }
      }
    }

    const rest = c.req.path.slice(basePath.length);
    if (apiConfig.bypassTurnstile === false && rest !== '/config/turnstile') {
      const turnstileConfig = await getTurnstileConfig(c.get('db'));
      if (isTurnstileEnabled(turnstileConfig, c.env)) {
        const token = c.req.header('x-turnstile-token') || '';
        const secret = getTurnstileSecret(c, turnstileConfig);
        const remoteip = c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || '';
        if (!(await verifyTurnstileToken(secret, token, remoteip))) {
          c.header('Cache-Control', 'no-store');
          return c.json({ error: 'turnstile required' }, 403);
        }
      }
    }

    await next();
  };
}
