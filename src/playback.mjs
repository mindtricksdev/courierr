// What a play means. Jellyfin's activity log says when someone starts playing an item (VideoPlayback) and when they
// stop (VideoPlaybackStopped); Courierr tells them apart, per user and item:
//   started    a start with no stop of the same item by the same user in the last 6 hours
//   resumed    a start within 6 hours of such a stop
//   stopped    a stop before the end (with where it stopped: the user's resume position)
//   finished   a stop where Jellyfin counted it played (its play count went up, or it's played with no resume point)
// A second start of the same item within a minute is the same start.
import { clock, watching, poster, eventItem, pad } from './text.mjs';

const RESUME_WINDOW = 6 * 3600 * 1000;
const SAME_START = 60 * 1000;

export function playbackTracker({ now = () => Date.now() } = {}) {
  // `${user}|${item}` → when it stopped; and when it last started (with what was known then)
  const stops = new Map();
  const starts = new Map();

  function prune() {
    const t = now();
    for (const [k, s] of stops) if (t - s.at > RESUME_WINDOW) stops.delete(k);
    for (const [k, s] of starts) if (t - s.at > RESUME_WINDOW) starts.delete(k);
  }

  return {
    /** A start → { kind: 'started' | 'resumed' }, or null (the same start again). `info` is kept for the stop. */
    start(key, info = {}) {
      prune();
      const before = starts.get(key);
      if (before && now() - before.at < SAME_START) return null;
      starts.set(key, { at: now(), ...info });
      const stop = stops.get(key);
      stops.delete(key);
      return { kind: stop ? 'resumed' : 'started' };
    },
    /** What its start knew (device, client, play count), or null. */
    started: (key) => starts.get(key) ?? null,
    /** A stop → { kind: 'stopped' | 'finished' }. */
    stop(key, finished) {
      prune();
      starts.delete(key);
      if (finished) stops.delete(key);
      else stops.set(key, { at: now() });
      return { kind: finished ? 'finished' : 'stopped' };
    },
  };
}

/** The event's body (arr/event/jellyfin/playback_<kind>): who, what, where. */
export function playbackEvent(play, kind, publicUrl) {
  const { user, item, device, client, positionTicks } = play;
  const what = watching(item);
  const at = positionTicks > 0 ? clock(positionTicks) : '';
  const text = {
    started: `${user} started ${what}${device ? ` on ${device}` : ''}`,
    resumed: `${user} resumed ${what}${device ? ` on ${device}` : ''}`,
    stopped: `${user} stopped ${what}${at ? ` at ${at}` : ''}`,
    finished: `${user} finished ${what}`,
  }[kind];
  return {
    text,
    user,
    item: eventItem(item),
    device,
    client,
    position: kind === 'stopped' && at ? at : undefined,
    runtime: item.runtimeTicks ? clock(item.runtimeTicks) : undefined,
    image: poster(item, publicUrl),
  };
}

/** The phones' message: started and resumed (a tag per user: the newest replaces the last), finished; stopped: none. */
export function playbackNote(play, kind, publicUrl) {
  if (kind === 'stopped') return null;
  const { user, item, device, client } = play;
  const numbered = item.type === 'Episode' && item.season != null && item.episode != null;
  // The title says who and what ("sam is watching Harbor Lights S02E03"), the message the episode's name and where
  const what = numbered ? `${item.series} S${pad(item.season)}E${pad(item.episode)}` : watching(item);
  const title = { started: `${user} is watching ${what}`, resumed: `${user} resumed ${what}`, finished: `${user} finished ${what}` }[kind];
  const where = device ? `on ${device}${client && kind !== 'finished' ? ` (${client})` : ''}` : client && kind !== 'finished' ? `in ${client}` : '';
  const named = numbered && item.name ? `"${item.name}"` : '';
  const message = named ? `${named}${where ? ` ${where}` : ''}.` : where ? `${where[0].toUpperCase()}${where.slice(1)}.` : kind === 'finished' ? 'Watched to the end.' : 'Playing now.';
  return {
    title,
    message,
    icon: kind === 'finished' ? 'mdi:check-circle-outline' : 'mdi:play-circle',
    color: kind === 'finished' ? '#9E9E9E' : '#4CAF50',
    tag: `jellyfin_playback ${user}`,
    group: 'jellyfin_playback',
    channel: 'Media playback',
    importance: 'low',
    image: poster(item, publicUrl),
  };
}
