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
  getTurnstileConfig,
  getChampionMap,
  setSetting,
  getApiConfig,
  getS3Config,
  isTurnstileEnabled,
} from './settings.js';
import { requireAuth } from './auth.js';
import { getPublicOrigin, sameOrigin } from './http.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerAccountRoutes } from './account-routes.js';
import { createDb, getBlobStore } from './clients.js';
import {
  createApiAuthMiddleware,
  generateApiKey,
  normalizeApiConfig,
  publicApiConfig,
} from './api-auth.js';
import {
  createS3UploadUrl,
  isS3Configured,
  normalizeS3Config,
  publicS3Config,
} from './s3.js';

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

const turnstileSchema = z.object({
  enabled: z.boolean().optional(),
  siteKey: z.string().optional(),
  secretKey: z.string().optional(),
  clearSecret: z.boolean().optional(),
});

const apiConfigSchema = z.object({
  enabled: z.boolean().optional(),
  bypassTurnstile: z.boolean().optional(),
});

const s3ConfigSchema = z.object({
  enabled: z.boolean().optional(),
  endpoint: z.string().optional(),
  region: z.string().optional(),
  bucket: z.string().optional(),
  accessKeyId: z.string().optional(),
  secretAccessKey: z.string().optional(),
  clearSecret: z.boolean().optional(),
  publicBaseUrl: z.string().optional(),
  prefix: z.string().optional(),
  forcePathStyle: z.boolean().optional(),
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

export function createApiApp({ db, blob, basePath = '/api' } = {}) {
  const app = new Hono();
  app.use('*', cors());
  app.use('*', sameOrigin());
  app.use('*', async (c, next) => {
    c.set('db', db || createDb(c.env));
    if (blob) c.set('blob', blob);
    await next();
  });

  const route = (path) => `${basePath}${path}`;
  const getBlob = (c) => c.get('blob') || getBlobStore();

  app.use(route('/*'), createApiAuthMiddleware({ basePath }));

  app.use(route('/admin/*'), async (c, next) => {
    await next();
    c.header('Cache-Control', NO_STORE);
  });
  app.use(route('/auth/*'), async (c, next) => {
    await next();
    c.header('Cache-Control', NO_STORE);
  });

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
    const apiConfig = await getApiConfig(c.get('db'));
    const requireToken = apiConfig.bypassTurnstile === false && isTurnstileEnabled(turnstileConfig, c.env);
    c.header('Cache-Control', NO_STORE);
    return c.json(requireToken ? { siteKey, requireToken: true } : { siteKey });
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

  registerAuthRoutes(app, { basePath });
  registerAccountRoutes(app, { basePath });

  const admin = requireAuth();

  app.get(route('/admin/pentas'), admin, async (c) => {
    return c.json(await getAdminPentas(c.get('db')));
  });

  app.get(route('/admin/visibility'), admin, async (c) => {
    return c.json({ privateIds: await getPrivateIds(c.get('db')) });
  });

  app.post(route('/admin/pentas'), admin, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!body.champion || !body.imageUrl) {
      return c.json({ error: 'champion and imageUrl required' }, 400);
    }
    const newPenta = await createPenta(c.get('db'), body);
    return c.json(newPenta, 201);
  });

  app.put(route('/admin/pentas/:id'), admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const body = await c.req.json().catch(() => ({}));
    const updated = await updatePenta(c.get('db'), id, body);
    if (!updated) {
      return c.json({ error: 'not found' }, 404);
    }
    return c.json(updated);
  });

  app.delete(route('/admin/pentas/:id'), admin, async (c) => {
    const id = parseInt(c.req.param('id'), 10);
    const deleted = await deletePenta(c.get('db'), getBlob(c), id);
    if (!deleted) {
      return c.json({ error: 'not found' }, 404);
    }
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
    const s3Config = await getS3Config(c.get('db'));
    if (isS3Configured(s3Config)) {
      const key = `${s3Config.prefix || ''}${base}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const { uploadUrl, url, expiresAt } = await createS3UploadUrl(s3Config, key, {
        contentType,
        expireSeconds: 600,
      });
      return c.json({
        uploadUrl,
        url,
        key,
        expires: expiresAt,
        provider: 's3',
      });
    }

    const key = `images/${base}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const { url: uploadUrl, expiresAt } = await getBlob(c).createUploadUrl(key, {
      expireSeconds: 600,
      contentType,
    });
    return c.json({
      uploadUrl,
      url: `${getPublicOrigin(c)}/img/${key}`,
      key,
      expires: expiresAt,
      provider: 'blob',
    });
  });

  app.get(route('/admin/config/turnstile'), admin, async (c) => {
    const turnstileConfig = await getTurnstileConfig(c.get('db'));
    const hasEnv = !!c.env?.TURNSTILE_SITE_KEY;
    const configured = Object.prototype.hasOwnProperty.call(turnstileConfig, 'enabled');
    const enabled = configured ? turnstileConfig.enabled : hasEnv;
    const siteKey = turnstileConfig.siteKey || c.env?.TURNSTILE_SITE_KEY || '';
    const hasSecret = !!(turnstileConfig.secretKey || c.env?.TURNSTILE_SECRET_KEY);
    return c.json({
      configured,
      config: { enabled, siteKey, ...(hasSecret ? { hasSecret: true } : {}) },
    });
  });

  app.put(route('/admin/config/turnstile'), admin, zValidator('json', turnstileSchema), async (c) => {
    const data = c.req.valid('json');
    const existing = await getTurnstileConfig(c.get('db'));
    let secretKey = existing.secretKey || '';
    if (data.clearSecret === true) {
      secretKey = '';
    } else if (typeof data.secretKey === 'string' && data.secretKey.trim()) {
      secretKey = data.secretKey.trim();
    }
    const next = { enabled: !!data.enabled, siteKey: data.siteKey || '' };
    if (secretKey) next.secretKey = secretKey;
    await setSetting(c.get('db'), 'turnstile', next);
    return c.json({ success: true });
  });

  app.get(route('/admin/config/api'), admin, async (c) => {
    const config = await getApiConfig(c.get('db'));
    return c.json({
      configured: !!(config.keyHash || config.enabled),
      config: publicApiConfig(config),
    });
  });

  app.put(route('/admin/config/api'), admin, zValidator('json', apiConfigSchema), async (c) => {
    const data = c.req.valid('json');
    const existing = await getApiConfig(c.get('db'));
    let next = normalizeApiConfig(
      {
        enabled: data.enabled === undefined ? existing.enabled : data.enabled === true,
        bypassTurnstile:
          data.bypassTurnstile === undefined ? existing.bypassTurnstile : data.bypassTurnstile !== false,
      },
      existing
    );
    let apiKey;
    if (next.enabled && !next.keyHash) {
      const generated = await generateApiKey();
      next = { ...next, keyHash: generated.keyHash, keyPrefix: generated.keyPrefix };
      apiKey = generated.key;
    }
    await setSetting(c.get('db'), 'api', next);
    return c.json({
      success: true,
      config: publicApiConfig(next),
      ...(apiKey ? { apiKey } : {}),
    });
  });

  app.post(route('/admin/config/api/rotate'), admin, async (c) => {
    const existing = await getApiConfig(c.get('db'));
    const generated = await generateApiKey();
    const next = { ...existing, keyHash: generated.keyHash, keyPrefix: generated.keyPrefix };
    await setSetting(c.get('db'), 'api', next);
    return c.json({
      success: true,
      apiKey: generated.key,
      config: publicApiConfig(next),
    });
  });

  app.get(route('/admin/config/s3'), admin, async (c) => {
    const config = await getS3Config(c.get('db'));
    return c.json({
      configured: !!(config.endpoint || config.bucket || config.accessKeyId || config.secretAccessKey),
      config: publicS3Config(config),
    });
  });

  app.put(route('/admin/config/s3'), admin, zValidator('json', s3ConfigSchema), async (c) => {
    const data = c.req.valid('json');
    const existing = await getS3Config(c.get('db'));
    const next = normalizeS3Config(data, existing);
    if (next.endpoint) {
      try {
        const endpoint = new URL(next.endpoint);
        if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') throw new Error('protocol');
      } catch {
        return c.json({ error: 'invalid s3 endpoint' }, 400);
      }
    }
    if (next.enabled && !isS3Configured(next)) {
      return c.json({ error: 's3 endpoint, bucket, accessKeyId and secretAccessKey are required' }, 400);
    }
    await setSetting(c.get('db'), 's3', next);
    return c.json({ success: true, config: publicS3Config(next) });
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
