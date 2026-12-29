// What a play means. Jellyfin's activity log says when someone starts playing an item (VideoPlayback) and when they
// stop (VideoPlaybackStopped); Courierr tells them apart, per user and item:
//   started    a start with no stop of the same item by the same user in the last 6 hours
//   resumed    a start within 6 hours of such a stop
//   stopped    a stop before the end (with where it stopped: the user's resume position)
//   finished   a stop where Jellyfin counted it played (its play count went up, or it's played with no resume point)
// A second start of the same item within a minute is the same start.
import { onDevice } from './device.mjs';
import { clock, watching, person, poster, eventItem, pad } from './text.mjs';

const RESUME_WINDOW = 6 * 3600 * 1000;
const SAME_START = 60 * 1000;

/** { now } → { start(key, info), started(key), stop(key, finished) }; key: the user and the item. */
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
  const who = person(user);
  const what = watching(item);
  const where = [what, onDevice(device)].filter(Boolean).join(' ');
  const at = positionTicks > 0 ? clock(positionTicks) : '';
  const text = {
    started: `${who} started ${where}`,
    resumed: `${who} resumed ${where}`,
    stopped: `${who} stopped ${what}${at ? ` at ${at}` : ''}`,
    finished: `${who} finished ${what}`,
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
  const { user, item, device } = play;
  const who = person(user);
  const isNumbered = item.type === 'Episode' && item.season != null && item.episode != null;
  const isFinished = kind === 'finished';
  // The title says who and what ("sam is watching Harbor Lights S02E03"), the message the episode's name and where
  const what = isNumbered ? `${item.series} S${pad(item.season)}E${pad(item.episode)}` : watching(item);
  const title = {
    started: `${who} is watching ${what}`,
    resumed: `${who} resumed ${what}`,
    finished: `${who} finished ${what}`,
  }[kind];
  const name = isNumbered && item.name ? `"${item.name}"` : '';
  const details = [name, onDevice(device)].filter(Boolean).join(' ');
  return {
    title,
    message: details
      ? `${details[0].toUpperCase()}${details.slice(1)}.`
      : `${isFinished ? 'Watched to the end' : 'Playing now'}.`,
    icon: isFinished ? 'mdi:check-circle-outline' : 'mdi:play-circle',
    color: isFinished ? '#9E9E9E' : '#4CAF50',
    tag: `jellyfin_playback ${user}`,
    group: 'jellyfin_playback',
    channel: 'Media playback',
    importance: 'low',
    image: poster(item, publicUrl),
  };
}
