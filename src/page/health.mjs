// System → Status's health list: what needs a look, in words.
import { VERSION } from '../config.mjs';
import { FEATURES } from '../settings/features.mjs';
import { newer } from './latest.mjs';

const NEEDS = {
  bazarr: "Bazarr isn't set up",
  downloadClient: 'no download client is set up',
};

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * { store, status() (status.mjs's file, or null), connections() (connections.mjs), box (outbox.mjs), jobs, deletions,
 *   mqtt, has: { bazarr(), downloadClient() }, trackFiles() (tracks/words.mjs's filesView), latest() }.
 * Returns a function resolving to [{ level: 'error' | 'warning' | 'notice', source, message }].
 */
export function healthList({ store, status, connections, box, jobs, deletions, mqtt, has, trackFiles, latest }) {
  /** What doesn't answer, or fails. */
  async function broken(say) {
    if (!store.connections().seerr) say('error', 'Settings', "Seerr isn't set up (Settings → Connections)");
    for (const problem of status()?.problems ?? []) say('error', 'Courierr', problem);
    for (const c of await connections()) if (c.configured && !c.ok) say('error', c.name, `${c.name}: ${c.detail}`);
    const { notifications } = store.get();
    for (const [id, why] of box.failing())
      if (notifications.find((c) => c.id === id)?.enabled) say('warning', 'Notifications', why);
  }

  /** What's on, but can't work yet. */
  function notSetUp(say) {
    const { features, notifications } = store.get();
    for (const [name, { label, needs }] of Object.entries(FEATURES))
      if (features[name] && needs && !has[needs]())
        say('warning', 'Settings', `${label} is on, but ${NEEDS[needs]} (Settings → Connections)`);
    const isTelling = features.notifications || features.haSensors;
    if (isTelling && !mqtt.configured() && !notifications.some((c) => c.enabled))
      say(
        'warning',
        'Notifications',
        'Notifications have nowhere to go: add one in Settings → Notifications, or an MQTT broker',
      );
  }

  /** What waits for someone. */
  function waiting(say) {
    const skipped = trackFiles().failed.length;
    if (skipped) say('warning', 'Unused languages', `${plural(skipped, 'file was', 'files were')} skipped (Library)`);
    const downloads = jobs.downloads?.decisions().torrents ?? [];
    const never = downloads.filter((d) => d.action === 'report').length;
    if (never)
      say('warning', 'Downloads', `${plural(never, 'download was', 'downloads were')} never imported (Downloads)`);
    const held = deletions?.heldList().length ?? 0;
    if (held)
      say('error', 'Deletions', `${plural(held, 'deletion waits', 'deletions wait')} for you to confirm (Activity)`);
  }

  return async function health() {
    const list = [];
    const say = (level, source, message) => list.push({ level, source, message });
    await broken(say);
    notSetUp(say);
    waiting(say);
    const version = await latest();
    if (version && newer(version, VERSION))
      say('notice', 'Update', `Courierr ${version} is available (this is ${VERSION})`);
    return list;
  };
}
