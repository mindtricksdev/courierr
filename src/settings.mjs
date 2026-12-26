// What Courierr does and where things are, chosen on its page (Settings → General, Connections, Features,
// Notifications) and kept in /config/settings.json. The environment can set a connection instead (COURIERR__…,
// config.mjs): that value wins and is locked on the page, and a secret from it is never written here. A change applies
// at once, no restart: every part reads what it depends on when it acts.
//
// New installs: readable notifications and the Home Assistant sensors on; everything that deletes or rewrites files
// off until someone ticks it.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { NOTIFIERS } from './notifiers.mjs';
import { CLIENTS } from './downloadclient.mjs';
import { httpUrl, parseMqttUrl, mqttTarget } from './config.mjs';

/** Each feature: its default and the one sentence the page shows under its checkbox. */
export const FEATURES = {
  notifications: { label: 'Readable notifications', default: true, help: 'Send what happened as ready-to-read messages: on MQTT (arr/notify) and to every notification connection.' },
  haSensors: { label: 'Home Assistant sensors', default: true, help: 'Publish the arr sensors (shows, movies, queues, requests) to Home Assistant through MQTT discovery.' },
  cleanupOnDelete: { label: 'Clean up after deletions in Jellyfin', default: false, destructive: true, help: 'When something is really deleted in Jellyfin, remove it from Radarr/Sonarr and clear its Seerr request so it can be requested again.' },
  cleanupDryRun: { label: 'Rehearse that cleanup (dry run)', default: false, help: 'Check every deletion as above, but remove nothing: the messages say what would have been removed.' },
  trimTracks: { label: 'Remove unused languages', default: false, destructive: true, needs: 'bazarr', help: 'Remove audio and subtitles in languages you don’t use: subtitles stay in Bazarr’s languages, audio in the original language plus those. The new copy is checked before it replaces the file.' },
  setSubtitles: { label: 'Jellyfin subtitles follow Bazarr', default: false, needs: 'bazarr', help: 'Set every Jellyfin user’s preferred subtitle language to the first language of Bazarr’s default profile, and keep every user on the Smart subtitle mode: those subtitles come on whenever the audio is in another language.' },
  cleanupDownloads: { label: 'Clean up finished downloads', default: false, destructive: true, needs: 'downloadClient', help: 'Remove stopped or finished torrents (with their data) from the download client once every video in them is in the library, or the library has it in the same or better quality; report the others never imported.' },
};

export const MASK = '********';

/** Who must sign in, like the *arr apps' Settings → General → Authentication Required. */
export const AUTH_REQUIRED = ['enabled', 'disabledForLocalAddresses'];
export const newApiKey = () => randomBytes(16).toString('hex');

/** Origins allowed to show the page in a frame (a dashboard: "http://192.168.1.5:8095"); none by default. */
export function cleanOrigins(list) {
  const out = [];
  for (const o of Array.isArray(list) ? list : String(list ?? '').split(/[\s,]+/)) {
    if (!o) continue;
    let u;
    try {
      u = new URL(o);
    } catch {
      throw new Error(`"${o}" isn't an address (http://host:port)`);
    }
    if (!/^https?:$/.test(u.protocol)) throw new Error(`"${o}" isn't an http(s) address`);
    out.push(u.origin);
  }
  return [...new Set(out)];
}

const defaults = () => ({ general: { authRequired: 'enabled', apiKey: newApiKey(), checkUpdates: true, frameFrom: [], seerrPublicUrl: '', jellyfinPublicUrl: '' }, features: Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, f.default])), notifications: [], downloadClient: null, seerr: null, bazarr: null, mqtt: null });

/** A masked secret keeps the saved one only for the same address: never sent somewhere new. */
const keep = (given, old, field, same) => (given === MASK ? (same ? (old?.[field] ?? '') : '') : String(given ?? '').trim());

