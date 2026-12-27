import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { cache } from 'hono/cache';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  KEYS,
  loadData,
  publicRecords,
  computeStats,
  queryPentas,
  getChampionMap,
  deleteBlobImage,
} from './data.js';
import {
  sha256Hex,
  timingSafeEqual,
  getAdminConfig,
  expectedPasswordHash,
  adminAuth,
} from './auth.js';

const PUBLIC_CACHE = 'public, max-age=30, s-maxage=60';
const CHAMPION_CACHE = 'public, max-age=3600, s-maxage=86400';
const NO_STORE = 'no-store';

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().catch(1).default(1),
  limit: z.coerce.number().int().positive().catch(50).default(50),
  sort: z.enum(['asc', 'desc']).catch('desc').default('desc'),
  champion: z.string().optional(),
  year: z.string().optional(),
  map: z.string().optional(),
  title: z.string().optional(),
  name: z.string().optional(),
});

const encoder = new TextEncoder();

async function jsonWithEtag(c, data, cacheControl) {
  const body = JSON.stringify(data);
  const hash = await crypto.subtle.digest('SHA-1', encoder.encode(body));
  const etag = `W/"${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
  c.header('Cache-Control', cacheControl);
  c.header('ETag', etag);
  return c.body(body, 200, { 'Content-Type': 'application/json' });
}

const notModified = () => async (c, next) => {
  await next();
  if (c.req.method !== 'GET') return;
  const etag = c.res.headers.get('ETag');
  if (!etag) return;
  const inm = c.req.header('If-None-Match');
  if (!inm) return;
  const normalize = (tag) => tag.replace(/^W\//, '');
  const tags = inm.split(',').map((t) => normalize(t.trim()));
  if (inm !== '*' && !tags.includes(normalize(etag))) return;
  const headers = new Headers();
  for (const name of ['cache-control', 'etag', 'vary', 'access-control-allow-origin']) {
    const value = c.res.headers.get(name);
    if (value) headers.set(name, value);
  }
  c.res = new Response(null, { status: 304, headers });
};

const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

const loginSchema = z.object({ password: z.string() });
const turnstileSchema = z.object({ enabled: z.boolean().optional(), siteKey: z.string().optional() });
const passwordSchema = z.object({ currentPassword: z.string(), newPassword: z.string() });

export function createApiApp({ kv, blob }) {
  const app = new Hono();
  app.use('*', cors());

  const apiCache = cache({ cacheName: 'penta-api', wait: false, onCacheNotAvailable: false });
  const admin = adminAuth(kv);

  app.get('/api/pentas', notModified(), apiCache, zValidator('query', listQuerySchema), async (c) => {
    const data = await loadData(kv);
    return jsonWithEtag(c, queryPentas(publicRecords(data), c.req.valid('query')), PUBLIC_CACHE);
  });

  app.get('/api/pentas/stats', notModified(), apiCache, async (c) => {
    const data = await loadData(kv);
    return jsonWithEtag(c, computeStats(publicRecords(data)), PUBLIC_CACHE);
  });

  app.get('/api/pentas/random', async (c) => {
    const records = publicRecords(await loadData(kv));
    c.header('Cache-Control', NO_STORE);
    if (records.length === 0) return c.json({ error: 'no pentas' }, 404);
    return c.json(records[Math.floor(Math.random() * records.length)]);
  });

  app.get('/api/pentas/:id', notModified(), apiCache, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const penta = publicRecords(await loadData(kv)).find((p) => p.id === id);
    if (!penta) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }
    return jsonWithEtag(c, penta, PUBLIC_CACHE);
  });

  app.get('/api/config/turnstile', async (c) => {
    let siteKey = c.env?.TURNSTILE_SITE_KEY || '';
    const turnstileConfig = await kv.get(KEYS.turnstile, 'json');
    if (turnstileConfig) {
      if (turnstileConfig.enabled === false) {
        siteKey = '';
      } else if (turnstileConfig.enabled === true && turnstileConfig.siteKey) {
        siteKey = turnstileConfig.siteKey;
      }
    }
    c.header('Cache-Control', NO_STORE);
    return c.json({ siteKey });
  });

  app.get('/api/lol/champion/:id', notModified(), apiCache, async (c) => {
    const champions = await getChampionMap(kv);
    const champion = champions[c.req.param('id')];
    if (!champion) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'Champion not found' }, 404);
    }
    return jsonWithEtag(c, champion, CHAMPION_CACHE);
  });

  app.post('/api/admin/login', zValidator('json', loginSchema), async (c) => {
    const { password } = c.req.valid('json');
    const expected = await expectedPasswordHash(kv, c.env);
    if (!timingSafeEqual(await sha256Hex(password), expected)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const config = await getAdminConfig(kv);
    let token = config.tokenValue;
    if (!token) {
      token = crypto.randomUUID();
      await kv.put(KEYS.admin, JSON.stringify({ ...config, tokenValue: token }));
    }
    c.header('Cache-Control', NO_STORE);
    return c.json({ token });
  });

  app.get('/api/admin/pentas', admin, async (c) => {
    const { records } = await loadData(kv);
    c.header('Cache-Control', NO_STORE);
    return c.json(records);
  });

  app.get('/api/admin/visibility', admin, async (c) => {
    const { privateIds } = await loadData(kv);
    c.header('Cache-Control', NO_STORE);
    return c.json({ privateIds: [...privateIds] });
  });

  app.post('/api/admin/pentas', admin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.champion || !body.imageUrl) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'champion and imageUrl required' }, 400);
    }
    const { records, privateIds } = await loadData(kv);
    let counter = parseInt((await kv.get(KEYS.counter)) || '0', 10) || 0;
    counter++;
    const newPenta = {
      id: counter,
      heroId: body.heroId || '',
      name: body.name || body.champion,
      champion: body.champion,
      title: body.title || '',
      map: body.map || '',
      date: body.date || new Date().toISOString(),
      imageUrl: body.imageUrl,
    };
    records.push(newPenta);
    const isPublic = body.public !== false && body.visibility !== 'private';
    if (!isPublic) privateIds.add(counter);
    await Promise.all([
      kv.put(KEYS.all, JSON.stringify(records)),
      kv.put(KEYS.counter, String(counter)),
      isPublic ? null : kv.put(KEYS.private, JSON.stringify([...privateIds])),
    ]);
    c.header('Cache-Control', NO_STORE);
    return c.json(newPenta, 201);
  });

  app.put('/api/admin/pentas/:id', admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const { records, privateIds } = await loadData(kv);
    const index = records.findIndex((p) => p.id === id);
    if (index === -1) return c.json({ error: 'not found' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const { public: isPublic, visibility, id: _ignoredId, ...fields } = body;
    records[index] = { ...records[index], ...fields, id };

    let visibilityChanged = false;
    if (typeof isPublic === 'boolean') {
      if (isPublic && privateIds.delete(id)) visibilityChanged = true;
      if (!isPublic && !privateIds.has(id)) {
        privateIds.add(id);
        visibilityChanged = true;
      }
    } else if (visibility === 'private' && !privateIds.has(id)) {
      privateIds.add(id);
      visibilityChanged = true;
    } else if (visibility === 'public' && privateIds.delete(id)) {
      visibilityChanged = true;
    }

    const writes = [kv.put(KEYS.all, JSON.stringify(records))];
    if (visibilityChanged) writes.push(kv.put(KEYS.private, JSON.stringify([...privateIds])));
    await Promise.all(writes);
    c.header('Cache-Control', NO_STORE);
    return c.json(records[index]);
  });

  app.delete('/api/admin/pentas/:id', admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const { records, privateIds } = await loadData(kv);
    const index = records.findIndex((p) => p.id === id);
    if (index === -1) return c.json({ error: 'not found' }, 404);

    const [removed] = records.splice(index, 1);
    const hadPrivate = privateIds.delete(id);
    const writes = [kv.put(KEYS.all, JSON.stringify(records))];
    if (hadPrivate) writes.push(kv.put(KEYS.private, JSON.stringify([...privateIds])));
    await Promise.all(writes);
    await deleteBlobImage(blob, removed.imageUrl);
    c.header('Cache-Control', NO_STORE);
    return c.json({ success: true });
  });

  app.get('/api/admin/upload-token', admin, async (c) => {
    const url = new URL(c.req.url);
    const rawType = url.searchParams.get('content-type') || 'image/jpeg';
    const contentType = UPLOAD_TYPES.has(rawType) ? rawType : 'image/jpeg';
    const ext = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1];
    const customKey = url.searchParams.get('key') || '';
    const base = customKey
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/\.[a-z0-9]{1,5}$/i, '')
      .replace(/^[-.]+/, '')
      .slice(0, 80) || 'image';
    const key = `images/${base}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const { url: uploadUrl, expiresAt } = await blob.createUploadUrl(key, {
      expireSeconds: 600,
      contentType,
    });
    c.header('Cache-Control', NO_STORE);
    return c.json({
      uploadUrl,
      url: `${url.origin}/img/${key}`,
      key,
      expires: expiresAt,
    });
  });

  app.get('/api/admin/config/turnstile', admin, async (c) => {
    const turnstileConfig = (await kv.get(KEYS.turnstile, 'json')) || {};
    const hasEnv = !!c.env?.TURNSTILE_SITE_KEY;
    const configured = Object.prototype.hasOwnProperty.call(turnstileConfig, 'enabled');
    const enabled = configured ? turnstileConfig.enabled : hasEnv;
    const siteKey = turnstileConfig.siteKey || c.env?.TURNSTILE_SITE_KEY || '';
    c.header('Cache-Control', NO_STORE);
    return c.json({ configured, config: { enabled, siteKey } });
  });

  app.put('/api/admin/config/turnstile', admin, zValidator('json', turnstileSchema), async (c) => {
    const data = c.req.valid('json');
    await kv.put(KEYS.turnstile, JSON.stringify({ enabled: !!data.enabled, siteKey: data.siteKey || '' }));
    c.header('Cache-Control', NO_STORE);
    return c.json({ success: true });
  });

  app.put('/api/admin/config/password', admin, zValidator('json', passwordSchema), async (c) => {
    const { currentPassword, newPassword } = c.req.valid('json');
    const config = await getAdminConfig(kv);
    const currentHash = await expectedPasswordHash(kv, c.env);
    if (!timingSafeEqual(await sha256Hex(currentPassword), currentHash)) {
      return c.json({ error: 'current password is wrong' }, 403);
    }
    if (!newPassword || newPassword.length < 4) {
      return c.json({ error: 'new password must be at least 4 chars' }, 400);
    }
    await kv.put(KEYS.admin, JSON.stringify({ ...config, passwordHash: await sha256Hex(newPassword) }));
    c.header('Cache-Control', NO_STORE);
    return c.json({ ok: true });
  });

  app.notFound((c) => {
    c.header('Cache-Control', NO_STORE);
    return c.json({ error: 'not found' }, 404);
  });
  app.onError((err, c) => {
    c.header('Cache-Control', NO_STORE);
    return c.json({ error: err.message }, 500);
  });
  return app;
}
