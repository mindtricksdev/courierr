// Courierr, wired: Seerr's settings (where Radarr, Sonarr and Jellyfin are), Jellyfin's socket and library, the Seerr
// poller, the MQTT side, the jobs that keep the apps in step, and the page (web.mjs, its API: page.mjs). What it does
// and where things are is the page's settings (settings.mjs, the environment's overrides included), read when used, so
// a change applies at once: a new Seerr is read, a new broker connected to, Bazarr and the download client asked anew.
import { join } from 'node:path';
// What it is and where things are
import { VERSION } from './config.mjs';
import { settingsStore } from './settings.mjs';
import { mountedKeys } from './keys.mjs';
import { autoConnect } from './auto.mjs';
import { discover } from './discover.mjs';
// The apps it talks to
import { services } from './services.mjs';
import { jellyfinSocket } from './socket.mjs';
import { bazarrApi } from './bazarr.mjs';
import { clientFor } from './downloadclient.mjs';
import { janitorrAhead, janitorrLog } from './janitorr.mjs';
import { mqttLink, fixedLink } from './mqtt.mjs';
// What it does with what happens there
import { libraryIndex } from './library.mjs';
import { libraryEvents } from './items.mjs';
import { announcer } from './added.mjs';
import { deletions } from './deletion.mjs';
import { leavingSoon } from './leaving.mjs';
import { activityLog } from './activity.mjs';
import { seerrPoller } from './seerr-poll.mjs';
import { seerrEvents } from './seerr.mjs';
import { requestedItems } from './requested.mjs';
// The jobs that keep the apps in step
import { featureJobs } from './jobs.mjs';
import { trimmer } from './tracks.mjs';
import { subtitlePreference } from './subtitles.mjs';
import { downloadCleanup } from './downloads.mjs';
// What it says, and its page
import { outbox } from './outbox.mjs';
import { arrSensors, AVAILABILITY } from './sensors.mjs';
import { journal as makeJournal } from './journal.mjs';
import { statusFile } from './status.mjs';
import { trouble } from './trouble.mjs';
import { pageApi } from './page.mjs';

const withoutSlash = (url) => url?.replace(/\/+$/, '');

/**
 * `cfg`: readConfig()'s overrides and timings; `mqttConnect(opts)`: makes an MQTT client for the broker set up
 * (main.mjs; `mqtt` instead: one fixed client, for the tests); `settings`: settings.mjs's store (by default
 * /config/settings.json); the rest for the tests (a clock, sleep, the WebSocket class, shorter timings, the page's
 * port).
 */
