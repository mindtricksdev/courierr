// What the deletions ask Radarr and Sonarr before anything is removed. Whenever an answer can't be had, CantTell.
import { readdirSync } from 'node:fs';
import { trimSlash } from '../files.mjs';
import { ago } from '../text.mjs';
import { CantTell } from './errors.mjs';
import { MOVIE, SERIES } from './kinds.mjs';

// Their history's events (Radarr's and Sonarr's) about a file
const IMPORTED = new Set(['downloadFolderImported', 'movieFolderImported', 'seriesFolderImported']);
const RENAMED = new Set(['movieFileRenamed', 'episodeFileRenamed']);
const FILE_DELETED = new Set(['movieFileDeleted', 'episodeFileDeleted']);
const GRABBED = 'grabbed';
/** Why a file was deleted: it found it missing from the disk, or it was deleted through it (else it was replaced). */
const MISSING = 'MissingFromDisk';
const BY_HAND = 'Manual';
/** It may have noticed that a file is missing this long before Jellyfin did. */
const NOTICED_BEFORE = 7 * 24 * 3600000;
const COMMAND_FAILED = new Set(['failed', 'aborted', 'cancelled', 'orphaned']);

/** How far back "removed lately" goes in their log. */
export const LATELY = 24 * 3600000;
const LOG_PAGES = 5;
const LOG_PAGE_SIZE = 2000;

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * { stopper (stopper.mjs), now, recentMs (how new an import is to mean "not a deletion"), commandMs (how long a rescan
 *   may take), commandPollMs }. `kind` is MOVIE or SERIES (kinds.mjs), `app` an api.mjs client.
 */
