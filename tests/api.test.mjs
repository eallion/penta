import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TOTP, Secret } from 'otpauth';
import { createApiApp } from '../lib/app.js';
import { handleImageRequest } from '../lib/images.js';
import { createUser, getPasskeysByUser, getUserByUsername } from '../lib/accounts.js';
import { sha256Hex, verifyPassword } from '../lib/crypto.js';
import { toRow, getPrivateIds } from '../lib/data.js';
import { setSetting } from '../lib/settings.js';
import { MemoryDb } from './mock-pg.mjs';
import { MemoryBlob } from './mock-blob.mjs';

const fixturesDir = new URL('./fixtures/', import.meta.url);
const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`${name}.json`, fixturesDir), 'utf8'));
const allRecords = fixture('pentas-all-desc').body.data.slice().sort((a, b) => a.id - b.id);
const ADMIN_PASSWORD = 'secret123';

function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const raw = res.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function getCookieFromResponse(res, name) {
  for (const cookie of getSetCookies(res)) {
    const [pair] = cookie.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0 && pair.slice(0, idx).trim() === name) return pair.slice(idx + 1).trim();
  }
  return '';
}

function cookieHeader(name, value) {
  return { Cookie: `${name}=${value}` };
}

async function setup(overrides = {}) {
  const privateIds = new Set(overrides.privateIds || []);
  const pentas = allRecords.map((record) => toRow(record, !privateIds.has(record.id)));
  const db = new MemoryDb({
    pentas,
    settings: {
      turnstile: { enabled: false, siteKey: 'kv-site-key' },
      champions: {
        64: { id: 'LeeSin', name: 'Lee Sin', nameZh: '盲僧', title: 'the Blind Monk', titleZh: '李青' },
      },
      ...overrides.settings,
    },
    sequence: 134,
  });
  const blob = new MemoryBlob();
  const app = createApiApp({ db, blob });
  const call = (path, init = {}) => app.request(`http://localhost${path}`, init);
  const callImage = (path, init = {}) => {
    const request = new Request(`http://localhost${path}`, init);
    return handleImageRequest(request, {}, { db, blob });
  };
  const adminUser = await createUser(db, { username: 'admin', password: ADMIN_PASSWORD });
  const login = async (username = 'admin', password = ADMIN_PASSWORD, env = undefined) => {
    const res = await app.request(
      'http://localhost/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      },
      env
    );
    return { res, cookie: getCookieFromResponse(res, 'penta_session') };
  };
  const { cookie } = await login();
  const auth = cookieHeader('penta_session', cookie);
  return { db, blob, app, call, callImage, auth, adminUser, login };
}

test('public API responses match the live production fixtures', async () => {
  const { call } = await setup();
  const cases = {
    'pentas-all-desc': '/api/pentas?limit=1000&page=1',
    'pentas-all-asc': '/api/pentas?limit=1000&page=1&sort=asc',
    'pentas-page2': '/api/pentas?limit=20&page=2',
    'pentas-champion': '/api/pentas?limit=100&champion=LeeSin',
    'pentas-year': '/api/pentas?limit=100&year=2024',
    'pentas-map': `/api/pentas?limit=100&map=${encodeURIComponent('嚎哭深渊')}`,
    'pentas-title': `/api/pentas?limit=100&title=${encodeURIComponent('盲僧')}`,
    'pentas-name': `/api/pentas?limit=100&name=${encodeURIComponent('李青')}`,
    'pentas-id-70': '/api/pentas/70',
    'pentas-id-missing': '/api/pentas/99999',
    'pentas-stats': '/api/pentas/stats',
    'config-turnstile': '/api/config/turnstile',
    'champion-64': '/api/lol/champion/64',
    'champion-missing': '/api/lol/champion/9999',
  };
  for (const [name, path] of Object.entries(cases)) {
    const expected = fixture(name);
    const res = await call(path);
    assert.equal(res.status, expected.status, `${name} status`);
    assert.equal(JSON.stringify(await res.json()), JSON.stringify(expected.body), `${name} body`);
  }
});

