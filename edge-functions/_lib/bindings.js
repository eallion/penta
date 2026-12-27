import { getStore } from '@edgeone/pages-blob';

export function createBindings() {
  const kv = {
    get: (...args) => KV.get(...args),
    put: (...args) => KV.put(...args),
    delete: (...args) => KV.delete(...args),
  };

  let store;
  const getBlob = () => (store ||= getStore({ name: 'penta', consistency: 'strong' }));
  const blob = {
    get: (...args) => getBlob().get(...args),
    set: (...args) => getBlob().set(...args),
    setJSON: (...args) => getBlob().setJSON(...args),
    delete: (...args) => getBlob().delete(...args),
    createUploadUrl: (...args) => getBlob().createUploadUrl(...args),
  };

  return { kv, blob };
}

export function executionContext(context) {
  return {
    waitUntil: context.waitUntil ? context.waitUntil.bind(context) : (promise) => promise?.catch?.(() => {}),
    passThroughOnException: () => {},
  };
}
