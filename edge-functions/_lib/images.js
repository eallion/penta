import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { cache } from 'hono/cache';
import { loadData, blobKeyFromUrl, contentTypeForKey } from './data.js';
import { isAdminRequest } from './auth.js';

const PUBLIC_IMAGE_CACHE = 'public, max-age=60, s-maxage=60';
const NO_STORE = 'no-store';

export function createImageApp({ kv, blob }) {
  const app = new Hono();
  app.use('*', cors());

  const imageCache = cache({ cacheName: 'penta-img', wait: false, onCacheNotAvailable: false });

  app.get('/img/*', imageCache, async (c) => {
    let key;
    try {
      key = decodeURIComponent(c.req.path.slice('/img/'.length));
    } catch {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }
    if (!key || key.includes('..') || !key.startsWith('images/')) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }

    const { records, privateIds } = await loadData(kv);
    const owners = records.filter((r) => blobKeyFromUrl(r.imageUrl) === key);
    const isPrivate = owners.length === 0 || owners.some((r) => privateIds.has(r.id));

    if (isPrivate) {
      if (!(await isAdminRequest(kv, c.req.raw))) {
        c.header('Cache-Control', NO_STORE);
        return c.json({ error: 'not found' }, 404);
      }
      c.header('Cache-Control', 'private, no-store');
    } else {
      c.header('Cache-Control', PUBLIC_IMAGE_CACHE);
    }

    const data = await blob.get(key, { type: 'arrayBuffer' });
    if (!data) {
      c.header('Cache-Control', NO_STORE);
      return c.json({ error: 'not found' }, 404);
    }

    c.header('Content-Type', contentTypeForKey(key));
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(data, 200);
  });

  app.notFound((c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: 'not found' }, 404);
  });
  app.onError((err, c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ error: err.message }, 500);
  });
  return app;
}
