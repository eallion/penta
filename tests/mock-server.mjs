import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiApp } from '../edge-functions/_lib/app.js';
import { createImageApp } from '../edge-functions/_lib/images.js';
import { sha256Hex } from '../edge-functions/_lib/auth.js';
import { MemoryKV } from './mock-kv.mjs';
import { MemoryBlob } from './mock-blob.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.PORT || 8097);
const fixturesDir = new URL('./fixtures/', import.meta.url);
const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`${name}.json`, fixturesDir), 'utf8'));
const records = fixture('pentas-all-desc').body.data.slice().sort((a, b) => a.id - b.id);

const kv = new MemoryKV({
  'pentas:all': JSON.stringify(records),
  'pentas:counter': '134',
  'pentas:private': '[]',
  'config:admin': JSON.stringify({ tokenValue: 'test-token', passwordHash: await sha256Hex('test') }),
  'config:turnstile': JSON.stringify(
    process.env.TURNSTILE_KEY
      ? { enabled: true, siteKey: process.env.TURNSTILE_KEY }
      : { enabled: false, siteKey: '' }
  ),
  'lol:champions': JSON.stringify({
    64: { id: 'LeeSin', name: 'Lee Sin', nameZh: '盲僧', title: 'the Blind Monk', titleZh: '李青' },
  }),
});

const blob = new MemoryBlob();
blob.createUploadUrl = async (key, options = {}) => ({
  url: `http://127.0.0.1:${port}/mock-upload/${key}?type=${encodeURIComponent(options.contentType || '')}`,
  key,
  expiresAt: Math.floor(Date.now() / 1000) + (options.expireSeconds || 3600),
});

const api = createApiApp({ kv, blob });
const images = createImageApp({ kv, blob });
const execCtx = { waitUntil: (p) => p?.catch?.(() => {}) };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);

  if (req.method === 'PUT' && url.pathname.startsWith('/mock-upload/')) {
    const key = decodeURIComponent(url.pathname.slice('/mock-upload/'.length));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await blob.set(key, Buffer.concat(chunks));
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/img/')) {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    let body;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = Buffer.concat(chunks);
    }
    const request = new Request(url.href, { method: req.method, headers, body });
    const target = url.pathname.startsWith('/img/') ? images : api;
    const response = await target.fetch(request, {}, execCtx);
    const outHeaders = {};
    response.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    res.writeHead(response.status, outHeaders);
    res.end(Buffer.from(await response.arrayBuffer()));
    return;
  }

  let filePath = path.join(root, decodeURIComponent(url.pathname));
  if (url.pathname === '/') filePath = path.join(root, 'index.html');
  if (url.pathname === '/admin/' || url.pathname === '/admin') filePath = path.join(root, 'admin/index.html');
  if (!filePath.startsWith(root)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock server listening on http://127.0.0.1:${port}`);
});
