// What Courierr does and where things are, chosen on its page (Settings → General, Connections, Features,
// Notifications) and kept in /config/settings.json. The environment can set a connection instead (COURIERR__…,
// config.mjs): that value wins and is locked on the page, and a secret from it is never written here. A change applies
// at once, no restart: every part reads what it depends on when it acts.
//
// This file: the settings kept, used and shown. In settings/: the features (features.mjs) and how what's given is
// checked (clean.mjs).
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { httpUrl, mqttTarget } from './config.mjs';
import { saveJson } from './files.mjs';
import {
  cleanBazarr,
  cleanClient,
  cleanConnection,
  cleanMqtt,
  cleanOrigins,
  cleanSeerr,
  MASK,
  masked,
} from './settings/clean.mjs';
import { FEATURES } from './settings/features.mjs';

/** Who must sign in, like the *arr apps' Settings → General → Authentication Required. */
const AUTH_REQUIRED = ['enabled', 'disabledForLocalAddresses'];
const API_KEY = /^[0-9a-f]{32}$/;
const PUBLIC_URLS = { seerrPublicUrl: "Seerr's public URL", jellyfinPublicUrl: "Jellyfin's public URL" };
const CONNECTIONS = ['seerr', 'bazarr', 'downloadClient', 'mqtt'];
const SECRETS = new Set(['apiKey', 'password']);
/** What only a signed-in administrator may change, and how the page calls it. */
const GUARDED = {
  connections: (s) => [CONNECTIONS.map((k) => s[k]), Object.keys(PUBLIC_URLS).map((k) => s.general[k])],
  notifications: (s) => s.notifications,
  'who may sign in': (s) => [s.general.authRequired, s.general.frameFrom],
};

const newApiKey = () => randomBytes(16).toString('hex');
const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const defaults = () => ({
  general: {
    authRequired: 'enabled',
    apiKey: newApiKey(),
    checkUpdates: true,
    frameFrom: [],
    seerrPublicUrl: '',
    jellyfinPublicUrl: '',
  },
  features: Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, f.default])),
  notifications: [],
  downloadClient: null,
  seerr: null,
  bazarr: null,
  mqtt: null,
  // Those taken out on the page: never connected again by themselves (auto.mjs)
  disconnected: [],
});

/** `features` with those `given` (true or false) changed. */
const withFeatures = (features, given) =>
  Object.fromEntries(Object.entries(features).map(([k, on]) => [k, typeof given?.[k] === 'boolean' ? given[k] : on]));

/** A section's secrets masked; null when it isn't set. */
function maskSecrets(section) {
  if (!section) return null;
  return Object.fromEntries(Object.entries(section).map(([k, v]) => [k, v && SECRETS.has(k) ? MASK : v]));
}

/**
 * { file (settings.json or null), log, initial (instead of the file, for the tests), overrides (config.mjs's
 *   readOverrides), readOnly (never writes: for check.mjs), keys: { seerr(), bazarr(), downloadClient() } (each one's
 *   own key or login from a mounted config folder, or null: keys.mjs) }.
 * Returns { get(), feature(name), connections(), candidate(kind, value), guardedIn(next), view(), locked(), save(next),
 * apiKey(), regenerateKey(), onChange(fn) }.
 */
