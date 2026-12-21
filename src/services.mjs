// Radarr, Sonarr and Jellyfin, as Seerr knows them: their addresses and API keys are read from Seerr's settings
// (/api/v1/settings/radarr, /sonarr, /jellyfin), so Courierr needs only Seerr's (Settings → Connections). Read at start, every 10 minutes, and
// again when one of them refuses its key or doesn't answer (at most once a minute): a key rotated in Seerr is followed.
// More than one Radarr or Sonarr: the default one that isn't 4K (else the first).
import { api } from './api.mjs';

const EVERY = 10 * 60000;
const AT_MOST = 60000;

const url = (ssl, host, port, base = '') => (host ? `${ssl ? 'https' : 'http'}://${host}${port ? `:${port}` : ''}${(base ?? '').replace(/\/+$/, '')}` : null);
const pick = (list) => (Array.isArray(list) ? (list.find((s) => s.isDefault && !s.is4k) ?? list.find((s) => !s.is4k) ?? list[0] ?? null) : null);

/** Where each is, from Seerr's settings (exported for the tests). */
export function fromSettings({ radarr, sonarr, jellyfin }) {
  const servarr = (s) => (s ? { base: url(s.useSsl, s.hostname, s.port, s.baseUrl), key: s.apiKey, name: s.name } : null);
  return {
    radarr: servarr(pick(radarr)),
    sonarr: servarr(pick(sonarr)),
    jellyfin: jellyfin?.ip ? { base: url(jellyfin.useSsl, jellyfin.ip, jellyfin.port, jellyfin.urlBase), key: jellyfin.apiKey, externalHostname: jellyfin.externalHostname ?? '' } : null,
  };
}

/**
 * `seerr()` → { url, key } (or null while it isn't set up). Returns { seerr (api), radarr, sonarr, jellyfin (api),
 * refresh(), current(), start(), stop() }.
 */
export function services({ seerr: seerrCfg, log, now = () => Date.now(), timeout = 20000 }) {
  const seerrAt = typeof seerrCfg === 'function' ? seerrCfg : () => seerrCfg;
  const seerr = api('Seerr', () => (seerrAt() ? { base: seerrAt().url, key: seerrAt().key } : null), { timeout, unknown: 'not set up yet (Settings → Connections)' });
  let current = { radarr: null, sonarr: null, jellyfin: null, main: null };
  let lastAsked = -Infinity;
  let reading = null;
  let timer = null;
  const said = new Map();

  /** Reads Seerr's settings again; resolves to whether anything changed. Never throws (says why in the log). */
  function refresh({ force = true } = {}) {
    if (reading) return reading;
    // Asked for by a refusal: at most once a minute (a wrong key in Seerr isn't hammered)
    if (!force) {
      if (now() - lastAsked < AT_MOST) return Promise.resolve(false);
      lastAsked = now();
    }
    if (!seerrAt()) {
      if (said.get('seerr') !== null) log("services: Seerr isn't set up yet (Settings → Connections)");
      said.set('seerr', null);
      return Promise.resolve(false);
    }
    said.set('seerr', seerrAt().url);
    const asked = JSON.stringify(seerrAt());
    const mine = (async () => {
      try {
        const [radarr, sonarr, jellyfin, main] = await Promise.all(['radarr', 'sonarr', 'jellyfin', 'main'].map((s) => seerr.get(`/api/v1/settings/${s}`)));
        // Seerr changed meanwhile (Settings → Connections): its answer is read again from the new one
        if (JSON.stringify(seerrAt()) !== asked) return ((reading = null), refresh());
        const next = { ...fromSettings({ radarr, sonarr, jellyfin }), main: { applicationUrl: main?.applicationUrl ?? '' } };
        const changed = JSON.stringify(next) !== JSON.stringify(current);
        for (const name of ['radarr', 'sonarr', 'jellyfin']) {
          const where = next[name]?.base ?? null;
          if (said.get(name) !== where) log(`services: ${name} ${where ? `is at ${where} (from Seerr's settings)` : "isn't set up in Seerr"}`);
          said.set(name, where);
        }
        current = next;
        return changed;
      } catch (error) {
        if (JSON.stringify(seerrAt()) !== asked) return ((reading = null), refresh());
        log(`services: couldn't read Seerr's settings (${error.message})`);
        return false;
      } finally {
        if (reading === mine) reading = null;
      }
    })();
    reading = mine;
    return mine;
  }

  // A refusal or no answer: Seerr's settings read again (at most once a minute); retried when they changed
  const onRefused = () => refresh({ force: false });
  return {
    seerr,
    radarr: api('Radarr', () => current.radarr, { timeout, onRefused }),
    sonarr: api('Sonarr', () => current.sonarr, { timeout, onRefused }),
    jellyfin: api('Jellyfin', () => current.jellyfin, { auth: 'jellyfin', timeout, onRefused }),
    refresh,
    current: () => current,
    start() {
      timer = setInterval(() => refresh(), EVERY);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
  };
}
