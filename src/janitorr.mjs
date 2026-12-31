// What Janitorr's own folder says (mounted read-only at /janitorr): what it removed, from its log, and how long before
// a deletion it puts it in Leaving Soon, from its settings. Read when it's needed, never written.
//
// Its log is the sure way to know a deletion was its doing. Its Leaving Soon copies say it too (library.mjs), but shows
// without season folders never get one. Without the mount, only the copies tell.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
 * it lately.
 */
export function janitorrLog(dir = JANITORR_DIR, now = () => Date.now()) {
  const read = () => {
    for (const file of LOGS) {
      try {
        return removedByJanitorr(readFileSync(join(dir, file), 'utf8'), now() - LATELY);
      } catch {
        // Not mounted, or not ours to read: its Leaving Soon copies alone tell
      }
    }
    return { movies: new Set(), seasons: new Map() };
  };
  const show = (path) => read().seasons.get(base(path ?? ''));
  return {
    movie: (path) => read().movies.has((path ?? '').split('/').at(-2)),
    season: (path, n) => !!show(path)?.has(n),
    episode: (path, n, e) => !!show(path)?.get(n)?.has(e),
  };
}

/**
 * The settings right under `application:`, their names as Spring compares them (leaving-soon and leavingSoon are both
 * leavingsoon); null: there's no such section.
 */
function applicationSettings(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .filter((line) => /^\s*[^\s#]/.test(line));
  const start = lines.findIndex((line) => /^["']?application["']?\s*:\s*(#.*)?$/.test(line));
  if (start < 0) return null;
  const length = lines.slice(start + 1).findIndex((line) => /^\S/.test(line));
  const mine = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length);
  const indent = mine[0]?.match(/^\s+/)[0];
  const found = {};
  for (const line of mine) {
    const m = line.match(/^(\s+)["']?([\w-]+)["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|([^#]*?))\s*(#.*)?$/);
    if (m?.[1] === indent) found[m[2].replace(/[-_]/g, '').toLowerCase()] = m[3] ?? m[4] ?? m[5];
  }
  return found;
}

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
  const own = applicationSettings(text);
  if (!own || Number(own.leavingsoonthresholdoffsetpercent ?? 0) !== 0) return null;
  const days = wholeDays(own.leavingsoon ?? '14d');
  return days ? days * 86400000 : null;
}

/** () → leavingAhead() of its settings as they are now; null: they aren't there, or can't be read (the log says so). */
export const janitorrAhead =
  (dir = JANITORR_DIR, log = () => {}) =>
  () => {
    let why = `no ${SETTINGS[0]} in ${dir}`;
    for (const file of SETTINGS.map((name) => join(dir, name))) {
      try {
        return leavingAhead(readFileSync(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') why = `${file} can't be read (${error.code})`;
      }
    }
    log(`leaving soon: can't say when, ${why}`);
    return null;
  };
