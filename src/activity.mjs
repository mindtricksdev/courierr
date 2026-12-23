// Jellyfin's activity log. Its socket (socket.mjs) says when there's a new entry, but not which (Jellyfin 10.9+ sends
// ActivityLogEntry with an empty list: its listener's GetDataToSend is empty, the message is only a signal), so each
// signal reads the new entries over REST; so does a reconnect, and every library read while the socket is down.
// Nothing is missed, nothing told twice: the last entry handled is kept in /config/activity.json (the very first
// start only notes where the log is). Entries are handled one at a time, in order:
//   VideoPlayback, VideoPlaybackStopped   playback started / resumed / stopped / finished (playback.mjs); one read more
//                                         than 10 minutes late is followed, not told
//   AuthenticationFailed                  a failed login: a message
//   SubtitleDownloadFailure               a message
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { deviceName } from './device.mjs';
import { playbackTracker, playbackEvent, playbackNote } from './playback.mjs';
import { record } from './library.mjs';
import { itemTitle, watching, eventItem, pad, ago } from './text.mjs';

// A play read this late (Courierr was stopped, the socket down) is followed but not told: old news on the phones
const STALE = 10 * 60000;

/**
 * { jellyfin (api), library (library.mjs), notify, event, log, file, publicUrl() (Jellyfin's public address, for
 *   posters), sleep, now }. Returns { handle(entries), catchUp(), lastId() }: catchUp() reads what's new (signals that
 *   come while it reads make one more read after it).
 */
