// Courierr, wired: Seerr's settings (where Radarr, Sonarr and Jellyfin are), Jellyfin's socket and library, the Seerr
// poller, the MQTT side, the jobs that keep the apps in step, and the page (web.mjs, its API: page.mjs). What it does
// is the page's settings (settings.mjs), read when used, so a change applies at once.
import { join } from 'node:path';
import { services } from './services.mjs';
import { outbox } from './outbox.mjs';
import { arrSensors, AVAILABILITY } from './sensors.mjs';
import { libraryIndex } from './library.mjs';
import { announcer } from './added.mjs';
import { libraryEvents } from './items.mjs';
import { deletions } from './deletion.mjs';
import { activityLog } from './activity.mjs';
import { jellyfinSocket } from './socket.mjs';
import { seerrEvents } from './seerr.mjs';
import { seerrPoller } from './seerr-poll.mjs';
import { seerrWebhook } from './webhook.mjs';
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

/**
 * `cfg`: readConfig()'s connections; `mqtt`: an MQTT client ({ publish, downSince }), or null without MQTT_URL;
 * `settings`: the features and notification connections (settings.mjs; by default /config/settings.json); the rest for
 * the tests (a clock, sleep, the WebSocket class, shorter timings, the page's port).
 */
export function courierr(cfg, { mqtt = null, settings = null, log: print = (l) => console.log(l), now = () => Date.now(), sleep, WebSocketImpl, commandPollMs, sensorsSoonMs = 15000, socketBackoff, statusEveryMs = 30000, stopDelayMs, itemBatchMs, port = cfg.port, notifySend = null } = {}) {
  const file = (name) => (cfg.dataDir ? join(cfg.dataDir, name) : null);
  // Every log line is also kept for the page (System → Logs)
  const journal = makeJournal({ file: file('journal.json'), logDir: file('logs'), now });
  const log = (line) => (journal.log(line), print(line));
  const store = settings ?? settingsStore({ file: file('settings.json'), log });
  const feature = (name) => store.feature(name);
  const svc = services({ seerr: cfg.seerr, log, now });
  const publish = mqtt ? (topic, payload, opts) => mqtt.publish(topic, payload, opts) : null;
  const box = outbox({ publish, log, notify: () => feature('notifications'), now, connections: () => store.get().notifications, journal, ...(notifySend ? { send: notifySend } : {}) });
  const { notify, event } = box;
  const discoveryPrefix = Object.assign(() => (feature('haSensors') ? cfg.discoveryPrefix : null), { base: cfg.discoveryPrefix });
  const sensors = arrSensors({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, publish: publish ?? (() => {}), log, everyMs: cfg.sensorsEveryMs, soonMs: sensorsSoonMs, stateFile: file('state.json'), discoveryPrefix });
  const jellyfinPublic = () => cfg.jellyfinPublicUrl || svc.current().jellyfin?.externalHostname?.replace(/\/+$/, '') || '';
  const seerrPublic = () => cfg.seerrPublicUrl || svc.current().main?.applicationUrl?.replace(/\/+$/, '') || '';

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
  const announce = announcer({ library, notify, event, log, publicUrl: jellyfinPublic, changed: () => sensors.soon() });
  removedItems = deletions({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, library, notify, event, log, cleanup: () => feature('cleanupOnDelete'), dryRun: () => feature('cleanupDryRun'), settleMs: cfg.settleMs, changed: () => sensors.soon(), now, ...(sleep ? { sleep } : {}), ...(commandPollMs ? { commandPollMs } : {}), file: file('deletions.json') });
  libraryItems = libraryEvents({ library, announce, deletions: removedItems, log, now, ...(itemBatchMs !== undefined ? { batchMs: itemBatchMs } : {}) });
  const activity = activityLog({ jellyfin: svc.jellyfin, library, notify, event, log, file: file('activity.json'), publicUrl: jellyfinPublic, now, ...(sleep ? { sleep } : {}), ...(stopDelayMs !== undefined ? { stopDelayMs } : {}) });
  const seerr = seerrEvents({ seerr: svc.seerr, radarr: svc.radarr, sonarr: svc.sonarr, notify, event, setStatus: sensors.setStatus, changed: () => sensors.soon(), log, publicUrl: seerrPublic, now });
  const poller = cfg.seerrWebhookPort != null ? null : seerrPoller({ seerr: svc.seerr, handle: (p) => track(seerr.handle(p)), log, file: file('seerr.json'), now });
  const webhook = cfg.seerrWebhookPort != null ? seerrWebhook({ port: cfg.seerrWebhookPort, token: cfg.seerrWebhookToken, handle: (p) => track(seerr.handle(p)), log }) : null;
  // The jobs that make the apps agree with each other's intent: started and stopped with their feature
  const bazarr = cfg.bazarr ? bazarrApi(cfg.bazarr) : null;
  // The download client: the environment's (DOWNLOAD_CLIENT_URL), else the page's (Settings → Connections); made again
  // when its connection changes
  let dcFor = null;
  let dc = null;
  const client = () => {
    const conn = cfg.downloadClient ?? store.get().downloadClient;
    const key = JSON.stringify(conn ?? null);
    if (key !== dcFor) (dcFor = key), (dc = conn ? downloadClient(conn) : null);
    return dc;
  };
  const makers = {
    tracks: { feature: 'trimTracks', needs: () => bazarr, make: () => trimmer({ radarr: svc.radarr, sonarr: svc.sonarr, jellyfin: svc.jellyfin, bazarr, client, library, notify, log, journal, file: file('tracks.json'), now }) },
    subtitles: { feature: 'setSubtitles', needs: () => bazarr, make: () => subtitlePreference({ jellyfin: svc.jellyfin, bazarr, log, journal, file: file('subtitles.json'), now }) },
    downloads: { feature: 'cleanupDownloads', needs: client, make: () => downloadCleanup({ client, radarr: svc.radarr, sonarr: svc.sonarr, notify, log, journal, file: file('downloads.json'), now }) },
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
  store.onChange((next, before) => {
    applyJobs();
    if (next.features.haSensors !== before.features.haSensors && mqtt?.connected?.()) sensors.announce();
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
        parts: () => ({ version: VERSION, mqttDownSince: mqtt ? (mqtt.downSince?.() ?? null) : null, jellyfinSocket: socket.status(), libraryOk: library.lastOk(), seerrPolling: !!poller, seerrOk: poller?.lastOk() ?? 0, features: store.get().features, tracks: jobs.tracks?.status() ?? null, subtitles: jobs.subtitles?.status() ?? null, downloads: jobs.downloads?.status() ?? null }),
      })
    : null;

  // A timer's failure is said once (until it works again), not every round
  const failing = new Map();
  const quietly = (name, fn) =>
    Promise.resolve()
      .then(fn)
      .then(
        () => failing.has(name) && (failing.delete(name), log(`${name}: works again`)),
        (error) => failing.get(name) !== error.message && (failing.set(name, error.message), log(`${name}: ${error.message}`)),
      );
  const timers = [];
  const every = (ms, fn) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    timers.push(t);
  };

  const page = pageApi({ cfg, store, svc, mqtt, bazarr, client, jobs, journal, box, status: () => status?.body() ?? null, library, port, log, now });

  return {
    page,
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
    announce,
    deletions: removedItems,
    async start() {
      const f = store.get().features;
      log(`courierr ${VERSION}: starting; ${Object.entries(f).filter(([, on]) => on).map(([k]) => k).join(', ') || 'no features'} on${mqtt ? '' : '; no MQTT (MQTT_URL not set)'}`);
      if (port != null) log(`page: http://<this host>:${await page.listen()} (sign in with a Jellyfin administrator)`);
      await svc.refresh();
      svc.start();
      // Already connected (the client's onConnect came first): the configs and values now
      if (mqtt?.connected?.()) sensors.announce();
      sensors.start();
      await quietly('library', () => library.refresh());
      // Deletions a stop cut short in their check: checked again (what's left of their settle time first)
      track(removedItems.resume());
      await quietly('activity', () => activity.catchUp());
      socket.start();
      if (poller) await quietly('seerr', () => poller.poll());
      if (webhook) log(`webhook: Seerr's webhook taken on port ${await webhook.listen()} (POST /seerr): not polling`);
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
      if (poller) every(cfg.seerrPollMs, () => quietly('seerr', () => poller.poll()));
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
      await webhook?.close();
    },
    availability: AVAILABILITY,
  };
}
