// What the page shows and does, as Courierr's JSON API (/api/v1/...): the same data as its status file, the recent
// activity, what each job did, the settings, the logs, and the tasks. Served by web.mjs behind auth.mjs.
//
// This file: the requests. In page/: the connections' answers (connections.mjs), the health list (health.mjs), a newer
// version (latest.mjs), the settings as shown (settings.mjs), what can be filled in (offers.mjs), the Test buttons
// (tests.mjs), the tasks (tasks.mjs) and the first start (setup.mjs).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { authGate, AuthError, LOCAL } from './auth.mjs';
import { VERSION } from './config.mjs';
import { sendTo } from './notifiers.mjs';
import { connectionChecks } from './page/connections.mjs';
import { healthList } from './page/health.mjs';
import { latestVersion, newer } from './page/latest.mjs';
import { connectionOffers } from './page/offers.mjs';
import { settingsView } from './page/settings.mjs';
import { firstSetup } from './page/setup.mjs';
import { taskRunner } from './page/tasks.mjs';
import { TESTS, testGiven } from './page/tests.mjs';
import { cleanConnection } from './settings/clean.mjs';
import { filesView } from './tracks/words.mjs';
import { webServer } from './web.mjs';

/**
 * A visitor let in for being local may look, and change what the jobs do; but not where Courierr connects (it would send
 * its keys there, and sign people in by it), nor who gets in.
 */
function needsSignIn(user, to) {
  if (user === LOCAL) throw new AuthError(403, `Sign in to ${to}`);
}

/** What a bad value says, shown on the page (400) instead of being a failure of Courierr's. */
async function orBadRequest(fn) {
  try {
    return await fn();
  } catch (error) {
    throw new AuthError(400, error.message);
  }
}

const heldDeletions = (ids) => `${ids ? ids.length : 'every'} held deletion${ids?.length === 1 ? '' : 's'}`;

/**
 * The parts it shows come from app.mjs; `status()`: the status file's content, or null; `port`: where the page is
 * served (null: nowhere, for the tests); `find()`: discover.mjs's.
 */
