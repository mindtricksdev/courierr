// What the page shows and does, as Courierr's JSON API (/api/v1/...): the same data as its status file, the recent
// activity, what each job did, the settings, the logs, and the tasks. Served by web.mjs behind auth.mjs.
//
// The first start: with Seerr's config folder mounted, Courierr connects by itself (auto.mjs) and there's only the
// sign-in. Without it nobody can sign in yet (Jellyfin, which checks the password, is found through Seerr): the page
// offers a setup that asks for a one-time setup token, printed in Courierr's log (`docker logs courierr`): only someone
// who runs the container can read it, whatever address they come from. The setup can only save connections, and closes
// for good once Seerr answers with a Jellyfin server; from then on, sign in.
import { readFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { authGate, AuthError, LOCAL } from './auth.mjs';
import { webServer } from './web.mjs';
import { FEATURES, cleanConnection } from './settings.mjs';
import { CLIENTS, downloadClient, fromArr } from './downloadclient.mjs';
import { NOTIFIERS, sendTo } from './notifiers.mjs';
import { VERSION } from './config.mjs';
import { api as appApi } from './api.mjs';
import { bazarrApi } from './bazarr.mjs';
import { mqttProbe, REFUSED } from './mqtt.mjs';
import { CAP } from './deletion.mjs';
import { plainReason } from './tracks.mjs';

const CHECK_MS = 30000;
const UPDATE_MS = 6 * 3600000;
const REPO = 'mindtricksdev/courierr';

/** 2.10.0 > 2.9.3. */
export const newer = (a, b) => {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

export function pageApi({ cfg, store, svc, mqtt, bazarr, hasBazarr = () => !!bazarr, client = () => null, deletions = null, jobs, journal, box, status, library, port, log, now = () => Date.now(), fetchImpl = fetch, find }) {
  const gate = authGate({ jellyfin: () => svc.current().jellyfin, apiKey: () => store.apiKey(), localOk: () => store.get().general.authRequired === 'disabledForLocalAddresses', log, now, fetchImpl });

  // ---- the apps' health, asked at most every 30 s
  let checked = { at: 0, list: [] };
  let checking = null;
  async function connections() {
    if (now() - checked.at < CHECK_MS) return checked.list;
    if (checking) return checking;
    const ask = async (name, configured, read, where) => {
      if (!configured) return { name, configured: false, ok: null, detail: 'not set up' };
      try {
        const version = await read();
        return { name, configured: true, ok: true, version: version ?? undefined, where };
      } catch (error) {
        return { name, configured: true, ok: false, detail: error.message, where };
      }
    };
    const cur = svc.current();
    const c = store.connections();
    const arrs = (kind, list) => {
      let l = [];
      try {
        l = list();
      } catch {
        // Seerr's settings not read yet: not set up
      }
      if (!l.length) return [ask(kind, false)];
      return l.map((app) => ask(app.name, true, async () => (await app.get('/api/v3/system/status'))?.version, app.base).then((r) => ({ ...r, fromSeerr: true, ...(app.is4k ? { is4k: true } : {}) })));
    };
    checking = Promise.all([
      ask('Seerr', !!c.seerr, async () => (await svc.seerr.get('/api/v1/status'))?.version, c.seerr?.url),
      ask('Jellyfin', !!cur.jellyfin, async () => (await svc.jellyfin.get('/System/Info'))?.Version, cur.jellyfin?.base),
      // Each Sonarr and Radarr instance Seerr knows (a 4K one too), on its own row
      ...arrs('Sonarr', svc.sonarrs),
      ...arrs('Radarr', svc.radarrs),
      ask('Bazarr', hasBazarr(), async () => (await bazarr.get('/api/system/status'))?.data?.bazarr_version, c.bazarr?.url),
      ask(client()?.name ?? 'Download client', !!client(), async () => String(await client().test()), c.downloadClient ? new URL(c.downloadClient.url).host : undefined),
      ask('MQTT', mqtt.configured(), async () => {
        if (!mqtt.connected()) throw new Error('not connected to the broker');
      }, c.mqtt ? `${c.mqtt.host}:${c.mqtt.port}` : undefined),
    ]).then((list) => ((checked = { at: now(), list }), list)).finally(() => (checking = null));
    return checking;
  }

  // ---- a newer release (GitHub's tags), asked every 6 hours
  let update = { at: 0, latest: null };
  async function latest() {
    // Settings → General can turn the check off (it asks api.github.com)
    if (!store.get().general.checkUpdates) return null;
    if (now() - update.at < UPDATE_MS) return update.latest;
    update.at = now();
    try {
      const r = await fetchImpl(`https://api.github.com/repos/${REPO}/tags?per_page=30`, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(10000) });
      const tags = r.ok ? (await r.json()).map((t) => t.name.replace(/^v/, '')).filter((v) => /^\d+\.\d+\.\d+$/.test(v)) : [];
      update.latest = tags.reduce((a, b) => (!a || newer(b, a) ? b : a), null);
    } catch {
      // Unknown: asked again later
    }
    return update.latest;
  }

  /** What the jobs remember even while they're off (their files in /config). */
  const saved = (name) => {
    try {
      return JSON.parse(readFileSync(join(cfg.dataDir, name), 'utf8'));
    } catch {
      return null;
    }
  };

  /** System → Status's health list: what needs a look, in words. */
  async function health() {
    const out = [];
    const s = status();
    for (const p of s?.problems ?? []) out.push({ level: 'error', source: 'Courierr', message: p });
    for (const c of await connections()) if (c.configured && !c.ok) out.push({ level: 'error', source: c.name, message: `${c.name}: ${c.detail}` });
    for (const [id, why] of box.failing()) {
      const c = store.get().notifications.find((x) => x.id === id);
      if (c?.enabled) out.push({ level: 'warning', source: 'Notifications', message: `${why}` });
    }
    const f = store.get().features;
    for (const [k, def] of Object.entries(FEATURES)) {
      if (f[k] && def.needs === 'bazarr' && !hasBazarr()) out.push({ level: 'warning', source: 'Settings', message: `${def.label} is on, but Bazarr isn't set up (Settings → Connections)` });
      if (f[k] && def.needs === 'downloadClient' && !client()) out.push({ level: 'warning', source: 'Settings', message: `${def.label} is on, but no download client is set up (Settings → Connections)` });
    }
    if ((f.notifications || f.haSensors) && !mqtt.configured() && !store.get().notifications.some((c) => c.enabled)) out.push({ level: 'warning', source: 'Notifications', message: 'Notifications have nowhere to go: add one in Settings → Notifications, or an MQTT broker' });
    const failed = (jobs.tracks?.files() ?? { failed: Object.entries(saved('tracks.json')?.failed ?? {}) }).failed.length;
    if (failed) out.push({ level: 'warning', source: 'Unused languages', message: `${failed} file${failed > 1 ? 's were' : ' was'} skipped (Library)` });
    const never = (jobs.downloads?.decisions().torrents ?? []).filter((d) => d.action === 'report');
    if (never.length) out.push({ level: 'warning', source: 'Downloads', message: `${never.length} download${never.length > 1 ? 's were' : ' was'} never imported (Downloads)` });
    const held = deletions?.heldList() ?? [];
    if (!store.connections().seerr) out.unshift({ level: 'error', source: 'Settings', message: "Seerr isn't set up (Settings → Connections)" });
    if (held.length) out.push({ level: 'error', source: 'Deletions', message: `${held.length} deletion${held.length > 1 ? 's wait' : ' waits'} for you to confirm (Activity)` });
    const l = await latest();
    if (l && newer(l, VERSION)) out.push({ level: 'notice', source: 'Update', message: `Courierr ${l} is available (this is ${VERSION})` });
    return out;
  }

  // ---- tasks (System → Tasks)
  const ran = {};
  const TASKS = {
    'library-pass': { name: 'Look for unused languages', job: 'tracks', run: () => (jobs.tracks.runNow() ? 'started' : 'already running') },
    'subtitles': { name: 'Apply Jellyfin’s subtitle language to every user', job: 'subtitles', run: async () => `${(await jobs.subtitles.runNow()).length} user(s) changed` },
    'downloads': { name: 'Check the downloads', job: 'downloads', run: async () => (await jobs.downloads.runNow(), 'done') },
    'jellyfin-library': { name: 'Read Jellyfin’s library', run: async () => (await library.refresh(), 'done') },
    'services': { name: 'Read Seerr’s settings (where the apps are)', run: async () => ((await svc.refresh()) ? 'changed' : 'no change') },
  };

  const libraryView = () => {
    const files = jobs.tracks?.files() ?? (() => {
      const t = saved('tracks.json') ?? {};
      return { trimmed: Object.entries(t.files ?? {}).map(([path, x]) => ({ path, ...x })), failed: Object.entries(t.failed ?? {}).map(([path, x]) => ({ path, title: x.title, kind: x.kind, instance: x.instance, at: x.at, why: x.why, reason: x.reason ?? plainReason(x.why ?? '') })) };
    })();
    return { ...files, pass: jobs.tracks?.status() ?? null, on: !!jobs.tracks };
  };

  // The API key is shown to a signed-in administrator only: never to a visitor let in for being local
  const settingsView = (user = null) => ({
    ...store.view(),
    featureInfo: Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, { label: f.label, help: f.help, destructive: !!f.destructive, available: f.needs === 'bazarr' ? hasBazarr() : f.needs === 'downloadClient' ? !!client() : true, needs: f.needs ?? null }])),
    clientTypes: CLIENTS,
    notifierTypes: Object.fromEntries(Object.entries(NOTIFIERS).map(([k, n]) => [k, { label: n.label, fields: n.fields.map(({ name, label, secret, required, placeholder }) => ({ name, label, secret: !!secret, required: !!required, placeholder })) }])),
    general: { ...store.view().general, apiKey: user && user !== LOCAL ? store.apiKey() : null, logs: cfg.dataDir ? join(cfg.dataDir, 'logs') : null, port, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, seerrFoundUrl: svc.current().main?.applicationUrl || '', jellyfinFoundUrl: svc.current().jellyfin?.externalHostname || '', dataDir: cfg.dataDir, mqtt: mqtt.configured() },
  });

  // ---- Test buttons: does this connection work, as it would be saved (a masked secret: the saved one, same address only)
  async function testSeerr(c) {
    if (!c) throw new Error('Seerr: its URL and API key are needed');
    const seerr = appApi('Seerr', { base: c.url, key: c.key }, { timeout: 15000 });
    const status = await seerr.get('/api/v1/status').catch(() => null);
    let jellyfin;
    try {
      jellyfin = await seerr.get('/api/v1/settings/jellyfin');
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw new Error('Seerr refused the API key', { cause: error });
      throw error;
    }
    if (!jellyfin?.ip) throw new Error("Seerr answers, but has no Jellyfin server set up: Courierr finds Jellyfin through it (and you sign in with Jellyfin)");
    return `Seerr ${status?.version ?? ''} answers; Jellyfin is at ${jellyfin.ip}${jellyfin.port ? `:${jellyfin.port}` : ''}`.replace('  ', ' ');
  }
  const TESTS = {
    seerr: testSeerr,
    bazarr: async (c) => {
      if (!c) throw new Error('Bazarr: its URL is needed');
      const v = (await bazarrApi({ conn: () => c, timeout: 15000 }).get('/api/system/status'))?.data?.bazarr_version;
      return `Bazarr ${v ?? ''} answers`.replace('  ', ' ');
    },
    mqtt: async (c) => {
      if (!c) throw new Error('MQTT: the URL is needed');
      const code = await mqttProbe({ ...c, clientId: `courierr-test-${randomBytes(3).toString('hex')}` });
      if (code) throw new Error(`the broker said: ${REFUSED[code] ?? `refused (${code})`}`);
      return `Logged in to ${c.host}:${c.port}${c.username ? ` as ${c.username}` : ''}`;
    },
    downloadClient: async (c) => {
      if (!c) throw new Error('pick a download client');
      return `${CLIENTS[c.type]} answers (${await downloadClient(c).test()})`;
    },
  };
  async function testConnection(kind, value) {
    if (!TESTS[kind]) throw new AuthError(400, `nothing to test called "${kind}"`);
    try {
      return { ok: true, message: await TESTS[kind](store.candidate(kind, value)) };
    } catch (error) {
      throw new AuthError(400, error.message);
    }
  }

  /**
   * What the page can fill in for what isn't set yet: { bazarr, downloadClient, mqtt }, each null or as discover.mjs gives
   * it. The download client: the one Radarr and Sonarr use (`from`: which of them says so; its login known when their
   * folder is mounted), else one that answers.
   */
  async function offers() {
    const set = store.view();
    const wanted = ['bazarr', 'downloadClient', 'mqtt'].filter((k) => !set[k]);
    if (!wanted.length) return {};
    const theirs = async () => {
      if (!wanted.includes('downloadClient') || !svc.current().jellyfin) return null;
      for (const app of [...svc.radarrs(), ...svc.sonarrs()]) {
        const c = fromArr(await app.get('/api/v3/downloadclient').catch(() => null));
        if (c) return { ...c, from: app.name };
      }
      return null;
    };
    const [found, arr] = await Promise.all([find(), theirs()]);
    return Object.fromEntries(wanted.map((k) => [k, (k === 'downloadClient' && !found[k]?.from && arr) || (found[k] ?? null)]));
  }

  // ---- the first start: open while Seerr isn't set up, with the token from the log
  let setupToken = null;
  const setupOpen = () => !store.connections().seerr;
  function setupNotice() {
    if (!setupOpen()) return (setupToken = null);
    setupToken ??= randomBytes(16).toString('hex');
    log(`setup: Seerr isn't set up yet. Open Courierr's page and enter this setup token: ${setupToken}`);
  }
  const tokenOk = (given) => {
    const a = Buffer.from(String(given ?? '').trim());
    const b = Buffer.from(setupToken ?? '');
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  };
  function setupGate(body, ip) {
    if (!setupOpen()) throw new AuthError(409, 'Courierr is already set up: sign in');
    gate.guard(ip);
    if (!tokenOk(body?.token)) {
      gate.failed(ip);
      throw new AuthError(401, 'Wrong setup token (docker logs courierr shows it)');
    }
  }
  const setupApi = {
    // The token is right: what can be set (the environment's values locked), and what answered on the usual names
    // (discover.mjs: private addresses only, no key sent), to be confirmed in one step
    'POST /api/v1/setup/check': async ({ body, ip }) => {
      setupGate(body, ip);
      const view = store.view();
      let found = {};
      try {
        found = await find();
      } catch (error) {
        log(`setup: looking for the apps failed (${error.message})`);
      }
      // What's set already (the environment, a saved value) isn't replaced by a guess
      const has = (k) => (k === 'seerr' || k === 'bazarr' ? !!view[k]?.url : !!view[k]);
      const offer = Object.fromEntries(['seerr', 'bazarr', 'downloadClient', 'mqtt'].map((k) => [k, has(k) ? null : (found?.[k] ?? null)]));
      const said = Object.entries(offer).filter(([, v]) => v).map(([k, v]) => `${k} at ${v.url}`);
      log(`setup: ${said.length ? `found ${said.join(', ')} (confirm on the page)` : 'nothing found on the usual names: set it up by hand'}`);
      return { ...view, clientTypes: CLIENTS, found: offer };
    },
    'POST /api/v1/setup/test': ({ body, ip }) => (setupGate(body, ip), testConnection(body.kind, body.value)),
    // Saves what was given (Seerr first: it must answer with a Jellyfin server), and the setup closes
    'POST /api/v1/setup': async ({ body, ip }) => {
      setupGate(body, ip);
      const next = {};
      for (const k of ['seerr', 'bazarr', 'mqtt', 'downloadClient']) if (body[k] !== undefined) next[k] = body[k];
      if (body.general) next.general = { seerrPublicUrl: body.general.seerrPublicUrl, jellyfinPublicUrl: body.general.jellyfinPublicUrl };
      try {
        await testSeerr(store.candidate('seerr', next.seerr ?? store.view().seerr));
        store.save(next);
      } catch (error) {
        throw new AuthError(400, error.message);
      }
      setupToken = null;
      log(`setup: done from ${ip || 'somewhere'}: sign in with a Jellyfin administrator`);
      await svc.refresh();
      return { ok: true };
    },
  };

  const api = {
    'GET /api/v1/status': async () => ({ version: VERSION, latest: await latest(), updateAvailable: !!(update.latest && newer(update.latest, VERSION)), time: new Date(now()).toISOString(), connections: await connections(), health: await health(), status: status(), features: store.get().features, jobs: { tracks: jobs.tracks?.status() ?? null, subtitles: jobs.subtitles?.status() ?? null, downloads: jobs.downloads?.status() ?? null } }),
    'GET /api/v1/activity': ({ query }) => journal.list(Math.min(500, Number(query.get('limit')) || 100)),
    'GET /api/v1/library': () => libraryView(),
    'GET /api/v1/downloads': () => ({ on: !!jobs.downloads, ...(jobs.downloads?.decisions() ?? { at: null, torrents: [] }), status: jobs.downloads?.status() ?? null, history: journal.list(500).filter((e) => e.kind === 'downloads').slice(0, 50) }),
    'GET /api/v1/settings': ({ user }) => settingsView(user),
    'PUT /api/v1/settings': async ({ body, user }) => {
      try {
        // A new Seerr must answer first: everything (signing in included) is found through it
        if (body && 'seerr' in body) {
          const next = store.candidate('seerr', body.seerr);
          if (JSON.stringify(next) !== JSON.stringify(store.connections().seerr)) await testSeerr(next);
        }
        store.save(body);
        checked = { at: 0, list: [] };
      } catch (error) {
        throw new AuthError(400, error.message);
      }
      log(`page: settings saved by ${user}`);
      return settingsView(user);
    },
    'POST /api/v1/settings/:name': ({ name, user }) => {
      if (name !== 'apikey') throw new AuthError(404, 'not found');
      store.regenerateKey();
      if (user === LOCAL) throw new AuthError(403, 'Sign in to make a new API key');
      log(`page: ${user} made a new API key`);
      return settingsView(user);
    },
    'GET /api/v1/connections/found': () => offers(),
    'POST /api/v1/connections/test': async ({ body, user }) => {
      // It connects where it's told: a signed-in administrator only
      if (user === LOCAL) throw new AuthError(403, 'Sign in to test a connection');
      return testConnection(body.kind, body.value);
    },
    'POST /api/v1/notifications/test': async ({ body, user }) => {
      if (user === LOCAL) throw new AuthError(403, 'Sign in to test a connection');
      let c;
      try {
        c = cleanConnection(body.connection ?? {}, store.get().notifications.find((o) => o.id === body.connection?.id));
      } catch (error) {
        throw new AuthError(400, error.message);
      }
      try {
        await sendTo(c, { title: 'Courierr test', message: `This is a test from Courierr ${VERSION}: ${c.name} works.`, data: { tag: 'courierr_test', group: 'courierr', channel: 'Media library', color: '#14b8a6' } });
      } catch (error) {
        throw new AuthError(400, error.message);
      }
      return { ok: true, message: `Sent to ${c.name}` };
    },
    'GET /api/v1/deletions/held': () => deletions?.heldList() ?? [],
    'POST /api/v1/deletions/confirm': async ({ body, user }) => {
      if (user === LOCAL) throw new AuthError(403, 'Sign in to confirm deletions');
      const ids = Array.isArray(body.ids) ? body.ids : null;
      log(`page: ${user} confirmed ${ids ? ids.length : 'every'} held deletion${ids?.length === 1 ? '' : 's'}`);
      await deletions.confirm(ids);
      return deletions.heldList();
    },
    'POST /api/v1/deletions/dismiss': ({ body, user }) => {
      const ids = Array.isArray(body.ids) ? body.ids : null;
      log(`page: ${user} dismissed ${ids ? ids.length : 'every'} held deletion${ids?.length === 1 ? '' : 's'}: nothing removed`);
      deletions.dismiss(ids);
      return deletions.heldList();
    },
    'GET /api/v1/logs': ({ query }) => journal.lines(query.get('filter') ?? '', 500),
    'GET /api/v1/tasks': () => Object.entries(TASKS).map(([id, t]) => ({ id, name: t.name, available: !t.job || !!jobs[t.job], last: ran[id] ?? null })),
    'POST /api/v1/tasks/:name': async ({ name, user }) => {
      const t = TASKS[name];
      if (!t) throw new AuthError(404, 'no such task');
      if (t.job && !jobs[t.job]) throw new AuthError(409, 'its feature is off (Settings → Features)');
      const started = now();
      let result;
      try {
        result = await t.run();
      } catch (error) {
        result = `failed: ${error.message}`;
      }
      ran[name] = { at: new Date(started).toISOString(), took: now() - started, result };
      log(`page: ${user} ran "${t.name}": ${result}`);
      return ran[name];
    },
  };

  const server = port != null ? webServer({ port, gate, api, open: setupApi, authInfo: () => ({ setup: setupOpen() }), log, frameFrom: () => store.get().general.frameFrom }) : null;
  let bound = null;
  return { api, find, test: (kind, c) => TESTS[kind](c), setupApi, setupOpen, setupToken: () => setupToken, setupNotice, gate, listen: async () => (bound = (await server?.listen()) ?? null), port: () => bound, close: () => server?.close() ?? Promise.resolve() };
}