test('public endpoints send cache headers, ETag and CORS', async () => {
  const { call } = await setup();
  const res = await call('/api/pentas?limit=2');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.match(res.headers.get('cache-control'), /public/);
  assert.match(res.headers.get('cache-control'), /s-maxage=60/);
  const etag = res.headers.get('etag');
  assert.ok(etag);

  const notModified = await call('/api/pentas?limit=2', { headers: { 'If-None-Match': etag } });
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get('etag'), etag);

  const strong = await call('/api/pentas?limit=2', { headers: { 'If-None-Match': etag.replace(/^W\//, '') } });
  assert.equal(strong.status, 304);

  const preflight = await call('/api/pentas', { method: 'OPTIONS', headers: { Origin: 'https://blog.example', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

  const random = await call('/api/pentas/random');
  assert.equal(random.headers.get('cache-control'), 'no-store');
  const turnstile = await call('/api/config/turnstile');
  assert.equal(turnstile.headers.get('cache-control'), 'no-store');
});

test('private records are hidden from every public endpoint', async () => {
  const { call, auth, db } = await setup({ privateIds: [134, 70] });

  const list = await (await call('/api/pentas?limit=1000')).json();
  assert.equal(list.pagination.total, 131);
  assert.ok(!list.data.some((p) => p.id === 134 || p.id === 70));

  const stats = await (await call('/api/pentas/stats')).json();
  assert.equal(stats.total, 131);
  assert.equal(stats.byChampion.Swain, undefined);
  assert.equal(stats.byChampion.Ezreal, 3);

  assert.equal((await call('/api/pentas/134')).status, 404);
  assert.equal((await call('/api/pentas/70')).status, 404);

  for (let i = 0; i < 40; i++) {
    const random = await (await call('/api/pentas/random')).json();
    assert.ok(random.id !== 134 && random.id !== 70);
  }

  const adminList = await (await call('/api/admin/pentas', { headers: auth })).json();
  assert.equal(adminList.length, 133);
  const visibility = await (await call('/api/admin/visibility', { headers: auth })).json();
  assert.deepEqual(visibility.privateIds.sort((a, b) => a - b), [70, 134]);
  assert.deepEqual(await getPrivateIds(db), [70, 134]);
});

test('admin auth: login, session cookie, env password override and origin check', async () => {
  const { call, auth, app, db } = await setup();
  const unauth = await call('/api/admin/pentas');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('cache-control'), 'no-store');
  assert.equal((await call('/api/admin/pentas', { headers: { Cookie: 'penta_session=nope' } })).status, 401);

  const badLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);
  assert.deepEqual(await badLogin.json(), { error: 'invalid credentials' });

  const badOrigin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(badOrigin.status, 403);
  assert.deepEqual(await badOrigin.json(), { error: 'forbidden origin' });

  const login = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('cache-control'), 'no-store');
  const cookie = getCookieFromResponse(login, 'penta_session');
  assert.ok(cookie);
  const loginBody = await login.json();
  assert.equal(loginBody.user.username, 'admin');

  const pagesLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://penta.example.com', 'eo-pages-host': 'penta.example.com' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(pagesLogin.status, 200);
  assert.match(pagesLogin.headers.get('set-cookie'), /Secure/);

  const me = await call('/api/admin/me', { headers: cookieHeader('penta_session', cookie) });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.username, 'admin');

  const envDb = new MemoryDb({ pentas: [] });
  await createUser(envDb, { username: 'admin', password: 'storedpass123' });
  const envApp = createApiApp({ db: envDb, blob: new MemoryBlob() });
  const envLogin = await envApp.request(
    'http://localhost/api/auth/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'from-env' }),
    },
    { ADMIN_PASSWORD: 'from-env' }
  );
  assert.equal(envLogin.status, 200);
  const envCookie = getCookieFromResponse(envLogin, 'penta_session');
  const after = await envApp.request(
    'http://localhost/api/admin/me',
    { headers: cookieHeader('penta_session', envCookie) },
    { ADMIN_PASSWORD: 'from-env' }
  );
  assert.equal(after.status, 200);

  const list = await call('/api/admin/pentas', { headers: auth });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 133);
  assert.ok(db);
});

