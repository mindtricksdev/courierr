// Courierr, wired: Seerr's settings (where Radarr, Sonarr and Jellyfin are), Jellyfin's socket and library, the Seerr
// poller, the MQTT side, the jobs that keep the apps in step, and the page (web.mjs, its API: page.mjs). What it does
// and where things are is the page's settings (settings.mjs, the environment's overrides included), read when used, so
// a change applies at once: a new Seerr is read, a new broker connected to, Bazarr and the download client asked anew.
import { join } from 'node:path';
import { services } from './services.mjs';
import { outbox } from './outbox.mjs';
import { arrSensors, AVAILABILITY } from './sensors.mjs';
import { mqttLink, fixedLink } from './mqtt.mjs';
import { libraryIndex } from './library.mjs';
import { announcer } from './added.mjs';
import { libraryEvents } from './items.mjs';
import { deletions } from './deletion.mjs';
import { activityLog } from './activity.mjs';
import { jellyfinSocket } from './socket.mjs';
import { seerrEvents } from './seerr.mjs';
import { seerrPoller } from './seerr-poll.mjs';
import { statusFile } from './status.mjs';
import { VERSION } from './config.mjs';
import { bazarrApi } from './bazarr.mjs';
import { downloadClient } from './downloadclient.mjs';
import { trimmer } from './tracks.mjs';
import { subtitlePreference } from './subtitles.mjs';
import { downloadCleanup } from './downloads.mjs';
import { settingsStore } from './settings.mjs';
import { journal as makeJournal } from './journal.mjs';
import { pageApi } from './page.mjs';
import { mountedKeys } from './keys.mjs';
import { janitorrLog } from './janitorr.mjs';
import { leavingSoon } from './leaving.mjs';
import { autoConnect } from './auto.mjs';
import { discover } from './discover.mjs';
import { trouble } from './trouble.mjs';
import { requestedItems } from './requested.mjs';

/**
 * `cfg`: readConfig()'s overrides and timings; `mqttConnect(opts)`: makes an MQTT client for the broker set up (main.mjs;
 * `mqtt` instead: one fixed client, for the tests); `settings`: settings.mjs's store (by default /config/settings.json);
 * the rest for the tests (a clock, sleep, the WebSocket class, shorter timings, the page's port).
 */
