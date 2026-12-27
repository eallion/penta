import { createClient } from '@edgeone/makers-pg';
import { getStore } from '@edgeone/pages-blob';

let blobStore;

export function createDb(env) {
  if (!env?.PENTA_URL || !env?.PENTA_SECRET_KEY) {
    throw new Error('PENTA_URL and PENTA_SECRET_KEY are required');
  }
  return createClient(env.PENTA_URL, env.PENTA_SECRET_KEY);
}

export function getBlobStore() {
  return (blobStore ||= getStore({ name: 'penta', consistency: 'strong' }));
}
