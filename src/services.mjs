// Radarr, Sonarr and Jellyfin, as Seerr knows them: their addresses and API keys are read from Seerr's settings
// (/api/v1/settings/radarr, /sonarr, /jellyfin), so Courierr needs only Seerr's (Settings → Connections). Read at
// start, every 10 minutes, and again when one of them refuses its key or doesn't answer (at most once a minute): a key
// rotated in Seerr is followed.
// Every Radarr and Sonarr Seerr knows is used (4K ones too): `radarrs()` and `sonarrs()` give one API per instance,
// the default non-4K one first, each named as in Seerr when there's more than one ("Radarr 4K"), else just "Radarr".
// `radarr` and `sonarr` are that default one alone (the sensors, the request messages).
import { api } from './api.mjs';
import { trouble } from './trouble.mjs';

const EVERY = 10 * 60000;
const AT_MOST = 60000;

const url = (ssl, host, port, base = '') =>
  host ? `${ssl ? 'https' : 'http'}://${host}${port ? `:${port}` : ''}${(base ?? '').replace(/\/+$/, '')}` : null;

/** Those with an address, as { s, i (its place in Seerr's list) }: the default non-4K one first, the 4K ones last. */
function ordered(list) {
  const rank = ({ s }) => {
    if (s.is4k) return 2;
    return s.isDefault ? 0 : 1;
  };
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => s?.hostname)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a) - rank(b) || a.i - b.i);
}

/**
 * Each instance's name on the page and in messages: "Radarr" when it's the only one, else its name in Seerr (made
 * unique).
 */
function labels(kind, list) {
  if (list.length === 1) return [kind];
  const names = list.map(({ s }) => String(s.name ?? '').trim() || `${kind}${s.is4k ? ' 4K' : ''}`);
  return names.map((name, n) => {
    if (names.indexOf(name) === names.lastIndexOf(name)) return name;
    const { s, i } = list[n];
    return `${name} (${s.is4k ? '4K, ' : ''}#${s.id ?? i})`;
  });
}

/** Where each is, from Seerr's settings (exported for the tests). */
export function fromSettings({ radarr, sonarr, jellyfin }) {
  const all = (kind, raw) => {
    const list = ordered(raw);
    const names = labels(kind, list);
    return list.map(({ s, i }, n) => ({
      ref: String(s.id ?? `#${i}`),
      name: names[n],
      is4k: !!s.is4k,
      isDefault: !!s.isDefault,
      base: url(s.useSsl, s.hostname, s.port, s.baseUrl),
      key: s.apiKey,
    }));
  };
  const radarrs = all('Radarr', radarr);
  const sonarrs = all('Sonarr', sonarr);
  return {
    radarr: radarrs[0] ?? null,
    sonarr: sonarrs[0] ?? null,
    radarrs,
    sonarrs,
    jellyfin: jellyfin?.ip
      ? {
          base: url(jellyfin.useSsl, jellyfin.ip, jellyfin.port, jellyfin.urlBase),
          key: jellyfin.apiKey,
          externalHostname: jellyfin.externalHostname ?? '',
        }
      : null,
  };
}

/** Where an app's instances are, as the log says it. */
function placed(name, list) {
  if (!list.length) return `${name} isn't set up in Seerr`;
  if (list.length === 1) return `${name} is at ${list[0].base} (from Seerr's settings)`;
  const each = list.map((x) => `"${x.name}"${x.is4k ? ' (4K)' : ''} at ${x.base}`);
  return `${name} instances (from Seerr's settings): ${each.join(', ')}`;
}

/**
 * `seerr()` → { url, key } (or null while it isn't set up). Returns { seerr (api), radarr, sonarr (the default ones),
 * radarrs(), sonarrs() (every instance: throws until Seerr's settings have been read), jellyfin (api), refresh(),
 * current(), start(), stop() }.
 */
