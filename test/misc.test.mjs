// The settings, the arr sensors (discovery and values, through a real MQTT client and broker: the last will, the
// device), the status file and the container's healthcheck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, parseMqttUrl, ConfigError } from '../src/config.mjs';
import { mqttClient } from '../src/mqtt.mjs';
import { AVAILABILITY, discovery } from '../src/sensors.mjs';
import { fromSettings } from '../src/services.mjs';
import { setup, fakeBroker, until } from './fakes.mjs';

test('settings: only connections; Seerr needed, MQTT optional; URLs with logins parsed (encoded passwords too)', () => {
  assert.throws(() => readConfig({ SEERR_URL: 'http://seerr:5055', MQTT_URL: 'mqtt://a:b@h' }), /SEERR_API_KEY isn't set/);
  const c = readConfig({ SEERR_URL: 'http://seerr:5055/', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://courierr:p%40ss@192.168.1.103' });
  assert.deepEqual([c.seerr.url, c.discoveryPrefix, c.dataDir, c.port, c.seerrPollMs, c.settleMs], ['http://seerr:5055', 'homeassistant', '/config', 8484, 60000, 30000]);
  assert.deepEqual(c.mqtt, { host: '192.168.1.103', port: 1883, username: 'courierr', password: 'p@ss' });
  assert.equal(readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k' }).mqtt, null);
  assert.throws(() => parseMqttUrl('mqtts://h'), ConfigError);
  assert.throws(() => readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k', BAZARR_URL: 'bazarr' }), /BAZARR_URL is not a URL/);
});

test('settings that are gone (feature switches now on the page, 1.x names, the timings, the paths) are simply ignored', () => {
  const base = { SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h' };
  const gone = { CLEANUP_ON_JELLYFIN_DELETE: 'true', CLEANUP_DRY_RUN: 'maybe', MQTT_SEND_READABLE_NOTIFICATIONS: 'false', MQTT_SYNC_HA_SENSORS: 'false', TRIM_TRACKS: 'true', SET_JELLYFIN_SUBTITLES: 'true', CLEANUP_DOWNLOADS: 'true', NOTIFY: 'false', SEND_NOTIFICATIONS: 'false', MQTT_DISCOVERY: 'false', CREATE_HOME_ASSISTANT_SENSORS: 'false', HOME_ASSISTANT_DISCOVERY_PREFIX: 'ha', DRY_RUN: 'true', SETTLE_SECONDS: '1', JELLYFIN_DELETE_SETTLE_SECONDS: '1', SENSORS_REFRESH_SECONDS: '1', SEERR_POLL_SECONDS: 'x', LIBRARY_POLL_SECONDS: '1', SEERR_WEBHOOK_PORT: '8080', SEERR_WEBHOOK_TOKEN: 't', CONFIG_DIR: '/tmp' };
  assert.deepEqual(readConfig({ ...base, ...gone }), readConfig(base));
});

test("Seerr's settings → where Radarr, Sonarr and Jellyfin are (the default non-4K server)", () => {
  const s = fromSettings({
    radarr: [{ hostname: 'radarr4k', port: 7879, apiKey: 'x', is4k: true, isDefault: true }, { hostname: '192.168.1.102', port: 7878, apiKey: 'r', useSsl: false, is4k: false, isDefault: true }],
    sonarr: [{ hostname: 'sonarr', port: 8989, apiKey: 's', useSsl: true, baseUrl: '/sonarr/', isDefault: true }],
    jellyfin: { ip: 'jellyfin', port: 8096, useSsl: false, urlBase: '', apiKey: 'j', externalHostname: 'https://watch.example' },
  });
  assert.deepEqual([s.radarr.base, s.radarr.key, s.sonarr.base, s.jellyfin.base, s.jellyfin.externalHostname], ['http://192.168.1.102:7878', 'r', 'https://sonarr:8989/sonarr', 'http://jellyfin:8096', 'https://watch.example']);
});

test('the arr sensors over a real MQTT connection: the device, retained values, online; the last will says offline', async () => {
  const broker = await fakeBroker();
  let connected = () => {};
  const client = mqttClient({ host: '127.0.0.1', port: broker.port, username: 'courierr', password: 'secret', clientId: 'courierr', will: { topic: AVAILABILITY, payload: 'offline', qos: 1, retain: true }, onConnect: () => connected() });
  const t = await setup({
    mqtt: client,
    radarr: (m, path) => (path === '/api/v3/movie' ? [200, [{}, {}, {}]] : path.startsWith('/api/v3/queue') ? [200, { totalRecords: 1 }] : undefined),
    sonarr: (m, path) => (path === '/api/v3/series' ? [200, [{}, {}]] : path.startsWith('/api/v3/queue') ? [200, { totalRecords: 20 }] : undefined),
    seerr: (m, path) => (path === '/api/v1/request/count' ? [200, { total: 123, processing: 29 }] : undefined),
  });
  connected = () => t.app.sensors.announce();
  try {
    await until(() => broker.retained.get('arr/state/requests_processing') === '29' && broker.retained.get('arr/status') === 'online');
    const state = Object.fromEntries([...broker.retained].filter(([k]) => k.startsWith('arr/state/')).map(([k, v]) => [k.slice(10), v]));
    assert.deepEqual(state, { shows: '2', movies: '3', sonarr_queue: '20', radarr_queue: '1', requests: '123', requests_processing: '29' });
    const config = JSON.parse(broker.retained.get('homeassistant/sensor/arr/shows/config'));
    assert.deepEqual(config, discovery('shows'));
    assert.deepEqual([config.device.identifiers, config.device.name, config.device.manufacturer, config.state_topic, config.availability_topic], [['arr'], 'arr', 'Courierr', 'arr/state/shows', 'arr/status']);
    assert.equal(discovery('status').unit_of_measurement, undefined, 'the status is text');
    assert.deepEqual(broker.logins[0].will, { topic: 'arr/status', payload: 'offline' });
  } finally {
    await t.stop();
    await client.close();
    await broker.close();
  }
});

test('the healthcheck: healthy on a fresh status file (another app down is only said); unhealthy when stale or missing', async () => {
  const t = await setup({ seerr: (m, path) => (path.startsWith('/api/v1/request') || path.startsWith('/api/v1/issue') ? [200, { results: [] }] : undefined) });
  const dir = mkdtempSync(join(tmpdir(), 'courierr-health-'));
  const health = (d) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [new URL('../src/health.mjs', import.meta.url).pathname, d], { encoding: 'utf8' }).trim() };
    } catch (error) {
      return { code: error.status, out: error.stdout.trim() };
    }
  };
  try {
    assert.deepEqual(health(t.dir), { code: 0, out: 'ok' }, 'Courierr wrote it at start');
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date(Date.now() - 5 * 60000).toISOString(), ok: true }));
    assert.equal(health(dir).code, 1);
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date().toISOString(), ok: false, problems: ['not connected to the MQTT broker'] }));
    // Another app down isn't Courierr being sick: said, still healthy
    assert.deepEqual(health(dir), { code: 0, out: 'ok, but: not connected to the MQTT broker' });
    rmSync(join(dir, 'status.json'));
    assert.equal(health(dir).code, 1);
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stopped command is killed outright, even one that ignores a polite stop', async () => {
  const { exec } = await import('../src/tracks.mjs');
  const abort = new AbortController();
  const started = Date.now();
  const run = exec('sh', ['-c', 'trap "" TERM; sleep 30'], { signal: abort.signal });
  setTimeout(() => abort.abort(), 200);
  const r = await run;
  assert.ok(Date.now() - started < 5000, 'ended within seconds, not after its sleep');
  assert.notEqual(r.status, 0);
});
