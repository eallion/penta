import { randomUUID } from 'node:crypto';
import { hashPassword, randomToken, sha256Hex, timingSafeEqual, verifyPassword } from './crypto.js';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_2FA_ATTEMPTS = 5;

export function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

export function validateUsername(username) {
  return /^[a-z0-9._-]{3,32}$/.test(username);
}

export function validatePassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    totpEnabled: !!user.totp_enabled,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at || null,
  };
}

export async function getUserByUsername(db, username) {
  const { data, error } = await db
    .from('penta_users')
    .select('*')
    .eq('username', normalizeUsername(username))
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

export async function getUserById(db, id) {
  const { data, error } = await db.from('penta_users').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

export async function countUsers(db) {
  const { data, error } = await db.from('penta_users').select('id');
  if (error) throw new Error(error.message);
  return (data || []).length;
}

export async function createUser(db, { username, password, role = 'admin' }) {
  const normalized = normalizeUsername(username);
  if (!validateUsername(normalized)) throw new Error('username must be 3-32 chars: a-z, 0-9, ., _, -');
  if (!validatePassword(password)) throw new Error('password must be 8-128 characters');
  const existing = await getUserByUsername(db, normalized);
  if (existing) throw new Error('username already exists');
  const now = new Date().toISOString();
  const user = {
    id: randomUUID(),
    username: normalized,
    password_hash: await hashPassword(password),
    role,
    created_at: now,
    updated_at: now,
  };
  const { error } = await db.from('penta_users').insert(user);
  if (error) throw new Error(error.message);
  return user;
}

export async function updateUserPassword(db, userId, password) {
  if (!validatePassword(password)) throw new Error('password must be 8-128 characters');
  const { error } = await db
    .from('penta_users')
    .update({ password_hash: await hashPassword(password), updated_at: new Date().toISOString() })
    .eq('id', userId);
  if (error) throw new Error(error.message);
}

export async function updateUserPasswordHash(db, userId, passwordHash) {
  const { error } = await db
    .from('penta_users')
    .update({ password_hash: passwordHash, updated_at: new Date().toISOString() })
    .eq('id', userId);
  if (error) throw new Error(error.message);
}

export async function deleteUser(db, userId) {
  const { error } = await db.from('penta_users').delete().eq('id', userId);
  if (error) throw new Error(error.message);
}

export async function listUsers(db) {
  const [{ data: users, error: usersError }, { data: passkeys, error: passkeysError }] = await Promise.all([
    db.from('penta_users').select('id, username, role, totp_enabled, created_at, last_login_at').order('created_at', { ascending: true }),
    db.from('penta_passkeys').select('user_id'),
  ]);
  if (usersError) throw new Error(usersError.message);
  if (passkeysError) throw new Error(passkeysError.message);
  const counts = new Map();
  for (const row of passkeys || []) counts.set(row.user_id, (counts.get(row.user_id) || 0) + 1);
  return (users || []).map((user) => ({
    ...sanitizeUser(user),
    passkeyCount: counts.get(user.id) || 0,
  }));
}

export async function verifyUserPassword(user, password, env) {
  if (!user) return { valid: false, needsRehash: false };
  if (user.username === 'admin' && env?.ADMIN_PASSWORD && timingSafeEqual(password, env.ADMIN_PASSWORD)) {
    return { valid: true, needsRehash: false };
  }
  return verifyPassword(password, user.password_hash);
}

export async function createSession(db, userId, { authMethod = 'password', userAgent = '', ip = '' } = {}) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const session = {
    id: randomUUID(),
    user_id: userId,
    token_hash: tokenHash,
    auth_method: authMethod,
    user_agent: String(userAgent || '').slice(0, 512),
    ip: String(ip || '').slice(0, 128),
    created_at: now.toISOString(),
    last_seen_at: now.toISOString(),
    expires_at: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
  };
  const { error } = await db.from('penta_sessions').insert(session);
  if (error) throw new Error(error.message);
  const { error: userError } = await db
    .from('penta_users')
    .update({ last_login_at: now.toISOString() })
    .eq('id', userId);
  if (userError) throw new Error(userError.message);
  return { token, session };
}

export async function getSessionUser(db, token) {
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const { data: session, error } = await db
    .from('penta_sessions')
    .select('*')
    .eq('token_hash', tokenHash)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) {
    await db.from('penta_sessions').delete().eq('id', session.id);
    return null;
  }
  const user = await getUserById(db, session.user_id);
  if (!user) {
    await db.from('penta_sessions').delete().eq('id', session.id);
    return null;
  }
  return { session, user };
}

export async function deleteSessionByToken(db, token) {
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  const { error } = await db.from('penta_sessions').delete().eq('token_hash', tokenHash);
  if (error) throw new Error(error.message);
}

export async function deleteUserSessions(db, userId, exceptSessionId = null) {
  let query = db.from('penta_sessions').delete().eq('user_id', userId);
  if (exceptSessionId) query = query.neq('id', exceptSessionId);
  const { error } = await query;
  if (error) throw new Error(error.message);
}

