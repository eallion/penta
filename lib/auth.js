import { getSessionUser } from './accounts.js';
import { getSessionToken, getSessionTokenFromRequest } from './http.js';

export { sha256Hex, timingSafeEqual } from './crypto.js';

export function requireAuth() {
  return async (c, next) => {
    const token = getSessionToken(c);
    const result = token ? await getSessionUser(c.get('db'), token) : null;
    if (!result) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'unauthorized' }, 401);
    }
    c.set('user', result.user);
    c.set('session', result.session);
    await next();
  };
}

export async function isAuthenticatedRequest(db, request) {
  const token = getSessionTokenFromRequest(request);
  if (!token) return false;
  return !!(await getSessionUser(db, token));
}
