// Something gone from Jellyfin's library (library.mjs tells it). With the cleanup ticked on the page, a real deletion
// removes it from the whole system: the movie from Radarr, the show from Sonarr (with whatever files are left, no
// import exclusion), and its Seerr entry, so it can be requested again; a season or an episode (the show stays) is
// unmonitored in Sonarr, so it isn't downloaded again. Never a copy, and never a guess (README.md, "Cleanup after a
// deletion in Jellyfin"):
//
//   - a copy in Janitorr's Leaving Soon libraries going away is never a deletion;
//   - it must still be gone after its settle time (30 s, config.mjs), and Jellyfin must not have it again by then (an
//     upgrade replaces the file: Jellyfin drops the old item and adds a new one);
//   - Radarr/Sonarr rescan that one movie or show (RescanMovie / RescanSeries, waited for) and are asked again: still
//     has a file → nothing removed (only a copy went); can't tell (no answer, the rescan failed or timed out, its root
//     folder unreachable) → nothing removed, and the message says so;
//   - Radarr's/Sonarr's own history must say that the file it had is missing from the disk (or Janitorr's log that it
//     was Janitorr). Imported, upgraded or renamed in the last 10 minutes, on its way again (grabbed since, or in the
//     queue), deleted by someone in Radarr/Sonarr itself, or never there (a 4K one still awaited) → nothing removed;
//   - a show that goes with no episode left in it (its empty folder went) stays while Sonarr still gets others of it;
//   - all of it is looked at once more right before each removal: minutes can pass before its turn;
//   - the Seerr entry goes only with Radarr's/Sonarr's: they had it and don't now, or (not there: Janitorr removes from
//     Radarr/Sonarr first, then Jellyfin drops it) their log says they removed it in the last 24 hours.
//
// Every Radarr and Sonarr instance Seerr knows (a 4K one too): the item is looked for in each, each that has it is
// rescanned and asked again; it's removed from each that no longer has a file and kept in each that still has one, and
// its Seerr entry goes only when none still has it. An instance that can't be asked: can't tell, nothing removed.
//
// Never many at once: more than CAP real removals within WINDOW (a disk gone, a library dropped, a bad rule elsewhere),
// counted across every instance, and the rest is held, not removed: one message asks to confirm on Courierr's page
// (Activity → Needs a look), and a confirmed one is checked again from the start. Removals are also spaced out. When
// the last ones happened is kept in the state file with the held ones, so a restart doesn't reset the count.
//
// The message is short. Its title says who removed it: "Janitorr removed …" when that very item (the movie; every
// season or episode that went; a whole show: each of its seasons) is in Janitorr's log (janitorr.mjs) or had a copy in
// a Leaving Soon library (library.mjs marks it `soon`); else "… was deleted". Its body says only what the title
// doesn't: why (Janitorr's: nobody watched it), where it was removed from, the space freed (Radarr's/Sonarr's size
// while they still had it, else the library index's), and that it can be requested again. What didn't happen (it wasn't
// in Radarr, Seerr had no request) is said in the log only.
//
// This file: the checks, from the moment something goes until they're done, held or cut short. In deletion/: what they
// remember (state.mjs), the cap and the pace (limits.mjs), what's asked of Radarr and Sonarr (arr.mjs), and what's then
// done about a movie or a whole show (whole.mjs) or some seasons and episodes (parts.mjs).
import { eventItem } from './text.mjs';
import { janitorrLog } from './janitorr.mjs';
import { arrQuestions, LATELY, wentThroughIt } from './deletion/arr.mjs';
import { CantTell, Held, NotYet, Stopped } from './deletion/errors.mjs';
import { MOVIE, SERIES } from './deletion/kinds.mjs';
import { removalLimits } from './deletion/limits.mjs';
import { partsRemover } from './deletion/parts.mjs';
import { deletionState, CAP, WINDOW } from './deletion/state.mjs';
import { stopSwitch } from './deletion/stopper.mjs';
import { wholeRemover } from './deletion/whole.mjs';
import { LOOK, RED, isJanitorrs, namesOf } from './deletion/words.mjs';