export function settingsStore({
  file = null,
  log = () => {},
  initial = null,
  overrides = {},
  readOnly = false,
  keys: mounted = {},
}) {
  const none = () => null;
  const keys = { seerr: none, bazarr: none, downloadClient: none, ...mounted };
  const clean = {
    seerr: (c, old) => cleanSeerr(c, old, { fileKey: !!keys.seerr() }),
    bazarr: cleanBazarr,
    downloadClient: cleanClient,
    mqtt: cleanMqtt,
  };
  // The environment's: Seerr's and Bazarr's field by field, the download client and the broker as a whole
  const env = { seerr: {}, bazarr: {}, general: {}, mqtt: null, downloadClient: null, ...overrides };
  const locked = [
    ...['seerr', 'bazarr'].flatMap((k) => ['url', 'apiKey'].filter((f) => env[k][f]).map((f) => `${k}.${f}`)),
    ...['mqtt', 'downloadClient'].filter((k) => env[k]),
    ...Object.keys(PUBLIC_URLS)
      .filter((f) => env.general[f])
      .map((f) => `general.${f}`),
  ];
  const listeners = [];
  // The file is there and can't be read, or something in it was left out: the next save would lose it
  let losesSome = false;
  let current = read();

  // ---- the file

  function read() {
    try {
      if (initial) return load(initial);
      if (file) return load(JSON.parse(readFileSync(file, 'utf8')));
    } catch (error) {
      losesSome = !!file && error.code !== 'ENOENT';
      if (losesSome) log(`settings: ${file} can't be read (${error.message}): the defaults until it's saved again`);
    }
    return defaults();
  }

  /** What's saved, over the defaults. A bad value is left out and said; the rest stays. */
  function load(saved) {
    const orLeftOut = (what, make, otherwise) => {
      try {
        return make();
      } catch (error) {
        log(`settings: ${what} left out (${error.message})`);
        losesSome = true;
        return otherwise;
      }
    };
    const notifications = [];
    for (const c of saved?.notifications ?? []) {
      const connection = orLeftOut('a notification connection was', () => cleanConnection(c, c), null);
      if (connection) notifications.push(connection);
    }

    const { general, features } = defaults();
    const given = saved?.general ?? {};
    if (AUTH_REQUIRED.includes(given.authRequired)) general.authRequired = given.authRequired;
    if (API_KEY.test(given.apiKey ?? '')) general.apiKey = given.apiKey;
    if (typeof given.checkUpdates === 'boolean') general.checkUpdates = given.checkUpdates;
    general.frameFrom = orLeftOut('the frame origins were', () => cleanOrigins(given.frameFrom ?? []), []);
    for (const [field, name] of Object.entries(PUBLIC_URLS))
      if (given[field]) general[field] = orLeftOut(`${name} was`, () => httpUrl(given[field], 'it'), '');

    const section = (name) =>
      saved?.[name] ? orLeftOut(`${name} was`, () => clean[name](saved[name], saved[name]), null) : null;
    return {
      general,
      features: withFeatures(features, saved?.features),
      notifications,
      downloadClient: section('downloadClient'),
      seerr: section('seerr'),
      bazarr: section('bazarr'),
      mqtt: section('mqtt'),
      disconnected: CONNECTIONS.filter((k) => saved?.disconnected?.includes?.(k)),
    };
  }

  /** Keeps `next`, then uses it: what can't be kept (throws) isn't used either. */
  function keep(next) {
    if (file && !readOnly) {
      try {
        if (losesSome) setAside();
        saveJson(file, next, { pretty: true, mode: 0o600 });
      } catch (error) {
        log(`settings: couldn't keep ${file} (${error.message})`);
        throw error;
      }
    }
    current = next;
  }

  /** The file that couldn't be read whole is kept next to the new one, for a person to look at; so are earlier ones. */
  function setAside() {
    let aside = `${file}.bad`;
    for (let n = 2; existsSync(aside); n++) aside = `${file}.bad${n}`;
    try {
      copyFileSync(file, aside);
    } catch (error) {
      // Not Courierr's to read: moved, then. Whatever else went wrong (a full disk), the file stays where it is
      if (error.code !== 'EACCES') throw error;
      renameSync(file, aside);
    }
    losesSome = false;
    log(`settings: the file that couldn't be read is kept as ${aside}`);
  }

  /** A new install, or a settings file without an API key: one is made and kept now. */
  function keepNewKey() {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved?.general?.apiKey !== current.general.apiKey) keep(current);
    } catch (error) {
      // Only a missing file is made: an unreadable one stays until something is saved
      if (error.code === 'ENOENT') keep(current);
    }
  }

  // ---- as used

  /** Seerr or Bazarr: the environment's fields where it sets them, else the page's. */
  function merged(name, state = current) {
    const saved = state[name];
    const url = env[name].url || saved?.url || '';
    // A saved key belongs to the address it was saved with: never sent to another one the environment names
    const savedKey = saved?.url === url ? saved?.apiKey : '';
    return { url, apiKey: env[name].apiKey || savedKey || '' };
  }

  /** No password given: Radarr's own (keys.mjs), for the same client at the same address only. */
  function withLogin(c) {
    const own = c && !c.password ? keys.downloadClient() : null;
    if (!own || own.type !== c.type || own.url !== c.url || (c.username && c.username !== own.username)) return c;
    return { ...c, username: own.username, password: own.password };
  }

  const publicUrl = (field, state = current) => env.general[field] || state.general[field] || '';

  /**
   * The connections as used: { seerr: { url, key } | null, bazarr: { url, key | null } | null, downloadClient, mqtt:
   * { host, port, username, password } | null, seerrPublicUrl, jellyfinPublicUrl }. A key that isn't given is the app's
   * own, from its mounted config folder: read at each use, so a new one is followed.
   */
  function connections(state = current) {
    const seerr = merged('seerr', state);
    const seerrKey = seerr.apiKey || keys.seerr();
    const bazarr = merged('bazarr', state);
    const mqtt = env.mqtt ?? state.mqtt;
    return {
      seerr: seerr.url && seerrKey ? { url: seerr.url, key: seerrKey } : null,
      bazarr: bazarr.url ? { url: bazarr.url, key: bazarr.apiKey || keys.bazarr() } : null,
      downloadClient: withLogin(env.downloadClient ?? state.downloadClient),
      mqtt: mqtt ? mqttTarget(mqtt) : null,
      seerrPublicUrl: publicUrl('seerrPublicUrl', state),
      jellyfinPublicUrl: publicUrl('jellyfinPublicUrl', state),
    };
  }

  // ---- as changed

  /** The settings `next` would make of `base` (checked; throws on a bad one), without keeping them. */
  function build(next, base = current) {
    const given = next || {};
    const savedConnection = (c) => base.notifications.find((o) => o.id === c.id);
    const made = {
      general: buildGeneral(given.general ?? {}, base),
      features: withFeatures(base.features, given.features),
      notifications: given.notifications?.map((c) => cleanConnection(c, savedConnection(c))) ?? base.notifications,
      downloadClient: buildWhole('downloadClient', given, base),
      seerr: buildFields('seerr', given, base),
      bazarr: buildFields('bazarr', given, base),
      mqtt: buildWhole('mqtt', given, base),
    };
    const isOut = (k) => !made[k] && (!!base[k] || base.disconnected.includes(k));
    return { ...made, disconnected: CONNECTIONS.filter(isOut) };
  }

  function buildGeneral(given, base) {
    const general = { ...base.general };
    if (given.authRequired !== undefined) {
      if (!AUTH_REQUIRED.includes(given.authRequired))
        throw new Error('Authentication Required is "enabled" or "disabledForLocalAddresses"');
      general.authRequired = given.authRequired;
    }
    if (typeof given.checkUpdates === 'boolean') general.checkUpdates = given.checkUpdates;
    if (given.frameFrom !== undefined) general.frameFrom = cleanOrigins(given.frameFrom);
    for (const [field, name] of Object.entries(PUBLIC_URLS)) {
      if (typeof given[field] !== 'string' || env.general[field]) continue;
      general[field] = given[field].trim() ? httpUrl(given[field], name) : '';
    }
    return general;
  }

  /** The download client or the broker: not changed when the environment sets it. */
  const buildWhole = (name, given, base) =>
    name in given && !env[name] ? clean[name](given[name], base[name]) : base[name];

  /** Seerr or Bazarr: the environment's fields win, and a secret from it isn't written to settings.json. */
  function buildFields(name, given, base) {
    const saved = base[name];
    const { url, apiKey } = env[name];
    if (!(name in given) || (name === 'seerr' && url && apiKey)) return saved;
    const section = given[name] ? { ...given[name], ...(url ? { url } : {}), ...(apiKey ? { apiKey } : {}) } : null;
    const next = clean[name](section, saved);
    if (next && apiKey) next.apiKey = (saved?.url === next.url && saved.apiKey) || '';
    return next;
  }

  /**
   * Which of the GUARDED settings `next` would change, by name (throws on a bad one, as save() does). Each saved secret
   * is replaced by a random one first: only one sent back masked is unchanged, whatever else is sent is a change. Were
   * it compared with the saved one, the answer would tell a visitor who guesses when the guess is right.
   */
  function guardedIn(next) {
    // (an address: some secrets are one, like a webhook's)
    const standIn = `http://${randomBytes(16).toString('hex')}/`;
    const hidden = (section) =>
      section && Object.fromEntries(Object.entries(section).map(([k, v]) => [k, v === MASK ? standIn : v]));
    const now = {
      ...current,
      notifications: current.notifications.map((c) => ({ ...c, fields: hidden(masked(c).fields) })),
      ...Object.fromEntries(CONNECTIONS.map((k) => [k, hidden(maskSecrets(current[k]))])),
    };
    const then = build(next, now);
    return Object.keys(GUARDED).filter((name) => !isSame(GUARDED[name](then), GUARDED[name](now)));
  }

  function sayChanges(before) {
    const { general, features } = current;
    if (general.authRequired !== before.general.authRequired) {
      const who = general.authRequired === 'enabled' ? 'required for everyone' : 'not required from local addresses';
      log(`settings: authentication ${who}`);
    }
    const switched = Object.keys(features).filter((k) => features[k] !== before.features[k]);
    if (switched.length)
      log(`settings: ${switched.map((k) => `${FEATURES[k].label} ${features[k] ? 'on' : 'off'}`).join('; ')}`);
    const moved = CONNECTIONS.filter((k) => !isSame(current[k], before[k]));
    if (moved.length) log(`settings: connections changed: ${moved.join(', ')}`);
  }

  // ---- as shown

  /** Whose settings the download client's login is read from, when it is; else null. */
  function loginFrom(client) {
    const own = keys.downloadClient();
    const isTheirs = !client || (!client.password && withLogin(client) !== client);
    return own && isTheirs ? own.from : null;
  }

  function view() {
    const { authRequired, checkUpdates, frameFrom } = current.general;
    const seerr = merged('seerr');
    const bazarr = merged('bazarr');
    const client = env.downloadClient ?? current.downloadClient;
    return {
      keyFiles: { seerr: !!keys.seerr(), bazarr: !!keys.bazarr(), downloadClient: loginFrom(client) },
      general: {
        authRequired,
        checkUpdates,
        frameFrom,
        seerrPublicUrl: publicUrl('seerrPublicUrl'),
        jellyfinPublicUrl: publicUrl('jellyfinPublicUrl'),
      },
      features: current.features,
      notifications: current.notifications.map(masked),
      downloadClient: maskSecrets(client),
      seerr: seerr.url || seerr.apiKey ? maskSecrets(seerr) : null,
      bazarr: bazarr.url ? maskSecrets(bazarr) : null,
      mqtt: maskSecrets(env.mqtt ?? current.mqtt),
      locked,
    };
  }

  keepNewKey();

  return {
    get: () => current,
    feature: (name) => !!current.features[name],
    connections,
    /** A connection as it would be used if `value` were saved (Settings' Test buttons): connections()'s shape. */
    candidate: (kind, value) => connections(build({ [kind]: value }))[kind],
    guardedIn,
    /** The settings as the page may see them: what's used (the environment's where it sets them), secrets masked. */
    view,
    /**
     * What the environment sets, locked on the page: 'seerr.url', 'mqtt' (the whole section), 'general.seerrPublicUrl'…
     */
    locked: () => locked,
    /**
     * Saves { general?, features?, notifications?, downloadClient?, seerr?, bazarr?, mqtt? } (a masked secret keeps its
     * value for the same address); throws on a bad one. What the environment sets stays as it says.
     */
    save(next) {
      const before = current;
      keep(build(next));
      sayChanges(before);
      for (const fn of listeners) fn(current, before);
      return current;
    },
    apiKey: () => current.general.apiKey,
    /** A new API key (the old one stops working at once). */
    regenerateKey() {
      keep({ ...current, general: { ...current.general, apiKey: newApiKey() } });
      log('settings: a new API key was made');
      return current.general.apiKey;
    },
    /** `fn(current, before)` is called after each save. */
    onChange: (fn) => listeners.push(fn),
  };
}
