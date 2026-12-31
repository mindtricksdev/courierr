// What Janitorr's own folder says (mounted read-only at /janitorr): what it removed, from its log, and how long before
// a deletion it puts it in Leaving Soon, from its settings and its log. Read when it's needed, never written.
//
// Its log is the sure way to know a deletion was its doing. Its Leaving Soon copies say it too (library.mjs), but shows
// without season folders never get one. Without the mount, only the copies tell.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const JANITORR_DIR = '/janitorr';
// Where they are in it, in its usual layouts. Its logs folder alone, as mounted before 3.15, has no settings
const LOGS = ['janitorr.log', 'logs/janitorr.log', 'data/logs/janitorr.log'];
const SETTINGS = ['application.yml', 'config/application.yml'];
// Jellyfin can notice a deletion only at its next library scan
const LATELY = 24 * 3600000;

/**
 * The folders it removed since `from` (ms): { movies: Set of folder names, seasons: Map folder name → Map season → Set
 * of episodes }. A dry run logs the same "Deleting" lines, but never the "Unmonitoring" one that goes with a real
 * removal: before a movie's, after a season's.
 */
export function removedByJanitorr(text, from = 0) {
  const movies = new Set();
  const seasons = new Map();
  let isReal = false;
  let episodes = [];
  for (const line of String(text).split('\n')) {
    const at = Date.parse(line.match(/^\S+/)?.[0]);
    if (!(at >= from)) continue;
    const say = line.slice(line.indexOf(' : ') + 3);
    const movie = say.match(/^Deleting movie \((.+)\), id: \d+/);
    const episode = say.match(/^Deleting (\/.+) - episode (\d+) \(\d+\) of season (\d+)$/);
    const season = say.match(/^Unmonitoring .+ - season (\d+)$/);
    if (movie) {
      if (isReal) movies.add(base(movie[1]));
      isReal = false;
    } else if (episode) {
      episodes.push({ folder: base(episode[1]), episode: Number(episode[2]), season: Number(episode[3]) });
    } else if (season) {
      for (const e of episodes.filter((x) => x.season === Number(season[1]))) {
        if (!seasons.has(e.folder)) seasons.set(e.folder, new Map());
        const show = seasons.get(e.folder);
        show.set(e.season, (show.get(e.season) ?? new Set()).add(e.episode));
      }
      episodes = [];
    } else if (say.startsWith('Unmonitoring ')) isReal = true;
  }
  return { movies, seasons };
}

const base = (path) => path.replace(/\/+$/, '').split('/').pop();

/**
 * { movie(path of its file), season(path of its show, n), episode(path of its show, n, e) }: whether Janitorr removed
 * it lately. hasLog(): whether its log is there to say so.
 */
export function janitorrLog(dir = JANITORR_DIR, now = () => Date.now()) {
  // Not mounted, or not ours to read: its Leaving Soon copies alone tell
  const read = () => removedByJanitorr(logText(dir) ?? '', now() - LATELY);
  const show = (path) => read().seasons.get(base(path ?? ''));
  return {
    hasLog: () => logText(dir) !== null,
    movie: (path) => read().movies.has((path ?? '').split('/').at(-2)),
    season: (path, n) => !!show(path)?.has(n),
    episode: (path, n, e) => !!show(path)?.get(n)?.has(e),
  };
}

/** Its log's text now, or null. */
function logText(dir) {
  for (const file of LOGS) {
    try {
      return readFileSync(join(dir, file), 'utf8');
    } catch {
      // Not there
    }
  }
  return null;
}

// ---- when what's in Leaving Soon goes

const DAY = 86400000;
/** Its runs are at most this far apart when each day's are there (a daily one isn't to the second). */
const DAILY = 25 * 3600000;
/** A log a day, those before today's compressed ("janitorr.log.2026-12-30.0.gz"): the days read. */
const DAYS_BEFORE = 2;

