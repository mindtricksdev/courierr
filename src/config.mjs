// Courierr's connections, from the environment (README.md, "Settings"). Two are needed: SEERR_URL and SEERR_API_KEY.
// Radarr, Sonarr and Jellyfin (their addresses and API keys) are read from Seerr's own settings (services.mjs). What it
// does (its features, its notification connections) is chosen on its page: settings.mjs.
import { readFileSync } from 'node:fs';
import { fromUrl } from './downloadclient.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** Thrown for a setting that's missing or wrong: main.mjs says it and exits. */
export class ConfigError extends Error {}

/** Where Courierr keeps its state (fixed; mount a volume there to keep it across recreates). */
export const DATA_DIR = '/config';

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
 * Where things are, checked. Only connections are environment settings (addresses, logins, the time zone); what
 * Courierr does is chosen on its page and kept in /config/settings.json (settings.mjs). Any other variable (an old
 * feature switch included) is ignored.
 */
export function readConfig(env = process.env) {
  const need = (name) => {
    if (!env[name]) throw new ConfigError(`${name} isn't set`);
    return env[name];
  };
  for (const name of ['BAZARR_URL', 'DOWNLOAD_CLIENT_URL', 'TRANSMISSION_URL']) {
    if (!env[name]) continue;
    try {
      new URL(env[name]);
    } catch {
      throw new ConfigError(`${name} is not a URL`);
    }
  }
  let downloadClient = null;
  try {
    // DOWNLOAD_CLIENT_URL (transmission:// or qbittorrent://); TRANSMISSION_URL is its older name (http://, Transmission)
    downloadClient = fromUrl(env.DOWNLOAD_CLIENT_URL) ?? fromUrl(env.TRANSMISSION_URL, 'transmission');
  } catch (error) {
    throw new ConfigError(`DOWNLOAD_CLIENT_URL: ${error.message}`);
  }
  return {
    seerr: { url: trim(need('SEERR_URL')), key: need('SEERR_API_KEY') },
    // Optional: without it, no MQTT (no sensors, no arr/notify): the page and the other connections still work
    mqtt: env.MQTT_URL ? parseMqttUrl(env.MQTT_URL) : null,
    // Bazarr: its address; its key from its config.yaml (mounted at /bazarr) unless given
    bazarr: env.BAZARR_URL ? { url: trim(env.BAZARR_URL), key: env.BAZARR_API_KEY || null, configFile: '/bazarr/config.yaml' } : null,
    // The download client from the environment (else Settings → Connections): { type, url, username, password }
    downloadClient,
    // Where the links in messages point (else what Seerr's settings say)
    seerrPublicUrl: trim(env.SEERR_PUBLIC_URL),
    jellyfinPublicUrl: trim(env.JELLYFIN_PUBLIC_URL),
    // Internal, not settings:
    // its page and API (README.md, "The page")
    port: 8484,
    // its state (cursors, the library index, settings.json, the status file): /config, a volume or not
    dataDir: DATA_DIR,
    discoveryPrefix: 'homeassistant',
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
