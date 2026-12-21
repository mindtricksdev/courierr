// Where things are: set on the page (Settings → Connections, kept in /config/settings.json by settings.mjs), or in the
// environment as optional overrides, named like the *arr apps' (COURIERR__SECTION__KEY, README.md, "Settings"). A value
// the environment sets wins, and the page shows it locked. Radarr, Sonarr and Jellyfin (their addresses and API keys)
// are read from Seerr's own settings (services.mjs).
import { readFileSync } from 'node:fs';
import { fromUrl } from './downloadclient.mjs';
import { trimSlash as trim } from './files.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Thrown for a setting that's wrong: main.mjs says it and exits. */
export class ConfigError extends Error {}

/** Where Courierr keeps its state (fixed; mount a volume there to keep it across recreates). */
export const DATA_DIR = '/config';
/** Where Bazarr's config.yaml is looked for (its folder mounted read-only), when no key is given. */
export const BAZARR_CONFIG = '/bazarr/config.yaml';
/** Where Seerr's settings.json is looked for (its config folder mounted read-only at /seerr): its API key, no typing. */
export const SEERR_SETTINGS = '/seerr/settings.json';

/**
 * The environment's overrides: COURIERR__<SECTION>__<KEY> → [section, field, kind]. A section a single URL describes
 * (its login included: the download client, MQTT) is set as a whole.
 */
export const ENV = {
  COURIERR__SEERR__URL: ['seerr', 'url', 'http'],
  COURIERR__SEERR__APIKEY: ['seerr', 'apiKey', 'secret'],
  COURIERR__BAZARR__URL: ['bazarr', 'url', 'http'],
  COURIERR__BAZARR__APIKEY: ['bazarr', 'apiKey', 'secret'],
  COURIERR__DOWNLOADCLIENT__URL: ['downloadClient', null, 'downloadClient'],
  COURIERR__MQTT__URL: ['mqtt', null, 'mqtt'],
  COURIERR__GENERAL__SEERRPUBLICURL: ['general', 'seerrPublicUrl', 'http'],
  COURIERR__GENERAL__JELLYFINPUBLICURL: ['general', 'jellyfinPublicUrl', 'http'],
};

/** Names read before 3.2.0, and what replaced them: not read any more, only pointed out in the log. */
export const RETIRED = {
  SEERR_URL: 'COURIERR__SEERR__URL',
  SEERR_API_KEY: 'COURIERR__SEERR__APIKEY',
  BAZARR_URL: 'COURIERR__BAZARR__URL',
  BAZARR_API_KEY: 'COURIERR__BAZARR__APIKEY',
  DOWNLOAD_CLIENT_URL: 'COURIERR__DOWNLOADCLIENT__URL',
  MQTT_URL: 'COURIERR__MQTT__URL',
  SEERR_PUBLIC_URL: 'COURIERR__GENERAL__SEERRPUBLICURL',
  JELLYFIN_PUBLIC_URL: 'COURIERR__GENERAL__JELLYFINPUBLICURL',
};

/** An http(s) address without its trailing slash; throws `what: …` for anything else. */
export function httpUrl(text, what) {
  const v = trim(String(text ?? '').trim());
  let u;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${what} must be an http(s) address`);
  }
  if (!/^https?:$/.test(u.protocol)) throw new ConfigError(`${what} must be an http(s) address`);
  return v;
}

/** mqtt://user:pass@host:port → { url: 'mqtt://host:port', username, password } (mqtts isn't supported: plain TCP). */
export function parseMqttUrl(text, what = 'MQTT') {
  let u;
  try {
    u = new URL(String(text ?? '').trim());
  } catch {
    throw new ConfigError(`${what} is not a URL (mqtt://user:password@host:1883)`);
  }
  if (u.protocol !== 'mqtt:') throw new ConfigError(`${what}: ${u.protocol} isn't supported, only mqtt://`);
  if (!u.hostname) throw new ConfigError(`${what}: no host`);
  return { url: `mqtt://${u.host}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

/** { url: 'mqtt://host:port', username, password } → what the MQTT client takes. */
export const mqttTarget = (m) => {
  const u = new URL(m.url);
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 1883), username: m.username ?? '', password: m.password ?? '' };
};

/**
 * The environment's overrides, checked: { seerr: { url?, apiKey? }, bazarr: {…}, downloadClient?, mqtt?, general: {…} },
 * and `notes`: what the log should say (a retired or unknown name). Names are matched whatever their case, like the
 * *arr apps'. Throws a ConfigError for a value that's wrong.
 */
export function readOverrides(env = process.env) {
  const o = { seerr: {}, bazarr: {}, general: {} };
  const notes = [];
  for (const [rawName, raw] of Object.entries(env)) {
    const name = rawName.toUpperCase();
    if (RETIRED[rawName] && raw) notes.push(`${rawName} isn't read any more: set it on the page (Settings → Connections) or as ${RETIRED[rawName]}`);
    if (!name.startsWith('COURIERR__')) continue;
    const def = ENV[name];
    if (!def) {
      notes.push(`${rawName} isn't a Courierr setting: ignored (README.md, "Settings")`);
      continue;
    }
    const value = String(raw ?? '').trim();
    if (!value) continue;
    const [section, field, kind] = def;
    if (kind === 'http') o[section][field] = httpUrl(value, name);
    else if (kind === 'secret') o[section][field] = value;
    else if (kind === 'mqtt') o.mqtt = parseMqttUrl(value, name);
    else if (kind === 'downloadClient') {
      try {
        o.downloadClient = fromUrl(value);
      } catch (error) {
        throw new ConfigError(`${name}: ${error.message}`);
      }
    }
  }
  return { overrides: o, notes };
}

/**
 * The environment's overrides and Courierr's internal values. Everything else (where Seerr, Bazarr, the download client
 * and the broker are; what Courierr does) is on the page.
 */
export function readConfig(env = process.env) {
  const { overrides, notes } = readOverrides(env);
  return {
    overrides,
    notes,
    // Internal, not settings:
    // its page and API (README.md, "The page")
    port: 8484,
    // its state (cursors, the library index, settings.json, the status file): /config, a volume or not
    dataDir: DATA_DIR,
    bazarrConfig: BAZARR_CONFIG,
    seerrSettings: SEERR_SETTINGS,
    discoveryPrefix: 'homeassistant',
    seerrPollMs: 60000,
    libraryPollMs: 30000,
    // How long something must stay gone from Jellyfin to count as deleted: shorter could take an upgrade or a rename
    // (Jellyfin drops the old item, then adds the new one) for a deletion
    settleMs: 30000,
    sensorsEveryMs: 300000,
  };
}
