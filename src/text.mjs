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

/** 2026-12-22 → 22 Dec 2026 (anything else: ''). */
export function releaseDate(date) {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(date ?? '')) ?? [];
  return y ? `${Number(d)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}` : '';
}

/** a, b and c */
export const listed = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : String(list[0] ?? ''));

/**
 * When what arrived was released: list of { at (its moment, ms: Sonarr's), date (its day, when that's all that's known) }.
 * Within 24 hours either way it's said in hours ("Officially released 2 h ago.", "Will be released in 2 h."), else by
 * the date ("Released 22 Dec 2026."); each thing once; '' when nothing is known.
 */
export function released(list, now) {
  const near = new Set();
  const days = { past: new Set(), next: new Set() };
  for (const { at, date } of list) {
    const left = (at - now) / 1000;
    const day = releaseDate(date);
    // (whole hours: minutes only under one)
    const span = duration(Math.abs(left) < 3600 ? Math.abs(left) : Math.round(Math.abs(left) / 3600) * 3600);
    if (Math.abs(left) < 86400) near.add(left > 0 ? `Will be released in ${span}.` : `Officially released ${span} ago.`);
    else if (day) days[(at || Date.parse(date)) > now ? 'next' : 'past'].add(day);
  }
  return [days.past.size && `Released ${listed([...days.past])}.`, ...near, days.next.size && `Will be released on ${listed([...days.next])}.`].filter(Boolean).join(' ');
}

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
