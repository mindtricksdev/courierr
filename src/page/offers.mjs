// What Settings → Connections can fill in for what isn't set yet.
import { fromArr } from '../downloadclient.mjs';

/**
 * { store, svc, find() (discover.mjs) } → a function resolving to { bazarr, downloadClient, mqtt }, only those not set
 * yet, each null or as discover.mjs gives it. The download client: the one Radarr and Sonarr use (`from`: which of them
 * says so; its login known when their folder is mounted), else one that answers.
 */
export function connectionOffers({ store, svc, find }) {
  return async function offers() {
    const set = store.view();
    const wanted = ['bazarr', 'downloadClient', 'mqtt'].filter((k) => !set[k]);
    if (!wanted.length) return {};
    const [found, theirs] = await Promise.all([find(), wanted.includes('downloadClient') ? arrsClient() : null]);
    const offer = Object.fromEntries(wanted.map((k) => [k, found[k] ?? null]));
    if (theirs && !offer.downloadClient?.from) offer.downloadClient = theirs;
    return offer;
  };

  /** The first download client a Radarr or a Sonarr has, or null. */
  async function arrsClient() {
    if (!svc.current().jellyfin) return null;
    for (const app of [...svc.radarrs(), ...svc.sonarrs()]) {
      const c = fromArr(await app.get('/api/v3/downloadclient').catch(() => null));
      if (!c) continue;
      // Its password, should the app's API give one, never goes to the page: it has to be typed
      const { password, ...offer } = c;
      return { ...offer, needsLogin: offer.needsLogin || !!password, from: app.name };
    }
    return null;
  }
}
