// A movie, show, season or episode as the index keeps it: a record.
//
// { id, type: Movie | Series | Season | Episode, name, year, tmdb, imdb, tvdb, path, library (its name), leaving (in a
//   Leaving Soon library), seriesId, series, season, episode, runtimeTicks }, and later `size` and `soon`
//   (../library.mjs).

const LEAVING_SOON = /leaving[\s_-]*soon/i;
const text = (v) => (v === undefined || v === null || v === '' ? undefined : String(v));

/** Whether one of Jellyfin's libraries is one of Janitorr's Leaving Soon ones: by its name, or its folder's. */
export const isLeavingSoon = (folder) =>
  LEAVING_SOON.test(folder.Name ?? '') || (folder.Locations ?? []).some((l) => LEAVING_SOON.test(l));

/** Whether Jellyfin has fetched its metadata: it has a provider id. */
export const hasIds = (rec) => !!(rec && (rec.tmdb || rec.tvdb || rec.imdb));

/** Jellyfin's id as its API gives it (32 hex digits), from a .NET Guid. Other ids as they are. */
export const plainId = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id.replaceAll('-', '').toLowerCase()
    : id;

/**
 * A record from Jellyfin's item. Its library: the one of `folders` that holds its path; a season has no path of its
 * own, so that of its show (`series`, its record).
 */
export function record(item, folders, series = null) {
  const { Path: path, ProviderIds: ids, Type: type } = item;
  const holds = (location) => path === location || path.startsWith(`${location}/`);
  const folder = path ? folders.find((f) => f.locations.some(holds)) : null;
  const home = !folder && series ? series : { library: folder?.name, leaving: !!folder?.leaving };
  const numbers = {
    Season: { season: item.IndexNumber },
    Episode: { season: item.ParentIndexNumber, episode: item.IndexNumber },
  }[type];
  return {
    id: item.Id,
    type,
    name: item.Name ?? '',
    year: item.ProductionYear ?? undefined,
    tmdb: text(ids?.Tmdb),
    imdb: text(ids?.Imdb),
    tvdb: text(ids?.Tvdb),
    path: text(path),
    seriesId: text(item.SeriesId),
    series: text(item.SeriesName),
    season: numbers?.season ?? undefined,
    episode: numbers?.episode ?? undefined,
    runtimeTicks: item.RunTimeTicks ?? undefined,
    library: home.library,
    leaving: home.leaving,
  };
}

/**
 * What a Leaving Soon copy and its real item have in common, as keys: provider ids, or name and year (a season's or an
 * episode's: its show's, and its numbers). `all`: the index (id → record).
 */
export function matchKeys(rec, all) {
  if (rec.type === 'Movie') return keysOf(rec, 'movie');
  if (rec.type === 'Series') return keysOf(rec, 'show');
  const show = rec.seriesId ? all.get(rec.seriesId) : null;
  if (!show || rec.season == null) return [];
  if (rec.type === 'Season') return keysOf(show, 'show').map((key) => `${key}:S${rec.season}`);
  if (rec.type !== 'Episode' || rec.episode == null) return [];
  return keysOf(show, 'show').map((key) => `${key}:S${rec.season}E${rec.episode}`);
}

const keysOf = ({ tmdb, tvdb, imdb, name, year }, kind) =>
  [
    tmdb && `${kind}:tmdb:${tmdb}`,
    tvdb && `${kind}:tvdb:${tvdb}`,
    imdb && `${kind}:imdb:${imdb}`,
    name && `${kind}:name:${name.toLowerCase()}|${year ?? ''}`,
  ].filter(Boolean);
