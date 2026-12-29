// The library's video files, as Radarr and Sonarr know them (their paths are the ones Courierr's /data mount must
// match): each movie's file, each show's episode files, with the movie's or show's original language, from every
// instance Seerr knows (a 4K one too). Both the track trimmer (tracks.mjs) and the download cleanup (downloads.mjs)
// start from here. One instance not answering doesn't stop the others: it's in `failed`, and the callers know the
// list is partial.

/** Each instance's last list: app → { at, list }. */
const cache = new WeakMap();

/**
 * { radarrs, sonarrs } (lists of api.mjs instances) → { files: [{ kind: 'movie' | 'series', id, title, path, size,
 * original, imdb, tmdb, tvdb, app (the instance's API), instance (its name, when there's more than one of its kind),
 * primary (the first of its kind: the one Bazarr follows by id) }], failed: [{ name, error }] }.
 * `maxAge`: an instance's list read that long ago or less is used again (one Sonarr call per show adds up), each
 * instance on its own.
 */
export async function arrFiles({ radarrs = [], sonarrs = [] }, { maxAge = 0, now = Date.now } = {}) {
  const read = async ({ app, filesIn, whose }) => {
    const hit = cache.get(app);
    if (maxAge && hit && now() - hit.at < maxAge) return hit.list;
    const list = (await filesIn(app)).map((f) => ({ ...f, ...whose }));
    cache.set(app, { at: now(), list });
    return list;
  };
  const jobs = [
    ...radarrs.map((app, i) => ({ app, filesIn: movieFiles, whose: instanceOf(app, i, radarrs) })),
    ...sonarrs.map((app, i) => ({ app, filesIn: seriesFiles, whose: instanceOf(app, i, sonarrs) })),
  ];
  const files = [];
  const failed = [];
  const lists = await Promise.allSettled(jobs.map(read));
  lists.forEach(({ value, reason }, n) => {
    if (value) files.push(...value);
    else failed.push({ name: jobs[n].app.name, error: reason?.message ?? String(reason), status: reason?.status });
  });
  return { files, failed };
}

/** What each file says about the instance it's in, the `i`th of `all` of its kind. */
const instanceOf = (app, i, all) => ({ app, primary: i === 0, ...(all.length > 1 ? { instance: app.name } : {}) });

const movieFile = (m) => ({
  kind: 'movie',
  id: m.id,
  title: m.year ? `${m.title} (${m.year})` : m.title,
  path: m.movieFile.path,
  size: m.movieFile.size,
  original: m.originalLanguage?.name ?? null,
  imdb: m.imdbId || null,
  tmdb: m.tmdbId || null,
});

const episodeFile = (s, f) => ({
  kind: 'series',
  id: s.id,
  title: s.title,
  path: f.path,
  size: f.size,
  original: s.originalLanguage?.name ?? null,
  imdb: s.imdbId || null,
  tvdb: s.tvdbId || null,
});

/** Radarr's movie files; `query`: only some movies' ("?tmdbId=603"). */
async function movieFiles(radarr, query = '') {
  return ((await radarr.get(`/api/v3/movie${query}`)) ?? []).filter((m) => m.movieFile?.path).map(movieFile);
}

/** One show's episode files. */
async function filesOfShow(sonarr, s) {
  return ((await sonarr.get(`/api/v3/episodefile?seriesId=${s.id}`)) ?? [])
    .filter((f) => f.path)
    .map((f) => episodeFile(s, f));
}

async function seriesFiles(sonarr) {
  const out = [];
  for (const s of (await sonarr.get('/api/v3/series')) ?? []) {
    const isEmpty = s.statistics && !s.statistics.episodeFileCount;
    if (!isEmpty) out.push(...(await filesOfShow(sonarr, s)));
  }
  return out;
}

/**
 * The files of one movie (by TMDB id) or one show (by TVDB id) in every instance: what a new import nudges. An
 * instance that doesn't answer is left out; throws only when none does.
 */
export async function arrFilesOf({ radarrs = [], sonarrs = [] }, { tmdb, tvdb }) {
  if (!tmdb && !tvdb) return [];
  const apps = tmdb ? radarrs : sonarrs;
  const showFiles = async (sonarr) => {
    const [show] = (await sonarr.get(`/api/v3/series?tvdbId=${tvdb}`)) ?? [];
    return show ? filesOfShow(sonarr, show) : [];
  };
  const read = async (app, i) => {
    const files = await (tmdb ? movieFiles(app, `?tmdbId=${tmdb}`) : showFiles(app));
    return files.map((f) => ({ ...f, ...instanceOf(app, i, apps) }));
  };
  const results = await Promise.allSettled(apps.map(read));
  if (results.length && results.every((r) => r.status === 'rejected')) throw results[0].reason;
  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
}
