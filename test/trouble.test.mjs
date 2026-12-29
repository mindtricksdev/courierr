import test from 'node:test';
import assert from 'node:assert/strict';
import { trouble, together, rounds } from '../src/trouble.mjs';
import { statusFile } from '../src/status.mjs';
import { subtitlePreference } from '../src/subtitles.mjs';
import { trimmer } from '../src/tracks.mjs';
import { api } from '../src/api.mjs';

const MINUTE = 60000;
const refused = (name = 'Bazarr') => Object.assign(new Error(`${name} doesn't answer (ECONNREFUSED)`), { status: 0 });

test('trouble: an app not answering is said once, after 5 minutes; back before that, nothing is said; a refused key at once', () => {
  let t = 0;
  const logs = [];
  const w = trouble({ name: 'subtitles', log: (l) => logs.push(l), now: () => t });
  assert.equal(w.failed(refused()), true);
  assert.deepEqual([w.problem(), w.failing(), w.retryIn()], [null, true, 30000]);
  t = 2 * MINUTE;
  w.ok();
  assert.deepEqual([logs, w.failing()], [[], false], 'it was only starting');

  assert.equal(w.failed(refused()), true);
  t = 6 * MINUTE;
  assert.equal(w.failed(refused()), true, '4 minutes');
  t = 7 * MINUTE;
  assert.equal(w.failed(refused()), false);
  w.failed(refused());
  assert.deepEqual(logs, ["subtitles: Bazarr doesn't answer (ECONNREFUSED)"]);
  assert.deepEqual([w.problem(), w.retryIn()], ["Bazarr doesn't answer (ECONNREFUSED)", 10 * MINUTE]);
  w.ok();
  assert.equal(logs.at(-1), 'subtitles: works again');

  w.failed(Object.assign(new Error('Bazarr GET /api: 401'), { status: 401 }));
  assert.equal(logs.at(-1), 'subtitles: Bazarr GET /api: 401');
});

test('trouble: several apps are away together only when every one of them is', () => {
  const w = () => trouble({ name: 'x', log: () => {}, now: () => 0 });
  assert.equal(
    w().failed(
      together([
        { error: 'a', status: 0 },
        { error: 'b', status: 503 },
      ]),
    ),
    true,
  );
  assert.equal(
    w().failed(
      together([
        { error: 'a', status: 0 },
        { error: 'b', status: 401 },
      ]),
    ),
    false,
  );
  assert.equal(together([{ error: 'a' }, { error: 'b' }]).message, 'a; b');
});

test('rounds: a failed round is tried again in 30 seconds, a good one after its usual wait; none after a stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  let up = false;
  let runs = 0;
  const logs = [];
  const job = rounds({
    name: 'job',
    run: async () => {
      runs++;
      if (!up) throw refused();
    },
    every: 10 * MINUTE,
    log: (l) => logs.push(l),
    now: () => 0,
  });
  job.start();
  await settle();
  up = true;
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(runs, 2);
  t.mock.timers.tick(9 * MINUTE);
  await settle();
  assert.equal(runs, 2);
  t.mock.timers.tick(MINUTE);
  await settle();
  assert.equal(runs, 3);
  job.stop();
  t.mock.timers.tick(60 * MINUTE);
  await settle();
  assert.deepEqual([runs, logs], [3, []]);
});

test('status: Seerr and Jellyfin have 5 minutes to answer after a start; not answering later than that is a problem', () => {
  let t = 1000 * MINUTE;
  const s = statusFile({
    now: () => t,
    parts: () => ({ seerrSetUp: true, seerrPolling: true, seerrOk: 0, libraryOk: 0, mqttDownSince: null }),
  });
  assert.deepEqual(s.body().problems, []);
  t += 6 * MINUTE;
  assert.deepEqual(s.body().problems, ['Seerr not polled lately', "Jellyfin's library not read lately"]);
});

test('jobs: Bazarr not up yet (a real refused connection) is no problem yet, and nothing in the log', async () => {
  const http = api('Bazarr', { base: 'http://127.0.0.1:1', key: 'k' });
  const bazarr = {
    defaultProfile: () => http.get('/x'),
    profiles: () => http.get('/x'),
    languages: () => http.get('/x'),
    assigned: () => http.get('/x'),
  };
  const logs = [];
  const log = (l) => logs.push(l);
  const jobs = [
    subtitlePreference({ jellyfin: {}, bazarr, log }),
    trimmer({ jellyfin: {}, bazarr, notify: async () => {}, log }),
  ];
  for (const j of jobs) j.start();
  await new Promise((r) => setTimeout(r, 200));
  for (const j of jobs) (assert.equal(j.status().problem, null), j.stop());
  assert.deepEqual(logs, []);
});

test("languages: an instance that may be back in a minute is waited for; one that stays away doesn't hold the others' files", async () => {
  let t = 0;
  const logs = [];
  const radarr = { name: 'Radarr', get: async () => [] };
  const sonarr = {
    name: 'Sonarr',
    get: async () => {
      throw refused('Sonarr');
    },
  };
  const bazarr = {
    profiles: async () => [],
    languages: async () => [],
    assigned: async () => ({ series: new Map(), movies: new Map(), byTvdb: new Map(), byImdb: new Map() }),
  };
  const job = trimmer({
    radarr,
    sonarr,
    jellyfin: {},
    bazarr,
    notify: async () => {},
    log: (l) => logs.push(l),
    now: () => t,
  });
  await assert.rejects(job.pass(), /Sonarr doesn't answer/);
  assert.deepEqual([logs, job.status().problem], [[], null]);
  t = 5 * MINUTE;
  await job.pass();
  assert.match(job.status().problem, /^Unused languages: Sonarr couldn't be read/);
  assert.match(logs.join('\n'), /run done/);
});
