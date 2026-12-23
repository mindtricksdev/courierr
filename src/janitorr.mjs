// What Janitorr says it removed, from its own log (its logs folder mounted read-only at /janitorr): the sure way to know
// a deletion was its doing. Its Leaving Soon copies say it too (library.mjs), but shows without season folders never get
// one. Without the mount, only the copies tell. Read when something is deleted, never written.
import { readFileSync } from 'node:fs';

export const JANITORR_LOGS = ['/janitorr/janitorr.log', '/janitorr/logs/janitorr.log'];
// Jellyfin can notice a deletion only at its next library scan
const LATELY = 24 * 3600000;

/**
 * The folders it removed since `from` (ms): { movies: Set of folder names, seasons: Map folder name → Map season → Set of
 * episodes }. A dry run logs the same "Deleting" lines, but never the "Unmonitoring" one that goes with a real removal:
 * before a movie's, after a season's.
 */
export function removedByJanitorr(text, from = 0) {
  const movies = new Set();
  const seasons = new Map();
  let unmonitored = false;
  let episodes = [];
  for (const line of String(text).split('\n')) {
    const at = Date.parse(line.match(/^\S+/)?.[0]);
    if (!(at >= from)) continue;
    const say = line.slice(line.indexOf(' : ') + 3);
    const movie = say.match(/^Deleting movie \((.+)\), id: \d+/);
    const episode = say.match(/^Deleting (\/.+) - episode (\d+) \(\d+\) of season (\d+)$/);
    const season = say.match(/^Unmonitoring .+ - season (\d+)$/);
    if (movie) {
      if (unmonitored) movies.add(base(movie[1]));
      unmonitored = false;
    } else if (episode) {
      episodes.push({ folder: base(episode[1]), episode: Number(episode[2]), season: Number(episode[3]) });
    } else if (season) {
      for (const e of episodes.filter((x) => x.season === Number(season[1]))) {
        if (!seasons.has(e.folder)) seasons.set(e.folder, new Map());
        const show = seasons.get(e.folder);
        show.set(e.season, (show.get(e.season) ?? new Set()).add(e.episode));
      }
      episodes = [];
    } else if (say.startsWith('Unmonitoring ')) unmonitored = true;
  }
  return { movies, seasons };
}
const base = (path) => path.replace(/\/+$/, '').split('/').pop();

/** { movie(path of its file), season(path of its show, n), episode(path of its show, n, e) }: whether Janitorr removed it lately. */
export function janitorrLog(files = JANITORR_LOGS, now = () => Date.now()) {
  const read = () => {
    for (const file of files) {
      try {
        return removedByJanitorr(readFileSync(file, 'utf8'), now() - LATELY);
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
