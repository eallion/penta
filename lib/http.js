import { getCookie, setCookie, deleteCookie } from 'hono/cookie';

export const SESSION_COOKIE = 'penta_session';
export const CHALLENGE_COOKIE = 'penta_2fa';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const CHALLENGE_TTL_SECONDS = 5 * 60;

function firstHeader(value) {
  if (!value) return '';
  return String(value).split(',')[0].trim();
}

export function getPublicOrigin(c) {
  const url = new URL(c.req.url);
  const proto = firstHeader(c.req.header('x-forwarded-proto')) || url.protocol.replace(':', '');
  const host = firstHeader(c.req.header('x-forwarded-host')) || c.req.header('host') || url.host;
  return `${proto}://${host}`;
}

export function isSecureRequest(c) {
  return getPublicOrigin(c).startsWith('https://');
}

export function sameOrigin() {
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next();
    const origin = c.req.header('origin');
    if (origin && origin !== getPublicOrigin(c)) {
      c.header('Cache-Control', 'no-store');
      return c.json({
        error: 'forbidden origin',
        debug: {
          origin,
          expected: getPublicOrigin(c),
          host: c.req.header('host'),
          xfh: c.req.header('x-forwarded-host'),
          xfp: c.req.header('x-forwarded-proto'),
          url: c.req.url,
          headers: Object.fromEntries(c.req.raw.headers.entries()),
        },
      }, 403);
    }
    await next();
  };
}

export function getSessionToken(c) {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (cookie) return cookie;
  const auth = c.req.header('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function getSessionTokenFromRequest(request) {
  const cookies = parseCookies(request.headers.get('cookie') || '');
  if (cookies[SESSION_COOKIE]) return cookies[SESSION_COOKIE];
  const auth = request.headers.get('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

export function setSessionCookie(c, token) {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(c) {
  deleteCookie(c, SESSION_COOKIE, { path: '/', secure: isSecureRequest(c), sameSite: 'Lax' });
}

export function setChallengeCookie(c, token) {
  setCookie(c, CHALLENGE_COOKIE, token, {
    httpOnly: true,
    secure: isSecureRequest(c),
    sameSite: 'Lax',
    path: '/api/auth',
    maxAge: CHALLENGE_TTL_SECONDS,
  });
}

export function clearChallengeCookie(c) {
  deleteCookie(c, CHALLENGE_COOKIE, { path: '/api/auth', secure: isSecureRequest(c), sameSite: 'Lax' });
}