export { CAP, WINDOW, CantTell, Held, Stopped };

/**
 * A check begun just after a start (`startingMs`) is tried again this often, this many times (10 minutes), while it
 * can't tell: when the whole server restarted, the other apps are still starting too.
 */
const STARTING = { every: 30000, tries: 20 };

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const folderOf = (path) => path.replace(/\/[^/]*$/, '');
const isWhole = (item) => item.type === 'Movie' || item.type === 'Series';
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/**
 * With more than one instance, Jellyfin has the same movie or show once per library (a 4K one): another item counts as
 * "it again" (an upgrade replaced it) only in the same place (a movie: its folder; a show: its own path).
 */
function samePlace(a, b, instances) {
  if (instances <= 1 || !a.path || !b.path) return true;
  return b.type === 'Movie' ? folderOf(a.path) === folderOf(b.path) : a.path === b.path;
}

/**
 * { radarrs(), sonarrs() (every instance; or radarr, sonarr: one each), seerr (api.mjs), janitorr (janitorr.mjs: what
 *   its log says), library, notify, event, log, cleanup and dryRun (each a value or a function: read when they're used,
 *   the page can turn them on or off at any time), settleMs, startingMs (how long after a start the other apps may still
 *   be starting), recentMs, changed(), now, sleep, commandMs (how long a rescan may take), commandPollMs, file (where
 *   the checks in hand are kept) }.
 * Returns { hold(removed), handle(removed, { test }), resume(), stop(), heldList(), confirm(ids), dismiss(ids) }.
 *
 * A stop doesn't wait for a check: each one in hand (its settle time, the rescan) is kept in `file` from the moment it
 * starts until it's done, stop() ends them where they are, and resume() (at the next start) checks them again, with
 * what's left of their settle time. What the library saw go is kept there even before that (hold(), called before
 * library.json forgets it): a stop between the two (the items are gathered for a moment, items.mjs) loses nothing.
 * No file (no state directory): a check cut short is dropped, nothing removed.
 */
