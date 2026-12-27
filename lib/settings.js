const DATADRAGON_BASE = 'https://ddragon.leagueoflegends.com';
const CHAMPION_TTL = 24 * 60 * 60 * 1000;

export async function getSetting(db, key) {
  const { data, error } = await db
    .from('penta_settings')
    .select('value, updated_at')
    .eq('key', key)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function setSetting(db, key, value) {
  const { error } = await db.from('penta_settings').upsert({
    key,
    value,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function getAdminConfig(db) {
  const row = await getSetting(db, 'admin');
  return row?.value || {};
}

export async function getTurnstileConfig(db) {
  const row = await getSetting(db, 'turnstile');
  return row?.value || {};
}

export async function getChampionMap(db) {
  const cached = await getSetting(db, 'champions');
  if (cached?.value && cached.updated_at && Date.now() - new Date(cached.updated_at).getTime() < CHAMPION_TTL) {
    return cached.value;
  }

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

  await setSetting(db, 'champions', map);
  return map;
}