export function courierr(cfg, { mqtt: fixedMqtt = null, mqttConnect = null, settings = null, log: print = (l) => console.log(l), now = () => Date.now(), sleep, WebSocketImpl, commandPollMs, sensorsSoonMs = 15000, socketBackoff, statusEveryMs = 30000, stopDelayMs, itemBatchMs, port = cfg.port, notifySend = null, discover: find = null } = {}) {
  const file = (name) => (cfg.dataDir ? join(cfg.dataDir, name) : null);
  // Every log line is also kept for the page (System → Logs)
  const journal = makeJournal({ file: file('journal.json'), logDir: file('logs'), now });
  const log = (line) => (journal.log(line), print(line));
  const keys = mountedKeys(cfg.keyFiles, log);
  const store = settings ?? settingsStore({ file: file('settings.json'), log, overrides: cfg.overrides, keys });
  const feature = (name) => store.feature(name);
  const conn = () => store.connections();
  const svc = services({ seerr: () => conn().seerr, log, now });
  // The broker: followed as its settings change (the sensors announced at every connection: a broker that restarted
  // may have lost them)
  let sensors = null;
  const mqtt = fixedMqtt
    ? fixedLink(fixedMqtt)
    : mqttLink({
        make: (c) => mqttConnect({ ...c, onConnect: () => sensors?.announce() }),
        farewell: (old) => old.publish(AVAILABILITY, 'offline', { qos: 1, retain: true }),
      });
  if (mqttConnect) mqtt.set(conn().mqtt);
  const publish = (topic, payload, opts) => mqtt.publish(topic, payload, opts);
  const box = outbox({ publish, log, notify: () => feature('notifications'), now, connections: () => store.get().notifications, journal, ...(notifySend ? { send: notifySend } : {}) });
  const { notify, event } = box;
  const discoveryPrefix = Object.assign(() => (feature('haSensors') ? cfg.discoveryPrefix : null), { base: cfg.discoveryPrefix });
  sensors = arrSensors({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, publish, log, everyMs: cfg.sensorsEveryMs, soonMs: sensorsSoonMs, stateFile: file('state.json'), discoveryPrefix, now });
  const jellyfinPublic = () => conn().jellyfinPublicUrl || svc.current().jellyfin?.externalHostname?.replace(/\/+$/, '') || '';
  const seerrPublic = () => conn().seerrPublicUrl || svc.current().main?.applicationUrl?.replace(/\/+$/, '') || '';

  // What's being handled, so a stop (and the tests) can wait for it
  const busy = new Set();
  const track = (promise) => {
    const p = Promise.resolve(promise).catch((error) => log(`failed: ${error.stack ?? error.message}`));
    busy.add(p);
    p.finally(() => busy.delete(p));
    return p;
  };

  // Jellyfin's library events: library.mjs compares the library every 30 s and hands each change on as
  // the Webhook plugin's payload (ItemAdded / ItemDeleted) to libraryItems.handle, the handler a webhook would feed
  let libraryItems = null;
  let removedItems = null;
  // The jobs, each running while its feature is on (and its app is set up): { tracks, subtitles, downloads }
  const jobs = {};
  const library = libraryIndex({
    jellyfin: svc.jellyfin,
    file: file('library.json'),
    log,
    now,
    serverUrl: jellyfinPublic,
    onItem: (payload) => {
      // A new movie or episode: its tracks are looked at first
      if (payload.NotificationType === 'ItemAdded') jobs.tracks?.nudge(payload);
      return track(libraryItems.handle(payload));
    },
    onRemoved: (records) => removedItems.hold(records),
  });
  const requested = requestedItems({ seerr: svc.seerr, radarrs: svc.radarrs, sonarrs: svc.sonarrs, library, notify, log, publicUrl: seerrPublic, jellyfinUrl: jellyfinPublic, file: file('requested.json'), now });
  const leaving = leavingSoon({ jellyfin: svc.jellyfin, seerr: svc.seerr, library, notify, log, jellyfinUrl: jellyfinPublic, file: file('leaving.json'), now });
  const announce = announcer({ library, requested, notify, event, log, publicUrl: jellyfinPublic, changed: () => sensors.soon() });
  removedItems = deletions({ radarrs: svc.radarrs, sonarrs: svc.sonarrs, seerr: svc.seerr, janitorr: janitorrLog(cfg.janitorrLogs, now), library, notify, event, log, cleanup: () => feature('cleanupOnDelete'), dryRun: () => feature('cleanupDryRun'), settleMs: cfg.settleMs, changed: () => sensors.soon(), now, ...(sleep ? { sleep } : {}), ...(commandPollMs ? { commandPollMs } : {}), file: file('deletions.json') });
  libraryItems = libraryEvents({ library, announce, deletions: removedItems, log, now, ...(itemBatchMs !== undefined ? { batchMs: itemBatchMs } : {}) });
  const activity = activityLog({ jellyfin: svc.jellyfin, library, notify, event, log, file: file('activity.json'), publicUrl: jellyfinPublic, now, ...(sleep ? { sleep } : {}), ...(stopDelayMs !== undefined ? { stopDelayMs } : {}) });
  const seerr = seerrEvents({ seerr: svc.seerr, radarr: svc.radarr, sonarr: svc.sonarr, requested, notify, event, setStatus: sensors.setStatus, changed: () => sensors.soon(), log, publicUrl: seerrPublic, library, jellyfinUrl: jellyfinPublic, now });
  const poller = seerrPoller({ seerr: svc.seerr, handle: (p) => track(seerr.handle(p)), log, file: file('seerr.json'), now });
  // The jobs that make the apps agree with each other's intent: started and stopped with their feature
  // Bazarr: where it is read at each call (Settings → Connections)
  const bazarr = bazarrApi({ conn: () => conn().bazarr });
  const hasBazarr = () => !!conn().bazarr;
  // The download client (Settings → Connections, or the environment's): made again when its connection changes
  let dcFor = null;
  let dc = null;
  const client = () => {
    const c = conn().downloadClient;
    const key = JSON.stringify(c ?? null);
    if (key !== dcFor) (dcFor = key), (dc = c ? downloadClient(c) : null);
    return dc;
  };
  const makers = {
    tracks: { feature: 'trimTracks', needs: hasBazarr, make: () => trimmer({ radarrs: svc.radarrs, sonarrs: svc.sonarrs, jellyfin: svc.jellyfin, bazarr, client, library, notify, log, journal, file: file('tracks.json'), now }) },
    subtitles: { feature: 'setSubtitles', needs: hasBazarr, make: () => subtitlePreference({ jellyfin: svc.jellyfin, bazarr, log, journal, file: file('subtitles.json'), now }) },
    downloads: { feature: 'cleanupDownloads', needs: client, make: () => downloadCleanup({ client, radarrs: svc.radarrs, sonarrs: svc.sonarrs, notify, log, journal, file: file('downloads.json'), now }) },
  };
  let started = false;
  /** Each job running exactly while its feature is on (and its app is set up). */
  function applyJobs() {
    for (const [name, m] of Object.entries(makers)) {
      const want = started && feature(m.feature) && !!m.needs();
      if (want && !jobs[name]) (jobs[name] = m.make()), jobs[name].start();
      else if (!want && jobs[name]) jobs[name].stop(), delete jobs[name];
    }
  }
  let was = JSON.stringify(conn());
  store.onChange((next, before) => {
    const now_ = conn();
    const then = JSON.parse(was);
    was = JSON.stringify(now_);
    if (mqttConnect && mqtt.set(now_.mqtt)) log(`mqtt: ${now_.mqtt ? `the broker is now ${now_.mqtt.host}:${now_.mqtt.port}` : 'no broker any more'}`);
    // A new Seerr: where the apps are, read from it now; then the library and the requests
    if (JSON.stringify(now_.seerr) !== JSON.stringify(then.seerr) && started)
      track(
        svc.refresh().then(async () => {
          await quietly('library', () => library.refresh());
          await quietly('seerr', () => poller.poll());
        }),
      );
    applyJobs();
    if (next.features.haSensors !== before.features.haSensors && mqtt.connected()) sensors.announce();
  });
  const socket = jellyfinSocket({
    target: () => svc.current().jellyfin,
    log,
    now,
    onOpen: async () => {
      // What happened while it was away
      await activity.catchUp();
      await library.refresh();
    },
    // A new entry in the activity log (Jellyfin says which over REST)
    onActivity: () => track(activity.catchUp()),
    onRefused: () => svc.refresh({ force: false }),
    ...(WebSocketImpl ? { WebSocketImpl } : {}),
    ...(socketBackoff ? { backoff: socketBackoff } : {}),
  });
  const status = cfg.dataDir
    ? statusFile({
        file: file('status.json'),
        log,
        now,
        everyMs: statusEveryMs,
        parts: () => ({ version: VERSION, mqttDownSince: mqtt.downSince(), jellyfinSocket: socket.status(), libraryOk: library.lastOk(), seerrPolling: true, seerrSetUp: !!conn().seerr, seerrOk: poller.lastOk(), features: store.get().features, tracks: jobs.tracks?.status() ?? null, subtitles: jobs.subtitles?.status() ?? null, downloads: jobs.downloads?.status() ?? null }),
      })
    : null;

  // A timer's failure is said once (until it works again), not every round
  const wrong = Object.fromEntries(['library', 'activity', 'seerr', 'requested', 'leaving'].map((name) => [name, trouble({ name, log, now })]));
  const quietly = (name, fn) =>
    Promise.resolve()
      .then(fn)
      .then(
        () => wrong[name].ok(),
        (error) => wrong[name].failed(error),
      );
  const timers = [];
  const every = (ms, fn) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    timers.push(t);
  };

  const page = pageApi({ cfg, store, svc, mqtt, bazarr, hasBazarr, client, deletions: removedItems, jobs, journal, box, status: () => status?.body() ?? null, library, port, log, now, find: find ?? (() => discover({ keys })) });
  const auto = autoConnect({ store, find: page.find, test: page.test, log, now });

  return {
    page,
    mqtt,
    settings: store,
    journal,
    jobs,
    sensors,
    library,
    items: libraryItems,
    activity,
    poller,
    socket,
    status,
    services: svc,
    seerr,
    requested,
    leaving,
    announce,
    deletions: removedItems,
    async start() {
      const f = store.get().features;
      log(`courierr ${VERSION}: starting; ${Object.entries(f).filter(([, on]) => on).map(([k]) => k).join(', ') || 'no features'} on${mqtt.configured() ? '' : '; no MQTT broker set up'}`);
      for (const note of cfg.notes ?? []) log(`settings: ${note}`);
      if (store.locked().length) log(`settings: set by the environment: ${store.locked().join(', ')}`);
      if (port != null) log(`page: http://<this host>:${await page.listen()} (sign in with a Jellyfin administrator)`);
      await auto.start();
      page.setupNotice();
      await svc.refresh();
      svc.start();
      // Already connected (the client's onConnect came first): the configs and values now
      if (mqtt.connected()) sensors.announce();
      sensors.start();
      await quietly('library', () => library.refresh());
      // Deletions a stop cut short in their check: checked again (what's left of their settle time first)
      track(removedItems.resume());
      await quietly('activity', () => activity.catchUp());
      socket.start();
      await quietly('seerr', () => poller.poll());
      // Tracked, so a stop (idle()) waits for a read in hand
      every(cfg.libraryPollMs, () =>
        track(
          quietly('library', async () => {
            await library.refresh();
            // The socket down: the activity log read over REST meanwhile
            if (!socket.connected()) await activity.catchUp();
          }),
        ),
      );
      every(cfg.seerrPollMs, () => quietly('seerr', () => poller.poll()));
      every(cfg.seerrPollMs, () => track(quietly('requested', () => requested.check())));
      every(cfg.seerrPollMs, () => track(quietly('leaving', () => leaving.check())));
      status?.write();
      status?.start();
      started = true;
      applyJobs();
    },
    /** Resolves once everything in hand has been handled. */
    async idle() {
      while (busy.size) await Promise.all([...busy]);
    },
    async stop() {
      // A deletion being checked isn't waited for: it's kept in /config and resumed at the next start
      auto.stop();
      removedItems.stop();
      started = false;
      applyJobs();
      journal.flush();
      await page.close();
      for (const t of timers) clearInterval(t);
      sensors.stop();
      svc.stop();
      status?.stop();
      socket.close();
    },
    availability: AVAILABILITY,
  };
}