export function deletions({
  radarr,
  sonarr,
  radarrs = () => (radarr ? [radarr] : []),
  sonarrs = () => (sonarr ? [sonarr] : []),
  seerr,
  janitorr = janitorrLog([]),
  library,
  notify,
  event,
  log,
  cleanup = false,
  dryRun = false,
  settleMs = 30000,
  startingMs = 0,
  recentMs = 10 * 60000,
  changed = () => {},
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  commandMs = 180000,
  commandPollMs = 1000,
  file = null,
}) {
  const cleanupOn = () => (typeof cleanup === 'function' ? cleanup() : cleanup);
  const isDryRun = () => (typeof dryRun === 'function' ? dryRun() : dryRun);
  const told = (item, outcome, extra = {}, test = false) =>
    event('jellyfin', 'item_deleted', { item: eventItem(item, { ids: true }), outcome, ...extra }, { test });

  const state = deletionState({ file, log, now });
  const stopper = stopSwitch(sleep);
  const limits = removalLimits({ state, stopper, now });
  const arr = arrQuestions({ stopper, now, recentMs, commandMs, commandPollMs });
  /** The cleanup is off, or was turned off while this was being checked: told and done (true). */
  function isOff(subject, what, test) {
    if (cleanupOn() || test) return false;
    log(`${what}: removed from Jellyfin (the cleanup is off: nothing else done)`);
    told(subject, 'cleanup_off', {}, test);
    return true;
  }
  const shared = { arr, dryRun: isDryRun, isOff, changed, told, log };
  const removeWhole = wholeRemover({ ...shared, seerr, limits, cleanupOn });
  const removeParts = partsRemover({ ...shared, janitorr, settle, currentItems });
  const startedAt = now();
  // The ids of the checks in hand, tests too
  const running = new Set();
  // Something was held since the message about the held ones was last due
  let heldUntold = false;

  // ---- what went, and its checks

  /** What the library saw go, kept before library.json forgets it (cleanup on; not a Leaving Soon copy). */
  function hold(removed) {
    if (!cleanupOn() || !file) return;
    const real = removed.filter((r) => !r.leaving);
    if (!real.length) return;
    for (const r of real) state.queued.set(r.id, { ...r, at: r.at ?? now() });
    state.save();
  }

  /** Everything removed in one read of the library: movies one by one, shows gathered (show, seasons, episodes). */
  async function handle(removed, { test = false } = {}) {
    // The settle time counts from when the library saw it go
    const at = Math.min(now(), ...removed.map((r) => state.queued.get(r.id)?.at ?? Infinity));
    // In a check from here on (kept as such when it's a real one): out of the queue, in the same save
    const unqueued = !test && removed.filter((r) => state.queued.delete(r.id)).length > 0;
    const movies = removed.filter((r) => r.type === 'Movie');
    const shows = Map.groupBy(
      removed.filter((r) => ['Series', 'Season', 'Episode'].includes(r.type)),
      (r) => (r.type === 'Series' ? r.id : (r.seriesId ?? `name:${r.series}`)),
    );
    const entries = [
      ...movies.map((r) => ({ kind: 'movie', key: r.id, items: [r], at })),
      ...[...shows].map(([key, items]) => ({ kind: 'show', key, items, at })),
    ];
    const jobs = entries.map((entry) => check(entry, test));
    if (unqueued) state.save();
    return finishAll(jobs, test);
  }

  /** The checks' results, once the message about any that were held is on its way. */
  async function finishAll(jobs, test = false) {
    const results = await Promise.all(jobs);
    await tellHeld(test);
    return results;
  }

  /**
   * One check: { kind: 'movie' | 'show', key, items, at (when they went), confirmed }. Kept in the file while it's in
   * hand (a real one: cleanup on, not a Leaving Soon copy, not a test).
   */
  async function check(given, test) {
    const entry = { ...given, at: given.at ?? now() };
    const ids = entry.items.map((i) => i.id).sort();
    const id = `${entry.kind}:${ids.join(',')}`;
    // The same check already in hand (resumed, then seen again): once
    if (running.has(id)) return null;
    running.add(id);
    const kept = cleanupOn() && !test && !entry.items.every((i) => i.leaving);
    if (kept) {
      state.pending.set(id, { id, ...entry });
      state.save();
    }
    if (!test && now() - startedAt < startingMs) entry.triesLeft ??= STARTING.tries;
    try {
      const result = await untilItCanTell(entry, test);
      finished(id);
      return result;
    } catch (error) {
      if (error instanceof Stopped) {
        running.delete(id);
        const then = file && kept ? 'checked again at the next start' : 'dropped, nothing removed';
        log(`jellyfin: the deletion check of ${namesOf(entry.items)} stopped with Courierr: ${then}`);
        return null;
      }
      finished(id);
      if (error instanceof Held) holdForConfirm({ id, ...entry }, test);
      else log(`deletion failed: ${error.stack ?? error.message}`);
      return null;
    }
  }

  /** The check itself: once, or (just after a start) again while it can't tell. */
  async function untilItCanTell(entry, test) {
    for (;;) {
      try {
        return await (entry.kind === 'movie' ? checkMovie(entry, test) : checkShow(entry, test));
      } catch (error) {
        if (!(error instanceof NotYet)) throw error;
        if (entry.triesLeft === STARTING.tries)
          log(`jellyfin: the deletion of ${namesOf(entry.items)} can't be checked yet (${error.message}): tried again`);
        entry.triesLeft--;
        await stopper.wait(STARTING.every);
        // Those held meanwhile don't wait for this one
        await tellHeld(test);
      }
    }
  }

  function finished(id) {
    running.delete(id);
    if (state.pending.delete(id)) state.save();
  }

  // ---- held for a person to confirm

  /** Holds a check; the message (one per burst, an hour's) waits for the burst's other checks: tellHeld(). */
  function holdForConfirm(entry, test) {
    state.held.set(entry.id, { ...entry, heldAt: now() });
    state.save();
    const why = `more than ${CAP} removals within an hour`;
    log(`${namesOf(entry.items)} deleted in Jellyfin: held, ${why} (waits for a confirmation in Activity)`);
    for (const item of entry.items)
      if (isWhole(item) || entry.items.length === 1)
        told(item, 'held', { detail: 'Held: confirm or keep it in Activity.' }, test);
    if (now() - state.heldToldAt > WINDOW) heldUntold = true;
  }

  /** The burst's one message, with how many are held. */
  function tellHeld(test) {
    if (!heldUntold) return null;
    heldUntold = false;
    state.heldToldAt = now();
    state.save();
    const held = `Courierr removed the first ${CAP} and is holding ${state.held.size} more.`;
    return notify(
      {
        title: 'Did you delete all of these?',
        message: `${held} Confirm or keep them in Activity.`,
        ...LOOK,
        color: RED,
        tag: 'jellyfin_deleted_held',
        importance: 'high',
      },
      { test },
    );
  }

  /** The held checks (the page's Needs a look). */
  const heldList = () =>
    [...state.held.values()].map((entry) => ({
      id: entry.id,
      kind: entry.kind,
      names: namesOf(entry.items),
      heldAt: new Date(entry.heldAt).toISOString(),
    }));

  /** Takes held checks (all, or those of `ids`) out of the list, and returns them. */
  function takeHeld(ids) {
    const taken = [...state.held.values()].filter((entry) => !ids || ids.includes(entry.id));
    for (const entry of taken) state.held.delete(entry.id);
    if (!state.held.size) state.heldToldAt = 0;
    state.save();
    return taken;
  }

  /**
   * A person confirmed held checks (all, or `ids`): each is checked again from the start, then removed past the cap.
   * Once: they wait for the answer on the page.
   */
  async function confirm(ids = null) {
    const confirmed = takeHeld(ids).map(({ kind, key, items, at }) => ({ kind, key, items, at, confirmed: true }));
    return finishAll(confirmed.map((entry) => check({ ...entry, triesLeft: 0 }, false)));
  }

  /** Drops held checks (all, or `ids`) without removing anything. */
  function dismiss(ids = null) {
    takeHeld(ids);
  }

  // ---- a stop, and the next start

  /** Ends the checks in hand where they are (they stay in the file). */
  function stop() {
    stopper.stop();
  }

  /**
   * The checks a stop cut short (the file), again: what's left of their settle time, then the rest as usual; and what
   * went from the library just before the stop, before its check began (a day old at most), checked now. Those held
   * that nobody was told about yet are told.
   */
  async function resume() {
    const lastHeldAt = Math.max(0, ...[...state.held.values()].map((entry) => entry.heldAt));
    if (lastHeldAt > state.heldToldAt && now() - state.heldToldAt > WINDOW) heldUntold = true;
    const cutShort = state.left.pending.splice(0);
    const went = state.left.queued.splice(0).filter((r) => state.queued.has(r.id));
    const isOld = (r) => now() - r.at > LATELY;
    const old = went.filter(isOld);
    const recent = went.filter((r) => !isOld(r));
    if (old.length) {
      for (const r of old) state.queued.delete(r.id);
      log(
        `jellyfin: ${plural(old.length, 'item')} gone more than a day before this start: not checked, nothing removed`,
      );
      state.save();
    }
    if (!cutShort.length && !recent.length) return finishAll([]);
    if (cutShort.length) {
      const names = cutShort.map((entry) => namesOf(entry.items)).join(', ');
      log(`jellyfin: ${plural(cutShort.length, 'deletion check')} cut short by a stop, resumed: ${names}`);
    }
    if (recent.length)
      log(`jellyfin: ${plural(recent.length, 'item')} gone just before a stop, checked now: ${namesOf(recent)}`);
    const jobs = cutShort.map(({ id, kind, key, items, at, confirmed }) => {
      state.pending.delete(id);
      return check({ kind, key, items, at, confirmed }, false);
    });
    if (recent.length) jobs.push(handle(recent));
    return finishAll(jobs);
  }

  // ---- what every check starts with

  /** Waits out what's left of the settle time from `at` (when it went from Jellyfin). */
  function settle(at) {
    return stopper.wait(settleMs - (now() - at));
  }

  /** Jellyfin's items now, read again after the wait (a replaced file comes back as a new item). */
  async function currentItems() {
    try {
      await library.refresh();
    } catch (error) {
      throw new CantTell(`Jellyfin's library can't be read again (${error.message})`);
    }
    return library.all().filter((r) => !r.leaving);
  }

  /** A Leaving Soon copy, or the cleanup is off: told and done (true). */
  function nothingToCheck(subject, items, what, test) {
    if (items.every((i) => i.leaving)) {
      log(`${what}: a Leaving Soon copy went: not a deletion`);
      told(subject, 'copy', { detail: 'a Leaving Soon copy' }, test);
      return true;
    }
    return isOff(subject, what, test);
  }

  /** Runs `work`; when it throws CantTell, says so (`cantTell(why)`). */
  async function orCantTell(cantTell, work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
  }

  /**
   * The two messages of a check: { send(title, color, lines), cantTell(why) }. `app`: 'Radarr' or 'Sonarr'. A check
   * (`entry`) that has tries left throws NotYet instead of saying that it can't tell.
   */
  function messages({ subject, name, app, what, test, entry }) {
    const send = (title, color, lines) =>
      notify({ title, message: lines.join(' '), ...LOOK, color, tag: `jellyfin_deleted#${name}` }, { test });
    const cantTell = (why) => {
      if (entry.triesLeft) throw new NotYet(why);
      log(`${what}: nothing removed, can't tell whether it's still there (${why})`);
      const line = `Nothing was removed: Courierr couldn't check ${app} (${why}).`;
      told(subject, 'cant_tell', { detail: line }, test);
      return send(`${name} was deleted`, RED, [line]);
    };
    return { send, cantTell };
  }

  // ---- a movie

  async function checkMovie(entry, test) {
    const [item] = entry.items;
    const { name, year } = item;
    const what = `${name}${year ? ` (${year})` : ''} deleted in Jellyfin${test ? ' (test)' : ''}`;
    if (nothingToCheck(item, [item], what, test)) return null;
    const { send, cantTell } = messages({ subject: item, name, app: 'Radarr', what, test, entry });
    let apps;
    let found;
    try {
      apps = radarrs();
      found = await arr.findAll(apps, MOVIE, item, name);
    } catch (error) {
      return cantTell(error.message);
    }
    return orCantTell(cantTell, () =>
      checkWhole({
        kind: MOVIE,
        item,
        apps,
        found,
        isSame: (r) => (item.tmdb ? r.tmdb === item.tmdb : same(r.name, name) && r.year === year),
        againSaid: ', replaced',
        traces: () => ({ inLog: janitorr.movie(item.path), soon: !!item.soon, isSure: janitorr.hasLog() }),
        indexed: item.size ?? 0,
        what,
        test,
        entry,
        send,
      }),
    );
  }

  /** A movie or a whole show: still gone from Jellyfin after the wait, and each instance that has it asked again. */
  async function checkWhole({ isSame, againSaid = '', traces, isOldNews = false, send, ...subject }) {
    const { item, kind, apps, found, what, test, entry } = subject;
    await settle(entry.at);
    // (back in the same place it has the same id; a test's item never went)
    const isBack = async () =>
      (await currentItems()).find(
        (r) => r.type === item.type && !(test && r.id === item.id) && isSame(r) && samePlace(r, item, apps.length),
      );
    const again = await isBack();
    if (again) {
      log(`${what}: Jellyfin has it again ("${again.name}"${againSaid}): not a deletion`);
      told(item, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
      return null;
    }
    const janitorrs = traces();
    const look = async (f) => {
      const answer = await arr.askAgain(f.app, kind, f.record, { since: entry.at, janitorr: janitorrs, isOldNews });
      const isWaiting = !answer.gone && !answer.keep && isOldNews && (await arr.goesOn(f));
      return isWaiting ? { keep: `${f.app.name} is still getting other episodes of it` } : answer;
    };
    for (const f of found) f.again = await look(f);
    return removeWhole({
      ...subject,
      look,
      isBack,
      janitorr: isJanitorrs(janitorrs),
      send: (by, color, lines) =>
        send(by === 'janitorr' ? `Janitorr removed ${item.name}` : `${item.name} was deleted`, color, lines),
    });
  }

  // ---- a show, or its seasons and episodes

  async function checkShow(entry, test) {
    const { key, items, at } = entry;
    const whole = items.find((i) => i.type === 'Series');
    const known = whole ?? (key.startsWith('name:') ? null : library.get(key));
    const name = known?.name ?? items[0].series ?? '';
    const subject = known ?? { ...items[0], type: 'Series', name, id: key };
    const went = whole
      ? `${name} deleted in Jellyfin`
      : `Parts of ${name} deleted in Jellyfin (${plural(items.length, 'item')})`;
    const what = `${went}${test ? ' (test)' : ''}`;
    if (nothingToCheck(subject, items, what, test)) return null;
    const { send, cantTell } = messages({ subject, name, app: 'Sonarr', what, test, entry });
    let apps;
    let found;
    try {
      apps = sonarrs();
      found = await arr.findAll(apps, SERIES, known ?? {}, name);
    } catch (error) {
      return cantTell(error.message);
    }
    if (!whole && !found.length) {
      log(`${what}: no single show in Sonarr by ${howLookedFor(known)}: nothing to do`);
      return null;
    }
    return orCantTell(cantTell, async () => {
      const parts = items.filter((i) => i !== whole);
      if (!whole || (!test && (await isKeptByJanitorr(whole, parts, found, at))))
        return removeParts({ show: subject, items: parts, found, what, test, at, send });
      return checkWhole({
        kind: SERIES,
        item: whole,
        apps,
        found,
        isSame: (r) => (whole.tvdb ? r.tvdb === whole.tvdb : same(r.name, name) && r.year === whole.year),
        traces: () => tracesOfShow(whole, items),
        isOldNews: isOnlyItsFolder(items),
        // Its size in the index, else its episodes' that went
        indexed: whole.size || episodesSize(items),
        what,
        test,
        entry,
        send,
      });
    });
  }

  /**
   * Whether a show went only with the seasons Janitorr removed (their folder went too, when it was left empty): it
   * leaves a show Sonarr still gets episodes of there on purpose.
   */
  async function isKeptByJanitorr(show, parts, found, at) {
    if (isOnlyItsFolder(parts) || !isJanitorrs(tracesOfShow(show, parts))) return false;
    await settle(at);
    for (const f of found) {
      // Sonarr notices what was deleted in Jellyfin only now: until then the last file that went is an older one
      await arr.reachable(f.app, f.record.path);
      await arr.rescan(f.app, SERIES, f.record.id);
      const { events } = await arr.comingsAndGoings(f.app, SERIES, f.record.id);
      if (wentThroughIt(events) && (await arr.goesOn(f))) return true;
    }
    return false;
  }

  /**
   * What says that a whole show went by Janitorr's doing: its log, or a copy in Leaving Soon, for every season that went
   * (one season leaving soon doesn't make a show deleted by hand Janitorr's).
   */
  function tracesOfShow(show, items) {
    const seasons = items.filter((i) => i.type === 'Season' && !i.leaving);
    const isSure = janitorr.hasLog();
    if (!seasons.length) return { inLog: false, soon: !!show.soon, isSure };
    const inLog = (i) => janitorr.season(show.path, i.season);
    return { inLog: seasons.every(inLog), soon: seasons.every((i) => i.soon || inLog(i)), isSure };
  }

  return { hold, handle, resume, stop, heldList, confirm, dismiss };
}

/** A show that went from Jellyfin with no episode in it: they had gone before, and its empty folder now. */
const isOnlyItsFolder = (items) => !items.some((i) => i.type === 'Episode' && i.path);

const episodesSize = (items) => items.filter((i) => i.type === 'Episode').reduce((sum, i) => sum + (i.size ?? 0), 0);

/** How a show was looked for in Sonarr, for the log. */
function howLookedFor(show) {
  if (show?.tvdb) return `TVDB id ${show.tvdb}`;
  return show?.year ? `its title and year (${show.year})` : 'its title, without a year';
}
