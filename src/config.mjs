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

const seconds = (env, name, fallback) => {
  const v = env[name];
  if (v === undefined || v === '') return fallback * 1000;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} must be a number of seconds`);
  return n * 1000;
};

const trim = (url) => (url ? url.replace(/\/+$/, '') : '');

// Renamed in 1.2 (new name: old name). The old names still work in 1.x, with a warning in the log; gone in 2.0.
export const RENAMED = {
  SEND_NOTIFICATIONS: 'NOTIFY',
  CREATE_HOME_ASSISTANT_SENSORS: 'MQTT_DISCOVERY',
  CLEANUP_DRY_RUN: 'DRY_RUN',
  JELLYFIN_DELETE_SETTLE_SECONDS: 'SETTLE_SECONDS',
  SENSORS_REFRESH_SECONDS: 'SENSORS_SECONDS',
};

/** The settings, checked. `warnings`: one line per old setting name in use (main.mjs logs them). */
export function readConfig(input = process.env) {
  const warnings = [];
  // The old names read as the new ones (the new one wins when both are set)
  const env = { ...input };
  for (const [name, old] of Object.entries(RENAMED)) {
    if (input[old] === undefined || input[old] === '') continue;
    warnings.push(`${old} is deprecated: use ${name}${input[name] ? ` (${old} is ignored: ${name} is set)` : ''} (README.md, "Renamed in 1.2")`);
    if (input[name] !== undefined && input[name] !== '') continue;
    // MQTT_DISCOVERY was the prefix or false; now a switch and HOME_ASSISTANT_DISCOVERY_PREFIX
    if (old === 'MQTT_DISCOVERY' && !/^(0|false|no|off)$/i.test(input[old])) {
      env[name] = 'true';
      if (!input.HOME_ASSISTANT_DISCOVERY_PREFIX) env.HOME_ASSISTANT_DISCOVERY_PREFIX = input[old];
    } else env[name] = input[old];
  }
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
    // Home Assistant's discovery prefix; null: no discovery configs (the values are still published on arr/state/...)
    discoveryPrefix: truthyOf('CREATE_HOME_ASSISTANT_SENSORS', true) ? env.HOME_ASSISTANT_DISCOVERY_PREFIX || 'homeassistant' : null,
    // false: nothing on arr/notify (the events and sensors as usual)
    notify: truthyOf('SEND_NOTIFICATIONS', true),
    // Advanced (README.md): where the links in messages point, where Courierr keeps its state, a dry run
    seerrPublicUrl: trim(env.SEERR_PUBLIC_URL),
    jellyfinPublicUrl: trim(env.JELLYFIN_PUBLIC_URL),
    // Its state (cursors, the library index, the status file): /config, a volume or not (README.md, "State")
    dataDir: env.CONFIG_DIR || '/config',
    dryRun: truthyOf('CLEANUP_DRY_RUN', false),
    seerrWebhookPort: env.SEERR_WEBHOOK_PORT ? Number(env.SEERR_WEBHOOK_PORT) : null,
    seerrWebhookToken: env.SEERR_WEBHOOK_TOKEN || '',
    seerrPollMs: seconds(env, 'SEERR_POLL_SECONDS', 60),
    libraryPollMs: seconds(env, 'LIBRARY_POLL_SECONDS', 30),
    settleMs: seconds(env, 'JELLYFIN_DELETE_SETTLE_SECONDS', 30),
    sensorsEveryMs: seconds(env, 'SENSORS_REFRESH_SECONDS', 300),
    warnings,
  };
}