test('admin CRUD keeps the existing record shape and handles visibility', async () => {
  const { call, auth, db } = await setup();

  const missing = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ champion: 'Ahri' }),
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await missing.json(), { error: 'champion and imageUrl required' });

  const created = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      heroId: '103',
      champion: 'Ahri',
      name: '九尾妖狐',
      title: '阿狸',
      map: '召唤师峡谷',
      date: '2026-12-01T10:00:00.000Z',
      imageUrl: 'https://images.eallion.com/images/penta/screenshot/20261201-Ahri.jpg',
    }),
  });
  assert.equal(created.status, 201);
  const record = await created.json();
  assert.deepEqual(Object.keys(record), ['id', 'heroId', 'name', 'champion', 'title', 'map', 'date', 'imageUrl']);
  assert.equal(record.id, 135);
  assert.equal(db.sequence, 135);

  const privateCreated = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ champion: 'Yasuo', imageUrl: 'https://images.eallion.com/x.jpg', public: false }),
  });
  assert.equal(privateCreated.status, 201);
  const privateRecord = await privateCreated.json();
  assert.equal(privateRecord.id, 136);
  assert.equal(privateRecord.name, 'Yasuo');
  assert.deepEqual(await getPrivateIds(db), [136]);
  assert.equal((await call('/api/pentas/136')).status, 404);

  const updated = await call('/api/admin/pentas/135', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '九尾妖狐', public: false }),
  });
  assert.equal(updated.status, 200);
  const updatedRecord = await updated.json();
  assert.equal(updatedRecord.title, '九尾妖狐');
  assert.equal(updatedRecord.public, undefined);
  assert.equal((await call('/api/pentas/135')).status, 404);
  assert.deepEqual(await getPrivateIds(db), [135, 136]);

  const republished = await call('/api/admin/pentas/135', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ public: true }),
  });
  assert.equal(republished.status, 200);
  assert.equal((await call('/api/pentas/135')).status, 200);
  assert.deepEqual(await getPrivateIds(db), [136]);

  const deleted = await call('/api/admin/pentas/136', { method: 'DELETE', headers: auth });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { success: true });
  assert.equal((await call('/api/admin/pentas/136', { method: 'DELETE', headers: auth })).status, 404);
  assert.deepEqual(await getPrivateIds(db), []);
});

test('upload token, Blob image serving and private image access control', async () => {
  const { call, callImage, auth, blob } = await setup();

  assert.equal((await call('/api/admin/upload-token')).status, 401);

  const tokenRes = await call('/api/admin/upload-token?key=20261201-Ahri&content-type=image/png', { headers: auth });
  assert.equal(tokenRes.status, 200);
  const token = await tokenRes.json();
  assert.match(token.key, /^images\/20261201-Ahri-[0-9a-f]{8}\.png$/);
  assert.equal(token.url, `http://localhost/img/${token.key}`);
  assert.equal(token.uploadUrl, `https://upload.test/${token.key}?type=image%2Fpng`);
  assert.ok(token.expires > Math.floor(Date.now() / 1000));

  const publicToken = await (await call('/api/admin/upload-token?key=20261201-Ahri&content-type=image/png', {
    headers: { ...auth, 'eo-pages-host': 'penta.example.com' },
  })).json();
  assert.match(publicToken.url, /^https:\/\/penta\.example\.com\/img\//);

  const jpeg = await (await call('/api/admin/upload-token?key=20261201-Ahri.jpg&content-type=image/jpeg', { headers: auth })).json();
  assert.match(jpeg.key, /^images\/20261201-Ahri-[0-9a-f]{8}\.jpg$/);
  const fallback = await (await call('/api/admin/upload-token?key=bad&content-type=image/svg+xml', { headers: auth })).json();
  assert.match(fallback.key, /^images\/bad-[0-9a-f]{8}\.jpg$/);

  const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
  await blob.set(token.key, bytes);

  const created = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ champion: 'Ahri', imageUrl: token.url }),
  });
  const record = await created.json();

  const publicImage = await callImage(`/img/${token.key}`);
  assert.equal(publicImage.status, 200);
  assert.equal(publicImage.headers.get('content-type'), 'image/png');
  assert.equal(publicImage.headers.get('cache-control'), 'public, max-age=60, s-maxage=60');
  assert.deepEqual(new Uint8Array(await publicImage.arrayBuffer()), bytes);

  await call(`/api/admin/pentas/${record.id}`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ public: false }),
  });

  const privateImage = await callImage(`/img/${token.key}`);
  assert.equal(privateImage.status, 404);
  assert.equal(privateImage.headers.get('cache-control'), 'no-store');
  const adminImage = await callImage(`/img/${token.key}`, { headers: auth });
  assert.equal(adminImage.status, 200);
  assert.equal(adminImage.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await adminImage.arrayBuffer()), bytes);

  const orphan = await callImage('/img/images/orphan-12345678.jpg');
  assert.equal(orphan.status, 404);
  assert.equal(orphan.headers.get('cache-control'), 'no-store');
  await blob.set('images/orphan-12345678.jpg', bytes);
  assert.equal((await callImage('/img/images/orphan-12345678.jpg')).status, 404);
  assert.equal((await callImage('/img/images/orphan-12345678.jpg', { headers: auth })).status, 200);

  assert.equal((await callImage('/img/not-images/x.jpg')).status, 404);
  assert.equal((await callImage('/img/images/../secret.jpg')).status, 404);

  const missing = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ champion: 'Ahri', imageUrl: 'http://localhost/img/images/missing-12345678.jpg' }),
  });
  const missingRecord = await missing.json();
  const missingImage = await callImage('/img/images/missing-12345678.jpg');
  assert.equal(missingImage.status, 404);
  assert.equal(missingImage.headers.get('cache-control'), 'no-store');
  await call(`/api/admin/pentas/${missingRecord.id}`, { method: 'DELETE', headers: auth });

  await call(`/api/admin/pentas/${record.id}`, { method: 'DELETE', headers: auth });
  assert.equal(blob.map.has(token.key), false);
});

