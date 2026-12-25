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

const DAY = 86400000;
const dayOf = (ms) => Math.floor(ms / DAY) * DAY;
/** Seconds in words, in whole hours from an hour up: how far something is from its release. */
const span = (seconds) => duration(seconds < 3600 ? seconds : Math.round(seconds / 3600) * 3600);

/**
 * What was asked for before its release and waited for it: { before (how long before, ms), late (how long after it was
 * there; negative: early) }; null for anything else. created, arrived, release: fulfilled()'s.
 */
function awaited({ created, arrived, release }) {
  if (!release || release.later) return null;
  // Only its day known: whole days
  const point = (ms) => (release.at ? ms : dayOf(ms));
  const out = release.at || Date.parse(String(release.date).slice(0, 10));
  const before = out - point(created);
  const late = point(arrived) - out;
  return before > 0 && -late < point(arrived) - point(created) ? { before, late } : null;
}

/**
 * For whoever asked for something before its release, after "… is ready to watch" (so it starts by closing that): when it
 * came out, and when they asked, which they may have forgotten: ". Released 2 days ago. You requested it 5 months ago.",
 * ". Will be released in 18 hours. …", a movie's ". Its home release was 2 days ago. …"; '' for anything else.
 * created, arrived, release: fulfilled()'s; now: ms; several: seasons.
 */
export function reminder({ created, arrived, now, release = null, several = false }) {
  if (!awaited({ created, arrived, release })) return '';
  const asked = `You requested ${several ? 'them' : 'it'} ${span((now - created) / 1000)} ago`;
  // (only its first part came out then: when says nothing about the rest)
  if (release.part) return `. ${asked}, before it was released.`;
  return `. ${release.date ? homeText(release.date, now) : released([release], now)} ${asked}.`;
}

/** When a movie's home release is, in whole days. */
function homeText(date, now) {
  const left = (Date.parse(String(date).slice(0, 10)) - dayOf(now)) / 1000;
  return `Its home release ${left > 0 ? `is in ${span(left)}` : left ? `was ${span(-left)} ago` : 'is today'}.`;
}

/**
 * Who asked for something and how long it took: "Requested by Ana. It took 2 hours 5 minutes." Asked for before it was
 * released, the wait was for that, so it's measured from there: "Requested by Ana 5 months before release. Ready 18 hours
 * early.", "… Ready 15 hours after it came out." (unless it arrived so early that it never waited for it).
 *
 * created, arrived: ms. release: null when not known, { at } (its moment, ms) or { date } (its day, when that's all
 * that's known), with `what` ("its home release") and `part` (only the first part of what arrived came out then: how
 * long after isn't said); or { later: true }: not out yet when asked for, and since when isn't known (no timing then).
 */
export function fulfilled({ name, created, arrived, release = null }) {
  const by = name ? `Requested by ${person(name)}` : '';
  const say = (...parts) => parts.filter(Boolean).join(' ');
  if (release?.later) return by && `${by}.`;
  const waited = awaited({ created, arrived, release });
  if (waited) {
    const { before, late } = waited;
    const apart = span(Math.abs(late) / 1000);
    const ready = late < 0 ? `Ready ${apart} early.` : late || release.at ? `Ready ${apart} after it came out.` : 'Ready the day it came out.';
    return say(`${by || 'Requested'} ${span(before / 1000)} before ${release.what ?? 'release'}.`, !release.part && ready);
  }
  const seconds = (arrived - created) / 1000;
  return say(by && `${by}.`, seconds > 0 && `It took ${took(seconds)}.`);
}

/** When a movie can be had at home (its digital or disc release, whichever is first), from Radarr's record of it, for fulfilled(). */
export function homeRelease(movie, created) {
  const [date] = [movie?.digitalRelease, movie?.physicalRelease].filter(Boolean).sort();
  if (date) return { date, what: 'its home release' };
  return Date.parse(movie?.inCinemas) > created ? { later: true } : null;
}

/** When a season (or the first of several) came out: its first episode's release, from Sonarr's episodes, for fulfilled(). */
export function firstRelease(episodes) {
  const at = Math.min(...episodes.map((e) => Date.parse(e.airDateUtc)).filter(Boolean));
  return Number.isFinite(at) ? { at } : null;
}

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
    const apart = span(Math.abs(left));
    if (!at && !left) past.add('today');
    else if (left > 0) next.add(`in ${apart}`);
    else past.add(`${apart} ago`);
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
