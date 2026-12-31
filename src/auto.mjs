// Setup by itself: with Seerr's config folder mounted, its key is known, so all that's missing is where it is. Looked
// for on the usual container names (discover.mjs: private addresses only) and saved once it answers with a Jellyfin
// server, together with whatever else needs nothing typed: Bazarr when its folder is mounted too, the download client
// when Radarr's is (its login is in there), a client and a broker without a login. Mounting the folder is the
// permission to send its key there. One mounted later, or slower to start, is connected the same way. Every 30 s until
// all are there, but for one taken out on the page; without a mounted folder nothing is sent, and the page's setup asks
// (page.mjs).
import { trouble } from './trouble.mjs';

const EVERY = 30000;
const NAMES = { seerr: 'Seerr', bazarr: 'Bazarr', downloadClient: 'the download client' };

/**
 * { store (settings.mjs), find() (what answers: discover.mjs), test(kind, connection) (throws when it doesn't work),
 * log, now }. Returns { start() (resolves after the first look), look(), stop() }.
 */
export function autoConnect({ store, find, test, log, now, everyMs = EVERY }) {
  const wrong = Object.fromEntries(Object.keys(NAMES).map((k) => [k, trouble({ name: 'setup', log, now })]));
  let timer = null;
  let stopped = false;
  const isTakenOut = (k) => store.get().disconnected.includes(k);
  const missing = () => Object.keys(NAMES).filter((k) => !store.connections()[k] && !isTakenOut(k));
  const hasKey = (k) => store.view().keyFiles[k] || store.locked().includes(`${k}.apiKey`);

  async function connect(k, found) {
    if (!found[k]) {
      const who = `"${NAMES[k].toLowerCase()}" on this network`;
      const message = `${NAMES[k]}'s key is there, but nothing answers as ${who}: set its address on the page`;
      throw Object.assign(new Error(message), { status: 0 });
    }
    const { type, url, username } = found[k];
    const next = { [k]: k === 'downloadClient' ? { type, url, username } : { url, apiKey: '' } };
    await test(k, store.candidate(k, next[k]));
    if (k === 'seerr') {
      const set = store.view();
      const { downloadClient: dc, mqtt } = found;
      // One with a login is tried on its own, after this
      const isFree = (name) => !set[name] && !isTakenOut(name);
      if (dc && !dc.needsLogin && !dc.from && isFree('downloadClient'))
        next.downloadClient = { type: dc.type, url: dc.url };
      if (mqtt && !mqtt.needsLogin && isFree('mqtt')) next.mqtt = { url: mqtt.url };
    }
    // Set on the page meanwhile: that one stays
    if (store.connections()[k]) return;
    store.save(next);
    const where = Object.entries(next).map(([name, c]) => `${NAMES[name] ?? name} at ${c.url}`);
    log(`setup: connected by itself: ${where.join(', ')}`);
  }

  async function look() {
    const wanted = missing().filter(hasKey);
    if (!wanted.length) return;
    const found = await find();
    // Seerr first: the rest hangs off it
    for (const k of wanted) {
      try {
        await connect(k, found);
        wrong[k].ok();
      } catch (error) {
        wrong[k].failed(error);
      }
    }
  }

  async function round() {
    await look().catch((error) => log(`setup: ${error.message}`));
    // All there: done
    if (stopped || !missing().length) return;
    timer = setTimeout(round, everyMs);
    timer.unref?.();
  }

  return {
    start: round,
    look,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
