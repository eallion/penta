import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  queryPentas,
  getStats,
  getPenta,
  getRandomPenta,
  getAdminPentas,
  getPrivateIds,
  createPenta,
  updatePenta,
  deletePenta,
} from './data.js';
import {
  getAdminConfig,
  getTurnstileConfig,
  getChampionMap,
  setSetting,
} from './settings.js';
import {
  sha256Hex,
  timingSafeEqual,
  expectedPasswordHash,
  adminAuth,
} from './auth.js';
import { createDb, getBlobStore } from './clients.js';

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

const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

const loginSchema = z.object({ password: z.string() });
const turnstileSchema = z.object({ enabled: z.boolean().optional(), siteKey: z.string().optional() });
const passwordSchema = z.object({ currentPassword: z.string(), newPassword: z.string() });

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

export function createApiApp({ db, blob, basePath = '/api' } = {}) {
  const app = new Hono();
  app.use('*', cors());
  app.use('*', async (c, next) => {
    c.set('db', db || createDb(c.env));
    if (blob) c.set('blob', blob);
    await next();
  });

  const admin = adminAuth();
  const route = (path) => `${basePath}${path}`;
  const getBlob = (c) => c.get('blob') || getBlobStore();

  app.get(route('/pentas'), notModified(), zValidator('query', listQuerySchema), async (c) => {
    const query = c.req.valid('query');
    if (query.year && !/^\d{4}$/.test(query.year)) {
      return jsonWithEtag(
        c,
        { data: [], pagination: { page: query.page, limit: query.limit, total: 0, totalPages: 0 } },
        PUBLIC_CACHE
      );
    }
    const data = await queryPentas(c.get('db'), {
      ...query,
      year: query.year ? Number(query.year) : null,
    });
    return jsonWithEtag(c, data, PUBLIC_CACHE);
  });

  app.get(route('/pentas/stats'), notModified(), async (c) => {
    return jsonWithEtag(c, await getStats(c.get('db')), PUBLIC_CACHE);
  });

  app.get(route('/pentas/random'), async (c) => {
    const penta = await getRandomPenta(c.get('db'));
    c.header('Cache-Control', NO_STORE);
    if (!penta) return c.json({ error: 'no pentas' }, 404);
    return c.json(penta);
  });

  app.get(route('/pentas/:id'), notModified(), async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const penta = await getPenta(c.get('db'), id);
    if (!penta) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }
    return jsonWithEtag(c, penta, PUBLIC_CACHE);
  });

  app.get(route('/config/turnstile'), async (c) => {
    let siteKey = c.env?.TURNSTILE_SITE_KEY || '';
    const turnstileConfig = await getTurnstileConfig(c.get('db'));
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

  app.get(route('/lol/champion/:id'), notModified(), async (c) => {
    const champions = await getChampionMap(c.get('db'));
    const champion = champions[c.req.param('id')];
    if (!champion) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'Champion not found' }, 404);
    }
    return jsonWithEtag(c, champion, CHAMPION_CACHE);
  });

  app.post(route('/admin/login'), zValidator('json', loginSchema), async (c) => {
    const { password } = c.req.valid('json');
    const expected = await expectedPasswordHash(c.get('db'), c.env);
    if (!timingSafeEqual(await sha256Hex(password), expected)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    const config = await getAdminConfig(c.get('db'));
    let token = config.tokenValue;
    if (!token) {
      token = crypto.randomUUID();
      await setSetting(c.get('db'), 'admin', { ...config, tokenValue: token });
    }
    c.header('Cache-Control', NO_STORE);
    return c.json({ token });
  });

  app.get(route('/admin/pentas'), admin, async (c) => {
    c.header('Cache-Control', NO_STORE);
    return c.json(await getAdminPentas(c.get('db')));
  });

  app.get(route('/admin/visibility'), admin, async (c) => {
    c.header('Cache-Control', NO_STORE);
    return c.json({ privateIds: await getPrivateIds(c.get('db')) });
  });

  app.post(route('/admin/pentas'), admin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.champion || !body.imageUrl) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'champion and imageUrl required' }, 400);
    }
    const newPenta = await createPenta(c.get('db'), body);
    c.header('Cache-Control', NO_STORE);
    return c.json(newPenta, 201);
  });

  app.put(route('/admin/pentas/:id'), admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json().catch(() => ({}));
    const updated = await updatePenta(c.get('db'), id, body);
    if (!updated) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }
    c.header('Cache-Control', NO_STORE);
    return c.json(updated);
  });

  app.delete(route('/admin/pentas/:id'), admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const deleted = await deletePenta(c.get('db'), getBlob(c), id);
    if (!deleted) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }
    c.header('Cache-Control', NO_STORE);
    return c.json({ success: true });
  });

  app.get(route('/admin/upload-token'), admin, async (c) => {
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
    const { url: uploadUrl, expiresAt } = await getBlob(c).createUploadUrl(key, {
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

  app.get(route('/admin/config/turnstile'), admin, async (c) => {
    const turnstileConfig = await getTurnstileConfig(c.get('db'));
    const hasEnv = !!c.env?.TURNSTILE_SITE_KEY;
    const configured = Object.prototype.hasOwnProperty.call(turnstileConfig, 'enabled');
    const enabled = configured ? turnstileConfig.enabled : hasEnv;
    const siteKey = turnstileConfig.siteKey || c.env?.TURNSTILE_SITE_KEY || '';
    c.header('Cache-Control', NO_STORE);
    return c.json({ configured, config: { enabled, siteKey } });
  });

  app.put(route('/admin/config/turnstile'), admin, zValidator('json', turnstileSchema), async (c) => {
    const data = c.req.valid('json');
    await setSetting(c.get('db'), 'turnstile', { enabled: !!data.enabled, siteKey: data.siteKey || '' });
    c.header('Cache-Control', NO_STORE);
    return c.json({ success: true });
  });

  app.put(route('/admin/config/password'), admin, zValidator('json', passwordSchema), async (c) => {
    const { currentPassword, newPassword } = c.req.valid('json');
    const config = await getAdminConfig(c.get('db'));
    const currentHash = await expectedPasswordHash(c.get('db'), c.env);
    if (!timingSafeEqual(await sha256Hex(currentPassword), currentHash)) {
      return c.json({ error: 'current password is wrong' }, 403);
    }
    if (!newPassword || newPassword.length < 4) {
      return c.json({ error: 'new password must be at least 4 chars' }, 400);
    }
    await setSetting(c.get('db'), 'admin', { ...config, passwordHash: await sha256Hex(newPassword) });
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
