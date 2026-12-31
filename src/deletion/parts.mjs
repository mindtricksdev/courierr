// Seasons and episodes gone from Jellyfin while their show stays: unmonitored in each Sonarr instance that no longer
// has them, so they aren't downloaded again. A season with episodes still to come (or not dated yet) isn't unmonitored
// as a whole: only the episodes that went, so the next ones still arrive.
import { episodesIn, withFiles } from '../library/item.mjs';
import { pad, seasonsText, size } from '../text.mjs';
import { wantedIn, wentThroughIt } from './arr.mjs';
import { SERIES } from './kinds.mjs';
import { GREEN, GREY, UNWATCHED, rehearsal } from './words.mjs';

const byNumber = (a, b) => a.season - b.season || a.episode - b.episode;
const code = (e) => `S${pad(e.season)}E${pad(e.episode)}`;
const count = (parts) => parts.seasons.length + parts.episodes.length;

/**
 * { arr (arr.mjs), janitorr (janitorr.mjs), settle(at) and currentItems() (the wait, then Jellyfin's items now:
 *   ../deletion.mjs), dryRun(), isOff(item, what, test) (whether the cleanup was turned off meanwhile), changed(),
 *   told(item, outcome, extra, test), log }.
 * Returns removeParts({
 *   show        the show's record in the library's index,
 *   items       the seasons and episodes that went,
 *   found       the Sonarr instances that have the show: [{ app, record }],
 *   what        how the log calls this check,
 *   test, at (when they went),
 *   send(title, color, lines)   sends the message }).
 */
