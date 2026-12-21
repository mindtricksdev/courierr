// What Courierr does is chosen on its page (Settings → Features, Settings → Notifications) and kept in
// /config/settings.json; the environment only says where things are (config.mjs). A change applies at once, no
// restart: every part reads the feature it depends on when it acts.
//
// New installs: readable notifications and the Home Assistant sensors on; everything that deletes or rewrites files
// off until someone ticks it.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { NOTIFIERS } from './notifiers.mjs';
import { CLIENTS } from './downloadclient.mjs';

/** Each feature: its default and the one sentence the page shows under its checkbox. */
export const FEATURES = {
  notifications: { label: 'Readable notifications', default: true, help: 'Send what happened as ready-to-read messages: on MQTT (arr/notify) and to every notification connection.' },
  haSensors: { label: 'Home Assistant sensors', default: true, help: 'Publish the arr sensors (shows, movies, queues, requests) to Home Assistant through MQTT discovery.' },
  cleanupOnDelete: { label: 'Clean up after deletions in Jellyfin', default: false, destructive: true, help: 'When something is really deleted in Jellyfin, remove it from Radarr/Sonarr and clear its Seerr request so it can be requested again.' },
  cleanupDryRun: { label: 'Rehearse that cleanup (dry run)', default: false, help: 'Check every deletion as above, but remove nothing: the messages say what would have been removed.' },
  trimTracks: { label: 'Tracks follow Bazarr’s languages', default: false, destructive: true, needs: 'bazarr', help: 'Keep only the subtitles in Bazarr’s languages and the audio in the original language plus those, with a lossless remux checked before it replaces the file.' },
  setSubtitles: { label: 'Jellyfin subtitles follow Bazarr', default: false, needs: 'bazarr', help: 'Set every Jellyfin user’s preferred subtitle language to the first language of Bazarr’s default profile, and keep every user on the Smart subtitle mode: those subtitles come on whenever the audio is in another language.' },
  cleanupDownloads: { label: 'Clean up finished downloads', default: false, destructive: true, needs: 'downloadClient', help: 'Remove stopped or finished torrents (with their data) from the download client once every video in them is in the library; report the ones never imported.' },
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

const defaults = () => ({ general: { authRequired: 'enabled', apiKey: newApiKey(), checkUpdates: true, frameFrom: [] }, features: Object.fromEntries(Object.entries(FEATURES).map(([k, f]) => [k, f.default])), notifications: [], downloadClient: null });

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
  const same = old && old.type === c.type && old.url === url;
  const password = c.password === MASK ? (same ? (old.password ?? '') : '') : String(c.password ?? '');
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

/** { file (settings.json or null), log }. Returns { get(), feature(name), save(next) → saved, view(), onChange(fn) }. */
export function settingsStore({ file = null, log = () => {}, initial = null }) {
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
    let downloadClient = null;
    try {
      downloadClient = cleanClient(saved?.downloadClient, saved?.downloadClient);
    } catch (error) {
      log(`settings: the download client was left out (${error.message})`);
    }
    return { general, features, notifications, downloadClient };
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
    if (!file) return;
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
    view: () => ({ general: { authRequired: current.general.authRequired, checkUpdates: current.general.checkUpdates, frameFrom: current.general.frameFrom }, features: current.features, notifications: current.notifications.map(masked), downloadClient: current.downloadClient ? { ...current.downloadClient, password: current.downloadClient.password ? MASK : '' } : null }),
    apiKey: () => current.general.apiKey,
    /** A new API key (the old one stops working at once). */
    regenerateKey() {
      current = { ...current, general: { ...current.general, apiKey: newApiKey() } };
      write();
      log('settings: a new API key was made');
      return current.general.apiKey;
    },
    /** Saves { general?: { authRequired }, features?, notifications? } (a masked secret keeps its value); throws on a bad connection. */
    save(next) {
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
      const downloadClient = next && 'downloadClient' in next ? cleanClient(next.downloadClient, current.downloadClient) : current.downloadClient;
      const before = current;
      current = { general, features, notifications, downloadClient };
      write();
      if (general.authRequired !== before.general.authRequired) log(`settings: authentication ${general.authRequired === 'enabled' ? 'required for everyone' : 'not required from local addresses'}`);
      const changed = Object.keys(features).filter((k) => features[k] !== before.features[k]);
      if (changed.length) log(`settings: ${changed.map((k) => `${FEATURES[k].label} ${features[k] ? 'on' : 'off'}`).join('; ')}`);
      for (const fn of listeners) fn(current, before);
      return current;
    },
    onChange: (fn) => listeners.push(fn),
  };
}