export async function deleteExpiredSessions(db, userId) {
  const { error } = await db
    .from('penta_sessions')
    .delete()
    .eq('user_id', userId)
    .lt('expires_at', new Date().toISOString());
  if (error) throw new Error(error.message);
}

export async function createLoginChallenge(db, userId) {
  const token = randomToken(32);
  const challenge = {
    id: randomUUID(),
    user_id: userId,
    token_hash: await sha256Hex(token),
    attempts: 0,
    expires_at: new Date(Date.now() + CHALLENGE_TTL_MS).toISOString(),
  };
  const { error } = await db.from('penta_login_challenges').insert(challenge);
  if (error) throw new Error(error.message);
  return token;
}

export async function getLoginChallenge(db, token) {
  if (!token) return null;
  const { data, error } = await db
    .from('penta_login_challenges')
    .select('*')
    .eq('token_hash', await sha256Hex(token))
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  if (new Date(data.expires_at).getTime() <= Date.now()) {
    await db.from('penta_login_challenges').delete().eq('id', data.id);
    return null;
  }
  return data;
}

export async function incrementLoginChallenge(db, id, attempts) {
  const { error } = await db.from('penta_login_challenges').update({ attempts }).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function deleteLoginChallenge(db, id) {
  const { error } = await db.from('penta_login_challenges').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function createWebAuthnChallenge(db, { userId = null, challenge, type }) {
  const id = randomUUID();
  const { error } = await db.from('penta_webauthn_challenges').insert({
    id,
    user_id: userId,
    challenge,
    type,
    expires_at: new Date(Date.now() + CHALLENGE_TTL_MS).toISOString(),
  });
  if (error) throw new Error(error.message);
  return id;
}

export async function getWebAuthnChallenge(db, id) {
  if (!id) return null;
  const { data, error } = await db.from('penta_webauthn_challenges').select('*').eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  if (new Date(data.expires_at).getTime() <= Date.now()) {
    await db.from('penta_webauthn_challenges').delete().eq('id', data.id);
    return null;
  }
  return data;
}

export async function deleteWebAuthnChallenge(db, id) {
  const { error } = await db.from('penta_webauthn_challenges').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function getPasskeysByUser(db, userId) {
  const { data, error } = await db
    .from('penta_passkeys')
    .select('id, user_id, credential_id, public_key, counter, transports, name, created_at, last_used_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
}

export async function getPasskeyByCredentialId(db, credentialId) {
  const { data, error } = await db
    .from('penta_passkeys')
    .select('*')
    .eq('credential_id', credentialId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

export async function createPasskey(db, { userId, credentialId, publicKey, counter, transports, name }) {
  const passkey = {
    id: randomUUID(),
    user_id: userId,
    credential_id: credentialId,
    public_key: publicKey,
    counter: counter || 0,
    transports: transports || null,
    name: String(name || 'Passkey').slice(0, 80),
  };
  const { error } = await db.from('penta_passkeys').insert(passkey);
  if (error) throw new Error(error.message);
  return passkey;
}

export async function updatePasskeyUsage(db, id, counter) {
  const { error } = await db
    .from('penta_passkeys')
    .update({ counter, last_used_at: new Date().toISOString() })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

export async function deletePasskey(db, id, userId) {
  const { error } = await db.from('penta_passkeys').delete().eq('id', id).eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function countPasskeys(db, userId) {
  const { data, error } = await db.from('penta_passkeys').select('id').eq('user_id', userId);
  if (error) throw new Error(error.message);
  return (data || []).length;
}

export async function replaceRecoveryCodes(db, userId, codes) {
  const { error: deleteError } = await db.from('penta_recovery_codes').delete().eq('user_id', userId);
  if (deleteError) throw new Error(deleteError.message);
  const rows = codes.map((code) => ({
    id: randomUUID(),
    user_id: userId,
    code_hash: code.hash,
  }));
  if (rows.length === 0) return;
  const { error } = await db.from('penta_recovery_codes').insert(rows);
  if (error) throw new Error(error.message);
}

export async function verifyRecoveryCode(db, userId, code) {
  const normalized = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (normalized.length < 8) return false;
  const codeHash = await sha256Hex(normalized);
  const { data, error } = await db
    .from('penta_recovery_codes')
    .select('id')
    .eq('user_id', userId)
    .eq('code_hash', codeHash)
    .is('used_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return false;
  const { error: updateError } = await db
    .from('penta_recovery_codes')
    .update({ used_at: new Date().toISOString() })
    .eq('id', data.id);
  if (updateError) throw new Error(updateError.message);
  return true;
}

export async function deleteRecoveryCodes(db, userId) {
  const { error } = await db.from('penta_recovery_codes').delete().eq('user_id', userId);
  if (error) throw new Error(error.message);
}
