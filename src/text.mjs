// How Courierr words things: sizes and durations (format.mjs), an item's title. Messages read like messages: plain
// sentences, no emoji (icons and colours ride in the notification's data).
//
// An item is a library index record (library.mjs): { id, type: Movie | Series | Season | Episode, name, year, tmdb,
// imdb, tvdb, path, library, leaving, seriesId, series, season, episode, runtimeTicks }.

import { duration } from './format.mjs';

export { size, duration, ago } from './format.mjs';

/** How long a request took (format.mjs's duration), or unknown at 0. */
export const took = (seconds) => (Number(seconds) > 0 ? duration(seconds) : 'unknown');

/** Jinja's `| title` on a word (movie → Movie, tv → Tv). */
export const titleCase = (s) => String(s ?? '').replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

/** A user as messages name them: many sign in with their email, so the part before the @. */
export const person = (name) => String(name ?? '').replace(/(.)@.*$/, '$1');

/** a, b and c */
export const listed = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : String(list[0] ?? ''));

/**
 * When what arrived was released, from now: list of { at (its moment, ms: Sonarr's), date (its day, when that's all that's
 * known) } → "Released 2 hours ago.", "Released 3 weeks ago.", "Will be released in 2 hours."; each once; '' when nothing is known.
 */
export function released(list, now) {
  const past = new Set();
  const next = new Set();
  for (const { at, date } of [...list].sort((a, b) => (a.at || Date.parse(a.date)) - (b.at || Date.parse(b.date)))) {
    // Only its day known: whole days
    const left = at ? (at - now) / 1000 : (Date.parse(String(date).slice(0, 10)) - Date.parse(new Date(now).toISOString().slice(0, 10))) / 1000;
    if (Number.isNaN(left)) continue;
    const s = Math.abs(left);
    // (whole hours: minutes only under one)
    const span = duration(s < 3600 ? s : Math.round(s / 3600) * 3600);
    if (!at && !left) past.add('today');
    else if (left > 0) next.add(`in ${span}`);
    else past.add(`${span} ago`);
  }
  return [past.size && `Released ${listed([...past])}.`, next.size && `Will be released ${listed([...next])}.`].filter(Boolean).join(' ');
}

/** S1E8 */
export const numbered = (it) => `S${it.season}E${it.episode}`;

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

/** A text with where to watch it on its own line: the item's page on Jellyfin's public address, when both are known. */
export const withLink = (text, it, publicUrl) => (publicUrl && it?.id ? `${text}\n${publicUrl}/web/#/details?id=${it.id}` : text);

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
