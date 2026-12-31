// What differs between a movie in Radarr and a show in Sonarr: their API, and the words for them.

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

export const MOVIE = {
  app: 'Radarr',
  // Who removed it, in the event, when it was done there by hand
  by: 'radarr',
  seerr: 'movie',
  resource: '/api/v3/movie',
  history: '/api/v3/history/movie?movieId=',
  queue: '/api/v3/queue/details?movieId=',
  byId: (item) => (item.tmdb ? `tmdbId=${encodeURIComponent(item.tmdb)}` : ''),
  rescan: (id) => ({ name: 'RescanMovie', movieId: id }),
  removal: (id) => `/api/v3/movie/${id}?deleteFiles=true&addImportExclusion=false`,
  // Its log names a movie it deleted by its TMDB id too
  tmdbInLog: true,
  files: 'its file',
  /** What it still has on disk, in words, or null. */
  has: (movie) => (movie.hasFile ? 'its file' : null),
  sizeOf: (movie) => movie.sizeOnDisk || 0,
};

export const SERIES = {
  app: 'Sonarr',
  by: 'sonarr',
  seerr: 'tv',
  resource: '/api/v3/series',
  history: '/api/v3/history/series?seriesId=',
  queue: '/api/v3/queue/details?seriesId=',
  byId: (item) => (item.tvdb ? `tvdbId=${encodeURIComponent(item.tvdb)}` : ''),
  rescan: (id) => ({ name: 'RescanSeries', seriesId: id }),
  removal: (id) => `/api/v3/series/${id}?deleteFiles=true&addImportListExclusion=false`,
  tmdbInLog: false,
  files: 'its episodes',
  has(series) {
    const files = series.statistics?.episodeFileCount ?? 0;
    return files > 0 ? plural(files, 'episode file') : null;
  },
  sizeOf: (series) => series.statistics?.sizeOnDisk || 0,
};
