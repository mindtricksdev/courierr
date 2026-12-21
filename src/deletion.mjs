// Something gone from Jellyfin's library (library.mjs tells it). With the cleanup ticked on the page, a real deletion
// removes it from the whole system: the movie from Radarr, the show from Sonarr (with whatever files are left, no import
// exclusion), and its Seerr entry, so it can be requested again; a season or an episode (the show stays) is unmonitored
// in Sonarr, so it isn't downloaded again. Never a copy, and never a guess (README.md, "Never a copy, never a guess"):
//
//   - a copy in Janitorr's Leaving Soon libraries going away is never a deletion;
//   - it must still be gone after its settle time (30 s, config.mjs), and Jellyfin must not have it again by then (an upgrade replaces the
//     file: Jellyfin drops the old item and adds a new one);
//   - Radarr/Sonarr rescan that one movie or show (RescanMovie / RescanSeries, waited for) and are asked again: still
//     has a file → nothing removed (only a copy went); can't tell (no answer, the rescan failed or timed out, its root
//     folder unreachable) → nothing removed, and the message says so;
//   - imported, upgraded or renamed in its history in the last 10 minutes → nothing removed;
//   - the Seerr entry goes only with Radarr's/Sonarr's: they had it and don't now, or (not there: Janitorr removes from
//     Radarr/Sonarr first, then Jellyfin drops it) their log says they removed it in the last 24 hours.
//
//
// Never many at once: more than CAP real removals within WINDOW (a disk gone, a library dropped, a bad rule elsewhere)
// and the rest is held, not removed: one message asks to confirm on Courierr's page (Activity → Needs a look), and
// a confirmed one is checked again from the start. Removals are also spaced out (PACE_MS apart).
//
// The message says who removed it: Janitorr when that very item (the movie; every season or episode that went; a whole
// show: each of its seasons) had a copy in a Leaving Soon library (library.mjs marks it `soon`), else
// Radarr/Sonarr by hand ("Already removed from Radarr.") or Courierr; and the space freed: Radarr's/Sonarr's size while
// they still had it, else the library index's (Jellyfin's).
import { readFileSync, readdirSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { size, ago, eventItem, pad } from './text.mjs';

const DELETED = { icon: 'mdi:delete-circle', group: 'jellyfin', channel: 'Media library' };
const GREEN = '#4CAF50';
const GREY = '#9E9E9E';
const RED = '#F44336';
const IMPORTED = new Set(['downloadFolderImported', 'movieFolderImported', 'seriesFolderImported']);
const RENAMED = new Set(['movieFileRenamed', 'episodeFileRenamed']);
const DELETED_FILE = new Set(['movieFileDeleted', 'episodeFileDeleted']);
const LATELY = 24 * 3600000;
const FAILED = new Set(['failed', 'aborted', 'cancelled', 'orphaned']);
// At most this many removals (movies, shows, Seerr entries alongside) in this window without a person confirming
export const CAP = 5;
export const WINDOW = 3600000;
const PACE_MS = 5000;

/** Thrown when it can't be told whether it's still there: nothing is removed. */
export class CantTell extends Error {}
/** Thrown when Courierr stops while a deletion is being checked: it stays in the state file and is checked at the next start. */
export class Stopped extends Error {}
/** Thrown when too many removals came at once: the check is held for a person to confirm. */
export class Held extends Error {}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const one = (list) => (list.length === 1 ? list[0] : null);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const folderName = (name, year) => (year ? `${name} (${year})` : name);

/**
 * { radarr, sonarr, seerr (api.mjs), library, notify, event, log, cleanup, dryRun, settleMs, changed(), now, sleep,
 *   commandMs (how long a rescan may take), commandPollMs, file (where the checks in hand are kept) }.
 * Returns { hold(removed), handle(removed, { test }), resume(), stop() }.
 *
 * A stop doesn't wait for a check: each one in hand (its settle time, the rescan) is kept in `file` from the moment it
 * starts until it's done, stop() ends them where they are, and resume() (at the next start) checks them again, with
 * what's left of their settle time. What the library saw go is kept there even before that (hold(), called before
 * library.json forgets it): a stop between the two (the items are gathered for a moment, items.mjs) loses nothing.
 * No file (no state directory): a check cut short is dropped, nothing removed.
 */
export function deletions({ radarr, sonarr, seerr, library, notify, event, log, cleanup = false, dryRun = false, settleMs = 30000, recentMs = 10 * 60000, changed = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), commandMs = 180000, commandPollMs = 1000, file = null }) {
  // Read when they're used: the page can turn them on or off at any time
  const on = () => (typeof cleanup === 'function' ? cleanup() : cleanup);
  const dry = () => (typeof dryRun === 'function' ? dryRun() : dryRun);
  const told = (it, outcome, extra = {}, test = false) => event('jellyfin', 'item_deleted', { item: eventItem(it, { ids: true }), outcome, ...extra }, { test });

  // The checks in hand (id → { id, kind, key, items, at }): what a stop leaves for the next start
  const pending = new Map();
  // Held for a person to confirm (id → the check, as in `pending`); `removals`: when the last ones happened
  const held = new Map();
  const removals = [];
  let lastRemoval = 0;
  // A show's monitoring changed one at a time (a GET, then a PUT of the whole show)
  const showLocks = new Map();
  // Gone from the library, not in a check yet (id → its record, `at` when it went): handed to handle() in a moment
  const queued = new Map();
  const running = new Set();
  let stopping = false;
  let wake;
  const stopped = new Promise((resolve) => (wake = resolve));
  // What the last run left (read now, so a save before resume() keeps it)
  const left = { pending: [], queued: [] };
  let saidHeld = false;
  if (file) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      left.pending = saved.pending ?? [];
      left.queued = saved.queued ?? [];
      for (const e of saved.held ?? []) held.set(e.id, e);
    } catch (error) {
      if (error.code !== 'ENOENT') log(`deletions: ${file} can't be read (${error.message}): no checks to resume`);
    }
    for (const e of left.pending) pending.set(e.id, e);
    for (const r of left.queued) queued.set(r.id, r);
  }
  function save() {
    if (!file) return;
    try {
      saveJson(file, { pending: [...pending.values()], queued: [...queued.values()], held: [...held.values()] });
    } catch (error) {
      log(`deletions: can't keep the checks in hand in ${file} (${error.message})`);
    }
  }

  /** What the library saw go, kept before library.json forgets it (cleanup on; not a Leaving Soon copy). */
  function hold(removed) {
    if (!on() || !file) return;
    const real = removed.filter((r) => !r.leaving);
    if (!real.length) return;
    for (const r of real) queued.set(r.id, { ...r, at: r.at ?? now() });
    save();
  }

  /** Everything removed in one read of the library: movies one by one, shows gathered (show, seasons, episodes). */
  function handle(removed, { test = false } = {}) {
    const jobs = [];
    const shows = new Map();
    // Its settle time counts from when the library saw it go
    const at = Math.min(now(), ...removed.map((r) => queued.get(r.id)?.at ?? Infinity));
    // In a check from here on (kept as such when it's a real one): out of the queue, in the same save
    let unqueued = false;
    if (!test) for (const r of removed) unqueued = queued.delete(r.id) || unqueued;
    for (const r of removed) {
      if (r.type === 'Movie') jobs.push(check({ kind: 'movie', key: r.id, items: [r], at }, test));
      else if (['Series', 'Season', 'Episode'].includes(r.type)) {
        const key = r.type === 'Series' ? r.id : (r.seriesId ?? `name:${r.series}`);
        if (!shows.has(key)) shows.set(key, []);
        shows.get(key).push(r);
      }
    }
    for (const [key, items] of shows) jobs.push(check({ kind: 'show', key, items, at }, test));
    if (unqueued) save();
    return Promise.all(jobs);
  }

  /**
   * Before Courierr removes anything: within the cap (else Held: kept for a person to confirm), and spaced out.
   * `entry.confirmed`: a person confirmed it on the page.
   */
  async function mayRemove(entry) {
    const t = now();
    while (removals.length && t - removals[0] > WINDOW) removals.shift();
    if (!entry.confirmed && removals.length >= CAP) throw new Held(`more than ${CAP} removals within an hour`);
    const wait = lastRemoval + PACE_MS - now();
    if (wait > 0) await sleep(wait);
    if (stopping) throw new Stopped('stopped');
    lastRemoval = now();
    removals.push(lastRemoval);
  }

  /** Holds a check for a person to confirm; one message per burst. */
  function holdForConfirm(entry, test) {
    const id = entry.id;
    held.set(id, { ...entry, heldAt: now() });
    save();
    log(`jellyfin: deletion of ${names(entry.items)} held: more than ${CAP} removals within an hour, nothing removed until it's confirmed on Courierr's page`);
    for (const it of entry.items.filter((i) => i.type === 'Movie' || i.type === 'Series' || entry.items.length === 1)) told(it, 'held', { detail: `Held: more than ${CAP} removals within an hour. Confirm it on Courierr's page.` }, test);
    if (saidHeld) return null;
    saidHeld = true;
    return notify({ title: 'Several deletions at once: confirm?', message: `More than ${CAP} things were deleted in Jellyfin within an hour. Courierr removed the first ${CAP} from Radarr/Sonarr and is holding the rest. If that was you, confirm them on Courierr's page (Activity → Needs a look); if not, check your disks and Jellyfin's libraries.`, ...DELETED, color: RED, tag: 'jellyfin_deleted_held', importance: 'high' }, { test });
  }

  /** The held checks (the page's Needs a look). */
  const heldList = () => [...held.values()].map((e) => ({ id: e.id, kind: e.kind, names: names(e.items), heldAt: new Date(e.heldAt).toISOString() }));

  /** A person confirmed held checks (all, or `ids`): each is checked again from the start, then removed past the cap. */
  function confirm(ids = null) {
    const list = [...held.values()].filter((e) => !ids || ids.includes(e.id));
    for (const e of list) held.delete(e.id);
    if (!held.size) saidHeld = false;
    save();
    return Promise.all(list.map((e) => check({ kind: e.kind, key: e.key, items: e.items, at: e.at, confirmed: true }, false)));
  }

  /** Drops held checks without removing anything. */
  function dismiss(ids = null) {
    for (const e of [...held.values()]) if (!ids || ids.includes(e.id)) held.delete(e.id);
    if (!held.size) saidHeld = false;
    save();
  }

  /** One check, kept in the file while it's in hand (a real one: cleanup on, not a Leaving Soon copy, not a test). */
  function check(entry, test) {
    const id = `${entry.kind}:${entry.items.map((i) => i.id).sort().join(',')}`;
    // The same check already in hand (resumed, then seen again): once
    if (running.has(id)) return Promise.resolve(null);
    running.add(id);
    const keep = on() && !test && !entry.items.every((i) => i.leaving);
    if (keep) {
      pending.set(id, { id, ...entry });
      save();
    }
    const job = entry.kind === 'movie' ? movie(entry.items[0], test, entry.at, entry) : show(entry.key, entry.items, test, entry.at, entry);
    return job.then(
      (result) => {
        finished(id);
        return result;
      },
      (error) => {
        running.delete(id);
        if (error instanceof Held) {
          finished(id);
          return holdForConfirm({ id, ...entry }, test);
        }
        if (error instanceof Stopped) {
          log(`jellyfin: the deletion check of ${names(entry.items)} stopped with Courierr: ${file && keep ? 'checked again at the next start' : 'dropped, nothing removed'}`);
          return null;
        }
        finished(id);
        log(`deletion failed: ${error.stack ?? error.message}`);
        return null;
      },
    );
  }
  function finished(id) {
    running.delete(id);
    if (pending.delete(id)) save();
  }
  const names = (items) => [...new Set(items.map((i) => (i.type === 'Movie' || i.type === 'Series' ? `"${i.name}"` : `"${i.series}"`)))].join(', ');

  /**
   * The checks a stop cut short (the file), again: what's left of their settle time, then the rest as usual; and what
   * went from the library just before the stop, before its check began (a day old at most), checked now.
   */
  function resume() {
    const list = left.pending.splice(0);
    const went = left.queued.splice(0).filter((r) => queued.has(r.id));
    const stale = went.filter((r) => now() - r.at > LATELY);
    for (const r of stale) queued.delete(r.id);
    const fresh_ = went.filter((r) => !stale.includes(r));
    if (stale.length) {
      log(`jellyfin: ${stale.length} item${stale.length > 1 ? 's' : ''} gone more than a day before this start: not checked, nothing removed`);
      save();
    }
    if (!list.length && !fresh_.length) return Promise.resolve([]);
    if (list.length) log(`jellyfin: ${list.length} deletion check${list.length > 1 ? 's' : ''} cut short by a stop, resumed: ${list.map((e) => names(e.items)).join(', ')}`);
    if (fresh_.length) log(`jellyfin: ${fresh_.length} item${fresh_.length > 1 ? 's' : ''} gone just before a stop, checked now: ${names(fresh_)}`);
    return Promise.all([
      ...list.map((e) => {
        pending.delete(e.id);
        return check({ kind: e.kind, key: e.key, items: e.items, at: e.at }, false);
      }),
      ...(fresh_.length ? [handle(fresh_)] : []),
    ]);
  }

  /** Ends the checks in hand where they are (they stay in the file). */
  function stop() {
    stopping = true;
    wake();
  }

  /** Waits out what's left of the settle time from `at` (when it went from Jellyfin); a stop ends it. */
  async function settle(at) {
    const left = settleMs - (now() - at);
    if (left > 0 && !stopping) await Promise.race([sleep(left), stopped]);
    if (stopping) throw new Stopped('stopped');
  }

  /** The common start: a Leaving Soon copy, or cleanup off → told and done (true). */
  function notOurs(subject, items, what, test) {
    if (items.every((i) => i.leaving)) {
      log(`${what}: a Leaving Soon copy went: not a deletion`);
      told(subject, 'copy', { detail: 'a Leaving Soon copy' }, test);
      return true;
    }
    if (!on() && !test) {
      log(`${what}: removed from Jellyfin (the cleanup is off: nothing else done)`);
      told(subject, 'cleanup_off', {}, test);
      return true;
    }
    return false;
  }

  /** Jellyfin's index read again after the wait (a replaced file comes back as a new item). */
  async function fresh() {
    try {
      await library.refresh();
    } catch (error) {
      throw new CantTell(`Jellyfin's library can't be read again (${error.message})`);
    }
    return library.all().filter((r) => !r.leaving);
  }

  // ---- a movie

  async function movie(it, test, at = now(), entry = {}) {
    const what = `jellyfin: movie "${it.name}"${it.year ? ` (${it.year})` : ''} removed${test ? ' (test)' : ''}`;
    if (notOurs(it, [it], what, test)) return null;
    const note = (color, lines, by) => ({ title: by === 'janitorr' ? `Janitorr removed ${it.name}` : `${it.name} was deleted`, message: lines.join(' '), ...DELETED, color, tag: `jellyfin_deleted#${it.name}` });
    const cantTell = (why) => {
      log(`${what}: can't tell whether it's still there (${why}): nothing removed`);
      const lines = [`Nothing was removed from Radarr or Seerr: Courierr couldn't check whether it's still there (${why}).`];
      told(it, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(RED, lines), { test });
    };

    let m = null;
    try {
      if (it.tmdb) m = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(it.tmdb)}`))?.[0] ?? null;
      else if (it.year) m = one((await radarr.get('/api/v3/movie')).filter((x) => same(x.title, it.name) && String(x.year) === String(it.year)));
    } catch (error) {
      return cantTell(error.message);
    }

    let again = {};
    try {
      await settle(at);
      const back = (await fresh()).find((r) => r.type === 'Movie' && r.id !== it.id && (it.tmdb ? r.tmdb === it.tmdb : same(r.name, it.name) && r.year === it.year));
      if (back) {
        log(`${what}: Jellyfin has it again ("${back.name}", replaced): not a deletion`);
        told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
        return null;
      }
      if (m) again = await askAgain(radarr, 'movie', m);
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
    if (again.keep) {
      log(`${what}: ${again.keep}: ${again.copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(it, again.copy ? 'copy' : 'not_deleted', { detail: again.keep }, test);
      return null;
    }

    // Who removed it: Janitorr (it was in Leaving Soon), Radarr (by hand: it had it and doesn't now, or its log says so)
    const janitorr = !!it.soon;
    let removed = false;
    let by = null;
    let line;
    let why = null;
    if (!m) {
      why = await removedLately(radarr, { tmdb: it.tmdb, folder: folderName(it.name, it.year) });
      if (janitorr) (removed = true), (by = 'janitorr'), (line = null);
      else if (!why) (removed = true), (by = 'radarr'), (line = 'Already removed from Radarr.');
      else line = 'Radarr had no record of it.';
    } else if (again.gone) (removed = true), (by = janitorr ? 'janitorr' : 'radarr'), (line = janitorr ? null : 'Already removed from Radarr.');
    else if (test || dry()) line = `Radarr would remove it (${test ? 'test' : 'dry run'}).`;
    else {
      await mayRemove(entry);
      try {
        await radarr.del(`/api/v3/movie/${m.id}?deleteFiles=true&addImportExclusion=false`);
        removed = true;
        by = 'courierr';
        line = 'Removed from Radarr.';
      } catch (error) {
        line = `Radarr couldn't remove it (${error.message}).`;
        why = 'Radarr still has it';
      }
    }
    const s = why ? { line: `Its Seerr entry stays (${why}).` } : await forgetInSeerr('movie', it.tmdb || m?.tmdbId, test);
    // Radarr's size while it had it, else the index's
    const bytes = m?.sizeOnDisk > 0 ? m.sizeOnDisk : (it.size ?? 0);
    // Janitorr's doing is said by the title ("Janitorr removed …"), not again in the message
    log(`${what}: gone; ${line ?? 'Removed by Janitorr.'}${removed && bytes > 0 ? ` ${size(bytes)} freed.` : ''}; ${s.line}`);
    const lines = [];
    if (line) lines.push(line);
    if (removed && bytes > 0) lines.push(`${size(bytes)} freed.`);
    lines.push(s.line);
    if (s.requester) lines.push(`${s.requester} had requested it.`);
    told(it, removed ? 'removed' : 'not_removed', { ...(by ? { by } : {}), ...(removed && bytes > 0 ? { freed: bytes } : {}), detail: [...(line ? [] : ['Removed by Janitorr.']), ...lines].join('\n') }, test);
    if (removed && !test) changed();
    return notify(note(removed ? GREEN : GREY, lines, by), { test });
  }

  // ---- a show, or its seasons and episodes

  async function show(key, items, test, at = now(), entry = {}) {
    const whole = items.find((i) => i.type === 'Series');
    const current = whole ?? (key.startsWith('name:') ? null : library.get(key));
    const name = whole?.name ?? current?.name ?? items[0].series ?? '';
    const subject = whole ?? current ?? { ...items[0], type: 'Series', name, id: key };
    const what = `jellyfin: ${whole ? 'show' : 'parts of'} "${name}" removed (${items.length} item${items.length > 1 ? 's' : ''})${test ? ' (test)' : ''}`;
    if (notOurs(subject, items, what, test)) return null;
    const note = (title, color, lines) => ({ title, message: lines.join(' '), ...DELETED, color, tag: `jellyfin_deleted#${name}` });
    const cantTell = (why) => {
      log(`${what}: can't tell whether it's still there (${why}): nothing removed`);
      const lines = [`Nothing was removed from Sonarr or Seerr: Courierr couldn't check whether it's still there (${why}).`];
      told(subject, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(`${name} was deleted`, RED, lines), { test });
    };

    let series = null;
    let how = '';
    try {
      const ids = whole ?? current;
      if (ids?.tvdb) {
        series = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(ids.tvdb)}`))?.[0] ?? null;
        how = `TVDB id ${ids.tvdb}`;
      } else {
        const year = ids?.year;
        series = year ? one((await sonarr.get('/api/v3/series')).filter((s) => same(s.title, name) && String(s.year) === String(year))) : null;
        how = year ? `its title and year (${year})` : 'its title, without a year';
      }
    } catch (error) {
      return cantTell(error.message);
    }
    try {
      if (whole) return await deletedSeries(whole, series, { items, what, note, test, at, entry });
      if (!series) {
        log(`${what}: no single show in Sonarr by ${how}: nothing to do`);
        return null;
      }
      return await deletedParts(subject, items, series, { what, note, test, at });
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
  }

  async function deletedSeries(it, series, { items = [], what, note, test, at, entry = {} }) {
    await settle(at);
    const back = (await fresh()).find((r) => r.type === 'Series' && r.id !== it.id && (it.tvdb ? r.tvdb === it.tvdb : same(r.name, it.name) && r.year === it.year));
    if (back) {
      log(`${what}: Jellyfin has it again ("${back.name}"): not a deletion`);
      told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
      return null;
    }
    const again = series ? await askAgain(sonarr, 'series', series) : {};
    if (again.keep) {
      log(`${what}: ${again.keep}: ${again.copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(it, again.copy ? 'copy' : 'not_deleted', { detail: again.keep }, test);
      return null;
    }
    // Janitorr's doing only when the show itself went from Leaving Soon: every season that went had its own copy there
    // (one season leaving soon doesn't make a show deleted by hand Janitorr's)
    const seasonsGone = items.filter((i) => i.type === 'Season' && !i.leaving);
    const janitorr = seasonsGone.length ? seasonsGone.every((i) => i.soon) : !!it.soon;
    let removed = false;
    let by = null;
    let line;
    let why = null;
    if (!series) {
      why = await removedLately(sonarr, { folder: folderName(it.name, it.year) });
      if (janitorr) (removed = true), (by = 'janitorr'), (line = null);
      else if (!why) (removed = true), (by = 'sonarr'), (line = 'Already removed from Sonarr.');
      else line = 'Sonarr had no record of it.';
    } else if (again.gone) (removed = true), (by = janitorr ? 'janitorr' : 'sonarr'), (line = janitorr ? null : 'Already removed from Sonarr.');
    else if (test || dry()) line = `Sonarr would remove it (${test ? 'test' : 'dry run'}).`;
    else {
      await mayRemove(entry);
      try {
        await sonarr.del(`/api/v3/series/${series.id}?deleteFiles=true&addImportListExclusion=false`);
        removed = true;
        by = 'courierr';
        line = 'Removed from Sonarr.';
      } catch (error) {
        line = `Sonarr couldn't remove it (${error.message}).`;
        why = 'Sonarr still has it';
      }
    }
    const s = why ? { line: `Its Seerr entry stays (${why}).` } : await forgetInSeerr('tv', it.tmdb || series?.tmdbId, test);
    // Sonarr's size while it had it, else the index's (the show's, else its episodes' that went)
    const indexed = it.size || items.filter((i) => i.type === 'Episode').reduce((sum, i) => sum + (i.size ?? 0), 0);
    const bytes = series?.statistics?.sizeOnDisk > 0 ? series.statistics.sizeOnDisk : indexed;
    // Janitorr's doing is said by the title ("Janitorr removed …"), not again in the message
    log(`${what}: gone; ${line ?? 'Removed by Janitorr.'}${removed && bytes > 0 ? ` ${size(bytes)} freed.` : ''}; ${s.line}`);
    const lines = [];
    if (line) lines.push(line);
    if (removed && bytes > 0) lines.push(`${size(bytes)} freed.`);
    lines.push(s.line);
    if (s.requester) lines.push(`${s.requester} had requested it.`);
    told(it, removed ? 'removed' : 'not_removed', { ...(by ? { by } : {}), ...(removed && bytes > 0 ? { freed: bytes } : {}), detail: [...(line ? [] : ['Removed by Janitorr.']), ...lines].join('\n') }, test);
    if (removed && !test) changed();
    return notify(note(by === 'janitorr' ? `Janitorr removed ${it.name}` : `${it.name} was deleted`, removed ? GREEN : GREY, lines), { test });
  }

  /** Seasons and episodes (the show stays): unmonitored in Sonarr, so they aren't downloaded again. */
  async function deletedParts(subject, items, series, { what, note, test, at }) {
    const name = subject.name;
    let seasons = [...new Set(items.filter((i) => i.type === 'Season' && i.season != null).map((i) => i.season))].sort((a, b) => a - b);
    let episodes = items.filter((i) => i.type === 'Episode' && i.season != null && i.episode != null && !seasons.includes(i.season)).map((i) => ({ season: i.season, episode: i.episode }));
    if (!seasons.length && !episodes.length) return null;

    await settle(at);
    // Jellyfin has them again (a replaced file is a new item): not deleted
    const now_ = await fresh();
    const seriesId = items[0].seriesId;
    seasons = seasons.filter((n) => !now_.some((r) => r.type === 'Season' && r.seriesId === seriesId && r.season === n));
    episodes = episodes.filter((e) => !now_.some((r) => r.type === 'Episode' && r.seriesId === seriesId && r.season === e.season && r.episode === e.episode));
    if (!seasons.length && !episodes.length) {
      log(`${what}: Jellyfin has them again: not a deletion`);
      told(subject, 'not_deleted', { detail: 'Jellyfin has them again' }, test);
      return null;
    }

    // Sonarr rescans the show, then says which episodes still have a file
    await reachable(sonarr, series.path);
    await rescan(sonarr, { name: 'RescanSeries', seriesId: series.id });
    let eps;
    try {
      eps = await sonarr.get(`/api/v3/episode?seriesId=${series.id}`);
    } catch (error) {
      throw new CantTell(error.message);
    }
    const has = (n, e) => eps.some((x) => x.seasonNumber === n && (e == null || x.episodeNumber === e) && x.hasFile);
    let gs = seasons.filter((n) => !has(n));
    let ge = episodes.flatMap((e) => {
      const ep = eps.find((x) => x.seasonNumber === e.season && x.episodeNumber === e.episode);
      return ep && !ep.hasFile ? [{ ...e, id: ep.id }] : [];
    });
    if (gs.length || ge.length) {
      const busy = (await recentlyChanged(sonarr, `/api/v3/history/series?seriesId=${series.id}&includeEpisode=true`)).filter((r) => r.episode);
      const touched = (n, e) => busy.find((r) => r.episode.seasonNumber === n && (e == null || r.episode.episodeNumber === e));
      for (const n of gs.filter((x) => touched(x))) log(`${what}: season ${n}: ${said(sonarr, touched(n))}: not a deletion`);
      for (const e of ge.filter((x) => touched(x.season, x.episode))) log(`${what}: S${pad(e.season)}E${pad(e.episode)}: ${said(sonarr, touched(e.season, e.episode))}: not a deletion`);
      gs = gs.filter((n) => !touched(n));
      ge = ge.filter((e) => !touched(e.season, e.episode));
    }
    if (!gs.length && !ge.length) {
      log(`${what}: Sonarr still has their files: only copies went, nothing changed`);
      told(subject, 'copy', { detail: 'Sonarr still has their files' }, test);
      return null;
    }

    const label = [gs.length ? `season${gs.length > 1 ? 's' : ''} ${gs.join(', ')}` : null, ge.length === 1 ? `S${pad(ge[0].season)}E${pad(ge[0].episode)}` : ge.length ? `${ge.length} episodes` : null].filter(Boolean).join(' and ');
    let line;
    let done = false;
    if (test || dry()) line = `Sonarr would stop monitoring ${label} (${test ? 'test' : 'dry run'}).`;
    else {
      try {
        const ids = ge.map((e) => e.id);
        for (const n of gs) ids.push(...eps.filter((x) => x.seasonNumber === n).map((x) => x.id));
        // One change to a show at a time: another check of the same show could PUT what it read before this one
        const before = showLocks.get(series.id) ?? Promise.resolve();
        const mine = before.then(async () => {
          if (gs.length) {
            const full = await sonarr.get(`/api/v3/series/${series.id}`);
            for (const s of full.seasons) if (gs.includes(s.seasonNumber)) s.monitored = false;
            await sonarr.put(`/api/v3/series/${series.id}`, full);
          }
          if (ids.length) await sonarr.put('/api/v3/episode/monitor', { episodeIds: ids, monitored: false });
        });
        showLocks.set(series.id, mine.catch(() => {}));
        await mine;
        done = true;
        line = `Sonarr stopped monitoring ${label}, so ${gs.length + ge.length > 1 ? "they aren't" : "it isn't"} downloaded again.`;
      } catch (error) {
        line = `Sonarr couldn't stop monitoring ${label} (${error.message}).`;
      }
    }
    // Janitorr's doing when every one of them had its own copy in Leaving Soon (that season, that episode)
    const seasonItem = (n) => items.find((i) => i.type === 'Season' && i.season === n);
    const episodeItem = (e) => items.find((i) => i.type === 'Episode' && i.season === e.season && i.episode === e.episode);
    const janitorr = gs.every((n) => seasonItem(n)?.soon) && ge.every((e) => episodeItem(e)?.soon);
    // Sonarr's sizes while it had them, else the index's
    const seasonBytes = (n) => series.seasons?.find((s) => s.seasonNumber === n)?.statistics?.sizeOnDisk || seasonItem(n)?.size || items.filter((i) => i.type === 'Episode' && i.season === n).reduce((sum, i) => sum + (i.size ?? 0), 0);
    const bytes = gs.reduce((sum, n) => sum + seasonBytes(n), 0) + ge.reduce((sum, e) => sum + (episodeItem(e)?.size ?? 0), 0);
    log(`${what}: ${label} gone${janitorr ? ' (Janitorr)' : ''}; ${line}${done && bytes > 0 ? ` ${size(bytes)} freed.` : ''}`);
    const freed = done && bytes > 0 ? [`${size(bytes)} freed.`] : [];
    // Janitorr's doing is said by the title ("Janitorr removed …"), not again in the message
    const lines = janitorr ? [...freed, line] : [line, ...freed];
    told(subject, done ? 'unmonitored' : 'not_unmonitored', { ...(janitorr ? { by: 'janitorr' } : {}), ...(done && bytes > 0 ? { freed: bytes } : {}), seasons: gs, episodes: ge.map((e) => `S${pad(e.season)}E${pad(e.episode)}`), detail: [...(janitorr ? ['Removed by Janitorr.'] : []), ...lines].join('\n') }, test);
    if (done && !test) changed();
    const many = gs.length + ge.length > 1;
    const title = janitorr ? (ge.length > 1 && !gs.length ? `Janitorr removed ${label} of ${name}` : `Janitorr removed ${name} ${label}`) : ge.length > 1 && !gs.length ? `${label} of ${name} were deleted` : `${name} ${label} ${many ? 'were' : 'was'} deleted`;
    return notify(note(title, done ? GREEN : GREY, lines), { test });
  }

  // ---- asking Radarr and Sonarr

  /** Its root folder must be reachable by the app (a disk not mounted reads as "every file gone"). */
  async function reachable(app, path) {
    let roots;
    try {
      roots = await app.get('/api/v3/rootfolder');
    } catch (error) {
      throw new CantTell(`${app.name}'s root folders can't be read (${error.message})`);
    }
    const root = (roots ?? []).filter((r) => path && (path === r.path || path.startsWith(`${r.path.replace(/\/+$/, '')}/`))).sort((a, b) => b.path.length - a.path.length)[0];
    if (root && root.accessible === false) throw new CantTell(`${app.name} can't reach its folder ${root.path}`);
    // Where Courierr sees the same folder (its media mount): an empty root folder is a disk that isn't there, not
    // every movie deleted
    if (root) {
      let list = null;
      try {
        list = readdirSync(root.path);
      } catch {
        // Not mounted in Courierr: Radarr's/Sonarr's word is all there is
      }
      if (list && !list.length) throw new CantTell(`${root.path} is empty (a disk not mounted?)`);
    }
  }

  /** Runs a command (RescanMovie, RescanSeries) and waits for it to finish. */
  async function rescan(app, body) {
    let cmd;
    try {
      cmd = await app.post('/api/v3/command', body);
    } catch (error) {
      throw new CantTell(`${app.name} didn't take the rescan (${error.message})`);
    }
    const deadline = now() + commandMs;
    for (;;) {
      let state = cmd;
      if (cmd?.id != null) {
        try {
          state = await app.get(`/api/v3/command/${cmd.id}`);
        } catch (error) {
          throw new CantTell(`${app.name}'s rescan can't be followed (${error.message})`);
        }
      }
      if (state?.status === 'completed' && state.result !== 'unsuccessful') return;
      if (FAILED.has(state?.status) || state?.result === 'unsuccessful') throw new CantTell(`${app.name}'s rescan ${state.status}`);
      if (now() > deadline) throw new CantTell(`${app.name}'s rescan didn't finish in ${Math.round(commandMs / 1000)} s`);
      if (stopping) throw new Stopped('stopped');
      await Promise.race([new Promise((r) => setTimeout(r, commandPollMs)), stopped]);
      if (stopping) throw new Stopped('stopped');
    }
  }

  /**
   * After the wait: Radarr or Sonarr rescans the movie or show, then is asked again: { keep: why, copy } when it isn't a
   * deletion (it still has a file: only a copy went; it imported, upgraded or renamed it a moment ago), { gone: true }
   * when it doesn't have it any more, else {}. Throws CantTell when it can't be asked.
   */
  async function askAgain(app, kind, was) {
    await reachable(app, was.path);
    await rescan(app, kind === 'movie' ? { name: 'RescanMovie', movieId: was.id } : { name: 'RescanSeries', seriesId: was.id });
    let now_;
    try {
      now_ = await app.get(`/api/v3/${kind}/${was.id}`);
    } catch (error) {
      if (error.status === 404) return { gone: true };
      throw new CantTell(error.message);
    }
    if (kind === 'movie' && now_.hasFile) return { keep: `${app.name} still has its file (after a rescan)`, copy: true };
    const files = now_.statistics?.episodeFileCount ?? 0;
    if (kind === 'series' && files > 0) return { keep: `${app.name} still has ${files} episode file${files > 1 ? 's' : ''} (after a rescan)`, copy: true };
    const recent = await recentlyChanged(app, kind === 'movie' ? `/api/v3/history/movie?movieId=${was.id}` : `/api/v3/history/series?seriesId=${was.id}`);
    if (recent.length) return { keep: said(app, recent[0]) };
    return {};
  }

  /** What Radarr or Sonarr imported, upgraded or renamed in the last 10 minutes (its history at `path`), newest first. */
  async function recentlyChanged(app, path) {
    let list;
    try {
      list = await app.get(path);
    } catch (error) {
      throw new CantTell(`${app.name}'s history can't be read (${error.message})`);
    }
    const t = now();
    return (Array.isArray(list) ? list : (list?.records ?? []))
      .filter((r) => t - Date.parse(r.date) < recentMs && (IMPORTED.has(r.eventType) || RENAMED.has(r.eventType) || (DELETED_FILE.has(r.eventType) && r.data?.reason === 'Upgrade')))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  }
  const said = (app, r) => `${app.name} ${IMPORTED.has(r.eventType) ? 'imported' : RENAMED.has(r.eventType) ? 'renamed' : 'upgraded'} it ${ago((now() - Date.parse(r.date)) / 1000)}`;

  /**
   * Whether Radarr or Sonarr removed it lately (Janitorr removes it there first, then Jellyfin drops it): null when its
   * log says so within 24 hours (Radarr: "Deleted movie [Title (year)][imdb, tmdb]"; both: its folder, under one of
   * their root folders, deleted), else why the Seerr entry is left as it is.
   */
  async function removedLately(app, { tmdb = '', folder }) {
    const t = now();
    let roots = [];
    try {
      roots = ((await app.get('/api/v3/rootfolder')) ?? []).map((r) => r.path.replace(/\/+$/, ''));
    } catch {
      // Then by the TMDB id alone
    }
    // The folder itself: followed by the end of the line, a "/" or a closing quote (never a space: "/tv/Far Meridian" isn't "/tv/Far Meridian Girls (2010)")
    const byPath = roots.map((root) => new RegExp(`${escape(`${root}/${folder}`)}(?:$|[/"'])`));
    const byTmdb = tmdb ? new RegExp(`^Deleted movie \\[.*\\]\\[[^\\]]*\\b${escape(String(tmdb))}\\]$`) : null;
    try {
      for (let page = 1; page <= 5; page++) {
        const { records = [] } = (await app.get(`/api/v3/log?page=${page}&pageSize=2000&sortKey=time&sortDirection=descending`)) ?? {};
        for (const r of records) {
          if (t - Date.parse(r.time) > LATELY) return `not in ${app.name}, and its log doesn't say it was removed lately`;
          const m = r.message ?? '';
          if (byPath.some((p) => p.test(m)) || byTmdb?.test(m)) return null;
        }
        if (records.length < 2000) break;
      }
    } catch (error) {
      return `not in ${app.name}, and its log can't be read (${error.message})`;
    }
    return `not in ${app.name}, and its log doesn't say it was removed lately`;
  }

  /** Seerr's entry for a movie or show deleted, so it can be requested again: { line, requester }. */
  async function forgetInSeerr(kind, tmdb, test) {
    if (!tmdb) return { line: 'Seerr had no request for it.' };
    let info;
    try {
      info = (await seerr.get(`/api/v1/${kind}/${encodeURIComponent(tmdb)}`))?.mediaInfo ?? null;
    } catch (error) {
      if (error.status !== 404) return { line: `Seerr couldn't be asked about it (${error.message}).` };
      info = null;
    }
    if (!info) return { line: 'Seerr had no request for it.' };
    const by = info.requests?.[0]?.requestedBy;
    const requester = by?.displayName || by?.username || by?.email || '';
    if (test || dry()) return { line: `Its Seerr entry would be removed (${test ? 'test' : 'dry run'}).`, requester };
    try {
      await seerr.del(`/api/v1/media/${info.id}`);
      return { line: 'Its Seerr entry was removed, so it can be requested again.', requester };
    } catch (error) {
      return { line: `Seerr couldn't remove its entry (${error.message}).`, requester };
    }
  }

  return { hold, handle, resume, stop, heldList, confirm, dismiss };
}