/** A line with a key, maybe a list's item, and its value: "quoted", 'quoted' or plain. */
const KEY_LINE = /^(\s*)(-\s+)?["']?([\w.-]+)["']?\s*:(?=\s|$)\s*(?:"([^"]*)"|'([^']*)'|([^\s#].*?|))(?:\s+#.*|\s*)$/;
/** One with a list's item that's only a value. */
const ITEM_LINE = /^\s*-\s+(?!.*:\s)(?:"[^"]*"|'[^']*'|[^\s"'{[&*!|>?#-][^#]*)(?:#.*)?$/;
/** A value that isn't only text: { a: b }, a list with one in it, an anchor, an alias, a tag, one of several lines. */
const NOT_TEXT = /^(?:["'{&*!|>]|\[.*[{&*!])/;
const DRY_RUN = /^\s+["']?dry-?run["']?\s*:\s*["']?(\w+)/im;
/** The settings an empty value says nothing sure about. */
const NEEDS_VALUE = ['application.leavingsoon', 'application.leavingsoonthresholdoffsetpercent'];

/**
 * Its application.yml's settings, each by its whole path, the names as Spring compares them (leaving-soon and
 * leavingSoon are both leavingsoon): { 'application.leavingsoon': '14d', 'application.mediadeletion.movieexpiration.5':
 * '15d', 'application.tagbaseddeletion.schedules.0.tag': 'demo' }. Only what's written as in its own template, a key
 * per line: {} when anything of `application` is written in another way, as it could change the rest.
 */
function settingsIn(text) {
  const found = {};
  // The keys the line is under, the outermost first (after the file itself)
  const above = [{ indent: -1, path: '', items: 0 }];
  const top = () => above.at(-1);
  const isOurs = (path) => /^application(\.|$)/.test(path);
  for (const line of String(text).split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line) || (/^---\s*$/.test(line) && above.length === 1)) continue;
    const m = line.match(KEY_LINE);
    if (!m) {
      const isTheirs = /^\s/.test(line) && !isOurs(above[1]?.path ?? '');
      if (isTheirs || ITEM_LINE.test(line)) continue;
      return {};
    }
    const [, spaces, dash = '', name] = m;
    if (dash) {
      // (a list may start right under its key, at the same indent)
      while (top().indent > spaces.length || (top().indent === spaces.length && top().isItem)) above.pop();
      above.push({ indent: spaces.length, path: `${top().path}${top().items++}.`, items: 0, isItem: true });
    }
    const indent = spaces.length + dash.length;
    while (top().indent >= indent) above.pop();
    const path = `${top().path}${name.replace(/[-_]/g, '').toLowerCase()}`;
    const value = m[4] ?? m[5] ?? m[6];
    const isPlain = m[6] !== undefined;
    if (isOurs(path) && ((isPlain && NOT_TEXT.test(value)) || path in found)) return {};
    if (!value && NEEDS_VALUE.includes(path)) return {};
    if (value) found[path] = value;
    above.push({ indent, path: `${path}.`, items: 0 });
  }
  return found;
}

/** What's under a path: [[the rest of it, value]]. */
const under = (settings, path) =>
  Object.entries(settings).flatMap(([key, value]) => (key.startsWith(path) ? [[key.slice(path.length), value]] : []));

/** A yes or no as Spring reads it. */
const isYes = (value) => /^(true|on|yes|1)$/i.test(value);
const isNo = (value) => /^(false|off|no|0)$/i.test(value);

/** Whole days in a duration as Spring reads it, "14d", "336h", "P14D" or "PT336H"; null: written in another way. */
function wholeDays(duration) {
  const m = duration.match(/^\+?(?:(\d+)d|(\d+)h|P(\d+)D|PT(\d+)H)$/i);
  return m && Number(m[1] ?? m[3] ?? Math.floor((m[2] ?? m[4]) / 24));
}

/**
 * How long before its deletion Janitorr puts something in Leaving Soon (ms), from the text of its application.yml: its
 * `leaving-soon`, 14 days when it isn't there. null when that isn't sure: with a threshold offset it also shows what's
 * only deleted once the disk is fuller, on no known day.
 */
export function leavingAhead(text) {
  const settings = settingsIn(text);
  if (!under(settings, 'application.').length) return null;
  if (Number(settings['application.leavingsoonthresholdoffsetpercent'] ?? 0) !== 0) return null;
  const days = wholeDays(settings['application.leavingsoon'] ?? '14d');
  return days ? days * DAY : null;
}

/** The free space (%) at each of its runs, as its log says: [{ at (ms), free }], the oldest first. */
export function freeSpaceIn(text) {
  const runs = [];
  for (const line of String(text).split('\n')) {
    const m = line.match(/^(\S+).* : Free disk space: ([\d.]+)%/);
    if (m) runs.push({ at: Date.parse(m[1]), free: Number(m[2]) });
  }
  return runs;
}

/** freeSpaceIn() of its log, today's and those of the days before. */
function runsIn(dir) {
  for (const file of LOGS) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    const older = readdirSync(dirname(path)).filter((f) => f.startsWith(`${basename(path)}.`) && f.endsWith('.gz'));
    const texts = older
      .toSorted()
      .slice(-DAYS_BEFORE)
      .map((f) => gunzipSync(readFileSync(join(dirname(path), f))));
    return [...texts, readFileSync(path)].flatMap(freeSpaceIn);
  }
  return [];
}

/**
 * Whether Janitorr ran every day, by the same rules, since a day before `since`: what entered Leaving Soon then did as
 * its day came. When the disk passes one of its levels (or the days are changed) a shorter time counts from that moment,
 * and after a pause it finds what should have entered days ago: what enters then has any part of its days left.
 */
function isSteady({ settings, changedAt, runs, isMovie, since }) {
  if (changedAt > since - DAY) return false;
  const levels = under(settings, `application.mediadeletion.${isMovie ? 'movie' : 'season'}expiration.`)
    .map(([percent]) => Number(percent))
    .sort((a, b) => a - b);
  const before = runs.findLastIndex((r) => r.at <= since - DAY);
  if (!levels.length || before < 0) return false;
  const these = runs.slice(before);
  const levelAt = ({ free }) => levels.find((percent) => free < percent);
  return new Set(these.map(levelAt)).size === 1 && these.every((r, i) => !i || r.at - these[i - 1].at <= DAILY);
}

/**
 * The tags its tag-based deletion goes by, each with a time of its own (shorter than the days ahead, maybe); null: it
 * goes by some, which aren't known.
 */
function tagsIn(settings) {
  const rules = under(settings, 'application.tagbaseddeletion.');
  if (isNo(settings['application.tagbaseddeletion.enabled'])) return [];
  const schedules = rules.filter(([path]) => path.startsWith('schedules.'));
  const tags = schedules.filter(([path]) => path.endsWith('.tag')).map(([, tag]) => tag.toLowerCase());
  return schedules.length && !tags.length ? null : tags;
}

/** Whether the disk is still too empty for what's tagged to be deleted (it's in Leaving Soon all the same). */
function isTagIdle({ settings, runs }) {
  if (isNo(settings['filesystem.access'])) return false;
  const least = Number(settings['application.tagbaseddeletion.minimumfreediskpercent'] ?? 20);
  return !runs.length || !(runs.at(-1).free <= least);
}

/**
 * { dir, arrs() (every Radarr and Sonarr), log } → ahead(items), read again each time. items: [{ isMovie, since (when
 * it entered Leaving Soon, ms) }]. Resolves to { ms (leavingAhead()), isExact (they all go that long after, else
 * within it) }; { never: true }: it only rehearses (dry-run); null: it isn't known (the log says why its settings can't
 * be read).
 */
export function janitorrAhead({ dir = JANITORR_DIR, arrs = () => [], log = () => {} }) {
  let saidDry = false;

  /** Its application.yml, or null. */
  function read() {
    let why = `no ${SETTINGS[0]} in ${dir}`;
    for (const file of SETTINGS.map((name) => join(dir, name))) {
      try {
        return { text: readFileSync(file, 'utf8'), changedAt: statSync(file).mtimeMs };
      } catch (error) {
        if (error.code !== 'ENOENT') why = `${file} can't be read (${error.code})`;
      }
    }
    log(`leaving soon: can't say when, ${why}`);
    return null;
  }

  function readRuns() {
    try {
      return runsIn(dir);
    } catch (error) {
      log(`leaving soon: Janitorr's log can't be read (${error.message})`);
      return [];
    }
  }

  /** Whether a movie or a show has one of these tags; when an app doesn't say, it may. */
  async function isTagged(tags) {
    if (!tags) return true;
    if (!tags.length) return false;
    try {
      const all = (await Promise.all(arrs().map((app) => app.get('/api/v3/tag/detail')))).flat();
      return all.some((t) => tags.includes(t?.label?.toLowerCase()) && (t.movieIds ?? t.seriesIds ?? []).length);
    } catch {
      return true;
    }
  }

  return async function ahead(items) {
    const file = read();
    if (!file) return null;
    const settings = settingsIn(file.text);
    // (on a line of its own it's sure, even when settingsIn() can't read the rest)
    const isDry = isYes(settings['application.dryrun'] ?? file.text.match(DRY_RUN)?.[1]);
    if (isDry && !saidDry) log("leaving soon: Janitorr's dry-run is on, it deletes nothing: not told");
    saidDry = isDry;
    if (isDry) return { never: true };
    const ms = leavingAhead(file.text);
    if (!ms) return null;
    const runs = readRuns();
    const { changedAt } = file;
    const isMaybeTagged = await isTagged(tagsIn(settings));
    if (isMaybeTagged && isTagIdle({ settings, runs })) return null;
    const isExact = !isMaybeTagged && items.every((item) => isSteady({ settings, changedAt, runs, ...item }));
    return { ms, isExact };
  };
}
