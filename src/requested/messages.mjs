// The messages for whoever asked: the notification, and the WhatsApp text for them (sent when Seerr says who they are).
import { shortAvailable } from '../seerr.mjs';
import { fulfilled, listed, numbered, poster, reminder, requestTag, seasonsText, withLink } from '../text.mjs';

const REQUESTS = { group: 'jellyseerr', channel: 'Media requests' };
const LIBRARY = { group: 'jellyfin', channel: 'Media library' };

const link = (title, uri) => ({ action: 'URI', title, uri });
const imdbLink = (id) => link('View on IMDB', `https://www.imdb.com/title/${id}`);
const lines = (...parts) => parts.filter(Boolean).join('\n');
const sentences = (...parts) => parts.filter(Boolean).join(' ');

/** What every one has: `it` is the movie or show (`type`: Seerr's word for it), `links` its buttons, `who` asked (text: what they get). */
const common = ({ it, type, links, who, text, jellyfinUrl }) => ({
  color: '#2196F3',
  image: poster({ id: it?.id }, jellyfinUrl),
  tag: requestTag(type, it?.tmdb || it?.id || ''),
  ...(links.some(Boolean) ? { actions: links.filter(Boolean) } : {}),
  ...(who.to ? { whatsapp_to: who.to, whatsapp_message: text } : {}),
});

/**
 * "Harbor Lights season 2 is now available", for the seasons of one request that are there. `seasons`: their numbers;
 * `looks`: what's there of each (releases.mjs's season()); `arrived`: when the last one did; `page`: what the WhatsApp
 * text links to.
 */
export function seasonsNote({ name, show, seasons, looks, who, arrived, page, seerrUrl, jellyfinUrl, now }) {
  const isSeveral = seasons.length > 1;
  const are = isSeveral ? 'are' : 'is';
  const what = `${name} ${seasonsText(seasons)}`;
  const count = countText(looks);
  // Several: the first that came out (not known for one: for none)
  const release = looks.every((l) => l.release) ? { at: Math.min(...looks.map((l) => l.release.at)) } : null;
  const times = { created: who.created, arrived, release };
  const ready = `${what} ${are} ready to watch${count ? ` (${count})` : ''}`;
  return {
    title: `${what} ${are} now available`,
    message: sentences(fulfilled({ name: who.name, ...times }), count && `${count}.`) || 'Ready to watch.',
    icon: 'mdi:check-circle',
    priority: 'high',
    ...REQUESTS,
    ...common({
      it: show,
      type: 'tv',
      links: [seerrUrl && show?.tmdb && link('View', `${seerrUrl}/tv/${show.tmdb}`)],
      who,
      text: withLink(ready + reminder({ ...times, now, several: isSeveral }), page, jellyfinUrl),
      jellyfinUrl,
    }),
  };
}

/** "7 of 8 episodes", "3 episodes so far", or '' when all of it is there. */
function countText(looks) {
  const sum = (field) => looks.reduce((n, l) => n + l[field], 0);
  const have = sum('have');
  const missing = sum('missing');
  if (missing) return `${have} of ${have + missing} episodes`;
  return looks.some((l) => l.more) ? `${have} episode${have > 1 ? 's' : ''} so far` : '';
}

/** "The Glass Orchard (2024) is now available". */
export function movieNote({ movie, who, release, seerrUrl, jellyfinUrl, now }) {
  const title = `${movie.name}${movie.year ? ` (${movie.year})` : ''}`;
  const times = { created: who.created, arrived: now, release };
  return {
    title: `${title} is now available`,
    message: lines(fulfilled({ name: who.name, ...times }), String(movie.overview ?? '').trim()) || 'Ready to watch.',
    icon: 'mdi:check-circle',
    priority: 'high',
    ...REQUESTS,
    ...common({
      it: movie,
      type: 'movie',
      links: [seerrUrl && link('View', `${seerrUrl}/movie/${movie.tmdb}`), movie.imdb && imdbLink(movie.imdb)],
      who,
      text: withLink(shortAvailable(title) + reminder({ ...times, now }), movie, jellyfinUrl),
      jellyfinUrl,
    }),
  };
}

/**
 * "New episode of Harbor Lights", for the episodes that arrived together, in order; `when`: when they were released, in
 * words; `page`: what the WhatsApp text links to when there are several.
 */
export function episodesNote({ name, show, episodes, who, when, page, jellyfinUrl }) {
  const only = episodes.length === 1 ? episodes[0] : null;
  const which = only
    ? `${numbered(only)}${only.name ? ` "${only.name}"` : ''} is`
    : `${listed(episodes.map(numbered))} are`;
  const text = sentences(`${which} ready to watch.`, when);
  const title = `${only ? 'New episode' : `${episodes.length} new episodes`} of ${name}`;
  return {
    title,
    message: lines(text, String(only?.overview ?? '').trim()),
    icon: 'mdi:plus-circle',
    ...LIBRARY,
    ...common({
      it: show,
      type: 'tv',
      links: [show?.imdb && imdbLink(show.imdb)],
      who,
      text: withLink(`${title}: ${text}`, only ?? page, jellyfinUrl),
      jellyfinUrl,
    }),
  };
}
