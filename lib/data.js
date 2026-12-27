export function blobKeyFromUrl(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  try {
    const url = new URL(imageUrl, 'https://placeholder.local');
    if (!url.pathname.startsWith('/img/')) return null;
    return decodeURIComponent(url.pathname.slice('/img/'.length));
  } catch {
    return null;
  }
}

export function contentTypeForKey(key) {
  const ext = key.split('.').pop()?.toLowerCase();
  const mime = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
  };
  return mime[ext] || 'application/octet-stream';
}

export function computeStats(records) {
  const byChampion = {};
  const byYear = {};
  const byMap = {};
  const championSet = new Set();
  const mapSet = new Set();

  for (const p of records) {
    byChampion[p.champion] = (byChampion[p.champion] || 0) + 1;
    championSet.add(p.champion);

    const year = (p.date || '').slice(0, 4);
    byYear[year] = (byYear[year] || 0) + 1;

    const map = p.map || '';
    if (map) {
      byMap[map] = (byMap[map] || 0) + 1;
      mapSet.add(map);
    }
  }

  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = 2011; y <= currentYear; y++) {
    years.push({ year: String(y), count: byYear[String(y)] || 0 });
  }

  return {
    total: records.length,
    byChampion,
    byYear,
    byMap,
    years,
    champions: [...championSet].sort(),
    maps: [...mapSet],
  };
}

function parseDate(date) {
  const value = String(date || '');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(value)) {
    return new Date(`${value}Z`);
  }
  return new Date(value);
}

export function toRow(record, isPublic) {
  const date = String(record.date || '');
  const parsed = parseDate(date);
  return {
    id: record.id,
    hero_id: record.heroId || '',
    name: record.name || '',
    champion: record.champion || '',
    title: record.title || '',
    map: record.map || '',
    date,
    date_ts: Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString(),
    year: parseInt(date.slice(0, 4), 10) || 0,
    screenshot: record.screenshot ?? null,
    image_url: record.imageUrl || '',
    blob_key: blobKeyFromUrl(record.imageUrl),
    is_public: isPublic,
    data: record,
    updated_at: new Date().toISOString(),
  };
}

export async function queryPentas(db, params) {
  const offset = (params.page - 1) * params.limit;
  let pageQuery = db.from('penta_pentas').select('data').eq('is_public', true);
  if (params.champion) pageQuery = pageQuery.eq('champion', params.champion);
  if (params.year !== null && params.year !== undefined) pageQuery = pageQuery.eq('year', params.year);
  if (params.map) pageQuery = pageQuery.eq('map', params.map);
  if (params.title) pageQuery = pageQuery.eq('title', params.title);
  if (params.name) pageQuery = pageQuery.eq('name', params.name);
  pageQuery = pageQuery
    .order('date_ts', { ascending: params.sort === 'asc' })
    .order('id', { ascending: true })
    .range(offset, offset + params.limit - 1);

  const countArgs = {
    p_champion: params.champion ?? null,
    p_year: params.year ?? null,
    p_map: params.map ?? null,
    p_title: params.title ?? null,
    p_name: params.name ?? null,
  };

  const [pageRes, countRes] = await Promise.all([pageQuery, db.rpc('penta_count_pentas', countArgs)]);
  if (pageRes.error) throw new Error(pageRes.error.message);
  if (countRes.error) throw new Error(countRes.error.message);

  const total = countRes.data?.[0] ?? 0;
  return {
    data: (pageRes.data || []).map((row) => row.data),
    pagination: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
    },
  };
}

export async function getStats(db) {
  const { data, error } = await db
    .from('penta_pentas')
    .select('champion, date, map')
    .eq('is_public', true)
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  return computeStats(data || []);
}

export async function getPenta(db, id) {
  const { data, error } = await db
    .from('penta_pentas')
    .select('data')
    .eq('id', id)
    .eq('is_public', true)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.data || null;
}

export async function getRandomPenta(db) {
  const { data, error } = await db.rpc('penta_random_penta');
  if (error) throw new Error(error.message);
  return data?.[0] || null;
}

export async function getAdminPentas(db) {
  const { data, error } = await db
    .from('penta_pentas')
    .select('data')
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((row) => row.data);
}

export async function getPrivateIds(db) {
  const { data, error } = await db
    .from('penta_pentas')
    .select('id')
    .eq('is_public', false)
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  return (data || []).map((row) => row.id);
}

export async function createPenta(db, body) {
  const { data: idData, error: idError } = await db.rpc('penta_next_id');
  if (idError) throw new Error(idError.message);
  const id = idData?.[0];
  if (!Number.isInteger(id)) throw new Error('penta_next_id returned no id');

  const record = {
    id,
    heroId: body.heroId || '',
    name: body.name || body.champion,
    champion: body.champion,
    title: body.title || '',
    map: body.map || '',
    date: body.date || new Date().toISOString(),
    imageUrl: body.imageUrl,
  };
  const isPublic = body.public !== false && body.visibility !== 'private';
  const { error } = await db.from('penta_pentas').insert(toRow(record, isPublic));
  if (error) throw new Error(error.message);
  return record;
}

export async function updatePenta(db, id, body) {
  const { data: existing, error: fetchError } = await db
    .from('penta_pentas')
    .select('data, is_public')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) throw new Error(fetchError.message);
  if (!existing) return null;

  const { public: isPublic, visibility, id: _ignoredId, ...fields } = body;
  const record = { ...existing.data, ...fields, id };

  let nextIsPublic = existing.is_public;
  if (typeof isPublic === 'boolean') nextIsPublic = isPublic;
  else if (visibility === 'private') nextIsPublic = false;
  else if (visibility === 'public') nextIsPublic = true;

  const { error } = await db.from('penta_pentas').update(toRow(record, nextIsPublic)).eq('id', id);
  if (error) throw new Error(error.message);
  return record;
}

export async function deletePenta(db, blob, id) {
  const { data: existing, error: fetchError } = await db
    .from('penta_pentas')
    .select('data')
    .eq('id', id)
    .maybeSingle();
  if (fetchError) throw new Error(fetchError.message);
  if (!existing) return false;

  const { error } = await db.from('penta_pentas').delete().eq('id', id);
  if (error) throw new Error(error.message);

  const key = blobKeyFromUrl(existing.data?.imageUrl);
  if (key) {
    const { data: refs, error: refsError } = await db
      .from('penta_pentas')
      .select('id')
      .eq('blob_key', key)
      .limit(1);
    if (refsError) throw new Error(refsError.message);
    if (!refs?.length) await deleteBlobImage(blob, existing.data.imageUrl);
  }
  return true;
}

export async function getBlobOwners(db, key) {
  const { data, error } = await db
    .from('penta_pentas')
    .select('id, is_public')
    .eq('blob_key', key);
  if (error) throw new Error(error.message);
  return data || [];
}

export async function deleteBlobImage(blob, imageUrl) {
  const key = blobKeyFromUrl(imageUrl);
  if (!key) return;
  try {
    await blob.delete(key);
  } catch {
    // best effort: a missing or already-deleted blob must not fail the record delete
  }
}
