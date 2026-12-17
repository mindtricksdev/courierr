// The settings, the arr sensors (discovery and values, through a real MQTT client and broker: the last will, the
// device; a retired sensor cleared), the status file and the container's healthcheck.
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

test('settings: the three needed, the rest defaulted; URLs with logins parsed (encoded passwords too)', () => {
  assert.throws(() => readConfig({ SEERR_URL: 'http://seerr:5055', MQTT_URL: 'mqtt://a:b@h' }), /SEERR_API_KEY isn't set/);
  const c = readConfig({ SEERR_URL: 'http://seerr:5055/', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://courierr:p%40ss@192.168.1.103' });
  assert.deepEqual([c.seerr.url, c.cleanup, c.notify, c.discoveryPrefix, c.dataDir, c.seerrPollMs, c.seerrWebhookPort], ['http://seerr:5055', false, true, 'homeassistant', '/config', 60000, null]);
  assert.deepEqual(c.mqtt, { host: '192.168.1.103', port: 1883, username: 'courierr', password: 'p@ss' });
  assert.equal(readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h', CREATE_HOME_ASSISTANT_SENSORS: 'false' }).discoveryPrefix, null);
  assert.throws(() => parseMqttUrl('mqtts://h'), ConfigError);
  assert.throws(() => readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h', CLEANUP_ON_JELLYFIN_DELETE: 'maybe' }), ConfigError);
  assert.equal(readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h', SEND_NOTIFICATIONS: 'off' }).notify, false);
  assert.equal(readConfig({ SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h', HOME_ASSISTANT_DISCOVERY_PREFIX: 'ha' }).discoveryPrefix, 'ha');
  assert.deepEqual(c.warnings, []);
});

test('settings renamed in 1.2: the old names still work, with one deprecation warning each; the new name wins', () => {
  const base = { SEERR_URL: 'x', SEERR_API_KEY: 'k', MQTT_URL: 'mqtt://h' };
  const c = readConfig({ ...base, NOTIFY: 'false', MQTT_DISCOVERY: 'false', DRY_RUN: 'true', SETTLE_SECONDS: '5', SENSORS_SECONDS: '60' });
  assert.deepEqual([c.notify, c.discoveryPrefix, c.dryRun, c.settleMs, c.sensorsEveryMs], [false, null, true, 5000, 60000]);
  assert.equal(c.warnings.length, 5);
  assert.match(c.warnings[0], /^NOTIFY is deprecated: use SEND_NOTIFICATIONS/);
  // MQTT_DISCOVERY=<prefix> was a prefix: sensors on, that prefix
  assert.equal(readConfig({ ...base, MQTT_DISCOVERY: 'ha' }).discoveryPrefix, 'ha');
  const both = readConfig({ ...base, NOTIFY: 'false', SEND_NOTIFICATIONS: 'true' });
  assert.equal(both.notify, true);
  assert.match(both.warnings[0], /NOTIFY is ignored/);
  assert.throws(() => readConfig({ ...base, NOTIFY: 'maybe' }), /SEND_NOTIFICATIONS: "maybe"/);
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
    // The torrents sensor of 1.0 (Transmission's count): its config and value cleared, so Home Assistant drops it
    const cleared = broker.published.filter((m) => /\/torrents(\/config)?$/.test(m.topic)).map((m) => [m.topic, m.payload, m.retain]);
    assert.deepEqual(cleared.slice(0, 2), [['homeassistant/sensor/arr/torrents/config', '', true], ['arr/state/torrents', '', true]]);
    assert.ok(!broker.retained.get('homeassistant/sensor/arr/torrents/config'), 'nothing retained there');
  } finally {
    await t.stop();
    await client.close();
    await broker.close();
  }
});

test('the healthcheck: healthy on a fresh ok status file; unhealthy when stale, not ok, or missing', async () => {
  const t = await setup({ seerr: (m, path) => (path.startsWith('/api/v1/request') || path.startsWith('/api/v1/issue') ? [200, { results: [] }] : undefined) });
  const dir = mkdtempSync(join(tmpdir(), 'courierr-health-'));
  const health = (d) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [new URL('../src/health.mjs', import.meta.url).pathname], { env: { CONFIG_DIR: d }, encoding: 'utf8' }).trim() };
    } catch (error) {
      return { code: error.status, out: error.stdout.trim() };
    }
  };
  try {
    assert.deepEqual(health(t.dir), { code: 0, out: 'ok' }, 'Courierr wrote it at start');
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date(Date.now() - 5 * 60000).toISOString(), ok: true }));
    assert.equal(health(dir).code, 1);
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ at: new Date().toISOString(), ok: false, problems: ['not connected to the MQTT broker'] }));
    assert.deepEqual(health(dir), { code: 1, out: 'not connected to the MQTT broker' });
    rmSync(join(dir, 'status.json'));
    assert.equal(health(dir).code, 1);
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
