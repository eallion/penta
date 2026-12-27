import { getBlobOwners, contentTypeForKey } from './data.js';
import { isAuthenticatedRequest } from './auth.js';
import { createDb, getBlobStore } from './clients.js';

const PUBLIC_IMAGE_CACHE = 'public, max-age=60, s-maxage=60';
const NO_STORE = 'no-store';
const CORS_HEADERS = { 'Access-Control-Allow-Origin': '*' };

function jsonResponse(data, status, cacheControl = NO_STORE) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': cacheControl,
      ...CORS_HEADERS,
    },
  });
}

export async function handleImageRequest(request, env, deps = {}) {
  try {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS_HEADERS,
          'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,DELETE,PATCH,OPTIONS',
        },
      });
    }

    const url = new URL(request.url);
    let key;
    try {
      key = decodeURIComponent(url.pathname.slice('/img/'.length));
    } catch {
      return jsonResponse({ error: 'not found' }, 404);
    }
    if (!key || key.includes('..') || !key.startsWith('images/')) {
      return jsonResponse({ error: 'not found' }, 404);
    }

    const db = deps.db || createDb(env);
    const owners = await getBlobOwners(db, key);
    const isPrivate = owners.length === 0 || owners.some((r) => !r.is_public);

    let cacheControl = PUBLIC_IMAGE_CACHE;
    if (isPrivate) {
      if (!(await isAuthenticatedRequest(db, request))) {
        return jsonResponse({ error: 'not found' }, 404);
      }
      cacheControl = 'private, no-store';
    }

    const blob = deps.blob || getBlobStore();
    const data = await blob.get(key, { type: 'arrayBuffer' });
    if (!data) {
      return jsonResponse({ error: 'not found' }, 404);
    }

    const headers = {
      'Content-Type': contentTypeForKey(key),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': cacheControl,
      ...CORS_HEADERS,
    };
    return new Response(request.method === 'HEAD' ? null : data, { status: 200, headers });
  } catch (err) {
    return jsonResponse({ error: err.message }, 500);
  }
}
