// System → Tasks: what can be run now, without waiting for its turn.
import { AuthError } from '../auth.mjs';

/** { jobs, library, svc, log, now } → { list(), run(id, user) }. */
export function taskRunner({ jobs, library, svc, log, now }) {
  /** Each one: its name, the job it belongs to (none: always there), and run(), which resolves to its result. */
  const TASKS = {
    'library-pass': {
      name: 'Look for unused languages',
      job: 'tracks',
      run: async () => (jobs.tracks.runNow() ? 'started' : 'already running'),
    },
    subtitles: {
      name: 'Apply Jellyfin’s subtitle language to every user',
      job: 'subtitles',
      run: async () => `${(await jobs.subtitles.runNow()).length} user(s) changed`,
    },
    downloads: {
      name: 'Check the downloads',
      job: 'downloads',
      run: async () => {
        await jobs.downloads.runNow();
        return 'done';
      },
    },
    'jellyfin-library': {
      name: 'Read Jellyfin’s library',
      run: async () => {
        await library.refresh();
        return 'done';
      },
    },
    services: {
      name: 'Read Seerr’s settings (where the apps are)',
      run: async () => ((await svc.refresh()) ? 'changed' : 'no change'),
    },
  };
  // The last run of each: { at, took (ms), result }
  const ran = {};

  return {
    list: () =>
      Object.entries(TASKS).map(([id, { name, job }]) => ({
        id,
        name,
        available: !job || !!jobs[job],
        last: ran[id] ?? null,
      })),

    async run(id, user) {
      if (!Object.hasOwn(TASKS, id)) throw new AuthError(404, 'no such task');
      const { name, job, run } = TASKS[id];
      if (job && !jobs[job]) throw new AuthError(409, 'its feature is off (Settings → Features)');
      const started = now();
      const result = await run().catch((error) => `failed: ${error.message}`);
      ran[id] = { at: new Date(started).toISOString(), took: now() - started, result };
      log(`page: ${user} ran "${name}": ${result}`);
      return ran[id];
    },
  };
}
