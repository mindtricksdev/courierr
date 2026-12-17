// How Courierr words things: sizes, durations, an item's title. The wording is what Home Assistant's automations said
// before Courierr took them over, so the phones see the same messages.
//
// An item is a library index record (library.mjs): { id, type: Movie | Series | Season | Episode, name, year, tmdb,
// imdb, tvdb, path, library, leaving, seriesId, series, season, episode, runtimeTicks }.

/** Bytes as "Freed" says them: 1.5 GB from a gigabyte up, else whole MB. */
export function size(bytes) {
  const b = Number(bytes) || 0;
  return b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.round(b / 1048576)} MB`;
}

/** How long a request took, as people say it: under a minute, 42 min, 2 h 5 min, 3 days 4 h; unknown at 0. */
export function took(seconds) {
  const s = Math.trunc(Number(seconds) || 0);
  if (s <= 0) return 'unknown';
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** Jinja's `| title` on a word (movie → Movie, tv → Tv). */
export const titleCase = (s) => String(s ?? '').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

export const pad = (n) => String(n).padStart(2, '0');

/** A movie or show by its name, a season with its show's ("Far Meridian - Season 1"), an episode by its show. */
export function itemTitle(it) {
  if (it.type === 'Movie' || it.type === 'Series') return it.name;
  if (it.type === 'Season') return `${it.series} - ${it.name}`;
  if (it.type === 'Episode') return it.series;
  return it.name || it.series;
}

/** What's being watched, in full: "Show S01E02 - Its name", a movie's name. */
export function watching(it) {
  if (it.type === 'Episode' && it.season != null && it.episode != null) return `${it.series} S${pad(it.season)}E${pad(it.episode)} - ${it.name}`;
  if (it.type === 'Episode' || (it.series && it.type !== 'Series')) return `${it.series} ${it.name}`;
  return it.name;
}

/** Ticks (10 million a second) as a clock: 1:02:03, or 42:07 under an hour. */
export function clock(ticks) {
  const total = Math.floor((Number(ticks) || 0) / 1e7);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Ticks as Jellyfin's webhook said a runtime: 02:35:00. */
export function runtime(ticks) {
  const total = Math.floor((Number(ticks) || 0) / 1e7);
  if (!total) return '';
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** Its poster on Jellyfin's public address (a show's for an episode or season), or '' without one. */
export function poster(it, publicUrl) {
  const id = it.seriesId || it.id;
  return publicUrl && id ? `${publicUrl}/Items/${id}/Images/Primary?maxHeight=480` : '';
}

/** The item as events carry it. */
export function eventItem(it, { ids = false } = {}) {
  return {
    id: it.id,
    title: watching(it),
    name: it.name,
    type: it.type,
    series: it.series,
    season: it.season ?? undefined,
    episode: it.episode ?? undefined,
    year: it.year ?? undefined,
    ...(ids ? { tmdb: it.tmdb, imdb: it.imdb, tvdb: it.tvdb } : {}),
  };
}
