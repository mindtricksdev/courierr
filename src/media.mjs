// The library's video files, as Radarr and Sonarr know them (their paths are the ones Courierr's /data mount must
// match): each movie's file, each show's episode files, with the movie's or show's original language. Both the track
// trimmer (tracks.mjs) and the download cleanup (downloads.mjs) start from here.

/**
 * { radarr, sonarr } (api.mjs) → [{ kind: 'movie' | 'series', id, title, path, size, original }]. Throws when either
 * can't be read. `maxAge`: a list read that long ago or less is used again (one Sonarr call per show adds up).
 */
const cache = new WeakMap();
export async function arrFiles({ radarr, sonarr }, { maxAge = 0, now = Date.now } = {}) {
  const hit = cache.get(radarr);
  if (maxAge && hit && hit.sonarr === sonarr && now() - hit.at < maxAge) return hit.list;
  const list = await readFiles({ radarr, sonarr });
  if (radarr && typeof radarr === 'object') cache.set(radarr, { sonarr, at: now(), list });
  return list;
}

async function readFiles({ radarr, sonarr }) {
  const out = [];
  for (const m of (await radarr.get('/api/v3/movie')) ?? []) {
    if (m.movieFile?.path) out.push({ kind: 'movie', id: m.id, title: m.year ? `${m.title} (${m.year})` : m.title, path: m.movieFile.path, size: m.movieFile.size, original: m.originalLanguage?.name ?? null });
  }
  for (const s of (await sonarr.get('/api/v3/series')) ?? []) {
    if (!s.statistics?.episodeFileCount && s.statistics) continue;
    for (const f of (await sonarr.get(`/api/v3/episodefile?seriesId=${s.id}`)) ?? []) {
      if (f.path) out.push({ kind: 'series', id: s.id, title: s.title, path: f.path, size: f.size, original: s.originalLanguage?.name ?? null });
    }
  }
  return out;
}

/** The files of one movie (by TMDB id) or one show (by TVDB id): what a new import nudges. */
export async function arrFilesOf({ radarr, sonarr }, { tmdb, tvdb }) {
  if (tmdb) return arrFiles({ radarr: { get: () => radarr.get(`/api/v3/movie?tmdbId=${tmdb}`) }, sonarr: { get: async () => [] } });
  if (tvdb) {
    const s = ((await sonarr.get(`/api/v3/series?tvdbId=${tvdb}`)) ?? [])[0];
    if (!s) return [];
    return ((await sonarr.get(`/api/v3/episodefile?seriesId=${s.id}`)) ?? []).filter((f) => f.path).map((f) => ({ kind: 'series', id: s.id, title: s.title, path: f.path, size: f.size, original: s.originalLanguage?.name ?? null }));
  }
  return [];
}
