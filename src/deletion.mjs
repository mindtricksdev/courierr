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
// Every Radarr and Sonarr instance Seerr knows (a 4K one too): the item is looked for in each, each that has it is
// rescanned and asked again; it's removed from each that no longer has a file and kept in each that still has one, and
// its Seerr entry goes only when none still has it. An instance that can't be asked: can't tell, nothing removed.
//
// Never many at once: more than CAP real removals within WINDOW (a disk gone, a library dropped, a bad rule elsewhere),
// counted across every instance, and the rest is held, not removed: one message asks to confirm on Courierr's page
// (Activity → Needs a look), and a confirmed one is checked again from the start. Removals are also spaced out
// (PACE_MS apart). When the last removals happened is kept in the state file with the held ones, so a restart doesn't
// reset the count.
//
// The message is short: its title says who removed it ("Janitorr removed …" when that very item (the movie; every
// season or episode that went; a whole show: each of its seasons) is in Janitorr's log (janitorr.mjs) or had a copy in a
// Leaving Soon library, library.mjs marks it `soon`; else "… was deleted"), its body only what the title doesn't: why
// (Janitorr's: nobody watched it), where it was removed from, the space freed (Radarr's/Sonarr's size while they still had it, else the library index's), and that it can be requested
// again. What didn't happen (it wasn't in Radarr, Seerr had no request) is said in the log only.
import { readFileSync, readdirSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { size, ago, eventItem, pad, person } from './text.mjs';
import { janitorrLog } from './janitorr.mjs';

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

/** "Radarr", "Radarr and Radarr 4K", "A, B and C". */
const and = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? ''));
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const one = (list) => (list.length === 1 ? list[0] : null);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const folderName = (name, year) => (year ? `${name} (${year})` : name);
/** Why Janitorr removes something (its title says it was Janitorr). */
const UNWATCHED = 'Nobody watched it lately.';
const dirOf = (p) => p.replace(/\/[^/]*$/, '');
/**
 * With more than one instance, Jellyfin has the same movie or show once per library (a 4K one): another item counts as
 * "it again" (an upgrade replaced it) only in the same place (a movie: the same folder; a show: the same folder).
 */
const sameSpot = (r, it, many) => !many || !r.path || !it.path || (it.type === 'Movie' ? dirOf(r.path) === dirOf(it.path) : r.path === it.path);

/**
 * { radarrs(), sonarrs() (every instance; or radarr, sonarr: one each), seerr (api.mjs), janitorr (janitorr.mjs: what its log says), library, notify, event, log, cleanup, dryRun, settleMs, changed(), now, sleep,
 *   commandMs (how long a rescan may take), commandPollMs, file (where the checks in hand are kept) }.
 * Returns { hold(removed), handle(removed, { test }), resume(), stop() }.
 *
 * A stop doesn't wait for a check: each one in hand (its settle time, the rescan) is kept in `file` from the moment it
 * starts until it's done, stop() ends them where they are, and resume() (at the next start) checks them again, with
 * what's left of their settle time. What the library saw go is kept there even before that (hold(), called before
 * library.json forgets it): a stop between the two (the items are gathered for a moment, items.mjs) loses nothing.
 * No file (no state directory): a check cut short is dropped, nothing removed.
 */
