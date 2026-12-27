function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function project(row, columns) {
  if (!columns || columns === '*') return clone(row);
  const out = {};
  for (const column of columns.split(',').map((c) => c.trim()).filter(Boolean)) {
    out[column] = clone(row[column]);
  }
  return out;
}

function compareValues(a, b) {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

function matchesFilter(row, filter) {
  const value = row[filter.column];
  switch (filter.op) {
    case 'eq':
      return value === filter.value;
    case 'neq':
      return value !== filter.value;
    case 'gt':
      return value > filter.value;
    case 'gte':
      return value >= filter.value;
    case 'lt':
      return value < filter.value;
    case 'lte':
      return value <= filter.value;
    case 'is':
      return filter.value === null ? value === null || value === undefined : value === filter.value;
    case 'in':
      return filter.value.includes(value);
    case 'like':
      return new RegExp(`^${String(filter.value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`).test(String(value ?? ''));
    case 'ilike':
      return new RegExp(`^${String(filter.value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')}$`, 'i').test(String(value ?? ''));
    default:
      throw new Error(`Unsupported filter op: ${filter.op}`);
  }
}

class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.action = 'select';
    this.columns = '*';
    this.hasSelect = false;
    this.filters = [];
    this.orders = [];
    this.limitValue = null;
    this.rangeValue = null;
    this.payload = null;
    this.singleMode = null;
  }

  select(columns = '*') {
    this.columns = columns || '*';
    this.hasSelect = true;
    return this;
  }

  insert(row) {
    this.action = 'insert';
    this.payload = row;
    return this;
  }

  update(patch) {
    this.action = 'update';
    this.payload = patch;
    return this;
  }

  delete() {
    this.action = 'delete';
    return this;
  }

  upsert(row) {
    this.action = 'upsert';
    this.payload = row;
    return this;
  }

  eq(column, value) {
    this.filters.push({ op: 'eq', column, value });
    return this;
  }

  neq(column, value) {
    this.filters.push({ op: 'neq', column, value });
    return this;
  }

  gt(column, value) {
    this.filters.push({ op: 'gt', column, value });
    return this;
  }

  gte(column, value) {
    this.filters.push({ op: 'gte', column, value });
    return this;
  }

  lt(column, value) {
    this.filters.push({ op: 'lt', column, value });
    return this;
  }

  lte(column, value) {
    this.filters.push({ op: 'lte', column, value });
    return this;
  }

  like(column, pattern) {
    this.filters.push({ op: 'like', column, value: pattern });
    return this;
  }

  ilike(column, pattern) {
    this.filters.push({ op: 'ilike', column, value: pattern });
    return this;
  }

  is(column, value) {
    this.filters.push({ op: 'is', column, value });
    return this;
  }

  in(column, values) {
    this.filters.push({ op: 'in', column, value: values });
    return this;
  }

  order(column, options = {}) {
    this.orders.push({ column, ascending: options.ascending !== false });
    return this;
  }

  limit(n) {
    this.limitValue = n;
    return this;
  }

  range(from, to) {
    this.rangeValue = { from, to };
    return this;
  }

  single() {
    this.singleMode = 'single';
    return this;
  }

  maybeSingle() {
    this.singleMode = 'maybeSingle';
    return this;
  }

  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }

  matchingRows() {
    const rows = this.db.tables[this.table] || [];
    return rows.filter((row) => this.filters.every((filter) => matchesFilter(row, filter)));
  }

  applyOrder(rows) {
    if (this.orders.length === 0) return rows;
    return rows.slice().sort((a, b) => {
      for (const order of this.orders) {
        const cmp = compareValues(a[order.column], b[order.column]);
        if (cmp !== 0) return order.ascending ? cmp : -cmp;
      }
      return 0;
    });
  }

  applyWindow(rows) {
    if (this.rangeValue) {
      return rows.slice(this.rangeValue.from, this.rangeValue.to + 1);
    }
    if (this.limitValue !== null) {
      return rows.slice(0, this.limitValue);
    }
    return rows;
  }

  finishSelect(rows) {
    const projected = rows.map((row) => project(row, this.columns));
    if (this.singleMode === 'single') {
      if (projected.length !== 1) {
        return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      }
      return { data: projected[0], error: null };
    }
    if (this.singleMode === 'maybeSingle') {
      if (projected.length === 0) return { data: null, error: null };
      if (projected.length === 1) return { data: projected[0], error: null };
      return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple rows returned' } };
    }
    return { data: projected, error: null };
  }

  async execute() {
    const table = this.db.tables[this.table];
    if (!table) return { data: null, error: { code: '42P01', message: `relation "${this.table}" does not exist` } };

    if (this.action === 'select') {
      const rows = this.applyWindow(this.applyOrder(this.matchingRows()));
      return this.finishSelect(rows);
    }

    if (this.action === 'insert') {
      const items = Array.isArray(this.payload) ? this.payload : [this.payload];
      const inserted = [];
      for (const item of items) {
        const row = clone(item);
        if (this.table === 'penta_pentas' && table.some((existing) => existing.id === row.id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_settings' && table.some((existing) => existing.key === row.key)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_users' && table.some((existing) => existing.username === row.username)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_passkeys' && table.some((existing) => existing.credential_id === row.credential_id)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_sessions' && table.some((existing) => existing.token_hash === row.token_hash)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_login_challenges' && table.some((existing) => existing.token_hash === row.token_hash)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        }
        if (this.table === 'penta_pentas' && row.created_at === undefined) {
          row.created_at = new Date().toISOString();
        }
        table.push(row);
        inserted.push(row);
      }
      return this.hasSelect ? this.finishSelect(inserted) : { data: [], error: null };
    }

    if (this.action === 'update') {
      if (this.filters.length === 0) return { data: null, error: { code: 'FILTER_REQUIRED', message: 'update requires a filter' } };
      const rows = this.matchingRows();
      for (const row of rows) {
        Object.assign(row, clone(this.payload));
      }
      return this.hasSelect ? this.finishSelect(rows) : { data: [], error: null };
    }

    if (this.action === 'delete') {
      if (this.filters.length === 0) return { data: null, error: { code: 'FILTER_REQUIRED', message: 'delete requires a filter' } };
      const rows = this.matchingRows();
      const remaining = table.filter((row) => !rows.includes(row));
      this.db.tables[this.table] = remaining;
      if (this.table === 'penta_users') {
        for (const user of rows) {
          for (const related of ['penta_sessions', 'penta_passkeys', 'penta_recovery_codes', 'penta_login_challenges', 'penta_webauthn_challenges']) {
            this.db.tables[related] = this.db.tables[related].filter((row) => row.user_id !== user.id);
          }
        }
      }
      return this.hasSelect ? this.finishSelect(rows) : { data: [], error: null };
    }

    if (this.action === 'upsert') {
      const items = Array.isArray(this.payload) ? this.payload : [this.payload];
      const affected = [];
      for (const item of items) {
        const row = clone(item);
        const keyColumn = this.table === 'penta_settings' ? 'key' : 'id';
        const index = table.findIndex((existing) => existing[keyColumn] === row[keyColumn]);
        if (index >= 0) {
          const existing = table[index];
          if (this.table === 'penta_pentas' && row.created_at === undefined && existing.created_at !== undefined) {
            row.created_at = existing.created_at;
          }
          table[index] = row;
        } else {
          if (this.table === 'penta_pentas' && row.created_at === undefined) {
            row.created_at = new Date().toISOString();
          }
          table.push(row);
        }
        affected.push(row);
      }
      return this.finishSelect(affected);
    }

    throw new Error(`Unsupported action: ${this.action}`);
  }
}

export class MemoryDb {
  constructor({ pentas = [], settings = {}, sequence = 0 } = {}) {
    this.tables = {
      penta_pentas: pentas.map((row) => clone(row)),
      penta_settings: Object.entries(settings).map(([key, value]) => ({
        key,
        value: clone(value),
        updated_at: new Date().toISOString(),
      })),
      penta_users: [],
      penta_sessions: [],
      penta_login_challenges: [],
      penta_webauthn_challenges: [],
      penta_passkeys: [],
      penta_recovery_codes: [],
    };
    this.sequence = sequence;
  }

  from(table) {
    return new Query(this, table);
  }

  async rpc(fn, args = {}) {
    if (fn === 'penta_next_id') {
      this.sequence += 1;
      return { data: [this.sequence], error: null };
    }
    if (fn === 'penta_set_sequence') {
      const value = Math.max(args.p_value ?? 1, 1);
      this.sequence = value - 1;
      return { data: [value], error: null };
    }
    if (fn === 'penta_count_pentas') {
      const rows = this.tables.penta_pentas.filter((row) => {
        if (!row.is_public) return false;
        if (args.p_champion != null && row.champion !== args.p_champion) return false;
        if (args.p_year != null && row.year !== args.p_year) return false;
        if (args.p_map != null && row.map !== args.p_map) return false;
        if (args.p_title != null && row.title !== args.p_title) return false;
        if (args.p_name != null && row.name !== args.p_name) return false;
        return true;
      });
      return { data: [rows.length], error: null };
    }
    if (fn === 'penta_random_penta') {
      const rows = this.tables.penta_pentas.filter((row) => row.is_public);
      if (rows.length === 0) return { data: [], error: null };
      const row = rows[Math.floor(Math.random() * rows.length)];
      return { data: [clone(row.data)], error: null };
    }
    return { data: null, error: { code: 'PGRST202', message: `function ${fn} not found` } };
  }
}
