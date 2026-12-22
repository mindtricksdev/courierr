// Setup by itself: with Seerr's config folder mounted, its key is known, so all that's missing is where it is. Looked
// for on the usual container names (discover.mjs: private addresses only) and saved once it answers with a Jellyfin
// server, together with whatever else needs nothing typed: Bazarr when its folder is mounted too, the download client
// when Radarr's is (its login is in there), a client and a broker without a login. Mounting the folder is the permission
// to send its key there. One mounted later, or slower to start, is connected the same way. Every 30 s until all are
// there; without a mounted folder nothing is sent, and the page's setup asks (page.mjs).
import { trouble } from './trouble.mjs';

const EVERY = 30000;
const NAMES = { seerr: 'Seerr', bazarr: 'Bazarr', downloadClient: 'the download client' };

/**
 * { store (settings.mjs), find() (what answers: discover.mjs), test(kind, connection) (throws when it doesn't work), log,
 * now }. Returns { start() (resolves after the first look), look(), stop() }.
 */
export function autoConnect({ store, find, test, log, now, everyMs = EVERY }) {
  const wrong = Object.fromEntries(Object.keys(NAMES).map((k) => [k, trouble({ name: 'setup', log, now })]));
  let timer = null;
  let stopped = false;
  const missing = () => Object.keys(NAMES).filter((k) => !store.connections()[k]);
  const hasKey = (k) => store.view().keyFiles[k] || store.locked().includes(`${k}.apiKey`);

  async function connect(k, found) {
    if (!found[k]) throw Object.assign(new Error(`${NAMES[k]}'s key is there, but nothing answers as "${NAMES[k].toLowerCase()}" on this network: set its address on the page`), { status: 0 });
    const next = { [k]: k === 'downloadClient' ? { type: found[k].type, url: found[k].url, username: found[k].username } : { url: found[k].url, apiKey: '' } };
    await test(k, store.candidate(k, next[k]));
    if (k === 'seerr') {
      const set = store.view();
      const { downloadClient: dc, mqtt } = found;
      // One with a login is tried on its own, after this
      if (dc && !dc.needsLogin && !dc.from && !set.downloadClient) next.downloadClient = { type: dc.type, url: dc.url };
      if (mqtt && !mqtt.needsLogin && !set.mqtt) next.mqtt = { url: mqtt.url };
    }
    // Set on the page meanwhile: that one stays
    if (store.connections()[k]) return;
    store.save(next);
    log(`setup: connected by itself: ${Object.entries(next).map(([name, c]) => `${NAMES[name] ?? name} at ${c.url}`).join(', ')}`);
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
    // All there: done. One taken out on the page later stays out until the next start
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
