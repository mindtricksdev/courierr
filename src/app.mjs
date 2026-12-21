// Courierr, wired: Seerr's settings (where Radarr, Sonarr and Jellyfin are), Jellyfin's socket and library, the Seerr
// poller, the MQTT side. No inbound connection at all (unless the internal seerrWebhookPort asks for one: config.mjs).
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
import { transmissionApi } from './transmission.mjs';
import { trimmer } from './tracks.mjs';
import { subtitlePreference } from './subtitles.mjs';
import { downloadCleanup } from './downloads.mjs';

/**
 * `cfg`: readConfig()'s settings; `mqtt`: an MQTT client ({ publish, downSince }); the rest for the tests (a clock,
 * sleep, the WebSocket class, shorter timings).
 */
export function courierr(cfg, { mqtt, log = (l) => console.log(l), now = () => Date.now(), sleep, WebSocketImpl, commandPollMs, sensorsSoonMs = 15000, socketBackoff, statusEveryMs = 30000, stopDelayMs, itemBatchMs } = {}) {
  const file = (name) => (cfg.dataDir ? join(cfg.dataDir, name) : null);
  const svc = services({ seerr: cfg.seerr, log, now });
  const publish = (topic, payload, opts) => mqtt.publish(topic, payload, opts);
  const { notify, event } = outbox({ publish, log, notify: cfg.notify, now });
  const sensors = arrSensors({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, publish, log, everyMs: cfg.sensorsEveryMs, soonMs: sensorsSoonMs, stateFile: file('state.json'), discoveryPrefix: cfg.discoveryPrefix });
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
  let tracks = null;
  const library = libraryIndex({
    jellyfin: svc.jellyfin,
    file: file('library.json'),
    log,
    now,
    serverUrl: jellyfinPublic,
    onItem: (payload) => {
      // A new movie or episode: its tracks are looked at first
      if (payload.NotificationType === 'ItemAdded') tracks?.nudge(payload);
      return track(libraryItems.handle(payload));
    },
    onRemoved: (records) => removedItems.hold(records),
  });
  const announce = announcer({ library, notify, event, log, publicUrl: jellyfinPublic, changed: () => sensors.soon() });
  removedItems = deletions({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, library, notify, event, log, cleanup: cfg.cleanup, dryRun: cfg.dryRun, settleMs: cfg.settleMs, changed: () => sensors.soon(), now, ...(sleep ? { sleep } : {}), ...(commandPollMs ? { commandPollMs } : {}), file: file('deletions.json') });
  libraryItems = libraryEvents({ library, announce, deletions: removedItems, log, now, ...(itemBatchMs !== undefined ? { batchMs: itemBatchMs } : {}) });
  const activity = activityLog({ jellyfin: svc.jellyfin, library, notify, event, log, file: file('activity.json'), publicUrl: jellyfinPublic, now, ...(sleep ? { sleep } : {}), ...(stopDelayMs !== undefined ? { stopDelayMs } : {}) });
  const seerr = seerrEvents({ seerr: svc.seerr, radarr: svc.radarr, sonarr: svc.sonarr, notify, event, setStatus: sensors.setStatus, changed: () => sensors.soon(), log, publicUrl: seerrPublic, now });
  const poller = cfg.seerrWebhookPort != null ? null : seerrPoller({ seerr: svc.seerr, handle: (p) => track(seerr.handle(p)), log, file: file('seerr.json'), now });
  const webhook = cfg.seerrWebhookPort != null ? seerrWebhook({ port: cfg.seerrWebhookPort, token: cfg.seerrWebhookToken, handle: (p) => track(seerr.handle(p)), log }) : null;
  // The jobs that make the apps agree with each other's intent (each off unless its setting says so)
  const bazarr = cfg.bazarr ? bazarrApi(cfg.bazarr) : null;
  const transmission = cfg.transmissionUrl ? transmissionApi(cfg.transmissionUrl) : null;
  tracks = cfg.trimTracks ? trimmer({ radarr: svc.radarr, sonarr: svc.sonarr, jellyfin: svc.jellyfin, bazarr, transmission, library, notify, log, file: file('tracks.json'), now }) : null;
  const subtitles = cfg.setSubtitles ? subtitlePreference({ jellyfin: svc.jellyfin, bazarr, log, file: file('subtitles.json'), now }) : null;
  const downloads = cfg.cleanupDownloads ? downloadCleanup({ transmission, radarr: svc.radarr, sonarr: svc.sonarr, notify, log, file: file('downloads.json'), now }) : null;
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
        parts: () => ({ version: VERSION, mqttDownSince: mqtt.downSince?.() ?? null, jellyfinSocket: socket.status(), libraryOk: library.lastOk(), seerrPolling: !!poller, seerrOk: poller?.lastOk() ?? 0, cleanup: cfg.cleanup, dryRun: cfg.dryRun, tracks: tracks?.status() ?? null, subtitles: subtitles?.status() ?? null, downloads: downloads?.status() ?? null }),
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

  return {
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
    tracks,
    subtitles,
    downloads,
    async start() {
      log(`courierr ${VERSION}: starting${cfg.dryRun ? ' (dry run: nothing is removed)' : ''}; cleanup on Jellyfin deletes ${cfg.cleanup ? 'on' : 'off'}; tracks trimmed ${cfg.trimTracks ? 'on' : 'off'}; Jellyfin's subtitles set ${cfg.setSubtitles ? 'on' : 'off'}; downloads cleaned up ${cfg.cleanupDownloads ? 'on' : 'off'}`);
      await svc.refresh();
      svc.start();
      // Already connected (the client's onConnect came first): the configs and values now
      if (mqtt.connected?.()) sensors.announce();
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
      subtitles?.start();
      downloads?.start();
      tracks?.start();
    },
    /** Resolves once everything in hand has been handled. */
    async idle() {
      while (busy.size) await Promise.all([...busy]);
    },
    async stop() {
      // A deletion being checked isn't waited for: it's kept in /config and resumed at the next start
      removedItems.stop();
      tracks?.stop();
      subtitles?.stop();
      downloads?.stop();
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
