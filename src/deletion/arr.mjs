// What the deletions ask Radarr and Sonarr before anything is removed. Whenever an answer can't be had, CantTell.
import { readdirSync } from 'node:fs';
import { trimSlash } from '../files.mjs';
import { ago } from '../text.mjs';
import { CantTell } from './errors.mjs';

// Their history's events that mean the file was only replaced or moved
const IMPORTED = new Set(['downloadFolderImported', 'movieFolderImported', 'seriesFolderImported']);
const RENAMED = new Set(['movieFileRenamed', 'episodeFileRenamed']);
const FILE_DELETED = new Set(['movieFileDeleted', 'episodeFileDeleted']);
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
      const failed = state?.result === 'unsuccessful';
      if (state?.status === 'completed' && !failed) return;
      if (failed || COMMAND_FAILED.has(state?.status)) throw new CantTell(`${app.name}'s rescan ${state.status}`);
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

  async function episodes(app, seriesId) {
    try {
      return await app.get(`/api/v3/episode?seriesId=${seriesId}`);
    } catch (error) {
      throw new CantTell(error.message);
    }
  }

  /**
   * After a rescan, whether `record` is really gone from it: { gone: true } when it doesn't have the movie or show any
   * more; { keep: why, copy } when it isn't a deletion (it still has a file, so only a copy went; or it imported,
   * upgraded or renamed it a moment ago); {} when it has it without a file.
   */
  async function askAgain(app, kind, record) {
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
    const [change] = await recentChanges(app, kind, record.id);
    return change ? { keep: describeChange(app, change) } : {};
  }

  /** What it imported, upgraded or renamed in the last minutes (`recentMs`), newest first. */
  async function recentChanges(app, kind, id, query = '') {
    let history;
    try {
      history = await app.get(`${kind.history}${id}${query}`);
    } catch (error) {
      throw new CantTell(`${app.name}'s history can't be read (${error.message})`);
    }
    const records = Array.isArray(history) ? history : (history?.records ?? []);
    const t = now();
    return records
      .filter((r) => t - Date.parse(r.date) < recentMs && isReplacement(r))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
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

  return { findAll, reachable, rescan, episodes, askAgain, recentChanges, describeChange, whyNotRemoved };
}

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