export function partsRemover({ arr, janitorr, settle, currentItems, dryRun, isOff, changed, told, log }) {
  // A show's monitoring changed one at a time (a GET, then a PUT of the whole show): the last change to each
  const showLocks = new Map();
  /** Whether Sonarr goes on with a season something went of. */
  const willGetMore = ({ series, all, airing }) =>
    series.monitored !== false && all.some((x) => airing.includes(x.seasonNumber) && x.monitored && arr.isToCome(x));

  return async function removeParts({ show, items: all, found, what, test, at, send }) {
    const items = withFiles(all);
    const went = partsOf(items);
    if (!count(went)) {
      log(`${what}: nothing with a file went: not a deletion`);
      return null;
    }
    await settle(at);
    const wanted = without(went, await currentItems(), items[0].seriesId);
    if (!count(wanted)) {
      log(`${what}: Jellyfin has them again: not a deletion`);
      told(show, 'not_deleted', { detail: 'Jellyfin has them again' }, test);
      return null;
    }

    const itemOf = finder(items);
    /** What says that a season, or an episode, went by Janitorr's doing: its log, or a copy in Leaving Soon. */
    const tracesIn = (path) => ({
      season: (n) => ({ inLog: janitorr.season(path, n), soon: !!itemOf.season(n)?.soon }),
      episode: (e) => ({
        inLog: janitorr.episode(path, e.season, e.episode),
        soon: !!(itemOf.episode(e)?.soon || itemOf.season(e.season)?.soon),
      }),
    });

    const instances = [];
    for (const { app, record } of found) {
      const about = { since: at, traces: tracesIn(record.path) };
      instances.push(await partsGoneFrom(app, record, wanted, about, what));
    }
    const acting = instances.filter(count);
    const kept = instances.flatMap((i) => i.kept);
    if (!acting.length && kept.length) {
      log(`${what}: not a deletion, nothing changed`);
      told(show, 'not_deleted', { detail: kept.join('; ') }, test);
      return null;
    }
    if (!acting.length && instances.every((i) => i.airing.length)) {
      log(`${what}: none of its episodes went with it, and more are to come: nothing changed`);
      told(show, 'not_deleted', { detail: 'Its episodes are still to come' }, test);
      return null;
    }
    if (!acting.length) {
      const names = instances.map((i) => i.app.name);
      const who = `${names.join(' and ')} still ${names.length > 1 ? 'have' : 'has'}`;
      log(`${what}: ${who} their files: only copies went, nothing changed`);
      told(show, 'copy', { detail: `${who} their files` }, test);
      return null;
    }

    if (isOff(show, what, test)) return null;

    const gone = union(acting);
    const { lines, facts, doneIn, freedLine } = await stopDownloading(instances, test);
    const byJanitorr = acting.every((i) => i.byJanitorr);
    const bytes = doneIn ? sizeOf(gone, doneIn.series, items) : 0;
    const freed = bytes > 0 ? size(bytes) : null;
    const label = labelOf(gone);
    log(`${what}: ${label}${byJanitorr ? ' (Janitorr)' : ''}: ${facts.join(', ')}${freed ? ` (${freed})` : ''}`);

    // The space freed goes with the first "won't download it again"
    if (freed) lines[freedLine] = lines[freedLine].replace(/\.$/, `, ${freed} freed.`);
    if (doneIn && willGetMore(doneIn)) lines.push('The next episodes will still come.');
    if (byJanitorr) lines.unshift(UNWATCHED);
    told(
      show,
      doneIn ? 'unmonitored' : 'not_unmonitored',
      {
        ...(byJanitorr ? { by: 'janitorr' } : {}),
        ...(freed ? { freed: bytes } : {}),
        seasons: gone.seasons,
        episodes: gone.episodes.map(code),
        detail: [...(byJanitorr ? ['Removed by Janitorr.'] : []), ...lines].join('\n'),
      },
      test,
    );
    if (doneIn && !test) changed();
    return send(titleOf(show.name, gone, byJanitorr), doneIn ? GREEN : GREY, lines);
  };

  /**
   * One Sonarr instance rescans the show, then says which of the `wanted` seasons and episodes went from it: { app,
   * series, all (its episodes), seasons, episodes, airing (the seasons it goes on with: what went of them is in
   * `episodes`), kept (why others weren't deleted: arr.whyKept()), byJanitorr }. `about`: { since, traces (tracesIn()) }.
   */
  async function partsGoneFrom(app, series, wanted, about, what) {
    await arr.reachable(app, series.path);
    await arr.rescan(app, SERIES, series.id);
    const all = await arr.episodes(app, series.id);
    const inSeason = (n) => all.filter((x) => x.seasonNumber === n);
    const wasThere = (x) =>
      wanted.ofSeasons.some((e) => !e.isNext && e.season === x.seasonNumber && e.episode === x.episodeNumber);
    const noFiles = wanted.seasons.filter((n) => !inSeason(n).some((x) => x.hasFile));
    const airing = noFiles.filter((n) => inSeason(n).some((x) => arr.isToCome(x) && !wasThere(x)));
    const single = [...wanted.episodes, ...wanted.ofSeasons.filter((e) => airing.includes(e.season))];
    const gone = {
      seasons: noFiles.filter((n) => !airing.includes(n)),
      episodes: single.flatMap((e) => {
        const known = inSeason(e.season).find((x) => x.episodeNumber === e.episode);
        // One that isn't out yet can't have been in the file: its name was misread
        const isThere = known && !(e.isNext && arr.isToCome(known));
        return isThere && !known.hasFile ? [{ ...e, id: known.id }] : [];
      }),
    };
    const { kept, byJanitorr } = await leaveOutKept(gone, all, app, series, about, what);
    return { app, series, all, airing, kept, byJanitorr, ...gone };
  }

  /**
   * Takes out of `gone` what wasn't deleted in Jellyfin (arr.whyKept()): { kept (why, each reason once), byJanitorr
   * (whether the rest is all Janitorr's doing) }.
   */
  async function leaveOutKept(gone, all, app, series, { since, traces }, what) {
    if (!count(gone)) return { kept: [], byJanitorr: false };
    const { events, queue } = await arr.comingsAndGoings(app, SERIES, series.id);
    const reasons = new Set();
    let byJanitorr = true;
    // Sonarr's history and queue name an episode by its id only
    const isWanted = wantedIn(all);
    const isDeleted = (label, episodes, trace) => {
      const ids = new Set(episodes.map((x) => x.id));
      const its = (list) => list.filter((x) => ids.has(x.episodeId));
      const found = { events: its(events), queue: its(queue), isWanted };
      const why = arr.whyKept(app, found, { since, janitorr: trace });
      if (why) {
        log(`${what}: ${label}: ${why}: not a deletion`);
        reasons.add(why);
        return false;
      }
      // (one leaving soon can be deleted in Jellyfin by someone who didn't wait for Janitorr)
      if (!(trace.inLog || (trace.soon && wentThroughIt(found.events)))) byJanitorr = false;
      return true;
    };
    const ofSeason = (n) => all.filter((x) => x.seasonNumber === n);
    gone.seasons = gone.seasons.filter((n) => isDeleted(`season ${n}`, ofSeason(n), traces.season(n)));
    gone.episodes = gone.episodes.filter((e) => isDeleted(code(e), [e], traces.episode(e)));
    return { kept: [...reasons], byJanitorr };
  }

  /**
   * Unmonitors what's gone in each instance (a test or a rehearsal only says so): { lines (the message's), facts (the
   * log's), doneIn (the first instance where it worked, or null), freedLine (that one's line) }.
   */
  async function stopDownloading(instances, test) {
    const result = { lines: [], facts: [], doneIn: null, freedLine: -1 };
    const say = (line, fact) => {
      result.lines.push(line);
      result.facts.push(fact);
    };
    for (const instance of instances) {
      const { name } = instance.app;
      const label = labelOf(instance);
      if (!label && instance.kept.length) {
        say(`${instance.kept[0]}, so nothing changes there.`, `kept in ${name} (${instance.kept.join('; ')})`);
        continue;
      }
      if (!label) {
        say(`${name} still has their files, so they stay there.`, `kept in ${name} (still has their files)`);
        continue;
      }
      if (test || dryRun()) {
        const what = `${name} would stop downloading ${label} again`;
        say(`${rehearsal(test)}: ${what}.`, `${what} (${rehearsal(test).toLowerCase()})`);
        continue;
      }
      try {
        await unmonitor(instance);
        if (!result.doneIn) {
          result.doneIn = instance;
          result.freedLine = result.lines.length;
        }
        const them = count(instance) > 1 ? 'them' : 'it';
        say(`${name} won't download ${them} again.`, `${name} won't download ${label} again`);
      } catch (error) {
        say(
          `${name} couldn't stop ${label} from downloading again (${error.message}).`,
          `${name} couldn't unmonitor ${label} (${error.message})`,
        );
      }
    }
    return result;
  }

  /** One change to a show at a time: another check of the same show could PUT what it read before this one. */
  async function unmonitor({ app, series, all, seasons, episodes }) {
    const ids = episodes.map((e) => e.id);
    for (const n of seasons) ids.push(...all.filter((x) => x.seasonNumber === n).map((x) => x.id));
    const lock = `${app.ref ?? app.name}:${series.id}`;
    const mine = (showLocks.get(lock) ?? Promise.resolve()).then(async () => {
      if (seasons.length) {
        const full = await app.get(`/api/v3/series/${series.id}`);
        for (const s of full.seasons) if (seasons.includes(s.seasonNumber)) s.monitored = false;
        await app.put(`/api/v3/series/${series.id}`, full);
      }
      if (ids.length) await app.put('/api/v3/episode/monitor', { episodeIds: ids, monitored: false });
    });
    showLocks.set(
      lock,
      mine.catch(() => {}),
    );
    await mine;
  }
}

