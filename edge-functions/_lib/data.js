export const KEYS = {
  all: 'pentas:all',
  counter: 'pentas:counter',
  private: 'pentas:private',
  admin: 'config:admin',
  turnstile: 'config:turnstile',
  champions: 'lol:champions',
};

const DATADRAGON_BASE = 'https://ddragon.leagueoflegends.com';
const CHAMPION_TTL = 86400;

export async function loadData(kv) {
  const [all, priv] = await Promise.all([
    kv.get(KEYS.all, 'json'),
    kv.get(KEYS.private, 'json'),
  ]);
  const records = Array.isArray(all) ? all : [];
  const privateIds = new Set(Array.isArray(priv) ? priv : []);
  return { records, privateIds };
}

export function publicRecords({ records, privateIds }) {
  return privateIds.size ? records.filter((r) => !privateIds.has(r.id)) : records;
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

export function queryPentas(records, params) {
  let result = records;
  if (params.champion) result = result.filter((p) => p.champion === params.champion);
  if (params.year) result = result.filter((p) => (p.date || '').slice(0, 4) === params.year);
  if (params.map) result = result.filter((p) => p.map === params.map);
  if (params.title) result = result.filter((p) => p.title === params.title);
  if (params.name) result = result.filter((p) => p.name === params.name);

  const sort = params.sort || 'desc';
  result = [...result].sort((a, b) =>
    sort === 'asc' ? new Date(a.date) - new Date(b.date) : new Date(b.date) - new Date(a.date)
  );

  const page = parseInt(params.page || '1', 10);
  const limit = parseInt(params.limit || '50', 10);
  const start = (page - 1) * limit;
  const paged = result.slice(start, start + limit);

  return {
    data: paged,
    pagination: { page, limit, total: result.length, totalPages: Math.ceil(result.length / limit) },
  };
}

export async function getChampionMap(kv) {
  const cached = await kv.get(KEYS.champions, 'json');
  if (cached) return cached;

  const versionRes = await fetch(`${DATADRAGON_BASE}/api/versions.json`);
  const versions = await versionRes.json();
  const latest = versions[0];

  const [enRes, zhRes] = await Promise.all([
    fetch(`${DATADRAGON_BASE}/cdn/${latest}/data/en_US/champion.json`),
    fetch(`${DATADRAGON_BASE}/cdn/${latest}/data/zh_CN/champion.json`),
  ]);
  const [enData, zhData] = await Promise.all([enRes.json(), zhRes.json()]);

  const map = {};
  for (const [key, val] of Object.entries(enData.data)) {
    const zh = zhData.data[key];
    map[val.key] = {
      id: val.id,
      name: val.name,
      nameZh: zh?.name || val.name,
      title: val.title,
      titleZh: zh?.title || val.title,
    };
  }

  await kv.put(KEYS.champions, JSON.stringify(map), { expirationTtl: CHAMPION_TTL });
  return map;
}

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

export async function deleteBlobImage(blob, imageUrl) {
  const key = blobKeyFromUrl(imageUrl);
  if (!key) return;
  try {
    await blob.delete(key);
  } catch {
    // best effort: a missing or already-deleted blob must not fail the record delete
  }
}

const MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
};

export function contentTypeForKey(key) {
  const ext = key.split('.').pop()?.toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}
