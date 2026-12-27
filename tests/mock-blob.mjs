export class MemoryBlob {
  constructor() {
    this.map = new Map();
  }

  async get(key, options = {}) {
    const value = this.map.get(key);
    if (value === undefined) return null;
    const type = options.type || 'text';
    if (type === 'arrayBuffer') {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    }
    if (type === 'json') return JSON.parse(new TextDecoder().decode(value));
    if (type === 'blob') return new Blob([value]);
    if (type === 'stream') return new Blob([value]).stream();
    return new TextDecoder().decode(value);
  }

  async set(key, value) {
    if (typeof value === 'string') this.map.set(key, new TextEncoder().encode(value));
    else if (value instanceof Uint8Array) this.map.set(key, value);
    else if (value instanceof ArrayBuffer) this.map.set(key, new Uint8Array(value));
    else if (value instanceof Blob) this.map.set(key, new Uint8Array(await value.arrayBuffer()));
    else throw new Error('unsupported mock blob value');
  }

  async setJSON(key, value) {
    await this.set(key, JSON.stringify(value));
  }

  async delete(key) {
    this.map.delete(key);
  }

  async createUploadUrl(key, options = {}) {
    return {
      url: `https://upload.test/${key}?type=${encodeURIComponent(options.contentType || '')}`,
      key,
      expiresAt: Math.floor(Date.now() / 1000) + (options.expireSeconds || 3600),
    };
  }
}
