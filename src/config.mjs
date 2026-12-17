// Courierr's settings, from the environment (README.md, "Settings"). Three are needed: SEERR_URL, SEERR_API_KEY and
// MQTT_URL. Radarr, Sonarr and Jellyfin (their addresses and API keys) are read from Seerr's own settings (services.mjs).
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Thrown for a setting that's missing or wrong: main.mjs says it and exits. */
export class ConfigError extends Error {}

const truthy = (v, fallback) => {
  if (v === undefined || v === '') return fallback;
  if (/^(1|true|yes|on)$/i.test(v)) return true;
  if (/^(0|false|no|off)$/i.test(v)) return false;
  throw new ConfigError(`"${v}" is neither true nor false`);
};

/** mqtt://user:pass@host:port (mqtts isn't supported: the client speaks plain TCP). */
export function parseMqttUrl(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new ConfigError('MQTT_URL is not a URL (mqtt://user:password@host:1883)');
  }
  if (u.protocol !== 'mqtt:') throw new ConfigError(`MQTT_URL: ${u.protocol} isn't supported, only mqtt://`);
  return { host: u.hostname, port: Number(u.port || 1883), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

/** http://user:pass@host:9091 (the RPC path /transmission/rpc is added when the URL has none). */
export function parseTransmissionUrl(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new ConfigError('TRANSMISSION_URL is not a URL (http://user:password@transmission:9091)');
  }
  const user = decodeURIComponent(u.username);
  const pass = decodeURIComponent(u.password);
  u.username = '';
  u.password = '';
  if (u.pathname === '/' || u.pathname === '') u.pathname = '/transmission/rpc';
  return { url: u.toString(), user, pass };
}

const seconds = (env, name, fallback) => {
  const v = env[name];
  if (v === undefined || v === '') return fallback * 1000;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} must be a number of seconds`);
  return n * 1000;
};

const trim = (url) => (url ? url.replace(/\/+$/, '') : '');

/** The settings, checked. */
export function readConfig(env = process.env) {
  const need = (name) => {
    if (!env[name]) throw new ConfigError(`${name} isn't set`);
    return env[name];
  };
  const discovery = env.MQTT_DISCOVERY;
  return {
    seerr: { url: trim(need('SEERR_URL')), key: need('SEERR_API_KEY') },
    mqtt: parseMqttUrl(need('MQTT_URL')),
    cleanup: truthy(env.CLEANUP_ON_JELLYFIN_DELETE, false),
    transmission: env.TRANSMISSION_URL ? parseTransmissionUrl(env.TRANSMISSION_URL) : null,
    // Home Assistant's discovery prefix; off: no discovery configs (the values are still published)
    discoveryPrefix: discovery === undefined || discovery === '' ? 'homeassistant' : /^(0|false|no|off)$/i.test(discovery) ? null : discovery,
    notify: truthy(env.NOTIFY, true),
    // Advanced (README.md): where the links in messages point, where Courierr keeps its state, a dry run
    seerrPublicUrl: trim(env.SEERR_PUBLIC_URL),
    jellyfinPublicUrl: trim(env.JELLYFIN_PUBLIC_URL),
    availableShort: env.AVAILABLE_SHORT_MESSAGE || '"{title}" is available',
    dataDir: env.DATA_DIR || '/data',
    dryRun: truthy(env.DRY_RUN, false),
    seerrWebhookPort: env.SEERR_WEBHOOK_PORT ? Number(env.SEERR_WEBHOOK_PORT) : null,
    seerrWebhookToken: env.SEERR_WEBHOOK_TOKEN || '',
    seerrPollMs: seconds(env, 'SEERR_POLL_SECONDS', 60),
    libraryPollMs: seconds(env, 'LIBRARY_POLL_SECONDS', 30),
    settleMs: seconds(env, 'SETTLE_SECONDS', 30),
    sensorsEveryMs: seconds(env, 'SENSORS_SECONDS', 300),
  };
}