export function arrQuestions({ stopper, now, recentMs, commandMs, commandPollMs }) {
  /** Its record of `item`: by the TMDB or TVDB id, else by title and year when only one has them; null: none. */
  async function find(app, kind, item, title) {
    const byId = kind.byId(item);
    if (byId) return (await app.get(`${kind.resource}?${byId}`))?.[0] ?? null;
    if (!item.year) return null;
    const matches = (await app.get(kind.resource)).filter(
      (r) => same(r.title, title) && String(r.year) === String(item.year),
    );
    return matches.length === 1 ? matches[0] : null;
  }

  /** Every instance that has it: [{ app, record }]. */
  async function findAll(apps, kind, item, title) {
    const found = [];
    for (const app of apps) {
      const record = await find(app, kind, item, title);
      if (record) found.push({ app, record });
    }
    return found;
  }

  /** Its root folder must be reachable by the app (a disk not mounted reads as "every file gone"). */
  async function reachable(app, path) {
    let roots;
    try {
      roots = await app.get('/api/v3/rootfolder');
    } catch (error) {
      throw new CantTell(`${app.name}'s root folders can't be read (${error.message})`);
    }
    const [root] = (roots ?? [])
      .filter((r) => path && (path === r.path || path.startsWith(`${trimSlash(r.path)}/`)))
      .sort((a, b) => b.path.length - a.path.length);
    if (!root) return;
    if (root.accessible === false) throw new CantTell(`${app.name} can't reach its folder ${root.path}`);
    if (isEmptyFolder(root.path)) throw new CantTell(`${root.path} is empty (a disk not mounted?)`);
  }

  /** Has it rescan that one movie or show, and waits for it. */
  async function rescan(app, kind, id) {
    let command;
    try {
      command = await app.post('/api/v3/command', kind.rescan(id));
    } catch (error) {
      throw new CantTell(`${app.name} didn't take the rescan (${error.message})`);
    }
    const deadline = now() + commandMs;
    for (;;) {
      const state = command?.id == null ? command : await commandState(app, command.id);
      // (it can be completed, and unsuccessful)
      if (state?.result === 'unsuccessful') throw new CantTell(`${app.name}'s rescan failed`);
      if (state?.status === 'completed') return;
      if (COMMAND_FAILED.has(state?.status)) throw new CantTell(`${app.name}'s rescan ${state.status}`);
      if (now() > deadline)
        throw new CantTell(`${app.name}'s rescan didn't finish in ${Math.round(commandMs / 1000)} s`);
      await stopper.wait(commandPollMs, realSleep);
    }
  }

  async function commandState(app, id) {
    try {
      return await app.get(`/api/v3/command/${id}`);
    } catch (error) {
      throw new CantTell(`${app.name}'s rescan can't be followed (${error.message})`);
    }
  }

  /** Whether an episode of Sonarr's isn't out yet, or nobody knows when it will be. */
  const isToCome = (episode) => !(Date.parse(episode.airDateUtc) <= now());

  async function episodes(app, seriesId) {
    try {
      return await app.get(`/api/v3/episode?seriesId=${seriesId}`);
    } catch (error) {
      throw new CantTell(error.message);
    }
  }

  /**
   * After a rescan, whether `record` is really gone from it: { gone: true } when it doesn't have the movie or show any
   * more; { keep: why, copy } when it isn't a deletion (it still has a file, so only a copy went; or whyKept()); {}
   * when its file went from the disk. `about`: whyKept()'s.
   */
  async function askAgain(app, kind, record, about) {
    await reachable(app, record.path);
    await rescan(app, kind, record.id);
    let current;
    try {
      current = await app.get(`${kind.resource}/${record.id}`);
    } catch (error) {
      if (error.status === 404) return { gone: true };
      throw new CantTell(error.message);
    }
    const files = kind.has(current);
    if (files) return { keep: `${app.name} still has ${files} (after a rescan)`, copy: true };
    const found = await comingsAndGoings(app, kind, record.id);
    const isWanted = kind === MOVIE ? () => current.monitored !== false : wantedIn(await episodes(app, record.id));
    const keep = whyKept(app, { ...found, isWanted }, about);
    return keep ? { keep } : {};
  }

  /** What it did with the files of a movie or show, newest first, and what it's downloading: { events, queue }. */
  async function comingsAndGoings(app, kind, id) {
    const read = async (path, what) => {
      try {
        const answer = await app.get(`${path}${id}`);
        return Array.isArray(answer) ? answer : (answer?.records ?? []);
      } catch (error) {
        throw new CantTell(`${app.name}'s ${what} can't be read (${error.message})`);
      }
    };
    const events = await read(kind.history, 'history');
    return {
      events: events.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
      queue: await read(kind.queue, 'queue'),
    };
  }

  /**
   * Why something it has no file of isn't a deletion in Jellyfin (null: it is). One leaves a trace in the app's own
   * history: the file it had is missing from the disk, and nothing replaces it. So not when it was imported, upgraded
   * or renamed a moment ago, is being downloaded, never had a file there to lose, or lost it through the app itself,
   * which someone told to keep the movie or show. Janitorr deletes a season's files through Sonarr too: those are
   * deletions, when its log says so, or when they were leaving soon and the app doesn't want them any more (someone
   * deleting a bad file to get a better one leaves them wanted, unless the app is set to unmonitor those by itself).
   * The first argument is comingsAndGoings()'s, with isWanted(event): whether the app still wants what a file was of.
   * The second: { since (when it went from Jellyfin), janitorr: { inLog, soon, isSure (its log would have said it) },
   * isOldNews (its files may have gone at any time before: only their empty folder went now) }.
   */
  function whyKept(app, { events, queue, isWanted }, { since, janitorr, isOldNews = false }) {
    const time = (event) => Date.parse(event.date);
    const change = events.find((e) => now() - time(e) < recentMs && isReplacement(e));
    if (change) return describeChange(app, change);
    const losses = events.filter(isLoss);
    const [went] = losses;
    if (!went) return `${app.name} had no file of it`;
    // An episode that never had a file, on its way: the next one, not one of those that went (a movie has no id here)
    const lost = new Set(losses.map((e) => e.episodeId));
    const isOfThose = (x) => x.episodeId == null || lost.has(x.episodeId);
    const isGrabbedSince = (e) => e.eventType === GRABBED && time(e) > time(went);
    if ([...queue, ...events.filter(isGrabbedSince)].some(isOfThose)) return `${app.name} is downloading it again`;
    if (!isOldNews && time(went) < since - NOTICED_BEFORE) return `${app.name} had no file of it`;
    const reason = went.data?.reason;
    if (reason === MISSING) return null;
    if (reason !== BY_HAND) return `${app.name} replaced its file`;
    if (janitorr.inLog || (janitorr.soon && !janitorr.isSure && !losses.some(isWanted))) return null;
    return `Someone deleted its file in ${app.name}`;
  }

  /**
   * Whether Sonarr still gets episodes of a show by itself: one it's downloading, one to come, or one it wants and never
   * had a file of.
   */
  async function goesOn({ app, record }) {
    const { events, queue } = await comingsAndGoings(app, SERIES, record.id);
    if (queue.length) return true;
    if (record.monitored === false) return false;
    const lost = new Set(events.filter(isLoss).map((e) => e.episodeId));
    const isAwaited = (x) => x.monitored && !x.hasFile && (isToCome(x) || !lost.has(x.id));
    return (await episodes(app, record.id)).some(isAwaited);
  }

  /** "Radarr upgraded it 3 minutes ago" */
  function describeChange(app, change) {
    let did = 'upgraded';
    if (IMPORTED.has(change.eventType)) did = 'imported';
    else if (RENAMED.has(change.eventType)) did = 'renamed';
    return `${app.name} ${did} it ${ago((now() - Date.parse(change.date)) / 1000)}`;
  }

  /**
   * It doesn't have the movie or show: null when its log says it removed it within 24 hours (Janitorr removes it there
   * first, then Jellyfin drops it), else why that can't be said. The log's lines: Radarr's "Deleted movie [Title
   * (year)][imdb, tmdb]", and both apps' with the folder (`folder`, under one of their root folders) they deleted.
   */
  async function whyNotRemoved(app, { tmdb = '', folder }) {
    const t = now();
    const notSaid = `not in ${app.name}, and its log doesn't say it was removed lately`;
    let roots = [];
    try {
      roots = ((await app.get('/api/v3/rootfolder')) ?? []).map((r) => trimSlash(r.path));
    } catch {
      // Then by the TMDB id alone
    }
    // The folder itself, followed by the end of the line, a "/" or a closing quote. Never by a space: "/tv/Far
    // Meridian" isn't "/tv/Far Meridian Girls (2010)"
    const said = roots.map((root) => new RegExp(`${escapeRegExp(`${root}/${folder}`)}(?:$|[/"'])`));
    if (tmdb) said.push(new RegExp(`^Deleted movie \\[.*\\]\\[[^\\]]*\\b${escapeRegExp(String(tmdb))}\\]$`));
    try {
      for (let page = 1; page <= LOG_PAGES; page++) {
        const query = `page=${page}&pageSize=${LOG_PAGE_SIZE}&sortKey=time&sortDirection=descending`;
        const { records = [] } = (await app.get(`/api/v3/log?${query}`)) ?? {};
        for (const r of records) {
          if (t - Date.parse(r.time) > LATELY) return notSaid;
          if (said.some((pattern) => pattern.test(r.message ?? ''))) return null;
        }
        if (records.length < LOG_PAGE_SIZE) break;
      }
    } catch (error) {
      return `not in ${app.name}, and its log can't be read (${error.message})`;
    }
    return notSaid;
  }

  return {
    findAll,
    reachable,
    rescan,
    episodes,
    isToCome,
    askAgain,
    comingsAndGoings,
    goesOn,
    whyKept,
    whyNotRemoved,
  };
}

/** whyKept()'s isWanted(), from Sonarr's episodes: an event is about one of them. */
export function wantedIn(episodes) {
  const wanted = new Set(episodes.filter((x) => x.monitored).map((x) => x.id));
  return (event) => wanted.has(event.episodeId);
}

const isLoss = (event) => FILE_DELETED.has(event.eventType);

/** Whether the last file that went was deleted through the app (Janitorr does; Jellyfin leaves it missing). */
export const wentThroughIt = (events) => events.find(isLoss)?.data?.reason === BY_HAND;

/** An import, a rename, or a file deleted for a better one. */
function isReplacement({ eventType, data }) {
  return (
    IMPORTED.has(eventType) || RENAMED.has(eventType) || (FILE_DELETED.has(eventType) && data?.reason === 'Upgrade')
  );
}

/**
 * Whether Courierr sees that same folder (its media mount) and nothing is in it: a disk that isn't there, not every
 * movie deleted. Not mounted in Courierr: the app's word is all there is.
 */
function isEmptyFolder(path) {
  try {
    return !readdirSync(path).length;
  } catch {
    return false;
  }
}