export function services({ seerr: seerrCfg, log, now = () => Date.now(), timeout = 20000 }) {
  const seerrAt = typeof seerrCfg === 'function' ? seerrCfg : () => seerrCfg;
  const seerr = api('Seerr', () => (seerrAt() ? { base: seerrAt().url, key: seerrAt().key } : null), {
    timeout,
    unknown: 'not set up yet (Settings → Connections)',
  });
  let current = { radarr: null, sonarr: null, radarrs: [], sonarrs: [], jellyfin: null, main: null };
  let isRead = false;
  let lastAsked = -Infinity;
  let reading = null;
  let timer = null;
  const wrong = trouble({ name: 'services', log, now });
  // What the log said last about each app
  const said = new Map();
  function sayOnce(name, line) {
    if (said.get(name) !== line) log(`services: ${line}`);
    said.set(name, line);
  }

  /** Reads Seerr's settings again; resolves to whether anything changed. Never throws (says why in the log). */
  function refresh({ force = true } = {}) {
    if (reading) return reading;
    // Asked for by a refusal: at most once a minute (a wrong key in Seerr isn't hammered)
    if (!force) {
      if (now() - lastAsked < AT_MOST) return Promise.resolve(false);
      lastAsked = now();
    }
    if (!seerrAt()) {
      sayOnce('seerr', "Seerr isn't set up yet (Settings → Connections)");
      return Promise.resolve(false);
    }
    said.delete('seerr');
    const mine = readSettings().finally(() => {
      if (reading === mine) reading = null;
    });
    reading = mine;
    return mine;
  }

  async function readSettings() {
    const asked = JSON.stringify(seerrAt());
    // Seerr changed meanwhile (Settings → Connections): its settings are read again, from the new one
    const isOutdated = () => JSON.stringify(seerrAt()) !== asked;
    const again = () => {
      reading = null;
      return refresh();
    };
    try {
      const [radarr, sonarr, jellyfin, main] = await Promise.all(
        ['radarr', 'sonarr', 'jellyfin', 'main'].map((s) => seerr.get(`/api/v1/settings/${s}`)),
      );
      if (isOutdated()) return again();
      return use({
        ...fromSettings({ radarr, sonarr, jellyfin }),
        main: { applicationUrl: main?.applicationUrl ?? '' },
      });
    } catch (error) {
      if (isOutdated()) return again();
      const message = `couldn't read Seerr's settings (${error.message})`;
      wrong.failed(Object.assign(new Error(message), { status: error.status }));
      return false;
    }
  }

  /** Takes what was just read; whether it's different from before. */
  function use(next) {
    const hasChanged = JSON.stringify(next) !== JSON.stringify(current);
    sayOnce('radarr', placed('radarr', next.radarrs));
    sayOnce('sonarr', placed('sonarr', next.sonarrs));
    sayOnce('jellyfin', placed('jellyfin', next.jellyfin ? [next.jellyfin] : []));
    current = next;
    isRead = true;
    wrong.ok();
    return hasChanged;
  }

  // A refusal or no answer: Seerr's settings read again (at most once a minute); retried when they changed
  const onRefused = () => refresh({ force: false });
  // One API per instance (by its id in Seerr), made once: its address, key and name follow Seerr's settings
  const made = new Map();
  function instances(kind) {
    if (!isRead) {
      const app = kind === 'radarrs' ? 'Radarr' : 'Sonarr';
      throw Object.assign(new Error(`${app}: where it is isn't known yet (Seerr's settings)`), { status: 0 });
    }
    return current[kind].map(({ ref, name }) => {
      const id = `${kind}:${ref}`;
      if (!made.has(id)) made.set(id, instance(kind, ref, name));
      return made.get(id);
    });
  }

  function instance(kind, ref, name) {
    const latest = () => current[kind].find((x) => x.ref === ref) ?? null;
    return Object.defineProperties(
      api(() => latest()?.name ?? name, latest, { timeout, onRefused }),
      {
        ref: { value: ref },
        is4k: { get: () => !!latest()?.is4k },
        base: { get: () => latest()?.base ?? null },
      },
    );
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
