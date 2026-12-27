import { AwsClient } from 'aws4fetch';

export const DEFAULT_S3_CONFIG = {
  enabled: false,
  endpoint: '',
  region: 'auto',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
  publicBaseUrl: '',
  prefix: 'images/',
  forcePathStyle: true,
};

function trimSlash(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

export function normalizeS3Config(input = {}, existing = {}) {
  const source = { ...existing, ...input };
  let prefix = String(source.prefix ?? 'images/').trim().replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  if (!prefix) prefix = '';
  const secretAccessKey =
    input.clearSecret === true
      ? ''
      : typeof input.secretAccessKey === 'string' && input.secretAccessKey.trim()
        ? input.secretAccessKey.trim()
        : existing.secretAccessKey || '';
  return {
    enabled: source.enabled === true,
    endpoint: trimSlash(source.endpoint),
    region: String(source.region || '').trim() || 'auto',
    bucket: String(source.bucket || '').trim(),
    accessKeyId: String(source.accessKeyId || '').trim(),
    secretAccessKey,
    publicBaseUrl: trimSlash(source.publicBaseUrl),
    prefix,
    forcePathStyle: source.forcePathStyle !== false,
  };
}

export function isS3Configured(config) {
  if (!config || config.enabled !== true) return false;
  if (!config.endpoint || !config.bucket || !config.accessKeyId || !config.secretAccessKey) return false;
  try {
    const url = new URL(config.endpoint);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function publicS3Config(config = {}) {
  const normalized = normalizeS3Config(config);
  return {
    enabled: normalized.enabled,
    endpoint: normalized.endpoint,
    region: normalized.region,
    bucket: normalized.bucket,
    accessKeyId: normalized.accessKeyId,
    publicBaseUrl: normalized.publicBaseUrl,
    prefix: normalized.prefix,
    forcePathStyle: normalized.forcePathStyle,
    hasSecret: !!normalized.secretAccessKey,
  };
}

function encodeKey(key) {
  return String(key || '')
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function buildS3ObjectUrl(config, key) {
  const endpoint = new URL(config.endpoint);
  const encodedKey = encodeKey(key);
  if (config.forcePathStyle !== false) {
    const basePath = endpoint.pathname.replace(/\/+$/, '');
    return `${endpoint.protocol}//${endpoint.host}${basePath}/${encodeURIComponent(config.bucket)}/${encodedKey}`;
  }
  const host = `${config.bucket}.${endpoint.host}`;
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  return `${endpoint.protocol}//${host}${basePath}/${encodedKey}`;
}

export function buildS3PublicUrl(config, key) {
  if (config.publicBaseUrl) {
    return `${trimSlash(config.publicBaseUrl)}/${encodeKey(key)}`;
  }
  return buildS3ObjectUrl(config, key);
}

export async function createS3UploadUrl(config, key, { contentType = 'image/jpeg', expireSeconds = 600 } = {}) {
  const objectUrl = new URL(buildS3ObjectUrl(config, key));
  objectUrl.searchParams.set('X-Amz-Expires', String(expireSeconds));
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: config.region || 'auto',
    retries: 0,
  });
  const signed = await client.sign(objectUrl.toString(), {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    aws: { signQuery: true, allHeaders: true },
  });
  return {
    uploadUrl: signed.url.toString(),
    url: buildS3PublicUrl(config, key),
    expiresAt: Math.floor(Date.now() / 1000) + expireSeconds,
  };
}