/**
 * Seerr: { url, apiKey }, both needed (everything else is found through it); an empty key when `fileKey`: read from
 * Seerr's settings.json (mounted read-only at /seerr) at each use, so a new key is followed.
 */
export function cleanSeerr(c, old = null, { fileKey = false } = {}) {
  if (!c || (!c.url && !c.apiKey)) throw new Error('Seerr: its URL and API key are needed');
  const url = httpUrl(c.url, 'Seerr: the URL');
  const apiKey = keep(c.apiKey, old, 'apiKey', old?.url === url);
  if (!apiKey && !fileKey) throw new Error(`Seerr: its API key is needed${c.apiKey === MASK ? ' (the saved one is only sent to the address it was saved for)' : " (or mount Seerr's config folder at /seerr, read-only)"}`);
  return { url, apiKey };
}

/** Bazarr: { url, apiKey } (an empty key: read from its mounted config.yaml); null: none. */
export function cleanBazarr(c, old = null) {
  if (!c || !String(c.url ?? '').trim()) return null;
  const url = httpUrl(c.url, 'Bazarr: the URL');
  return { url, apiKey: keep(c.apiKey, old, 'apiKey', old?.url === url) };
}

/** The MQTT broker: { url: 'mqtt://host:port', username, password } (a login in the URL is taken out); null: none. */
export function cleanMqtt(c, old = null) {
  if (!c || !String(c.url ?? '').trim()) return null;
  const p = parseMqttUrl(c.url, 'MQTT: the URL');
  const username = p.username || String(c.username ?? '').trim();
  const password = p.password || keep(c.password, old, 'password', old?.url === p.url);
  return { url: p.url, username, password };
}

/** Checks a download client connection ({ type, url, username, password }; null: none); a masked password keeps `old`'s. */
export function cleanClient(c, old = null) {
  if (!c || !c.type) return null;
  if (!CLIENTS[c.type]) throw new Error(`unknown download client "${c.type}" (${Object.keys(CLIENTS).join(' or ')})`);
  const url = String(c.url ?? '').trim().replace(/\/+$/, '');
  try {
    if (!/^https?:$/.test(new URL(url).protocol)) throw new Error();
  } catch {
    throw new Error(`${CLIENTS[c.type]}: the URL must be an http(s) address`);
  }
  // The saved password only for the same client at the same address
  const password = c.password === MASK ? (old && old.type === c.type && old.url === url ? (old.password ?? '') : '') : String(c.password ?? '');
  return { type: c.type, url, username: String(c.username ?? '').trim(), password };
}

/** Checks and cleans a notification connection; `old`: the saved one, whose secrets a masked field keeps. Throws on a bad one. */
export function cleanConnection(c, old = null) {
  const kind = NOTIFIERS[c?.type];
  if (!kind) throw new Error(`unknown connection type "${c?.type}"`);
  const fields = {};
  // A masked secret keeps the saved one only for the same destination (same type, same server or URL)
  const sameTarget = old?.type === c.type && (kind.target ?? []).every((k) => String(old.fields?.[k] ?? '').trim() === String(c.fields?.[k] ?? '').trim());
  for (const f of kind.fields) {
    let v = c.fields?.[f.name];
    if (f.secret && v === MASK) v = sameTarget ? old.fields?.[f.name] : '';
    v = v === undefined || v === null ? '' : String(v).trim();
    if (f.required && !v) throw new Error(`${kind.label}: ${f.label} is needed`);
    if (v && f.url) {
      try {
        const u = new URL(v);
        if (!/^https?:$/.test(u.protocol)) throw new Error();
      } catch {
        throw new Error(`${kind.label}: ${f.label} must be an http(s) address`);
      }
    }
    fields[f.name] = v;
  }
  return { id: c.id || randomUUID(), type: c.type, name: String(c.name || kind.label).slice(0, 60), enabled: c.enabled !== false, fields };
}