export function activityLog({ jellyfin, library, notify, event, log, file = null, publicUrl = () => '', now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stopDelayMs = 1500 }) {
  const plays = playbackTracker({ now });
  const users = new Map();
  let lastId = null;
  try {
    if (file) lastId = JSON.parse(readFileSync(file, 'utf8')).lastId ?? null;
  } catch {
    // None yet: catchUp() notes where the log is
  }
  // One entry at a time, in order (socket and REST can overlap)
  let queue = Promise.resolve();

  function save() {
    if (!file) return;
    try {
      saveJson(file, { lastId });
    } catch (error) {
      log(`activity: couldn't keep where the log is (${error.message})`);
    }
  }

  function handle(entries) {
    const run = queue.then(async () => {
      for (const e of [...entries].sort((a, b) => a.Id - b.Id)) {
        if (lastId !== null && e.Id <= lastId) continue;
        lastId = e.Id;
        save();
        try {
          await one(e);
        } catch (error) {
          log(`activity ${e.Type} ${e.Id}: failed: ${error.message}`);
        }
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  let reading = null;
  let again = false;
  /** The entries after the last one handled, read over REST (coalesced: one read at a time, one more if asked meanwhile). */
  function catchUp() {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        await readNew();
      } while (again);
    })().finally(() => (reading = null));
    return reading;
  }

  async function readNew() {
    const list = (await jellyfin.get('/System/ActivityLog/Entries?startIndex=0&limit=100'))?.Items ?? [];
    if (lastId === null) {
      // The first start: nothing from before is told
      lastId = list.reduce((m, e) => Math.max(m, e.Id), 0);
      save();
      log(`activity: starting after entry ${lastId}`);
      return;
    }
    const missed = list.filter((e) => e.Id > lastId);
    if (missed.length) await handle(missed);
  }

  async function userName(id) {
    if (!id) return '';
    if (!users.has(id)) {
      const u = await jellyfin.get(`/Users/${id}`).catch(() => null);
      if (!u?.Name) return '';
      users.set(id, u.Name);
    }
    return users.get(id);
  }

  /** The item (from the index, else from Jellyfin) and the user's data for it ({ PlayCount, PlaybackPositionTicks, Played }). */
  async function itemFor(itemId, userId) {
    const it = await jellyfin.get(`/Items/${itemId}?userId=${userId}&Fields=ProviderIds,Path`).catch(() => null);
    const item = library.get(itemId) ?? (it ? record(it, library.folders()) : { id: itemId, type: 'Video', name: '' });
    return { item, data: it?.UserData ?? null };
  }

  /** "alex is playing X on TV" / "alex has finished playing X on TV": the device, the last " on …". */
  const deviceIn = (name) => /\son\s(.+)$/.exec(name ?? '')?.[1] ?? '';

  async function one(e) {
    switch (e.Type) {
      case 'VideoPlayback':
        return started(e);
      case 'VideoPlaybackStopped':
        return stopped(e);
      case 'AuthenticationFailed':
        return authFailed(e);
      case 'SubtitleDownloadFailure':
        return subtitleFailed(e);
      default:
        return null;
    }
  }

  async function started(e) {
    const user = await userName(e.UserId);
    const { item, data } = await itemFor(e.ItemId, e.UserId);
    const sessions = (await jellyfin.get('/Sessions').catch(() => [])) ?? [];
    const session = sessions.find((s) => s.UserId === e.UserId && s.NowPlayingItem?.Id === e.ItemId);
    const play = { user, item, device: deviceName(session?.DeviceName || deviceIn(e.Name), session?.Client, session?.HasCustomDeviceName), client: session?.Client ?? '', positionTicks: session?.PlayState?.PositionTicks ?? 0 };
    const key = `${e.UserId}|${e.ItemId}`;
    const r = plays.start(key, { device: play.device, client: play.client, playCount: data?.PlayCount ?? null });
    if (!r) return log(`jellyfin: ${user} started ${watching(item)} again: the same start`);
    return tell(play, r.kind, e);
  }

  async function stopped(e) {
    // Jellyfin saves the user's position as the stop is reported: a moment for it
    if (stopDelayMs) await sleep(stopDelayMs);
    const user = await userName(e.UserId);
    const { item, data } = await itemFor(e.ItemId, e.UserId);
    const key = `${e.UserId}|${e.ItemId}`;
    const start = plays.started(key);
    const position = data?.PlaybackPositionTicks ?? 0;
    // Played to the end: its play count went up since the start; without a start seen, played with no resume point
    const finished = start?.playCount != null && data?.PlayCount != null ? data.PlayCount > start.playCount : !!data?.Played && position === 0;
    const play = { user, item, device: start?.device || deviceName(deviceIn(e.Name)), client: start?.client ?? '', positionTicks: finished ? 0 : position };
    return tell(play, plays.stop(key, finished).kind, e);
  }

  async function tell(play, kind, e) {
    const late = now() - Date.parse(e.Date);
    if (late > STALE) return log(`jellyfin: ${play.user} ${kind} ${watching(play.item)} ${ago(late / 1000)}: too late to tell`);
    const body = playbackEvent(play, kind, publicUrl());
    log(`jellyfin: ${body.text}`);
    event('jellyfin', `playback_${kind}`, body);
    const note = playbackNote(play, kind, publicUrl());
    return note ? notify(note) : null;
  }

  async function authFailed(e) {
    const user = (e.Name ?? '').replace(/^.*\bfrom\s+/i, '') || 'unknown';
    const from = (e.ShortOverview ?? '').replace(/^[^:]*:\s*/, '');
    log(`jellyfin: failed login for ${user}${from ? ` from ${from}` : ''}`);
    event('jellyfin', 'authentication_failure', { user, ip: from });
    return notify({
      title: `Failed Jellyfin sign-in as ${user}`,
      message: `Wrong password${from ? ` from ${from}` : ''}. If it wasn't ${user}, check who has access.`,
      icon: 'mdi:shield-alert',
      color: '#F44336',
      tag: 'jellyfin_auth_failure',
      group: 'jellyfin_security',
      channel: 'Media alerts',
      importance: 'high',
      persistent: true,
      logbook: { name: 'Jellyfin Security', message: `Authentication failure for user ${user}${from ? ` from ${from}` : ''}` },
    });
  }

  async function subtitleFailed(e) {
    const item = e.ItemId ? (library.get(e.ItemId) ?? (await itemFor(e.ItemId, e.UserId ?? '')).item) : null;
    const numbered = item?.type === 'Episode' && item.season != null;
    const what = numbered ? `${item.series} S${pad(item.season)}E${pad(item.episode)} "${item.name}"` : item ? itemTitle(item) : 'an item';
    const short = numbered ? `${item.series} S${pad(item.season)}E${pad(item.episode)}` : item ? itemTitle(item) : 'an item';
    const provider = /from\s+(.+?)\s+for\s/i.exec(e.Name ?? '')?.[1] ?? '';
    log(`jellyfin: subtitles failed for ${what}`);
    event('jellyfin', 'subtitle_failure', { item: item ? eventItem(item) : undefined, provider });
    return notify({
      title: `Subtitles for ${short} couldn't be downloaded`,
      message: provider ? `${provider} didn't have them, or didn't answer.` : "Jellyfin couldn't find them.",
      icon: 'mdi:subtitles-outline',
      color: '#FF9800',
      tag: 'jellyfin_subtitle_failure',
      group: 'jellyfin',
      channel: 'Media library',
    });
  }

  return { handle, catchUp, lastId: () => lastId };
}
