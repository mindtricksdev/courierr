// Seasons and episodes gone from Jellyfin while their show stays: unmonitored in each Sonarr instance that no longer
// has them, so they aren't downloaded again. A season with episodes still to come (or not dated yet) isn't unmonitored
// as a whole: only the episodes that went, so the next ones still arrive.
import { episodesIn, withFiles } from '../library/item.mjs';
import { pad, size } from '../text.mjs';
import { SERIES } from './kinds.mjs';
import { GREEN, GREY, UNWATCHED, rehearsal } from './words.mjs';

const byNumber = (a, b) => a.season - b.season || a.episode - b.episode;
const code = (e) => `S${pad(e.season)}E${pad(e.episode)}`;
const count = (parts) => parts.seasons.length + parts.episodes.length;

/**
 * { arr (arr.mjs), janitorr (janitorr.mjs), settle(at) and currentItems() (the wait, then Jellyfin's items now:
 *   ../deletion.mjs), dryRun(), changed(), told(item, outcome, extra, test), log, now }.
 * Returns removeParts({
 *   show        the show's record in the library's index,
 *   items       the seasons and episodes that went,
 *   found       the Sonarr instances that have the show: [{ app, record }],
 *   what        how the log calls this check,
 *   test, at (when they went),
 *   send(title, color, lines)   sends the message }).
 */
export function partsRemover({ arr, janitorr, settle, currentItems, dryRun, changed, told, log, now }) {
  // A show's monitoring changed one at a time (a GET, then a PUT of the whole show): the last change to each
  const showLocks = new Map();
  /** Whether an episode of Sonarr's isn't out yet, or nobody knows when it will be. */
  const isToCome = (x) => !(Date.parse(x.airDateUtc) <= now());
  /** Whether Sonarr goes on with a season something went of. */
  const willGetMore = ({ series, all, airing }) =>
    series.monitored !== false && all.some((x) => airing.includes(x.seasonNumber) && x.monitored && isToCome(x));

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

    const instances = [];
    for (const { app, record } of found) instances.push(await partsGoneFrom(app, record, wanted, what));
    const acting = instances.filter(count);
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

    const gone = union(acting);
    const { lines, facts, doneIn, freedLine } = await stopDownloading(instances, test);
    const itemOf = finder(items);
    const { path } = acting[0].series;
    const byJanitorr =
      gone.seasons.every((n) => itemOf.season(n)?.soon || janitorr.season(path, n)) &&
      gone.episodes.every(
        (e) => itemOf.episode(e)?.soon || itemOf.season(e.season)?.soon || janitorr.episode(path, e.season, e.episode),
      );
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
   * One Sonarr instance rescans the show, then says which of the `wanted` seasons and episodes have no file any more
   * (nor were imported, upgraded or renamed a moment ago): { app, series, all (its episodes), seasons, episodes, airing
   * (the seasons it goes on with: what went of them is in `episodes`) }.
   */
  async function partsGoneFrom(app, series, wanted, what) {
    await arr.reachable(app, series.path);
    await arr.rescan(app, SERIES, series.id);
    const all = await arr.episodes(app, series.id);
    const inSeason = (n) => all.filter((x) => x.seasonNumber === n);
    const wasThere = (x) =>
      wanted.ofSeasons.some((e) => !e.isNext && e.season === x.seasonNumber && e.episode === x.episodeNumber);
    const noFiles = wanted.seasons.filter((n) => !inSeason(n).some((x) => x.hasFile));
    const airing = noFiles.filter((n) => inSeason(n).some((x) => isToCome(x) && !wasThere(x)));
    const single = [...wanted.episodes, ...wanted.ofSeasons.filter((e) => airing.includes(e.season))];
    const gone = {
      seasons: noFiles.filter((n) => !airing.includes(n)),
      episodes: single.flatMap((e) => {
        const known = inSeason(e.season).find((x) => x.episodeNumber === e.episode);
        // One that isn't out yet can't have been in the file: its name was misread
        const isThere = known && !(e.isNext && isToCome(known));
        return isThere && !known.hasFile ? [{ ...e, id: known.id }] : [];
      }),
    };
    if (count(gone)) await leaveOutChanged(gone, app, series, what);
    return { app, series, all, airing, ...gone };
  }

  /** Takes out of `gone` what Sonarr imported, upgraded or renamed a moment ago. */
  async function leaveOutChanged(gone, app, series, what) {
    const changes = (await arr.recentChanges(app, SERIES, series.id, '&includeEpisode=true')).filter((c) => c.episode);
    const seasonChange = (n) => changes.find((c) => c.episode.seasonNumber === n);
    const episodeChange = (e) =>
      changes.find((c) => c.episode.seasonNumber === e.season && c.episode.episodeNumber === e.episode);
    const untouched = (label, change) => {
      if (change) log(`${what}: ${label}: ${arr.describeChange(app, change)}: not a deletion`);
      return !change;
    };
    gone.seasons = gone.seasons.filter((n) => untouched(`season ${n}`, seasonChange(n)));
    gone.episodes = gone.episodes.filter((e) => untouched(code(e), episodeChange(e)));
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
  const parts = [];
  if (seasons.length) parts.push(`season${seasons.length > 1 ? 's' : ''} ${seasons.join(', ')}`);
  if (episodes.length === 1) parts.push(code(episodes[0]));
  else if (episodes.length) parts.push(`${episodes.length} episodes`);
  return parts.join(' and ');
}

/** "Janitorr removed Harbor Lights season 2", "3 episodes of Harbor Lights were deleted". */
function titleOf(name, gone, byJanitorr) {
  const label = labelOf(gone);
  const onlyEpisodes = gone.episodes.length > 1 && !gone.seasons.length;
  const what = onlyEpisodes ? `${label} of ${name}` : `${name} ${label}`;
  if (byJanitorr) return `Janitorr removed ${what}`;
  return `${what} ${count(gone) > 1 ? 'were' : 'was'} deleted`;
}