export function pageApi({
  cfg,
  store,
  svc,
  mqtt,
  bazarr,
  hasBazarr = () => !!bazarr,
  client = () => null,
  deletions = null,
  jobs,
  journal,
  box,
  status,
  library,
  port,
  log,
  now = () => Date.now(),
  fetchImpl = fetch,
  find,
}) {
  const general = () => store.get().general;
  const has = { bazarr: hasBazarr, downloadClient: () => !!client() };
  const gate = authGate({
    jellyfin: () => svc.current().jellyfin,
    apiKey: () => store.apiKey(),
    localOk: () => general().authRequired === 'disabledForLocalAddresses',
    log,
    now,
    fetchImpl,
  });

  const checks = connectionChecks({ store, svc, mqtt, bazarr, hasBazarr, client, now });
  const latest = latestVersion({ wanted: () => general().checkUpdates, now, fetchImpl });
  const health = healthList({
    store,
    status,
    connections: checks.list,
    box,
    jobs,
    deletions,
    mqtt,
    has,
    trackFiles,
    latest,
  });
  const settings = settingsView({ cfg, store, svc, mqtt, port, has });
  const offers = connectionOffers({ store, svc, find });
  const tasks = taskRunner({ jobs, library, svc, log, now });
  const setup = firstSetup({ store, svc, gate, find, log });

  const jobStatus = (name) => jobs[name]?.status() ?? null;

  /** What was trimmed and skipped: remembered (tracks.json) even while the feature is off. */
  function trackFiles() {
    if (jobs.tracks) return jobs.tracks.files();
    try {
      return filesView(JSON.parse(readFileSync(join(cfg.dataDir, 'tracks.json'), 'utf8')));
    } catch {
      return filesView({});
    }
  }

  const api = {
    // ---- what it shows

    // (`fresh`: the connections as they are now, not as they were a moment ago)
    'GET /api/v1/status': async ({ query }) => {
      const connections = await checks.list({ isFresh: query.has('fresh') });
      const version = latest();
      return {
        version: VERSION,
        latest: version,
        updateAvailable: !!version && newer(version, VERSION),
        time: new Date(now()).toISOString(),
        connections,
        health: await health(),
        status: status(),
        features: store.get().features,
        jobs: {
          tracks: jobStatus('tracks'),
          subtitles: jobStatus('subtitles'),
          downloads: jobStatus('downloads'),
        },
      };
    },

    'GET /api/v1/activity': ({ query }) => journal.list(Math.min(500, Number(query.get('limit')) || 100)),

    'GET /api/v1/library': () => ({ ...trackFiles(), pass: jobStatus('tracks'), on: !!jobs.tracks }),

    'GET /api/v1/downloads': () => ({
      on: !!jobs.downloads,
      ...(jobs.downloads?.decisions() ?? { at: null, torrents: [] }),
      status: jobStatus('downloads'),
      history: journal
        .list(500)
        .filter((e) => e.kind === 'downloads')
        .slice(0, 50),
    }),

    // But the line with the setup token: it's for who runs the container, not for any visitor from a local address
    'GET /api/v1/logs': ({ query }) => {
      const token = setup.token();
      const lines = journal.lines(query.get('filter') ?? '', 500);
      return token ? lines.filter((l) => !l.text.includes(token)) : lines;
    },

    // ---- the settings

    'GET /api/v1/settings': ({ user }) => settings(user),

    'PUT /api/v1/settings': async ({ body, user }) => {
      const guarded = await orBadRequest(() => store.guardedIn(body));
      if (guarded.length) needsSignIn(user, `change ${guarded.join(' and ')}`);
      await orBadRequest(async () => {
        // A new Seerr must answer first: everything (signing in included) is found through it
        if (body && 'seerr' in body) {
          const next = store.candidate('seerr', body.seerr);
          if (JSON.stringify(next) !== JSON.stringify(store.connections().seerr)) await TESTS.seerr(next);
        }
        store.save(body);
      });
      checks.forget();
      log(`page: settings saved by ${user}`);
      return settings(user);
    },

    'POST /api/v1/settings/:name': ({ name, user }) => {
      if (name !== 'apikey') throw new AuthError(404, 'not found');
      needsSignIn(user, 'make a new API key');
      store.regenerateKey();
      log(`page: ${user} made a new API key`);
      return settings(user);
    },

    'GET /api/v1/connections/found': () => offers(),

    'POST /api/v1/connections/test': ({ body, user }) => {
      // It connects where it's told
      needsSignIn(user, 'test a connection');
      return testGiven(store, body.kind, body.value);
    },

    'POST /api/v1/notifications/test': ({ body, user }) => {
      needsSignIn(user, 'test a connection');
      return orBadRequest(async () => {
        const saved = store.get().notifications.find((c) => c.id === body.connection?.id);
        const connection = cleanConnection(body.connection ?? {}, saved);
        await sendTo(connection, {
          title: 'Courierr test',
          message: `This is a test from Courierr ${VERSION}: ${connection.name} works.`,
          data: { tag: 'courierr_test', group: 'courierr', channel: 'Media library', color: '#14b8a6' },
        });
        return { ok: true, message: `Sent to ${connection.name}` };
      });
    },

    // ---- the deletions that wait for a yes (`ids`: some of them; none given: all)

    'GET /api/v1/deletions/held': () => deletions?.heldList() ?? [],

    'POST /api/v1/deletions/confirm': async ({ body, user }) => {
      needsSignIn(user, 'confirm deletions');
      const ids = Array.isArray(body.ids) ? body.ids : null;
      log(`page: ${user} confirmed ${heldDeletions(ids)}`);
      const results = await deletions.confirm(ids);
      return { held: deletions.heldList(), said: results.map((r) => r?.note.message).filter(Boolean) };
    },

    'POST /api/v1/deletions/dismiss': ({ body, user }) => {
      const ids = Array.isArray(body.ids) ? body.ids : null;
      log(`page: ${user} dismissed ${heldDeletions(ids)}: nothing removed`);
      deletions.dismiss(ids);
      return deletions.heldList();
    },

    // ---- the tasks

    'GET /api/v1/tasks': () => tasks.list(),
    'POST /api/v1/tasks/:name': ({ name, user }) => tasks.run(name, user),
  };

  const server =
    port == null
      ? null
      : webServer({
          port,
          gate,
          api,
          open: setup.api,
          authInfo: () => ({ setup: setup.isOpen() }),
          log,
          frameFrom: () => general().frameFrom,
        });
  let bound = null;

  return {
    api,
    find,
    /** Whether a connection works, as given (auto.mjs). */
    test: (kind, connection) => TESTS[kind](connection),
    setupToken: setup.token,
    setupNotice: setup.notice,
    /** Serves the page; resolves to its port. */
    async listen() {
      bound = (await server?.listen()) ?? null;
      return bound;
    },
    port: () => bound,
    close: async () => server?.close(),
  };
}