/** A connection as the page sees it: secrets masked. */
export const masked = (c) => ({ ...c, fields: Object.fromEntries(Object.entries(c.fields).map(([k, v]) => [k, v && NOTIFIERS[c.type]?.fields.find((f) => f.name === k)?.secret ? MASK : v])) });

/** Where a connection is set: the page's own value for each section and field, unless the environment sets it. */
const SECTIONS = { seerr: ['url', 'apiKey'], bazarr: ['url', 'apiKey'], mqtt: null, downloadClient: null };
const SECRET = new Set(['apiKey', 'password']);
const PUBLIC = ['seerrPublicUrl', 'jellyfinPublicUrl'];

/**
 * { file (settings.json or null), log, overrides (config.mjs's readOverrides), readOnly (never writes: for check.mjs),
 *   keys: { seerr(), bazarr(), downloadClient() } (each one's own key or login from a mounted config folder, or null:
 *   keys.mjs) }.
 * Returns { get(), connections(), locked(), feature(name), save(next) → saved, view(), onChange(fn) }.
 */
export function settingsStore({ file = null, log = () => {}, initial = null, overrides = {}, readOnly = false, keys: mounted = {} }) {
  const none = () => null;
  const keys = { seerr: none, bazarr: none, downloadClient: none, ...mounted };
  const seerrClean = (c, old) => cleanSeerr(c, old, { fileKey: !!keys.seerr() });
  const env = { seerr: overrides.seerr ?? {}, bazarr: overrides.bazarr ?? {}, general: overrides.general ?? {}, mqtt: overrides.mqtt ?? null, downloadClient: overrides.downloadClient ?? null };
  /** What the environment sets: 'seerr.url', 'mqtt' (a whole section), 'general.seerrPublicUrl', … */
  const locked = [
    ...['seerr', 'bazarr'].flatMap((s) => SECTIONS[s].filter((f) => env[s][f]).map((f) => `${s}.${f}`)),
    ...['mqtt', 'downloadClient'].filter((s) => env[s]),
    ...PUBLIC.filter((f) => env.general[f]).map((f) => `general.${f}`),
  ];
  let current = defaults();
  try {
    if (initial) current = merge(initial);
    else if (file) current = merge(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') log(`settings: ${file} can't be read (${error.message}): the defaults until it's saved again`);
  }
  const listeners = [];

  function merge(saved) {
    const d = defaults();
    const features = { ...d.features };
    for (const k of Object.keys(features)) if (typeof saved?.features?.[k] === 'boolean') features[k] = saved.features[k];
    const notifications = [];
    for (const c of saved?.notifications ?? []) {
      try {
        notifications.push(cleanConnection(c, c));
      } catch (error) {
        log(`settings: a notification connection was left out (${error.message})`);
      }
    }
    const general = { ...d.general };
    if (AUTH_REQUIRED.includes(saved?.general?.authRequired)) general.authRequired = saved.general.authRequired;
    if (/^[0-9a-f]{32}$/.test(saved?.general?.apiKey ?? '')) general.apiKey = saved.general.apiKey;
    if (typeof saved?.general?.checkUpdates === 'boolean') general.checkUpdates = saved.general.checkUpdates;
    try {
      general.frameFrom = cleanOrigins(saved?.general?.frameFrom ?? []);
    } catch (error) {
      log(`settings: the frame origins were left out (${error.message})`);
    }
    for (const f of PUBLIC) {
      try {
        general[f] = saved?.general?.[f] ? httpUrl(saved.general[f], f) : '';
      } catch (error) {
        log(`settings: ${error.message}: left out`);
      }
    }
    const section = (name, clean) => {
      try {
        return saved?.[name] ? clean(saved[name], saved[name]) : null;
      } catch (error) {
        log(`settings: ${name} was left out (${error.message})`);
        return null;
      }
    };
    return { general, features, notifications, downloadClient: section('downloadClient', cleanClient), seerr: section('seerr', seerrClean), bazarr: section('bazarr', cleanBazarr), mqtt: section('mqtt', cleanMqtt) };
  }

  /** A section's fields as used: the environment's where it sets them, else the page's. */
  function merged(name, state = current) {
    const saved = state[name];
    const e = env[name];
    const out = { url: e.url || saved?.url || '' };
    // A saved key belongs to the address it was saved with: never sent to another one the environment names
    out.apiKey = e.apiKey || (saved?.url === out.url ? (saved?.apiKey ?? '') : '');
    return out;
  }

  /** No password given: Radarr's own (keys.mjs), for the same client at the same address only. */
  function withLogin(c) {
    const own = c && !c.password ? keys.downloadClient() : null;
    if (!own || own.type !== c.type || own.url !== c.url || (c.username && c.username !== own.username)) return c;
    return { ...c, username: own.username, password: own.password };
  }

  /**
   * The connections as used: { seerr: { url, key } | null, bazarr: { url, key | null } | null, downloadClient, mqtt:
   * { host, port, username, password } | null, seerrPublicUrl, jellyfinPublicUrl }.
   */
  function connections(state = current) {
    const s = merged('seerr', state);
    const b = merged('bazarr', state);
    const m = env.mqtt ?? state.mqtt;
    return {
      // No key given: the app's own, from its mounted config folder (read at each use: a new key is followed)
      seerr: s.url && (s.apiKey || keys.seerr()) ? { url: s.url, key: s.apiKey || keys.seerr() } : null,
      bazarr: b.url ? { url: b.url, key: b.apiKey || keys.bazarr() } : null,
      downloadClient: withLogin(env.downloadClient ?? state.downloadClient),
      mqtt: m ? mqttTarget(m) : null,
      seerrPublicUrl: env.general.seerrPublicUrl || state.general.seerrPublicUrl || '',
      jellyfinPublicUrl: env.general.jellyfinPublicUrl || state.general.jellyfinPublicUrl || '',
    };
  }

  /** The settings `next` would make (checked; throws on a bad one), without keeping them. */
  function build(next) {
    const features = { ...current.features };
    for (const k of Object.keys(features)) if (typeof next?.features?.[k] === 'boolean') features[k] = next.features[k];
    const notifications = next?.notifications ? next.notifications.map((c) => cleanConnection(c, current.notifications.find((o) => o.id === c.id))) : current.notifications;
    const general = { ...current.general };
    if (next?.general?.authRequired !== undefined) {
      if (!AUTH_REQUIRED.includes(next.general.authRequired)) throw new Error('Authentication Required is "enabled" or "disabledForLocalAddresses"');
      general.authRequired = next.general.authRequired;
    }
    if (typeof next?.general?.checkUpdates === 'boolean') general.checkUpdates = next.general.checkUpdates;
    if (next?.general?.frameFrom !== undefined) general.frameFrom = cleanOrigins(next.general.frameFrom);
    for (const f of PUBLIC) if (typeof next?.general?.[f] === 'string' && !env.general[f]) general[f] = next.general[f].trim() ? httpUrl(next.general[f], f === 'seerrPublicUrl' ? "Seerr's public URL" : "Jellyfin's public URL") : '';
    // A whole section the environment sets can't be changed here
    const whole = (name, clean) => (next && name in next && !env[name] ? clean(next[name], current[name]) : current[name]);
    // Seerr and Bazarr: the environment's fields win; a secret from it isn't written to settings.json
    const fields = (name, clean) => {
      if (!next || !(name in next)) return current[name];
      const e = env[name];
      const given = next[name] ? { ...next[name], ...(e.url ? { url: e.url } : {}) } : null;
      if (e.apiKey && given) given.apiKey = e.apiKey;
      const c = clean(given, current[name]);
      if (c && e.apiKey) c.apiKey = current[name]?.url === c.url ? (current[name]?.apiKey ?? '') : '';
      return c;
    };
    const seerr = fields('seerr', (c, old) => (env.seerr.url && env.seerr.apiKey ? old : seerrClean(c, old)));
    const bazarr = fields('bazarr', cleanBazarr);
    const downloadClient = whole('downloadClient', cleanClient);
    const mqtt = whole('mqtt', cleanMqtt);
    return { general, features, notifications, downloadClient, seerr, bazarr, mqtt };
  }

  // A new install (or a settings file without a key): its API key is made and kept now
  if (file) {
    try {
      const was = JSON.parse(readFileSync(file, 'utf8'));
      if (was?.general?.apiKey !== current.general.apiKey) write();
    } catch (error) {
      // Only a missing file is made: an unreadable one is left for a person to look at
      if (error.code === 'ENOENT') write();
    }
  }
  function write() {
    if (!file || readOnly) return;
    try {
      saveJson(file, current, { pretty: true, mode: 0o600 });
    } catch (error) {
      log(`settings: couldn't keep ${file} (${error.message})`);
      throw error;
    }
  }

  return {
    get: () => current,
    feature: (name) => !!current.features[name],
    /** The settings as the page may see them (secrets masked). */
    connections,
    /** What the environment sets (locked on the page). */
    locked: () => locked,
    /** The settings as the page may see them: what's used (the environment's values where it sets them), secrets masked. */
    view() {
      const mask = (o) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SECRET.has(k) && v ? MASK : v])) : null);
      const s = merged('seerr');
      const b = merged('bazarr');
      const general = { authRequired: current.general.authRequired, checkUpdates: current.general.checkUpdates, frameFrom: current.general.frameFrom };
      for (const f of PUBLIC) general[f] = env.general[f] || current.general[f] || '';
      // Whose settings the client's login is read from, when it is
      const dc = env.downloadClient ?? current.downloadClient;
      const own = keys.downloadClient();
      const login = own && (!dc || (!dc.password && withLogin(dc) !== dc)) ? own.from : null;
      return { keyFiles: { seerr: !!keys.seerr(), bazarr: !!keys.bazarr(), downloadClient: login }, general, features: current.features, notifications: current.notifications.map(masked), downloadClient: mask(dc), seerr: s.url || s.apiKey ? mask(s) : null, bazarr: b.url ? mask(b) : null, mqtt: mask(env.mqtt ?? current.mqtt), locked };
    },
    apiKey: () => current.general.apiKey,
    /** A new API key (the old one stops working at once). */
    regenerateKey() {
      current = { ...current, general: { ...current.general, apiKey: newApiKey() } };
      write();
      log('settings: a new API key was made');
      return current.general.apiKey;
    },
    /**
     * Saves { general?, features?, notifications?, downloadClient?, seerr?, bazarr?, mqtt? } (a masked secret keeps its
     * value for the same address); throws on a bad one. What the environment sets stays as it says.
     */
    /** A section as it would be used if `value` were saved (Settings' Test buttons): connections()'s shape. */
    candidate: (name, value) => connections(build({ [name]: value }))[name],
    save(next) {
      const before = current;
      current = build(next);
      write();
      const { general, features } = current;
      if (general.authRequired !== before.general.authRequired) log(`settings: authentication ${general.authRequired === 'enabled' ? 'required for everyone' : 'not required from local addresses'}`);
      const changed = Object.keys(features).filter((k) => features[k] !== before.features[k]);
      if (changed.length) log(`settings: ${changed.map((k) => `${FEATURES[k].label} ${features[k] ? 'on' : 'off'}`).join('; ')}`);
      const moved = ['seerr', 'bazarr', 'downloadClient', 'mqtt'].filter((k) => JSON.stringify(current[k]) !== JSON.stringify(before[k]));
      if (moved.length) log(`settings: connections changed: ${moved.join(', ')}`);
      for (const fn of listeners) fn(current, before);
      return current;
    },
    onChange: (fn) => listeners.push(fn),
  };
}