export function deletions({ radarr, sonarr, radarrs = () => (radarr ? [radarr] : []), sonarrs = () => (sonarr ? [sonarr] : []), seerr, janitorr: says = janitorrLog([]), library, notify, event, log, cleanup = false, dryRun = false, settleMs = 30000, recentMs = 10 * 60000, changed = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), commandMs = 180000, commandPollMs = 1000, file = null }) {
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
      // The removals of the last hour: the cap counts them across a restart
      removals.push(...(saved.removals ?? []).filter((t) => Number.isFinite(t) && now() - t <= WINDOW).sort((a, b) => a - b));
      lastRemoval = removals.at(-1) ?? 0;
      // Already told about the held ones
      saidHeld = held.size > 0;
    } catch (error) {
      if (error.code !== 'ENOENT') log(`deletions: ${file} can't be read (${error.message}): no checks to resume`);
    }
    for (const e of left.pending) pending.set(e.id, e);
    for (const r of left.queued) queued.set(r.id, r);
  }
  function save() {
    if (!file) return;
    try {
      const t = now();
      while (removals.length && t - removals[0] > WINDOW) removals.shift();
      saveJson(file, { pending: [...pending.values()], queued: [...queued.values()], held: [...held.values()], removals });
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
    return Promise.all(jobs).then(async (r) => (await tellHeld(test), r));
  }

  /**
   * Before Courierr removes anything: `n` more removals (one per instance) within the cap, else Held (kept for a person
   * to confirm). `entry.confirmed`: a person confirmed it on the page. The `n` are counted at once, before any wait (checks
   * running side by side can't all pass the cap), and kept in the file: a restart doesn't reset the count.
   */
  function allow(entry, n = 1) {
    const t = now();
    while (removals.length && t - removals[0] > WINDOW) removals.shift();
    if (!entry.confirmed && removals.length + n > CAP) throw new Held(`more than ${CAP} removals within an hour`);
    for (let i = 0; i < n; i++) removals.push(t);
    save();
  }
  /** Each removal spaced out (PACE_MS apart, one after another); a stop ends the wait. */
  let paced = Promise.resolve();
  function pace() {
    const mine = paced.then(async () => {
      const wait = lastRemoval + PACE_MS - now();
      if (wait > 0 && !stopping) await Promise.race([sleep(wait), stopped]);
      lastRemoval = now();
    });
    paced = mine.catch(() => {});
    return mine.then(() => {
      if (stopping) throw new Stopped('stopped');
    });
  }

  /** Holds a check for a person to confirm; the message (one per burst) waits for the burst's other checks: tellHeld(). */
  let heldUntold = false;
  function holdForConfirm(entry, test) {
    const id = entry.id;
    held.set(id, { ...entry, heldAt: now() });
    save();
    log(`${names(entry.items)} deleted in Jellyfin: held, more than ${CAP} removals within an hour (waits for a confirmation in Activity)`);
    for (const it of entry.items.filter((i) => i.type === 'Movie' || i.type === 'Series' || entry.items.length === 1)) told(it, 'held', { detail: 'Held: confirm or keep it in Activity.' }, test);
    if (!saidHeld) heldUntold = true;
    return null;
  }
  /** The burst's one message, with how many are held. */
  function tellHeld(test = false) {
    if (!heldUntold || saidHeld) return null;
    heldUntold = false;
    saidHeld = true;
    return notify({ title: 'Did you delete all of these?', message: `Courierr removed the first ${CAP} and is holding ${held.size} more. Confirm or keep them in Activity.`, ...DELETED, color: RED, tag: 'jellyfin_deleted_held', importance: 'high' }, { test });
  }

  /** The held checks (the page's Needs a look). */
  const heldList = () => [...held.values()].map((e) => ({ id: e.id, kind: e.kind, names: names(e.items), heldAt: new Date(e.heldAt).toISOString() }));

  /** A person confirmed held checks (all, or `ids`): each is checked again from the start, then removed past the cap. */
  function confirm(ids = null) {
    const list = [...held.values()].filter((e) => !ids || ids.includes(e.id));
    for (const e of list) held.delete(e.id);
    if (!held.size) saidHeld = false;
    save();
    return Promise.all(list.map((e) => check({ kind: e.kind, key: e.key, items: e.items, at: e.at, confirmed: true }, false))).then(async (r) => (await tellHeld(), r));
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
    ]).then(async (r) => (await tellHeld(), r));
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
    const what = `${it.name}${it.year ? ` (${it.year})` : ''} deleted in Jellyfin${test ? ' (test)' : ''}`;
    if (notOurs(it, [it], what, test)) return null;
    const note = (color, lines, by) => ({ title: by === 'janitorr' ? `Janitorr removed ${it.name}` : `${it.name} was deleted`, message: lines.join(' '), ...DELETED, color, tag: `jellyfin_deleted#${it.name}` });
    const cantTell = (why) => {
      log(`${what}: nothing removed, can't tell whether it's still there (${why})`);
      const lines = [`Nothing was removed: Courierr couldn't check Radarr (${why}).`];
      told(it, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(RED, lines), { test });
    };

    // Every Radarr instance that has it (one that can't be asked: can't tell)
    let apps;
    const found = [];
    try {
      apps = radarrs();
      for (const app of apps) {
        let m = null;
        if (it.tmdb) m = (await app.get(`/api/v3/movie?tmdbId=${encodeURIComponent(it.tmdb)}`))?.[0] ?? null;
        else if (it.year) m = one((await app.get('/api/v3/movie')).filter((x) => same(x.title, it.name) && String(x.year) === String(it.year)));
        if (m) found.push({ app, m });
      }
    } catch (error) {
      return cantTell(error.message);
    }

    try {
      await settle(at);
      const back = (await fresh()).find((r) => r.type === 'Movie' && r.id !== it.id && (it.tmdb ? r.tmdb === it.tmdb : same(r.name, it.name) && r.year === it.year) && sameSpot(r, it, apps.length > 1));
      if (back) {
        log(`${what}: Jellyfin has it again ("${back.name}", replaced): not a deletion`);
        told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
        return null;
      }
      for (const f of found) f.again = await askAgain(f.app, 'movie', f.m);
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
    return gone({ kind: 'movie', it, apps, found, janitorr: !!it.soon || says.movie(it.path), indexed: it.size ?? 0, what, test, entry, send: (by, color, lines) => notify(note(color, lines, by), { test }) });
  }

  /**
   * A movie or a whole show gone from Jellyfin, each instance that has it asked again (`found`: [{ app, m, again }]):
   * removed from each instance that no longer has a file (the cap counted for all of them together), kept in each
   * that still has one; its Seerr entry goes only when no instance still has it. `apps`: every instance of its kind.
   */
  async function gone({ kind, it, apps, found, janitorr, indexed, what, test, entry, send }) {
    const noun = kind === 'movie' ? 'Radarr' : 'Sonarr';
    const kept = found.filter((f) => f.again.keep);
    if (found.length && kept.length === found.length) {
      const why = kept.map((f) => f.again.keep).join('; ');
      const copy = kept.every((f) => f.again.copy);
      log(`${what}: ${why}: ${copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(it, copy ? 'copy' : 'not_deleted', { detail: why }, test);
      return null;
    }

    // Who removed it: Janitorr (it was in Leaving Soon), Radarr/Sonarr (by hand: it had it and doesn't now, or its log says so)
    const byHand = kind === 'movie' ? 'radarr' : 'sonarr';
    let removed = false;
    let by = null;
    let why = null;
    // What happened, in each instance: the message and the log say it from these
    const removedFrom = [];
    const would = [];
    const keptIn = [];
    const failedIn = [];
    const facts = [];
    if (!found.length) {
      const whys = [];
      for (const app of apps) whys.push(await removedLately(app, { tmdb: kind === 'movie' ? it.tmdb : '', folder: folderName(it.name, it.year) }));
      const lately = whys.indexOf(null);
      why = !apps.length ? `${noun} isn't set up in Seerr` : lately >= 0 ? null : whys.join('; ');
      if (janitorr) (removed = true), (by = 'janitorr'), facts.push('removed by Janitorr');
      else if (!why) (removed = true), (by = byHand), facts.push(`already removed from ${apps[lately].name}`);
      else facts.push(`not in ${apps.length > 1 ? apps.map((a) => a.name).join(' or ') : noun}`);
    } else {
      const real = !test && !dry();
      const todo = found.filter((f) => !f.again.keep && !f.again.gone);
      // Within the cap for all of them together, before any goes (else held: nothing removed)
      if (real && todo.length) allow(entry, todo.length);
      for (const f of found) {
        const { app, m, again } = f;
        if (again.keep) {
          keptIn.push({ name: app.name, keep: again.keep, copy: again.copy });
          facts.push(`kept in ${app.name} (${again.keep})`);
          why ??= `${app.name} still has it`;
        } else if (again.gone) {
          (removed = true), (f.removed = true);
          if (by !== 'courierr') by = janitorr ? 'janitorr' : byHand;
          facts.push(janitorr ? `removed by Janitorr from ${app.name}` : `already removed from ${app.name}`);
        } else if (!real) {
          would.push(app.name);
          facts.push(`would be removed from ${app.name} (${test ? 'test' : 'dry run'})`);
        } else {
          await pace();
          try {
            await app.del(kind === 'movie' ? `/api/v3/movie/${m.id}?deleteFiles=true&addImportExclusion=false` : `/api/v3/series/${m.id}?deleteFiles=true&addImportListExclusion=false`);
            (removed = true), (f.removed = true), (by = 'courierr');
            removedFrom.push(app.name);
          } catch (error) {
            failedIn.push({ name: app.name, error: error.message });
            facts.push(`${app.name} couldn't remove it (${error.message})`);
            why ??= `${app.name} still has it`;
          }
        }
      }
    }
    const tmdb = it.tmdb || found.find((f) => f.m.tmdbId)?.m.tmdbId;
    const s = why ? { state: 'kept', why } : await forgetInSeerr(kind === 'movie' ? 'movie' : 'tv', tmdb, test);
    // Radarr's/Sonarr's size while they had it (each instance it went from), else the index's
    const arr = found.filter((f) => f.removed).reduce((n, f) => n + ((kind === 'movie' ? f.m.sizeOnDisk : f.m.statistics?.sizeOnDisk) || 0), 0);
    const bytes = removed ? (arr > 0 ? arr : indexed) : 0;
    const freed = bytes > 0 ? size(bytes) : null;
    if (removedFrom.length) facts.unshift(`removed from ${and(removedFrom)}${freed ? ` (${freed})` : ''}`);
    else if (freed) facts.push(`${freed} freed`);
    facts.push({ cleared: 'can be requested again', would: `its request would be cleared (${test ? 'test' : 'dry run'})`, none: 'no request in Seerr', failed: `Seerr couldn't clear its request (${s.error})`, kept: `its request stays (${s.why})` }[s.state]);
    log(`${what}: ${facts.join(', ')}`);

    // The message: only what the title doesn't say, and nothing that didn't happen
    const lines = [];
    if (removedFrom.length) lines.push(`Removed from ${and(removedFrom)}${freed ? `, ${freed} freed` : ''}.`);
    else if (freed) lines.push(`${freed} freed.`);
    if (would.length) lines.push(`${test ? 'Test' : 'Dry run'}: would be removed from ${and(would)}${s.state === 'would' ? ', and its request cleared' : ''}.`);
    for (const k of keptIn) lines.push(k.copy ? `${k.name} still has ${kind === 'movie' ? 'its file' : 'its episodes'}, so it stays there.` : `${k.keep}, so it stays there.`);
    for (const x of failedIn) lines.push(`${x.name} couldn't remove it (${x.error}).`);
    if (s.state === 'cleared') lines.push(`${s.requester ? `${person(s.requester)} can` : 'You can'} request it again.`);
    else if (s.state === 'would' && !would.length) lines.push(`${test ? 'Test' : 'Dry run'}: its request would be cleared.`);
    else if (s.state === 'failed') lines.push(`Seerr couldn't clear its request (${s.error}).`);
    if (!lines.length) lines.push('Nothing else to clean up.');
    if (by === 'janitorr') lines.unshift(UNWATCHED);
    told(it, removed ? 'removed' : 'not_removed', { ...(by ? { by } : {}), ...(freed ? { freed: bytes } : {}), detail: [...(by === 'janitorr' ? ['Removed by Janitorr.'] : []), ...lines].join('\n') }, test);
    if (removed && !test) changed();
    return send(by, removed ? GREEN : GREY, lines);
  }

  // ---- a show, or its seasons and episodes

  async function show(key, items, test, at = now(), entry = {}) {
    const whole = items.find((i) => i.type === 'Series');
    const current = whole ?? (key.startsWith('name:') ? null : library.get(key));
    const name = whole?.name ?? current?.name ?? items[0].series ?? '';
    const subject = whole ?? current ?? { ...items[0], type: 'Series', name, id: key };
    const what = `${whole ? name : `Parts of ${name}`} deleted in Jellyfin${whole ? '' : ` (${items.length} item${items.length > 1 ? 's' : ''})`}${test ? ' (test)' : ''}`;
    if (notOurs(subject, items, what, test)) return null;
    const note = (title, color, lines) => ({ title, message: lines.join(' '), ...DELETED, color, tag: `jellyfin_deleted#${name}` });
    const cantTell = (why) => {
      log(`${what}: nothing removed, can't tell whether it's still there (${why})`);
      const lines = [`Nothing was removed: Courierr couldn't check Sonarr (${why}).`];
      told(subject, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(`${name} was deleted`, RED, lines), { test });
    };

    // Every Sonarr instance that has it (one that can't be asked: can't tell)
    let apps;
    const found = [];
    const ids = whole ?? current;
    const year = ids?.year;
    const how = ids?.tvdb ? `TVDB id ${ids.tvdb}` : year ? `its title and year (${year})` : 'its title, without a year';
    try {
      apps = sonarrs();
      for (const app of apps) {
        let series = null;
        if (ids?.tvdb) series = (await app.get(`/api/v3/series?tvdbId=${encodeURIComponent(ids.tvdb)}`))?.[0] ?? null;
        else if (year) series = one((await app.get('/api/v3/series')).filter((s) => same(s.title, name) && String(s.year) === String(year)));
        if (series) found.push({ app, m: series });
      }
    } catch (error) {
      return cantTell(error.message);
    }
    try {
      if (whole) return await deletedSeries(whole, found, apps, { items, what, note, test, at, entry });
      if (!found.length) {
        log(`${what}: no single show in Sonarr by ${how}: nothing to do`);
        return null;
      }
      return await deletedParts(subject, items, found, { what, note, test, at });
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
  }

  async function deletedSeries(it, found, apps, { items = [], what, note, test, at, entry = {} }) {
    await settle(at);
    const back = (await fresh()).find((r) => r.type === 'Series' && r.id !== it.id && (it.tvdb ? r.tvdb === it.tvdb : same(r.name, it.name) && r.year === it.year) && sameSpot(r, it, apps.length > 1));
    if (back) {
      log(`${what}: Jellyfin has it again ("${back.name}"): not a deletion`);
      told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
      return null;
    }
    for (const f of found) f.again = await askAgain(f.app, 'series', f.m);
    // Janitorr's doing only when every season that went was: its log says so, or it had its own copy in Leaving Soon
    // (one season leaving soon doesn't make a show deleted by hand Janitorr's)
    const seasonsGone = items.filter((i) => i.type === 'Season' && !i.leaving);
    const janitorr = seasonsGone.length ? seasonsGone.every((i) => i.soon || says.season(it.path, i.season)) : !!it.soon;
    // The index's size: the show's, else its episodes' that went
    const indexed = it.size || items.filter((i) => i.type === 'Episode').reduce((sum, i) => sum + (i.size ?? 0), 0);
    return gone({ kind: 'series', it, apps, found, janitorr, indexed, what, test, entry, send: (by, color, lines) => notify(note(by === 'janitorr' ? `Janitorr removed ${it.name}` : `${it.name} was deleted`, color, lines), { test }) });
  }

  /** Seasons and episodes (the show stays): unmonitored in each Sonarr instance that no longer has them, so they aren't downloaded again. */
  async function deletedParts(subject, items, found, { what, note, test, at }) {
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

    // Each instance rescans the show, then says which episodes still have a file
    const per = [];
    for (const { app, m: series } of found) {
      await reachable(app, series.path);
      await rescan(app, { name: 'RescanSeries', seriesId: series.id });
      let eps;
      try {
        eps = await app.get(`/api/v3/episode?seriesId=${series.id}`);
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
        const busy = (await recentlyChanged(app, `/api/v3/history/series?seriesId=${series.id}&includeEpisode=true`)).filter((r) => r.episode);
        const touched = (n, e) => busy.find((r) => r.episode.seasonNumber === n && (e == null || r.episode.episodeNumber === e));
        for (const n of gs.filter((x) => touched(x))) log(`${what}: season ${n}: ${said(app, touched(n))}: not a deletion`);
        for (const e of ge.filter((x) => touched(x.season, x.episode))) log(`${what}: S${pad(e.season)}E${pad(e.episode)}: ${said(app, touched(e.season, e.episode))}: not a deletion`);
        gs = gs.filter((n) => !touched(n));
        ge = ge.filter((e) => !touched(e.season, e.episode));
      }
      per.push({ app, series, eps, gs, ge });
    }
    const acting = per.filter((p) => p.gs.length || p.ge.length);
    if (!acting.length) {
      const who = per.length > 1 ? `${per.map((p) => p.app.name).join(' and ')} still have` : `${per[0].app.name} still has`;
      log(`${what}: ${who} their files: only copies went, nothing changed`);
      told(subject, 'copy', { detail: `${who} their files` }, test);
      return null;
    }

    const labelOf = (gs, ge) => [gs.length ? `season${gs.length > 1 ? 's' : ''} ${gs.join(', ')}` : null, ge.length === 1 ? `S${pad(ge[0].season)}E${pad(ge[0].episode)}` : ge.length ? `${ge.length} episodes` : null].filter(Boolean).join(' and ');
    // What went, in any instance: the title, who removed it, the space
    const gs = [...new Set(acting.flatMap((p) => p.gs))].sort((a, b) => a - b);
    const ge = [...new Map(acting.flatMap((p) => p.ge).map((e) => [`${e.season}:${e.episode}`, { season: e.season, episode: e.episode }])).values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
    const label = labelOf(gs, ge);
    const out = [];
    const facts = [];
    let doneIn = null;
    const doneLines = [];
    for (const p of per) {
      const l = labelOf(p.gs, p.ge);
      const many_ = p.gs.length + p.ge.length > 1;
      if (!l) {
        out.push(`${p.app.name} still has their files, so they stay there.`);
        facts.push(`kept in ${p.app.name} (still has their files)`);
        continue;
      }
      if (test || dry()) {
        out.push(`${test ? 'Test' : 'Dry run'}: ${p.app.name} would stop downloading ${l} again.`);
        facts.push(`${p.app.name} would stop downloading ${l} again (${test ? 'test' : 'dry run'})`);
        continue;
      }
      try {
        const ids = p.ge.map((e) => e.id);
        for (const n of p.gs) ids.push(...p.eps.filter((x) => x.seasonNumber === n).map((x) => x.id));
        // One change to a show at a time: another check of the same show could PUT what it read before this one
        const lock = `${p.app.ref ?? p.app.name}:${p.series.id}`;
        const before = showLocks.get(lock) ?? Promise.resolve();
        const mine = before.then(async () => {
          if (p.gs.length) {
            const full = await p.app.get(`/api/v3/series/${p.series.id}`);
            for (const s of full.seasons) if (p.gs.includes(s.seasonNumber)) s.monitored = false;
            await p.app.put(`/api/v3/series/${p.series.id}`, full);
          }
          if (ids.length) await p.app.put('/api/v3/episode/monitor', { episodeIds: ids, monitored: false });
        });
        showLocks.set(lock, mine.catch(() => {}));
        await mine;
        doneIn ??= p;
        doneLines.push(out.length);
        out.push(`${p.app.name} won't download ${many_ ? 'them' : 'it'} again.`);
        facts.push(`${p.app.name} won't download ${l} again`);
      } catch (error) {
        out.push(`${p.app.name} couldn't stop ${l} from downloading again (${error.message}).`);
        facts.push(`${p.app.name} couldn't unmonitor ${l} (${error.message})`);
      }
    }
    const done = !!doneIn;
    // Janitorr's doing when every one of them was: its log says so, or it had its own copy in Leaving Soon
    const seasonItem = (n) => items.find((i) => i.type === 'Season' && i.season === n);
    const episodeItem = (e) => items.find((i) => i.type === 'Episode' && i.season === e.season && i.episode === e.episode);
    const janitorr = gs.every((n) => seasonItem(n)?.soon || says.season(acting[0].series.path, n)) && ge.every((e) => episodeItem(e)?.soon || says.episode(acting[0].series.path, e.season, e.episode));
    // Sonarr's sizes while it had them, else the index's
    const series = (doneIn ?? acting[0]).series;
    const seasonBytes = (n) => series.seasons?.find((s) => s.seasonNumber === n)?.statistics?.sizeOnDisk || seasonItem(n)?.size || items.filter((i) => i.type === 'Episode' && i.season === n).reduce((sum, i) => sum + (i.size ?? 0), 0);
    const bytes = gs.reduce((sum, n) => sum + seasonBytes(n), 0) + ge.reduce((sum, e) => sum + (episodeItem(e)?.size ?? 0), 0);
    const freed = done && bytes > 0 ? size(bytes) : null;
    log(`${what}: ${label}${janitorr ? ' (Janitorr)' : ''}: ${facts.join(', ')}${freed ? ` (${freed})` : ''}`);
    // The space freed goes with the first "won't download it again" (Janitorr's doing is said by the title)
    if (freed) out[doneLines[0]] = out[doneLines[0]].replace(/\.$/, `, ${freed} freed.`);
    const lines = janitorr ? [UNWATCHED, ...out] : out;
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
    if (!tmdb) return { state: 'none' };
    let info;
    try {
      info = (await seerr.get(`/api/v1/${kind}/${encodeURIComponent(tmdb)}`))?.mediaInfo ?? null;
    } catch (error) {
      if (error.status !== 404) return { state: 'failed', error: error.message };
      info = null;
    }
    if (!info) return { state: 'none' };
    const by = info.requests?.[0]?.requestedBy;
    const requester = by?.displayName || by?.username || by?.email || '';
    if (test || dry()) return { state: 'would', requester };
    try {
      await seerr.del(`/api/v1/media/${info.id}`);
      return { state: 'cleared', requester };
    } catch (error) {
      return { state: 'failed', error: error.message, requester };
    }
  }


  return { hold, handle, resume, stop, heldList, confirm, dismiss };
}