test('turnstile config and password change keep existing behavior', async () => {
  const { call, auth, db } = await setup();

  const adminConfig = await (await call('/api/admin/config/turnstile', { headers: auth })).json();
  assert.deepEqual(adminConfig, { configured: true, config: { enabled: false, siteKey: 'kv-site-key' } });

  const saved = await call('/api/admin/config/turnstile', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, siteKey: 'new-key' }),
  });
  assert.deepEqual(await saved.json(), { success: true });
  assert.deepEqual(await (await call('/api/config/turnstile')).json(), { siteKey: 'new-key' });

  const wrong = await call('/api/admin/account/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'nope', newPassword: 'newpass123' }),
  });
  assert.equal(wrong.status, 403);
  assert.deepEqual(await wrong.json(), { error: 'current password is wrong' });

  const short = await call('/api/admin/account/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: ADMIN_PASSWORD, newPassword: 'abc' }),
  });
  assert.equal(short.status, 400);

  const changed = await call('/api/admin/account/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: ADMIN_PASSWORD, newPassword: 'newpass123' }),
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { ok: true });
  const user = await getUserByUsername(db, 'admin');
  assert.equal((await verifyPassword('newpass123', user.password_hash)).valid, true);
  assert.equal((await verifyPassword('newpass123', user.password_hash)).needsRehash, false);

  const oldLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'newpass123' }),
  });
  assert.equal(newLogin.status, 200);
});

test('turnstile site key falls back to env when settings have no override', async () => {
  const db = new MemoryDb({ pentas: [] });
  const app = createApiApp({ db, blob: new MemoryBlob() });
  const res = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res.json(), { siteKey: 'env-key' });

  await setSetting(db, 'turnstile', { enabled: true, siteKey: 'kv-key' });
  const res2 = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res2.json(), { siteKey: 'kv-key' });

  await setSetting(db, 'turnstile', { enabled: false, siteKey: 'kv-key' });
  const res3 = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res3.json(), { siteKey: '' });
});

test('account setup, session cookie and logout', async () => {
  const db = new MemoryDb({ pentas: [] });
  const app = createApiApp({ db, blob: new MemoryBlob() });
  const call = (path, init = {}) => app.request(`http://localhost${path}`, init);

  const status = await call('/api/auth/status');
  assert.deepEqual(await status.json(), { authenticated: false, setupRequired: true });

  const setupRes = await call('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'password123' }),
  });
  assert.equal(setupRes.status, 200);
  const setupBody = await setupRes.json();
  assert.equal(setupBody.user.username, 'owner');
  const cookie = getCookieFromResponse(setupRes, 'penta_session');
  assert.ok(cookie);

  const secondSetup = await call('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'other', password: 'password123' }),
  });
  assert.equal(secondSetup.status, 409);

  const me = await call('/api/admin/me', { headers: cookieHeader('penta_session', cookie) });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.username, 'owner');

  const logout = await call('/api/auth/logout', { method: 'POST', headers: cookieHeader('penta_session', cookie) });
  assert.equal(logout.status, 200);
  assert.deepEqual(await logout.json(), { ok: true });
  assert.equal((await call('/api/admin/me', { headers: cookieHeader('penta_session', cookie) })).status, 401);

  const statusAfter = await call('/api/auth/status');
  assert.deepEqual(await statusAfter.json(), { authenticated: false, setupRequired: false });
});

