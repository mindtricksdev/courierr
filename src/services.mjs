// Radarr, Sonarr and Jellyfin, as Seerr knows them: their addresses and API keys are read from Seerr's settings
// (/api/v1/settings/radarr, /sonarr, /jellyfin), so Courierr needs only Seerr's (Settings → Connections). Read at start, every 10 minutes, and
// again when one of them refuses its key or doesn't answer (at most once a minute): a key rotated in Seerr is followed.
// Every Radarr and Sonarr Seerr knows is used (4K ones too): `radarrs()` and `sonarrs()` give one API per instance,
// the default non-4K one first, each named as in Seerr when there's more than one ("Radarr 4K"), else just "Radarr".
// `radarr` and `sonarr` are that default one alone (the sensors, the request messages).
import { api } from './api.mjs';
import { trouble } from './trouble.mjs';

const EVERY = 10 * 60000;
const AT_MOST = 60000;

const url = (ssl, host, port, base = '') => (host ? `${ssl ? 'https' : 'http'}://${host}${port ? `:${port}` : ''}${(base ?? '').replace(/\/+$/, '')}` : null);
// The default non-4K one first, then the other non-4K ones, then the 4K ones (Seerr's order within each)
const rank = (s) => (s.isDefault && !s.is4k ? 0 : !s.is4k ? 1 : 2);
const ordered = (list) => (Array.isArray(list) ? list.filter((s) => s?.hostname).map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i) : []);

/** Each instance's name on the page and in messages: "Radarr" when it's the only one, else its name in Seerr (made unique). */
function labels(kind, list) {
  if (list.length === 1) return [kind];
  const names = list.map((x) => String(x.s.name ?? '').trim() || `${kind}${x.s.is4k ? ' 4K' : ''}`);
  return names.map((n, i) => (names.filter((m) => m === n).length > 1 ? `${n} (${list[i].s.is4k ? '4K, ' : ''}#${list[i].s.id ?? list[i].i})` : n));
}

/** Where each is, from Seerr's settings (exported for the tests). */
export function fromSettings({ radarr, sonarr, jellyfin }) {
  const all = (kind, raw) => {
    const list = ordered(raw);
    const names = labels(kind, list);
    return list.map(({ s, i }, n) => ({ ref: String(s.id ?? `#${i}`), name: names[n], is4k: !!s.is4k, isDefault: !!s.isDefault, base: url(s.useSsl, s.hostname, s.port, s.baseUrl), key: s.apiKey }));
  };
  const radarrs = all('Radarr', radarr);
  const sonarrs = all('Sonarr', sonarr);
  return {
    radarr: radarrs[0] ?? null,
    sonarr: sonarrs[0] ?? null,
    radarrs,
    sonarrs,
    jellyfin: jellyfin?.ip ? { base: url(jellyfin.useSsl, jellyfin.ip, jellyfin.port, jellyfin.urlBase), key: jellyfin.apiKey, externalHostname: jellyfin.externalHostname ?? '' } : null,
  };
}

/**
 * `seerr()` → { url, key } (or null while it isn't set up). Returns { seerr (api), radarr, sonarr (the default ones),
 * radarrs(), sonarrs() (every instance: throws until Seerr's settings have been read), jellyfin (api), refresh(),
 * current(), start(), stop() }.
 */
export function services({ seerr: seerrCfg, log, now = () => Date.now(), timeout = 20000 }) {
  const seerrAt = typeof seerrCfg === 'function' ? seerrCfg : () => seerrCfg;
  const seerr = api('Seerr', () => (seerrAt() ? { base: seerrAt().url, key: seerrAt().key } : null), { timeout, unknown: 'not set up yet (Settings → Connections)' });
  let current = { radarr: null, sonarr: null, radarrs: [], sonarrs: [], jellyfin: null, main: null };
  let read = false;
  let lastAsked = -Infinity;
  let reading = null;
  let timer = null;
  const wrong = trouble({ name: 'services', log, now });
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
          const list = name === 'jellyfin' ? (next.jellyfin ? [next.jellyfin] : []) : next[`${name}s`];
          const where = list.length > 1 ? list.map((x) => `"${x.name}"${x.is4k ? ' (4K)' : ''} at ${x.base}`).join(', ') : (list[0]?.base ?? null);
          if (said.get(name) !== where) log(`services: ${name} ${!where ? "isn't set up in Seerr" : list.length > 1 ? `instances (from Seerr's settings): ${where}` : `is at ${where} (from Seerr's settings)`}`);
          said.set(name, where);
        }
        current = next;
        read = true;
        wrong.ok();
        return changed;
      } catch (error) {
        if (JSON.stringify(seerrAt()) !== asked) return ((reading = null), refresh());
        wrong.failed(Object.assign(new Error(`couldn't read Seerr's settings (${error.message})`), { status: error.status }));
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
  // One API per instance (by its id in Seerr), made once: its address, key and name follow Seerr's settings
  const made = new Map();
  function instances(kind) {
    if (!read) throw Object.assign(new Error(`${kind === 'radarrs' ? 'Radarr' : 'Sonarr'}: where it is isn't known yet (Seerr's settings)`), { status: 0 });
    return current[kind].map((x) => {
      const id = `${kind}:${x.ref}`;
      if (!made.has(id)) {
        const now_ = () => current[kind].find((y) => y.ref === x.ref) ?? null;
        const http = api(() => now_()?.name ?? x.name, now_, { timeout, onRefused });
        Object.defineProperties(http, { ref: { value: x.ref }, is4k: { get: () => !!now_()?.is4k }, base: { get: () => now_()?.base ?? null } });
        made.set(id, http);
      }
      return made.get(id);
    });
  }
  return {
    seerr,
    radarr: api('Radarr', () => current.radarr, { timeout, onRefused }),
    sonarr: api('Sonarr', () => current.sonarr, { timeout, onRefused }),
    radarrs: () => instances('radarrs'),
    sonarrs: () => instances('sonarrs'),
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
