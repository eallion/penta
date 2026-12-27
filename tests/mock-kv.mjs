export class MemoryKV {
  constructor(initial = {}) {
    this.map = new Map(Object.entries(initial));
  }

  async get(key, type) {
    const value = this.map.get(key);
    if (value === undefined || value === null) return null;
    const kind = typeof type === 'string' ? type : type?.type;
    return kind === 'json' ? JSON.parse(value) : value;
  }

  async put(key, value) {
    this.map.set(key, String(value));
  }

  async delete(key) {
    this.map.delete(key);
  }
}