test('2FA setup, TOTP login, recovery codes and replay protection', async () => {
  const { call, auth, db } = await setup();

  const setupRes = await call('/api/admin/account/2fa/setup', { method: 'POST', headers: auth });
  assert.equal(setupRes.status, 200);
  const setupBody = await setupRes.json();
  assert.match(setupBody.secret, /^[A-Z2-7]+$/);
  assert.match(setupBody.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.match(setupBody.qrDataUrl, /^data:image\/png;base64,/);

  const secret = Secret.fromBase32(setupBody.secret);
  const enableCode = TOTP.generate({ secret });
  const enableRes = await call('/api/admin/account/2fa/enable', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: enableCode }),
  });
  assert.equal(enableRes.status, 200);
  const { recoveryCodes } = await enableRes.json();
  assert.equal(recoveryCodes.length, 8);
  for (const code of recoveryCodes) assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);

  await call('/api/auth/logout', { method: 'POST', headers: auth });

  const passwordLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(passwordLogin.status, 200);
  assert.deepEqual(await passwordLogin.json(), { requires2fa: true });
  const challengeCookie = getCookieFromResponse(passwordLogin, 'penta_2fa');
  assert.ok(challengeCookie);

  const wrongCode = await call('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cookieHeader('penta_2fa', challengeCookie) },
    body: JSON.stringify({ code: '000000' }),
  });
  assert.equal(wrongCode.status, 401);
  assert.deepEqual(await wrongCode.json(), { error: 'invalid code' });

  const nextCode = TOTP.generate({ secret, timestamp: Date.now() + 30000 });
  const verified = await call('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cookieHeader('penta_2fa', challengeCookie) },
    body: JSON.stringify({ code: nextCode }),
  });
  assert.equal(verified.status, 200);
  const sessionCookie = getCookieFromResponse(verified, 'penta_session');
  assert.ok(sessionCookie);
  const me = await call('/api/admin/me', { headers: cookieHeader('penta_session', sessionCookie) });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).totpEnabled, true);

  await call('/api/auth/logout', { method: 'POST', headers: cookieHeader('penta_session', sessionCookie) });
  const replayLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const replayChallenge = getCookieFromResponse(replayLogin, 'penta_2fa');
  const replay = await call('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cookieHeader('penta_2fa', replayChallenge) },
    body: JSON.stringify({ code: nextCode }),
  });
  assert.equal(replay.status, 401);

  const recoveryLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const recoveryChallenge = getCookieFromResponse(recoveryLogin, 'penta_2fa');
  const recoveryVerify = await call('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cookieHeader('penta_2fa', recoveryChallenge) },
    body: JSON.stringify({ code: recoveryCodes[0] }),
  });
  assert.equal(recoveryVerify.status, 200);
  const recoverySession = getCookieFromResponse(recoveryVerify, 'penta_session');
  assert.ok(recoverySession);

  const reuseLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const reuseChallenge = getCookieFromResponse(reuseLogin, 'penta_2fa');
  const reuse = await call('/api/auth/2fa/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...cookieHeader('penta_2fa', reuseChallenge) },
    body: JSON.stringify({ code: recoveryCodes[0] }),
  });
  assert.equal(reuse.status, 401);

  const disable = await call('/api/admin/account/2fa/disable', {
    method: 'POST',
    headers: { ...cookieHeader('penta_session', recoverySession), 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: ADMIN_PASSWORD }),
  });
  assert.equal(disable.status, 200);
  const plainLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  assert.equal(plainLogin.status, 200);
  assert.equal((await plainLogin.json()).user.username, 'admin');
  assert.ok(db);
});

test('passkey options and account passkey management', async () => {
  const { call, auth, db, adminUser } = await setup();

  const optionsRes = await call('/api/admin/account/passkeys/options', { method: 'POST', headers: auth });
  assert.equal(optionsRes.status, 200);
  const options = await optionsRes.json();
  assert.ok(options.challenge);
  assert.ok(options.challengeId);
  assert.equal(options.rp.id, 'localhost');
  assert.ok(options.user.id);

  const list = await call('/api/admin/account/passkeys', { headers: auth });
  assert.deepEqual(await list.json(), []);

  const invalid = await call('/api/admin/account/passkeys/verify', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: options.challengeId, response: { id: 'bad' }, name: 'Test' }),
  });
  assert.equal(invalid.status, 400);

  const authOptions = await call('/api/auth/passkey/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(authOptions.status, 200);
  const authOptionsBody = await authOptions.json();
  assert.ok(authOptionsBody.challenge);
  assert.ok(authOptionsBody.challengeId);
  assert.equal(authOptionsBody.rpId, 'localhost');

  const unknownUser = await call('/api/auth/passkey/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'nobody' }),
  });
  assert.equal(unknownUser.status, 400);

  const passkeyId = crypto.randomUUID();
  await db.from('penta_passkeys').insert({
    id: passkeyId,
    user_id: adminUser.id,
    credential_id: 'cred-1',
    public_key: 'pk',
    counter: 0,
    transports: ['internal'],
    name: 'Test key',
  });
  const listWithPasskey = await call('/api/admin/account/passkeys', { headers: auth });
  const passkeys = await listWithPasskey.json();
  assert.equal(passkeys.length, 1);
  assert.equal(passkeys[0].name, 'Test key');
  assert.deepEqual(passkeys[0].transports, ['internal']);
  assert.equal((await getPasskeysByUser(db, adminUser.id)).length, 1);

  const deleted = await call(`/api/admin/account/passkeys/${passkeyId}`, { method: 'DELETE', headers: auth });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await (await call('/api/admin/account/passkeys', { headers: auth })).json(), []);
});

