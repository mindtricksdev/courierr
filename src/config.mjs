// Courierr's settings, from the environment (README.md, "Settings"). Three are needed: SEERR_URL, SEERR_API_KEY and
// MQTT_URL. Radarr, Sonarr and Jellyfin (their addresses and API keys) are read from Seerr's own settings (services.mjs).
import { readFileSync } from 'node:fs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Thrown for a setting that's missing or wrong: main.mjs says it and exits. */
export class ConfigError extends Error {}

/** Where Courierr keeps its state (fixed; mount a volume there to keep it across recreates). */
export const DATA_DIR = '/config';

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

const trim = (url) => (url ? url.replace(/\/+$/, '') : '');

/**
 * The settings, checked. Only what a user needs is a setting; the timings, the state directory and the discovery
 * prefix are fixed here. Any other variable (an old or removed setting included) is ignored.
 */
export function readConfig(env = process.env) {
  const need = (name) => {
    if (!env[name]) throw new ConfigError(`${name} isn't set`);
    return env[name];
  };
  const truthyOf = (name, fallback) => {
    try {
      return truthy(env[name], fallback);
    } catch (error) {
      throw new ConfigError(`${name}: ${error.message}`);
    }
  };
  return {
    seerr: { url: trim(need('SEERR_URL')), key: need('SEERR_API_KEY') },
    mqtt: parseMqttUrl(need('MQTT_URL')),
    cleanup: truthyOf('CLEANUP_ON_JELLYFIN_DELETE', false),
    // With cleanup on: every check runs, nothing is removed; the log and the message say what would have been
    dryRun: truthyOf('CLEANUP_DRY_RUN', false),
    // false: nothing on arr/notify (the events and sensors as usual)
    notify: truthyOf('MQTT_SEND_READABLE_NOTIFICATIONS', true),
    // Home Assistant's discovery prefix; null: no discovery configs (the values are still published on arr/state/...)
    discoveryPrefix: truthyOf('MQTT_SYNC_HA_SENSORS', true) ? 'homeassistant' : null,
    // Where the links in messages point (else what Seerr's settings say)
    seerrPublicUrl: trim(env.SEERR_PUBLIC_URL),
    jellyfinPublicUrl: trim(env.JELLYFIN_PUBLIC_URL),
    // Internal, not settings:
    // its state (cursors, the library index, the status file): /config, a volume or not (README.md, "State")
    dataDir: DATA_DIR,
    // Seerr's webhook instead of polling (webhook.mjs): off; kept for a push source, not a setting
    seerrWebhookPort: null,
    seerrWebhookToken: '',
    seerrPollMs: 60000,
    libraryPollMs: 30000,
    // How long something must stay gone from Jellyfin to count as deleted: shorter could take an upgrade or a rename
    // (Jellyfin drops the old item, then adds the new one) for a deletion
    settleMs: 30000,
    sensorsEveryMs: 300000,
  };
}