/**
 * The seasons (numbers) and the episodes ({ season, episode }) of `items`; an episode that went with its whole season
 * is in `ofSeasons` instead. A file with several episodes counts for each (`isNext`: those after its first).
 */
function partsOf(items) {
  const seasons = new Set(items.filter((i) => i.type === 'Season' && i.season != null).map((i) => i.season));
  const all = items
    .filter((i) => i.type === 'Episode' && i.season != null)
    .flatMap((i) => episodesIn(i).map((episode, n) => ({ season: i.season, episode, isNext: n > 0 })));
  return {
    seasons: [...seasons].sort((a, b) => a - b),
    episodes: all.filter((e) => !seasons.has(e.season)),
    ofSeasons: all.filter((e) => seasons.has(e.season)),
  };
}

/** What Jellyfin doesn't have again (a replaced file is a new item). */
function without(parts, current, seriesId) {
  const back = finder(withFiles(current.filter((r) => r.seriesId === seriesId)));
  const isGone = (e) => !back.episode(e);
  return {
    seasons: parts.seasons.filter((n) => !back.season(n)),
    episodes: parts.episodes.filter(isGone),
    ofSeasons: parts.ofSeasons.filter(isGone),
  };
}

/** Looks a season or an episode up in a list of index records. */
const finder = (items) => ({
  season: (n) => items.find((i) => i.type === 'Season' && i.season === n),
  episode: (e) => items.find((i) => i.type === 'Episode' && i.season === e.season && episodesIn(i).includes(e.episode)),
});

/** What's gone in any of the instances, each once, in order. */
function union(instances) {
  const episodes = new Map();
  for (const { season, episode } of instances.flatMap((i) => i.episodes))
    episodes.set(`${season}:${episode}`, { season, episode });
  return {
    seasons: [...new Set(instances.flatMap((i) => i.seasons))].sort((a, b) => a - b),
    episodes: [...episodes.values()].sort(byNumber),
  };
}

/** Its size in Sonarr while it had it, else in the library's index. */
function sizeOf(gone, series, items) {
  const itemOf = finder(items);
  const total = (list, bytes) => list.reduce((sum, x) => sum + (bytes(x) ?? 0), 0);
  const seasonBytes = (n) =>
    series.seasons?.find((s) => s.seasonNumber === n)?.statistics?.sizeOnDisk ||
    itemOf.season(n)?.size ||
    total(
      items.filter((i) => i.type === 'Episode' && i.season === n),
      (i) => i.size,
    );
  // (a file with several episodes counts once)
  const files = [...new Set(gone.episodes.map(itemOf.episode))];
  return total(gone.seasons, seasonBytes) + total(files, (i) => i?.size);
}

/** "seasons 1, 2 and S03E04", "season 1 and 3 episodes"; '' for nothing. */
function labelOf({ seasons, episodes }) {
  const [first] = episodes;
  return seasonsText(seasons, first ? [episodes.length === 1 ? code(first) : `${episodes.length} episodes`] : []);
}

/** "Janitorr removed Harbor Lights season 2", "3 episodes of Harbor Lights were deleted". */
function titleOf(name, gone, byJanitorr) {
  const label = labelOf(gone);
  const onlyEpisodes = gone.episodes.length > 1 && !gone.seasons.length;
  const what = onlyEpisodes ? `${label} of ${name}` : `${name} ${label}`;
  if (byJanitorr) return `Janitorr removed ${what}`;
  return `${what} ${count(gone) > 1 ? 'were' : 'was'} deleted`;
}