test('user management: create, list, reset password and delete', async () => {
  const { call, auth, db, adminUser } = await setup();

  const created = await call('/api/admin/users', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Editor', password: 'password123' }),
  });
  assert.equal(created.status, 201);
  const editor = await created.json();
  assert.equal(editor.username, 'editor');

  const list = await call('/api/admin/users', { headers: auth });
  const users = await list.json();
  assert.equal(users.length, 2);
  const editorRow = users.find((u) => u.id === editor.id);
  assert.equal(editorRow.passkeyCount, 0);
  assert.equal(editorRow.totpEnabled, false);

  const reset = await call(`/api/admin/users/${editor.id}/password`, {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ newPassword: 'newpass456' }),
  });
  assert.equal(reset.status, 200);

  const oldLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'editor', password: 'password123' }),
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'editor', password: 'newpass456' }),
  });
  assert.equal(newLogin.status, 200);

  const deleteSelf = await call(`/api/admin/users/${adminUser.id}`, { method: 'DELETE', headers: auth });
  assert.equal(deleteSelf.status, 400);
  assert.deepEqual(await deleteSelf.json(), { error: 'cannot delete current user' });

  const deleted = await call(`/api/admin/users/${editor.id}`, { method: 'DELETE', headers: auth });
  assert.equal(deleted.status, 200);
  assert.equal((await (await call('/api/admin/users', { headers: auth })).json()).length, 1);
  assert.equal((await db.from('penta_users').select('id').eq('id', editor.id)).data.length, 0);
});

test('legacy sha256 admin password upgrades to scrypt on login', async () => {
  const db = new MemoryDb({ pentas: [] });
  const app = createApiApp({ db, blob: new MemoryBlob() });
  await db.from('penta_users').insert({
    id: crypto.randomUUID(),
    username: 'admin',
    password_hash: `sha256$${await sha256Hex('legacy-pass')}`,
    role: 'admin',
  });
  const res = await app.request('http://localhost/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'legacy-pass' }),
  });
  assert.equal(res.status, 200);
  const user = await getUserByUsername(db, 'admin');
  assert.match(user.password_hash, /^scrypt\$/);
  assert.equal((await verifyPassword('legacy-pass', user.password_hash)).valid, true);
});

