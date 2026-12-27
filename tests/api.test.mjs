import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApiApp } from '../edge-functions/_lib/app.js';
import { createImageApp } from '../edge-functions/_lib/images.js';
import { sha256Hex } from '../edge-functions/_lib/auth.js';
import { MemoryKV } from './mock-kv.mjs';
import { MemoryBlob } from './mock-blob.mjs';

const fixturesDir = new URL('./fixtures/', import.meta.url);
const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`${name}.json`, fixturesDir), 'utf8'));
const allRecords = fixture('pentas-all-desc').body.data.slice().sort((a, b) => a.id - b.id);
const TOKEN = 'test-admin-token';

async function setup(overrides = {}) {
  const kv = new MemoryKV({
    'pentas:all': JSON.stringify(allRecords),
    'pentas:counter': '134',
    'config:admin': JSON.stringify({ tokenValue: TOKEN, passwordHash: await sha256Hex('secret') }),
    'config:turnstile': JSON.stringify({ enabled: false, siteKey: 'kv-site-key' }),
    'lol:champions': JSON.stringify({
      64: { id: 'LeeSin', name: 'Lee Sin', nameZh: '盲僧', title: 'the Blind Monk', titleZh: '李青' },
    }),
    ...overrides.kv,
  });
  const blob = new MemoryBlob();
  const app = createApiApp({ kv, blob });
  const images = createImageApp({ kv, blob });
  const call = (path, init = {}) => app.request(`http://localhost${path}`, init);
  const callImage = (path, init = {}) => images.request(`http://localhost${path}`, init);
  const auth = { Authorization: `Bearer ${TOKEN}` };
  return { kv, blob, app, images, call, callImage, auth };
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
  const { call, auth, kv } = await setup({ kv: { 'pentas:private': JSON.stringify([134, 70]) } });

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
  assert.equal(kv.map.get('pentas:private'), JSON.stringify([134, 70]));
});

test('admin auth: login, token verification and env password override', async () => {
  const { call, auth } = await setup();
  const unauth = await call('/api/admin/pentas');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get('cache-control'), 'no-store');
  assert.equal((await call('/api/admin/pentas', { headers: { Authorization: 'Bearer nope' } })).status, 401);

  const badLogin = await call('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);
  assert.deepEqual(await badLogin.json(), { error: 'unauthorized' });

  const login = await call('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secret' }),
  });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { token: TOKEN });

  const envApp = createApiApp({
    kv: new MemoryKV({ 'pentas:all': '[]', 'pentas:counter': '0' }),
    blob: new MemoryBlob(),
  });
  const envLogin = await envApp.request('http://localhost/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'from-env' }),
  }, { ADMIN_PASSWORD: 'from-env' });
  assert.equal(envLogin.status, 200);
  const { token } = await envLogin.json();
  assert.ok(token);
  const after = await envApp.request('http://localhost/api/admin/pentas', { headers: { Authorization: `Bearer ${token}` } }, { ADMIN_PASSWORD: 'from-env' });
  assert.equal(after.status, 200);

  const list = await call('/api/admin/pentas', { headers: auth });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).length, 133);
});

test('admin CRUD keeps the existing record shape and handles visibility', async () => {
  const { call, auth, kv } = await setup();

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
  assert.equal(kv.map.get('pentas:counter'), '135');

  const privateCreated = await call('/api/admin/pentas', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ champion: 'Yasuo', imageUrl: 'https://images.eallion.com/x.jpg', public: false }),
  });
  assert.equal(privateCreated.status, 201);
  const privateRecord = await privateCreated.json();
  assert.equal(privateRecord.id, 136);
  assert.equal(privateRecord.name, 'Yasuo');
  assert.deepEqual(JSON.parse(kv.map.get('pentas:private')), [136]);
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
  assert.deepEqual(JSON.parse(kv.map.get('pentas:private')).sort((a, b) => a - b), [135, 136]);

  const republished = await call('/api/admin/pentas/135', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ public: true }),
  });
  assert.equal(republished.status, 200);
  assert.equal((await call('/api/pentas/135')).status, 200);
  assert.deepEqual(JSON.parse(kv.map.get('pentas:private')), [136]);

  const deleted = await call('/api/admin/pentas/136', { method: 'DELETE', headers: auth });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { success: true });
  assert.equal((await call('/api/admin/pentas/136', { method: 'DELETE', headers: auth })).status, 404);
  assert.deepEqual(JSON.parse(kv.map.get('pentas:private')), []);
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
  const { call, auth, kv } = await setup();

  const adminConfig = await (await call('/api/admin/config/turnstile', { headers: auth })).json();
  assert.deepEqual(adminConfig, { configured: true, config: { enabled: false, siteKey: 'kv-site-key' } });

  const saved = await call('/api/admin/config/turnstile', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, siteKey: 'new-key' }),
  });
  assert.deepEqual(await saved.json(), { success: true });
  assert.deepEqual(await (await call('/api/config/turnstile')).json(), { siteKey: 'new-key' });

  const wrong = await call('/api/admin/config/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'nope', newPassword: 'newpass' }),
  });
  assert.equal(wrong.status, 403);
  assert.deepEqual(await wrong.json(), { error: 'current password is wrong' });

  const short = await call('/api/admin/config/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'secret', newPassword: 'abc' }),
  });
  assert.equal(short.status, 400);

  const changed = await call('/api/admin/config/password', {
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: 'secret', newPassword: 'newpass' }),
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { ok: true });
  assert.equal(JSON.parse(kv.map.get('config:admin')).passwordHash, await sha256Hex('newpass'));

  const oldLogin = await call('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secret' }),
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'newpass' }),
  });
  assert.equal(newLogin.status, 200);
});

test('turnstile site key falls back to env when KV has no override', async () => {
  const kv = new MemoryKV({ 'pentas:all': '[]' });
  const app = createApiApp({ kv, blob: new MemoryBlob() });
  const res = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res.json(), { siteKey: 'env-key' });

  await kv.put('config:turnstile', JSON.stringify({ enabled: true, siteKey: 'kv-key' }));
  const res2 = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res2.json(), { siteKey: 'kv-key' });

  await kv.put('config:turnstile', JSON.stringify({ enabled: false, siteKey: 'kv-key' }));
  const res3 = await app.request('http://localhost/api/config/turnstile', {}, { TURNSTILE_SITE_KEY: 'env-key' });
  assert.deepEqual(await res3.json(), { siteKey: '' });
});
