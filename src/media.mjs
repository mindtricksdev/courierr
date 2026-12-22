// The library's video files, as Radarr and Sonarr know them (their paths are the ones Courierr's /data mount must
// match): each movie's file, each show's episode files, with the movie's or show's original language, from every
// instance Seerr knows (a 4K one too). Both the track trimmer (tracks.mjs) and the download cleanup (downloads.mjs)
// start from here. One instance not answering doesn't stop the others: it's in `failed`, and the callers know the
// list is partial.

/**
 * { radarrs, sonarrs } (lists of api.mjs instances) → { files: [{ kind: 'movie' | 'series', id, title, path, size,
 * original, imdb, tmdb, tvdb, app (the instance's API), instance (its name, when there's more than one of its kind),
 * primary (the first of its kind: the one Bazarr follows by id) }], failed: [{ name, error }] }.
 * `maxAge`: an instance's list read that long ago or less is used again (one Sonarr call per show adds up), each
 * instance on its own.
 */
const cache = new WeakMap();
export async function arrFiles({ radarrs = [], sonarrs = [] }, { maxAge = 0, now = Date.now } = {}) {
  const files = [];
  const failed = [];
  const one = async (app, kind, i, many) => {
    const hit = cache.get(app);
    if (maxAge && hit && now() - hit.at < maxAge) return hit.list;
    const list = (await (kind === 'movie' ? movieFiles : seriesFiles)(app)).map((f) => ({ ...f, app, primary: i === 0, ...(many ? { instance: app.name } : {}) }));
    if (app && typeof app === 'object') cache.set(app, { at: now(), list });
    return list;
  };
  const jobs = [...radarrs.map((app, i) => [app, 'movie', i, radarrs.length > 1]), ...sonarrs.map((app, i) => [app, 'series', i, sonarrs.length > 1])];
  const lists = await Promise.allSettled(jobs.map((j) => one(...j)));
  lists.forEach((r, n) => (r.status === 'fulfilled' ? files.push(...r.value) : failed.push({ name: jobs[n][0].name, error: r.reason?.message ?? String(r.reason), status: r.reason?.status })));
  return { files, failed };
}

const movieFile = (m) => ({ kind: 'movie', id: m.id, title: m.year ? `${m.title} (${m.year})` : m.title, path: m.movieFile.path, size: m.movieFile.size, original: m.originalLanguage?.name ?? null, imdb: m.imdbId || null, tmdb: m.tmdbId || null });
const episodeFile = (s, f) => ({ kind: 'series', id: s.id, title: s.title, path: f.path, size: f.size, original: s.originalLanguage?.name ?? null, imdb: s.imdbId || null, tvdb: s.tvdbId || null });

async function movieFiles(radarr) {
  return ((await radarr.get('/api/v3/movie')) ?? []).filter((m) => m.movieFile?.path).map(movieFile);
}

async function seriesFiles(sonarr) {
  const out = [];
  for (const s of (await sonarr.get('/api/v3/series')) ?? []) {
    if (!s.statistics?.episodeFileCount && s.statistics) continue;
    for (const f of (await sonarr.get(`/api/v3/episodefile?seriesId=${s.id}`)) ?? []) if (f.path) out.push(episodeFile(s, f));
  }
  return out;
}

/**
 * The files of one movie (by TMDB id) or one show (by TVDB id) in every instance: what a new import nudges. An
 * instance that doesn't answer is left out; throws only when none does.
 */
export async function arrFilesOf({ radarrs = [], sonarrs = [] }, { tmdb, tvdb }) {
  const list = tmdb ? radarrs : tvdb ? sonarrs : [];
  const read = async (app, i) => {
    const extra = { app, primary: i === 0, ...(list.length > 1 ? { instance: app.name } : {}) };
    if (tmdb) return ((await app.get(`/api/v3/movie?tmdbId=${tmdb}`)) ?? []).filter((m) => m.movieFile?.path).map((m) => ({ ...movieFile(m), ...extra }));
    const s = ((await app.get(`/api/v3/series?tvdbId=${tvdb}`)) ?? [])[0];
    if (!s) return [];
    return ((await app.get(`/api/v3/episodefile?seriesId=${s.id}`)) ?? []).filter((f) => f.path).map((f) => ({ ...episodeFile(s, f), ...extra }));
  };
  const results = await Promise.allSettled(list.map(read));
  if (results.length && results.every((r) => r.status === 'rejected')) throw results[0].reason;
  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}