test('API key auth, same-origin bypass and Turnstile bypass settings', async () => {
  const { call, auth, app, db } = await setup();

  const initial = await call('/api/admin/config/api', { headers: auth });
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), {
    configured: false,
    config: { enabled: false, keyPrefix: '', hasKey: false, bypassTurnstile: true },
  });

  assert.equal((await call('/api/pentas?limit=1')).status, 200);

  const enabledRes = await call('/api/admin/config/api', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(enabledRes.status, 200);
  const enabled = await enabledRes.json();
  assert.equal(enabled.success, true);
  assert.match(enabled.apiKey, /^penta_[A-Za-z0-9_-]+$/);
  assert.equal(enabled.config.enabled, true);
  assert.equal(enabled.config.hasKey, true);
  assert.equal(enabled.config.bypassTurnstile, true);
  assert.equal(enabled.config.keyPrefix, enabled.apiKey.slice(0, 12));
  assert.equal(JSON.stringify(enabled).includes('keyHash'), false);

  const noKey = await call('/api/pentas?limit=1');
  assert.equal(noKey.status, 401);
  assert.equal(noKey.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await noKey.json(), { error: 'api key required' });

  assert.equal((await call('/api/pentas?limit=1', { headers: { 'X-API-Key': 'penta_wrong' } })).status, 401);
  assert.equal((await call('/api/pentas?limit=1', { headers: { 'X-API-Key': enabled.apiKey } })).status, 200);
  assert.equal((await call('/api/pentas?limit=1', { headers: { Authorization: `Bearer ${enabled.apiKey}` } })).status, 200);
  assert.equal((await call('/api/pentas?limit=1', { headers: { Referer: 'http://localhost/' } })).status, 200);
  assert.equal((await call('/api/pentas?limit=1', { headers: { Origin: 'http://localhost' } })).status, 200);
  assert.equal((await call('/api/pentas?limit=1', { headers: { Origin: 'https://evil.example' } })).status, 401);
  assert.equal((await call('/api/admin/pentas', { headers: auth })).status, 200);

  const rotatedRes = await call('/api/admin/config/api/rotate', { method: 'POST', headers: auth });
  assert.equal(rotatedRes.status, 200);
  const rotated = await rotatedRes.json();
  assert.match(rotated.apiKey, /^penta_/);
  assert.notEqual(rotated.apiKey, enabled.apiKey);
  assert.equal((await call('/api/pentas?limit=1', { headers: { 'X-API-Key': enabled.apiKey } })).status, 401);
  assert.equal((await call('/api/pentas?limit=1', { headers: { 'X-API-Key': rotated.apiKey } })).status, 200);

  await call('/api/admin/config/turnstile', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, siteKey: 'turnstile-site-key' }),
  });
  assert.equal((await call('/api/pentas?limit=1', { headers: { 'X-API-Key': rotated.apiKey } })).status, 200);

  const strictRes = await call('/api/admin/config/api', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bypassTurnstile: false }),
  });
  assert.equal(strictRes.status, 200);
  const strict = await strictRes.json();
  assert.equal(strict.config.bypassTurnstile, false);
  assert.equal(strict.apiKey, undefined);
  assert.deepEqual(await (await call('/api/config/turnstile', { headers: { 'X-API-Key': rotated.apiKey } })).json(), {
    siteKey: 'turnstile-site-key',
    requireToken: true,
  });

  const missingToken = await call('/api/pentas?limit=1', { headers: { 'X-API-Key': rotated.apiKey } });
  assert.equal(missingToken.status, 403);
  assert.deepEqual(await missingToken.json(), { error: 'turnstile required' });
  assert.equal((await call('/api/pentas?limit=1', { headers: { Referer: 'http://localhost/' } })).status, 403);

  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), body: init?.body });
    const token = init?.body?.get?.('response');
    return new Response(JSON.stringify({ success: token === 'good-token' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const env = { TURNSTILE_SECRET_KEY: 'turnstile-secret' };
    const badToken = await app.request(
      'http://localhost/api/pentas?limit=1',
      { headers: { 'X-API-Key': rotated.apiKey, 'X-Turnstile-Token': 'bad-token' } },
      env
    );
    assert.equal(badToken.status, 403);
    const goodToken = await app.request(
      'http://localhost/api/pentas?limit=1',
      { headers: { 'X-API-Key': rotated.apiKey, 'X-Turnstile-Token': 'good-token' } },
      env
    );
    assert.equal(goodToken.status, 200);
    assert.equal(seen.length, 2);
    assert.equal(seen[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(seen[0].body.get('secret'), 'turnstile-secret');
    assert.equal(seen[0].body.get('response'), 'bad-token');
  } finally {
    globalThis.fetch = originalFetch;
  }

  const disabled = await call('/api/admin/config/api', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false, bypassTurnstile: true }),
  });
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).config.enabled, false);
  assert.equal((await call('/api/pentas?limit=1')).status, 200);

  const preflight = await call('/api/pentas?limit=1', {
    method: 'OPTIONS',
    headers: { Origin: 'https://client.example', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'x-api-key' },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-api-key/i);

  const prodDb = new MemoryDb({ pentas: [], settings: { turnstile: { enabled: false, siteKey: '' } } });
  await createUser(prodDb, { username: 'admin', password: ADMIN_PASSWORD });
  const prodApp = createApiApp({ db: prodDb, blob: new MemoryBlob(), basePath: '' });
  const prodLogin = await prodApp.request('http://localhost/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: ADMIN_PASSWORD }),
  });
  const prodCookie = getCookieFromResponse(prodLogin, 'penta_session');
  const prodPut = await prodApp.request('http://localhost/admin/config/api', {
    method: 'PUT',
    headers: { Cookie: `penta_session=${prodCookie}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  const prodKey = (await prodPut.json()).apiKey;
  assert.equal((await prodApp.request('http://localhost/pentas?limit=1')).status, 401);
  assert.equal((await prodApp.request('http://localhost/pentas?limit=1', { headers: { 'X-API-Key': prodKey } })).status, 200);
  assert.equal((await prodApp.request('http://localhost/pentas?limit=1', { headers: { Referer: 'http://localhost/' } })).status, 200);
  assert.equal((await prodApp.request('http://localhost/admin/pentas')).status, 401);
  assert.ok(db);
});

test('S3-compatible storage config, presigned upload token and Blob fallback', async () => {
  const { call, auth, db } = await setup();

  assert.equal((await call('/api/admin/config/s3')).status, 401);
  const initial = await call('/api/admin/config/s3', { headers: auth });
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), {
    configured: false,
    config: {
      enabled: false,
      endpoint: '',
      region: 'auto',
      bucket: '',
      accessKeyId: '',
      publicBaseUrl: '',
      prefix: 'images/',
      forcePathStyle: true,
      hasSecret: false,
    },
  });

  const invalidEndpoint = await call('/api/admin/config/s3', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, endpoint: 'ftp://s3.example.com' }),
  });
  assert.equal(invalidEndpoint.status, 400);
  assert.deepEqual(await invalidEndpoint.json(), { error: 'invalid s3 endpoint' });

  const incomplete = await call('/api/admin/config/s3', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, endpoint: 'https://s3.example.com' }),
  });
  assert.equal(incomplete.status, 400);
  assert.deepEqual(await incomplete.json(), {
    error: 's3 endpoint, bucket, accessKeyId and secretAccessKey are required',
  });

  const savedRes = await call('/api/admin/config/s3', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      enabled: true,
      endpoint: 'https://s3.example.com/',
      region: 'us-east-1',
      bucket: 'penta-bucket',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-example',
      publicBaseUrl: 'https://cdn.example.com/',
      prefix: '/media/penta/',
      forcePathStyle: true,
    }),
  });
  assert.equal(savedRes.status, 200);
  const saved = await savedRes.json();
  assert.equal(saved.success, true);
  assert.equal(saved.config.endpoint, 'https://s3.example.com');
  assert.equal(saved.config.publicBaseUrl, 'https://cdn.example.com');
  assert.equal(saved.config.prefix, 'media/penta/');
  assert.equal(saved.config.hasSecret, true);
  assert.equal(Object.prototype.hasOwnProperty.call(saved.config, 'secretAccessKey'), false);
  assert.equal(JSON.stringify(saved).includes('secret-example'), false);

  const fetched = await call('/api/admin/config/s3', { headers: auth });
  const fetchedBody = await fetched.json();
  assert.equal(fetchedBody.configured, true);
  assert.equal(fetchedBody.config.hasSecret, true);
  assert.equal(JSON.stringify(fetchedBody).includes('secret-example'), false);
  const stored = db.tables.penta_settings.find((row) => row.key === 's3');
  assert.equal(stored.value.secretAccessKey, 'secret-example');

  const tokenRes = await call('/api/admin/upload-token?key=20261201-Ahri&content-type=image/png', { headers: auth });
  assert.equal(tokenRes.status, 200);
  const token = await tokenRes.json();
  assert.equal(token.provider, 's3');
  assert.match(token.key, /^media\/penta\/20261201-Ahri-[0-9a-f]{8}\.png$/);
  assert.equal(token.url, `https://cdn.example.com/${token.key}`);
  const uploadUrl = new URL(token.uploadUrl);
  assert.equal(uploadUrl.origin, 'https://s3.example.com');
  assert.equal(uploadUrl.pathname, `/penta-bucket/${token.key}`);
  assert.equal(uploadUrl.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.match(uploadUrl.searchParams.get('X-Amz-Credential'), /^AKIAEXAMPLE\/\d{8}\/us-east-1\/s3\/aws4_request$/);
  assert.equal(uploadUrl.searchParams.get('X-Amz-Expires'), '600');
  assert.match(uploadUrl.searchParams.get('X-Amz-SignedHeaders'), /content-type/);
  assert.match(uploadUrl.searchParams.get('X-Amz-Signature'), /^[0-9a-f]{64}$/);
  assert.ok(token.expires > Math.floor(Date.now() / 1000));

  const virtualRes = await call('/api/admin/config/s3', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ forcePathStyle: false, publicBaseUrl: '' }),
  });
  assert.equal(virtualRes.status, 200);
  const virtual = await virtualRes.json();
  assert.equal(virtual.config.hasSecret, true);
  assert.equal(virtual.config.forcePathStyle, false);
  const virtualToken = await (await call('/api/admin/upload-token?key=Ahri&content-type=image/jpeg', { headers: auth })).json();
  assert.equal(virtualToken.provider, 's3');
  assert.equal(virtualToken.url, `https://penta-bucket.s3.example.com/${virtualToken.key}`);
  const virtualUrl = new URL(virtualToken.uploadUrl);
  assert.equal(virtualUrl.host, 'penta-bucket.s3.example.com');
  assert.equal(virtualUrl.pathname, `/${virtualToken.key}`);

  const cleared = await call('/api/admin/config/s3', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false, clearSecret: true }),
  });
  assert.equal(cleared.status, 200);
  assert.equal((await cleared.json()).config.hasSecret, false);

  const blobToken = await (await call('/api/admin/upload-token?key=Ahri&content-type=image/png', { headers: auth })).json();
  assert.equal(blobToken.provider, 'blob');
  assert.match(blobToken.url, /^http:\/\/localhost\/img\/images\/Ahri-[0-9a-f]{8}\.png$/);
});
