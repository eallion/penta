import { getCookie } from 'hono/cookie';
import {
  MAX_2FA_ATTEMPTS,
  countUsers,
  createLoginChallenge,
  createSession,
  createUser,
  deleteExpiredSessions,
  deleteLoginChallenge,
  deleteSessionByToken,
  getLoginChallenge,
  getSessionUser,
  getUserById,
  getUserByUsername,
  incrementLoginChallenge,
  normalizeUsername,
  sanitizeUser,
  updateUserPasswordHash,
  validatePassword,
  validateUsername,
  verifyRecoveryCode,
  verifyUserPassword,
} from './accounts.js';
import { hashPassword, timingSafeEqual } from './crypto.js';
import {
  CHALLENGE_COOKIE,
  clearChallengeCookie,
  clearSessionCookie,
  getSessionToken,
  setChallengeCookie,
  setSessionCookie,
} from './http.js';
import { verifyTotp } from './totp.js';
import { createAuthenticationOptions, verifyAuthentication } from './webauthn.js';

async function readJson(c) {
  return c.req.json().catch(() => ({}));
}

function requestMeta(c) {
  return {
    userAgent: c.req.header('user-agent') || '',
    ip: (c.req.header('x-forwarded-for') || c.req.header('eo-connecting-ip') || '').split(',')[0].trim(),
  };
}

async function loginHandler(c) {
  const body = await readJson(c);
  const password = typeof body.password === 'string' ? body.password : '';
  const username = normalizeUsername(body.username || 'admin');
  const db = c.get('db');
  const env = c.env || {};
  let user = await getUserByUsername(db, username);

  if (!user && username === 'admin' && env.ADMIN_PASSWORD && timingSafeEqual(password, env.ADMIN_PASSWORD)) {
    user = await createUser(db, { username: 'admin', password: env.ADMIN_PASSWORD });
  }

  const check = await verifyUserPassword(user, password, env);
  if (!check.valid) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'invalid credentials' }, 401);
  }

  if (check.needsRehash) {
    await updateUserPasswordHash(db, user.id, await hashPassword(password));
  }
  await deleteExpiredSessions(db, user.id);

  if (user.totp_enabled) {
    const challengeToken = await createLoginChallenge(db, user.id);
    setChallengeCookie(c, challengeToken);
    c.header('Cache-Control', 'no-store');
    return c.json({ requires2fa: true });
  }

  const { token } = await createSession(db, user.id, { authMethod: 'password', ...requestMeta(c) });
  setSessionCookie(c, token);
  c.header('Cache-Control', 'no-store');
  return c.json({ user: sanitizeUser(user) });
}

async function verify2faHandler(c) {
  const body = await readJson(c);
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const db = c.get('db');
  const challengeToken = getCookie(c, CHALLENGE_COOKIE);
  const challenge = await getLoginChallenge(db, challengeToken);
  if (!challenge) {
    clearChallengeCookie(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '2fa challenge expired' }, 401);
  }

  const user = await getUserById(db, challenge.user_id);
  if (!user) {
    await deleteLoginChallenge(db, challenge.id);
    clearChallengeCookie(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ error: '2fa challenge expired' }, 401);
  }

  let valid = false;
  if (/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
    const afterCounter = user.totp_last_counter == null ? null : Number(user.totp_last_counter);
    const result = verifyTotp(user.totp_secret, code, afterCounter);
    valid = result.valid;
    if (valid) {
      await db
        .from('penta_users')
        .update({ totp_last_counter: result.counter, updated_at: new Date().toISOString() })
        .eq('id', user.id);
    }
  } else {
    valid = await verifyRecoveryCode(db, user.id, code);
  }

  if (!valid) {
    const attempts = (challenge.attempts || 0) + 1;
    if (attempts >= MAX_2FA_ATTEMPTS) {
      await deleteLoginChallenge(db, challenge.id);
      clearChallengeCookie(c);
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'too many attempts' }, 429);
    }
    await incrementLoginChallenge(db, challenge.id, attempts);
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'invalid code' }, 401);
  }

  await deleteLoginChallenge(db, challenge.id);
  clearChallengeCookie(c);
  const { token } = await createSession(db, user.id, { authMethod: 'totp', ...requestMeta(c) });
  setSessionCookie(c, token);
  c.header('Cache-Control', 'no-store');
  return c.json({ user: sanitizeUser(user) });
}

async function passkeyOptionsHandler(c) {
  const body = await readJson(c);
  const username = normalizeUsername(body.username || '');
  const db = c.get('db');
  let user = null;
  if (username) {
    user = await getUserByUsername(db, username);
    if (!user) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'passkey login failed' }, 400);
    }
  }
  const options = await createAuthenticationOptions(db, c, user);
  c.header('Cache-Control', 'no-store');
  return c.json(options);
}

async function passkeyVerifyHandler(c) {
  const body = await readJson(c);
  const db = c.get('db');
  try {
    const user = await verifyAuthentication(db, c, body.challengeId, body.response);
    const { token } = await createSession(db, user.id, { authMethod: 'passkey', ...requestMeta(c) });
    setSessionCookie(c, token);
    c.header('Cache-Control', 'no-store');
    return c.json({ user: sanitizeUser(user) });
  } catch (err) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: err.message || 'passkey verification failed' }, 400);
  }
}

async function logoutHandler(c) {
  const token = getSessionToken(c);
  if (token) await deleteSessionByToken(c.get('db'), token);
  clearSessionCookie(c);
  c.header('Cache-Control', 'no-store');
  return c.json({ ok: true });
}

async function statusHandler(c) {
  const token = getSessionToken(c);
  const result = token ? await getSessionUser(c.get('db'), token) : null;
  c.header('Cache-Control', 'no-store');
  if (result) {
    return c.json({ authenticated: true, user: sanitizeUser(result.user), setupRequired: false });
  }
  const users = await countUsers(c.get('db'));
  return c.json({ authenticated: false, setupRequired: users === 0 });
}

async function setupHandler(c) {
  const db = c.get('db');
  const users = await countUsers(db);
  if (users > 0) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'already initialized' }, 409);
  }
  const body = await readJson(c);
  const username = normalizeUsername(body.username);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!validateUsername(username)) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'username must be 3-32 chars: a-z, 0-9, ., _, -' }, 400);
  }
  if (!validatePassword(password)) {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'password must be 8-128 characters' }, 400);
  }
  const user = await createUser(db, { username, password });
  const { token } = await createSession(db, user.id, { authMethod: 'password', ...requestMeta(c) });
  setSessionCookie(c, token);
  c.header('Cache-Control', 'no-store');
  return c.json({ user: sanitizeUser(user) });
}

export function registerAuthRoutes(app, { basePath = '/api' } = {}) {
  app.post(`${basePath}/auth/login`, loginHandler);
  app.post(`${basePath}/admin/login`, loginHandler);
  app.post(`${basePath}/auth/2fa/verify`, verify2faHandler);
  app.post(`${basePath}/auth/passkey/options`, passkeyOptionsHandler);
  app.post(`${basePath}/auth/passkey/verify`, passkeyVerifyHandler);
  app.post(`${basePath}/auth/logout`, logoutHandler);
  app.get(`${basePath}/auth/status`, statusHandler);
  app.post(`${basePath}/auth/setup`, setupHandler);
}