export function courierr(
  cfg,
  {
    mqtt: fixedMqtt = null,
    mqttConnect = null,
    settings = null,
    log: print = (l) => console.log(l),
    now = () => Date.now(),
    sleep,
    WebSocketImpl,
    commandMs,
    commandPollMs,
    sensorsSoonMs = 15000,
    socketBackoff,
    statusEveryMs = 30000,
    stopDelayMs,
    itemBatchMs,
    port = cfg.port,
    notifySend,
    discover: find,
  } = {},
) {
  const file = (name) => (cfg.dataDir ? join(cfg.dataDir, name) : null);
  // Every log line is also kept for the page (System → Logs)
  const journal = makeJournal({ file: file('journal.json'), logDir: file('logs'), now });
  const log = (line) => {
    journal.log(line);
    print(line);
  };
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
  const box = outbox({
    publish,
    log,
    notify: () => feature('notifications'),
    now,
    connections: () => store.get().notifications,
    journal,
    send: notifySend,
  });
  const { notify, event } = box;
  sensors = arrSensors({
    radarr: svc.radarr,
    sonarr: svc.sonarr,
    seerr: svc.seerr,
    publish,
    log,
    everyMs: cfg.sensorsEveryMs,
    soonMs: sensorsSoonMs,
    stateFile: file('state.json'),
    discoveryPrefix: cfg.discoveryPrefix,
    isDiscovered: () => feature('haSensors'),
    now,
  });
  // Where the links in messages lead: as set on the page, else as Seerr has them
  const jellyfinPublic = () => conn().jellyfinPublicUrl || withoutSlash(svc.current().jellyfin?.externalHostname) || '';
  const seerrPublic = () => conn().seerrPublicUrl || withoutSlash(svc.current().main?.applicationUrl) || '';

  // What's being handled, so a stop (and the tests) can wait for it
  const busy = new Set();
  const track = (promise) => {
    const p = Promise.resolve(promise).catch((error) => log(`failed: ${error.stack ?? error.message}`));
    busy.add(p);
    p.finally(() => busy.delete(p));
    return p;
  };

  const bazarr = bazarrApi({ conn: () => conn().bazarr });
  const hasBazarr = () => !!conn().bazarr;
  const client = clientFor(() => conn().downloadClient);
  const jobs = featureJobs({
    isOn: feature,
    makers: {
      tracks: {
        feature: 'trimTracks',
        isReady: hasBazarr,
        make: () =>
          trimmer({
            radarrs: svc.radarrs,
            sonarrs: svc.sonarrs,
            jellyfin: svc.jellyfin,
            bazarr,
            client,
            library,
            notify,
            log,
            journal,
            file: file('tracks.json'),
            now,
          }),
      },
      subtitles: {
        feature: 'setSubtitles',
        isReady: hasBazarr,
        make: () =>
          subtitlePreference({ jellyfin: svc.jellyfin, bazarr, log, journal, file: file('subtitles.json'), now }),
      },
      downloads: {
        feature: 'cleanupDownloads',
        isReady: () => !!client(),
        make: () =>
          downloadCleanup({
            client,
            radarrs: svc.radarrs,
            sonarrs: svc.sonarrs,
            notify,
            log,
            journal,
            file: file('downloads.json'),
            now,
          }),
      },
    },
  });

  // Jellyfin's library events: library.mjs compares the library every 30 s and hands each change on as
  // the Webhook plugin's payload (ItemAdded / ItemDeleted) to libraryItems.handle, the handler a webhook would feed
  let libraryItems = null;
  let removedItems = null;
  const library = libraryIndex({
    jellyfin: svc.jellyfin,
    file: file('library.json'),
    log,
    now,
    serverUrl: jellyfinPublic,
    onItem: (payload) => {
      // A new movie or episode: its tracks are looked at first
      if (payload.NotificationType === 'ItemAdded') jobs.running.tracks?.nudge(payload);
      return track(libraryItems.handle(payload));
    },
    onRemoved: (records) => removedItems.hold(records),
  });
  const requested = requestedItems({
    seerr: svc.seerr,
    radarrs: svc.radarrs,
    sonarrs: svc.sonarrs,
    library,
    notify,
    log,
    publicUrl: seerrPublic,
    jellyfinUrl: jellyfinPublic,
    file: file('requested.json'),
    now,
  });
  const leaving = leavingSoon({
    jellyfin: svc.jellyfin,
    seerr: svc.seerr,
    library,
    notify,
    log,
    jellyfinUrl: jellyfinPublic,
    // (the WhatsApp text rides on the MQTT message)
    hasWhatsApp: () => mqtt.configured(),
    ahead: janitorrAhead({ dir: cfg.janitorrDir, arrs: () => [...svc.radarrs(), ...svc.sonarrs()], log }),
    file: file('leaving.json'),
    now,
  });
  const announce = announcer({
    library,
    requested,
    notify,
    event,
    log,
    publicUrl: jellyfinPublic,
    changed: () => sensors.soon(),
  });
  removedItems = deletions({
    radarrs: svc.radarrs,
    sonarrs: svc.sonarrs,
    seerr: svc.seerr,
    janitorr: janitorrLog(cfg.janitorrDir, now),
    library,
    notify,
    event,
    log,
    cleanup: () => feature('cleanupOnDelete'),
    dryRun: () => feature('cleanupDryRun'),
    settleMs: cfg.settleMs,
    startingMs: cfg.startingMs,
    changed: () => sensors.soon(),
    now,
    sleep,
    commandMs,
    commandPollMs,
    file: file('deletions.json'),
  });
  libraryItems = libraryEvents({
    library,
    announce,
    deletions: removedItems,
    log,
    now,
    batchMs: itemBatchMs,
  });
  const activity = activityLog({
    jellyfin: svc.jellyfin,
    library,
    notify,
    event,
    log,
    file: file('activity.json'),
    publicUrl: jellyfinPublic,
    now,
    sleep,
    stopDelayMs,
  });
  const seerr = seerrEvents({
    seerr: svc.seerr,
    radarr: svc.radarr,
    sonarr: svc.sonarr,
    requested,
    notify,
    event,
    setStatus: sensors.setStatus,
    changed: () => sensors.soon(),
    log,
    publicUrl: seerrPublic,
    library,
    jellyfinUrl: jellyfinPublic,
    now,
  });
  const poller = seerrPoller({
    seerr: svc.seerr,
    handle: (p) => track(seerr.handle(p)),
    titleOf: (mediaType, tmdb) => {
      const type = mediaType === 'tv' ? 'Series' : 'Movie';
      const item = library.all().find((r) => r.type === type && !r.leaving && String(r.tmdb) === String(tmdb));
      return item ? `${item.name}${item.year ? ` (${item.year})` : ''}` : '';
    },
    onAnother: () => requested.startOver(),
    log,
    file: file('seerr.json'),
    now,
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
    WebSocketImpl,
    backoff: socketBackoff,
  });
  const status = cfg.dataDir
    ? statusFile({
        file: file('status.json'),
        log,
        now,
        everyMs: statusEveryMs,
        parts: () => ({
          version: VERSION,
          mqttDownSince: mqtt.downSince(),
          jellyfinSocket: socket.status(),
          libraryOk: library.lastOk(),
          seerrPolling: true,
          seerrSetUp: !!conn().seerr,
          seerrOk: poller.lastOk(),
          features: store.get().features,
          tracks: jobs.running.tracks?.status() ?? null,
          subtitles: jobs.running.subtitles?.status() ?? null,
          downloads: jobs.running.downloads?.status() ?? null,
        }),
      })
    : null;

  // A timer's failure is said once (until it works again), not every round
  const wrong = Object.fromEntries(
    ['library', 'activity', 'seerr', 'requested', 'leaving'].map((name) => [name, trouble({ name, log, now })]),
  );
  const quietly = (name, fn) =>
    Promise.resolve()
      .then(fn)
      .then(
        () => wrong[name].ok(),
        (error) => wrong[name].failed(error),
      );

  let isStarted = false;
  // The connections as they were at the last change
  let last = conn();
  store.onChange((next, before) => {
    const was = last;
    last = conn();
    const { mqtt: broker, seerr: seerrNow } = last;
    if (mqttConnect && mqtt.set(broker))
      log(`mqtt: ${broker ? `the broker is now ${broker.host}:${broker.port}` : 'no broker any more'}`);
    // A new Seerr: where the apps are, read from it now; then the library and the requests
    if (isStarted && JSON.stringify(seerrNow) !== JSON.stringify(was.seerr)) track(readAgain());
    jobs.apply();
    if (next.features.haSensors !== before.features.haSensors && mqtt.connected()) sensors.announce();
  });

  async function readAgain() {
    await svc.refresh();
    await quietly('library', () => library.refresh());
    await quietly('seerr', () => poller.poll());
  }

  const timers = [];
  function every(ms, fn) {
    timers.push(setInterval(fn, ms).unref());
  }

  const page = pageApi({
    cfg,
    store,
    svc,
    mqtt,
    bazarr,
    hasBazarr,
    client,
    deletions: removedItems,
    jobs: jobs.running,
    journal,
    box,
    status: () => status?.body() ?? null,
    library,
    port,
    log,
    now,
    find: find ?? (() => discover({ keys })),
  });
  const auto = autoConnect({ store, find: page.find, test: page.test, log, now });

  return {
    page,
    mqtt,
    settings: store,
    journal,
    jobs: jobs.running,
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
      const { features } = store.get();
      const on = Object.keys(features).filter((name) => features[name]);
      const broker = mqtt.configured() ? '' : '; no MQTT broker set up';
      log(`courierr ${VERSION}: starting; ${on.join(', ') || 'no features'} on${broker}`);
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
      isStarted = true;
      jobs.start();
    },
    /** Resolves once everything in hand has been handled. */
    async idle() {
      while (busy.size) await Promise.all([...busy]);
    },
    /** A clean stop: what's in hand is finished, and what's being sent goes (`ms` at most). */
    async finish(ms) {
      await this.stop().catch((error) => log(`courierr: ${error.message}`));
      await this.idle();
      await box.idle(ms);
    },
    async stop() {
      // A deletion being checked isn't waited for: it's kept in /config and resumed at the next start
      auto.stop();
      removedItems.stop();
      isStarted = false;
      jobs.stop();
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
