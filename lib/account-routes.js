import { requireAuth } from './auth.js';
import {
  countPasskeys,
  countUsers,
  createUser,
  deletePasskey,
  deleteRecoveryCodes,
  deleteUser,
  deleteUserSessions,
  getPasskeysByUser,
  getUserById,
  listUsers,
  replaceRecoveryCodes,
  sanitizeUser,
  updateUserPassword,
  validatePassword,
  verifyUserPassword,
} from './accounts.js';
import {
  createQrDataUrl,
  createTotp,
  generateRecoveryCodes,
  hashRecoveryCodes,
  verifyTotp,
} from './totp.js';
import { createRegistrationOptions, sanitizePasskey, verifyRegistration } from './webauthn.js';

async function readJson(c) {
  return c.req.json().catch(() => ({}));
}

export function registerAccountRoutes(app, { basePath = '/api' } = {}) {
  const auth = requireAuth();

  app.get(`${basePath}/admin/me`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    return c.json({
      user: sanitizeUser(user),
      totpEnabled: !!user.totp_enabled,
      passkeyCount: await countPasskeys(db, user.id),
    });
  });

  const changePasswordHandler = async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await readJson(c);
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    const check = await verifyUserPassword(user, currentPassword, c.env);
    if (!check.valid) {
      return c.json({ error: 'current password is wrong' }, 403);
    }
    if (!validatePassword(newPassword)) {
      return c.json({ error: 'new password must be 8-128 characters' }, 400);
    }
    await updateUserPassword(db, user.id, newPassword);
    await deleteUserSessions(db, user.id, c.get('session').id);
    return c.json({ ok: true });
  };

  app.put(`${basePath}/admin/account/password`, auth, changePasswordHandler);
  app.put(`${basePath}/admin/config/password`, auth, changePasswordHandler);

  app.post(`${basePath}/admin/account/2fa/setup`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    if (user.totp_enabled) {
      return c.json({ error: '2fa already enabled' }, 409);
    }
    const { secret, otpauthUrl } = createTotp(user.username);
    const qrDataUrl = await createQrDataUrl(otpauthUrl);
    const { error } = await db
      .from('penta_users')
      .update({
        totp_secret: secret,
        totp_enabled: false,
        totp_last_counter: null,
        totp_confirmed_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);
    if (error) throw new Error(error.message);
    return c.json({ secret, otpauthUrl, qrDataUrl });
  });

  app.post(`${basePath}/admin/account/2fa/enable`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await readJson(c);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (user.totp_enabled) {
      return c.json({ error: '2fa already enabled' }, 409);
    }
    if (!user.totp_secret) {
      return c.json({ error: 'start 2fa setup first' }, 400);
    }
    const totpResult = verifyTotp(user.totp_secret, code, null);
    if (!totpResult.valid) {
      return c.json({ error: 'invalid code' }, 400);
    }
    const now = new Date().toISOString();
    const { error } = await db
      .from('penta_users')
      .update({
        totp_enabled: true,
        totp_last_counter: totpResult.counter,
        totp_confirmed_at: now,
        updated_at: now,
      })
      .eq('id', user.id);
    if (error) throw new Error(error.message);
    const recoveryCodes = generateRecoveryCodes();
    await replaceRecoveryCodes(db, user.id, await hashRecoveryCodes(recoveryCodes));
    return c.json({ recoveryCodes });
  });

  app.post(`${basePath}/admin/account/2fa/disable`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await readJson(c);
    const password = typeof body.password === 'string' ? body.password : '';
    const check = await verifyUserPassword(user, password, c.env);
    if (!check.valid) {
      return c.json({ error: 'current password is wrong' }, 403);
    }
    const { error } = await db
      .from('penta_users')
      .update({
        totp_enabled: false,
        totp_secret: null,
        totp_last_counter: null,
        totp_confirmed_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);
    if (error) throw new Error(error.message);
    await deleteRecoveryCodes(db, user.id);
    return c.json({ ok: true });
  });

  app.get(`${basePath}/admin/account/passkeys`, auth, async (c) => {
    const passkeys = await getPasskeysByUser(c.get('db'), c.get('user').id);
    return c.json(passkeys.map(sanitizePasskey));
  });

  app.post(`${basePath}/admin/account/passkeys/options`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const passkeys = await getPasskeysByUser(db, user.id);
    return c.json(await createRegistrationOptions(db, c, user, passkeys));
  });

  app.post(`${basePath}/admin/account/passkeys/verify`, auth, async (c) => {
    const db = c.get('db');
    const user = c.get('user');
    const body = await readJson(c);
    try {
      const passkey = await verifyRegistration(db, c, user, body.challengeId, body.response, body.name);
      return c.json(sanitizePasskey(passkey), 201);
    } catch (err) {
      return c.json({ error: err.message || 'passkey verification failed' }, 400);
    }
  });

  app.delete(`${basePath}/admin/account/passkeys/:id`, auth, async (c) => {
    await deletePasskey(c.get('db'), c.req.param('id'), c.get('user').id);
    return c.json({ success: true });
  });

  app.get(`${basePath}/admin/users`, auth, async (c) => {
    return c.json(await listUsers(c.get('db')));
  });

  app.post(`${basePath}/admin/users`, auth, async (c) => {
    const body = await readJson(c);
    try {
      const user = await createUser(c.get('db'), {
        username: body.username,
        password: body.password,
      });
      return c.json(sanitizeUser(user), 201);
    } catch (err) {
      return c.json({ error: err.message || 'could not create user' }, 400);
    }
  });

  app.put(`${basePath}/admin/users/:id/password`, auth, async (c) => {
    const db = c.get('db');
    const targetId = c.req.param('id');
    const body = await readJson(c);
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!validatePassword(newPassword)) {
      return c.json({ error: 'new password must be 8-128 characters' }, 400);
    }
    const target = await getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'not found' }, 404);
    }
    await updateUserPassword(db, targetId, newPassword);
    if (targetId === c.get('user').id) {
      await deleteUserSessions(db, targetId, c.get('session').id);
    } else {
      await deleteUserSessions(db, targetId);
    }
    return c.json({ ok: true });
  });

  app.delete(`${basePath}/admin/users/:id`, auth, async (c) => {
    const db = c.get('db');
    const targetId = c.req.param('id');
    if (targetId === c.get('user').id) {
      return c.json({ error: 'cannot delete current user' }, 400);
    }
    const target = await getUserById(db, targetId);
    if (!target) {
      return c.json({ error: 'not found' }, 404);
    }
    if ((await countUsers(db)) <= 1) {
      return c.json({ error: 'cannot delete last user' }, 400);
    }
    await deleteUser(db, targetId);
    return c.json({ success: true });
  });
}
