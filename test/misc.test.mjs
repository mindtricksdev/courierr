// The settings, the arr sensors (discovery and values, through a real MQTT client and broker: the last will, the
// device), the status file and the container's healthcheck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, parseMqttUrl, mqttTarget, ConfigError } from '../src/config.mjs';
import { mqttClient } from '../src/mqtt.mjs';
import { AVAILABILITY, discovery } from '../src/sensors.mjs';
import { fromSettings } from '../src/services.mjs';
import { setup, fakeBroker, until } from './fakes.mjs';

test('the environment: COURIERR__SECTION__KEY overrides, any case; a wrong value stops it; old and unknown names only noted', () => {
  const c = readConfig({
    COURIERR__SEERR__URL: 'http://seerr:5055/',
    courierr__seerr__apikey: 'k',
    COURIERR__MQTT__URL: 'mqtt://courierr:p%40ss@192.168.1.103',
    COURIERR__DOWNLOADCLIENT__URL: 'qbittorrent://admin:pw@qb:8080',
    COURIERR__GENERAL__JELLYFINPUBLICURL: 'https://watch.example/',
    COURIERR__BAZARR__URL: '',
  });
  assert.deepEqual(c.overrides.seerr, { url: 'http://seerr:5055', apiKey: 'k' });
  assert.deepEqual(c.overrides.mqtt, { url: 'mqtt://192.168.1.103', username: 'courierr', password: 'p@ss' });
  assert.deepEqual(c.overrides.downloadClient, {
    type: 'qbittorrent',
    url: 'http://qb:8080',
    username: 'admin',
    password: 'pw',
  });
  assert.deepEqual(c.overrides.general, { jellyfinPublicUrl: 'https://watch.example' });
  assert.deepEqual(c.overrides.bazarr, {}, 'an empty value sets nothing');
  assert.deepEqual(
    [c.discoveryPrefix, c.dataDir, c.port, c.seerrPollMs, c.settleMs],
    ['homeassistant', '/config', 8484, 60000, 30000],
  );
  assert.deepEqual(mqttTarget(c.overrides.mqtt), {
    host: '192.168.1.103',
    port: 1883,
    username: 'courierr',
    password: 'p@ss',
  });
  assert.throws(() => readConfig({ COURIERR__MQTT__URL: 'mqtts://h' }), ConfigError);
  assert.throws(
    () => readConfig({ COURIERR__BAZARR__URL: 'bazarr' }),
    /COURIERR__BAZARR__URL must be an http\(s\) address/,
  );
  assert.throws(() => readConfig({ COURIERR__DOWNLOADCLIENT__URL: 'deluge://h' }), /unknown download client/);
  // A % that isn't written %25: said in words, without the password
  for (const [name, type] of [
    ['COURIERR__MQTT__URL', 'mqtt'],
    ['COURIERR__DOWNLOADCLIENT__URL', 'transmission'],
  ])
    assert.throws(
      () => readConfig({ [name]: `${type}://me:50%off@h:1` }),
      (e) => e instanceof ConfigError && e.message === `${name}: a % in the username or password is written %25`,
    );
  // The names before 3.2.0 aren't read: the log says what replaced them
  const old = readConfig({
    SEERR_URL: 'http://seerr:5055',
    SEERR_API_KEY: 'k',
    MQTT_URL: 'mqtt://h',
    DOWNLOAD_CLIENT_URL: 'transmission://h:9091',
    COURIERR__SEER__URL: 'x',
  });
  assert.deepEqual(old.overrides, { seerr: {}, bazarr: {}, general: {} });
  assert.ok(old.notes.some((n) => n.startsWith("SEERR_URL isn't read any more") && n.includes('COURIERR__SEERR__URL')));
  assert.ok(old.notes.some((n) => n.includes('MQTT_URL') && n.includes('COURIERR__MQTT__URL')));
  assert.ok(old.notes.some((n) => n.startsWith("COURIERR__SEER__URL isn't a Courierr setting")));
  assert.equal(parseMqttUrl('mqtt://[::1]:1884').url, 'mqtt://[::1]:1884');
});

test('settings that are gone (feature switches now on the page, 1.x names, the timings, the paths) are simply ignored', () => {
  const gone = {
    CLEANUP_ON_JELLYFIN_DELETE: 'true',
    CLEANUP_DRY_RUN: 'maybe',
    MQTT_SEND_READABLE_NOTIFICATIONS: 'false',
    MQTT_SYNC_HA_SENSORS: 'false',
    TRIM_TRACKS: 'true',
    SET_JELLYFIN_SUBTITLES: 'true',
    CLEANUP_DOWNLOADS: 'true',
    NOTIFY: 'false',
    SEND_NOTIFICATIONS: 'false',
    MQTT_DISCOVERY: 'false',
    CREATE_HOME_ASSISTANT_SENSORS: 'false',
    HOME_ASSISTANT_DISCOVERY_PREFIX: 'ha',
    DRY_RUN: 'true',
    SETTLE_SECONDS: '1',
    JELLYFIN_DELETE_SETTLE_SECONDS: '1',
    SENSORS_REFRESH_SECONDS: '1',
    SEERR_POLL_SECONDS: 'x',
    LIBRARY_POLL_SECONDS: '1',
    SEERR_WEBHOOK_PORT: '8080',
    SEERR_WEBHOOK_TOKEN: 't',
    CONFIG_DIR: '/tmp',
  };
  assert.deepEqual(readConfig(gone), readConfig({}));
});

test('UMASK: the entrypoint applies it (octal), and falls back to 022 for anything else', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-umask-'));
  try {
    // An `id` that says 1000: the entrypoint's path for a container started as another user (no chown, no su-exec)
    writeFileSync(join(dir, 'id'), '#!/bin/sh\necho 1000\n', { mode: 0o755 });
    const run = (umask) =>
      execFileSync('sh', [new URL('../docker-entrypoint.sh', import.meta.url).pathname, 'sh', '-c', 'umask'], {
        env: { PATH: `${dir}:${process.env.PATH}`, ...(umask === undefined ? {} : { UMASK: umask }) },
      })
        .toString()
        .trim()
        .split('\n');
    assert.equal(run('027').at(-1).padStart(4, '0'), '0027');
    assert.equal(run('0002').at(-1).padStart(4, '0'), '0002');
    assert.equal(run(undefined).at(-1).padStart(4, '0'), '0022');
    const bad = run('rwx');
    assert.match(bad[0], /UMASK=rwx isn't an octal mask/);
    assert.equal(bad.at(-1).padStart(4, '0'), '0022');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Seerr's settings → where Radarr, Sonarr and Jellyfin are (the default non-4K server)", () => {
  const s = fromSettings({
    radarr: [
      { hostname: 'radarr4k', port: 7879, apiKey: 'x', is4k: true, isDefault: true },
      { hostname: '192.168.1.102', port: 7878, apiKey: 'r', useSsl: false, is4k: false, isDefault: true },
    ],
    sonarr: [{ hostname: 'sonarr', port: 8989, apiKey: 's', useSsl: true, baseUrl: '/sonarr/', isDefault: true }],
    jellyfin: {
      ip: 'jellyfin',
      port: 8096,
      useSsl: false,
      urlBase: '',
      apiKey: 'j',
      externalHostname: 'https://watch.example',
    },
  });
  assert.deepEqual(
    [s.radarr.base, s.radarr.key, s.sonarr.base, s.jellyfin.base, s.jellyfin.externalHostname],
    ['http://192.168.1.102:7878', 'r', 'https://sonarr:8989/sonarr', 'http://jellyfin:8096', 'https://watch.example'],
  );
});

test('the arr sensors over a real MQTT connection: the device, retained values, online; the last will says offline', async () => {
  const broker = await fakeBroker();
  let connected = () => {};
  const client = mqttClient({
    host: '127.0.0.1',
    port: broker.port,
    username: 'courierr',
    password: 'secret',
    clientId: 'courierr',
    will: { topic: AVAILABILITY, payload: 'offline', qos: 1, retain: true },
    onConnect: () => connected(),
  });
  const t = await setup({
    mqtt: client,
    radarr: (m, path) =>
      path === '/api/v3/movie'
        ? [200, [{}, {}, {}]]
        : path.startsWith('/api/v3/queue')
          ? [200, { totalRecords: 1 }]
          : undefined,
    sonarr: (m, path) =>
      path === '/api/v3/series'
        ? [200, [{}, {}]]
        : path.startsWith('/api/v3/queue')
          ? [200, { totalRecords: 20 }]
          : undefined,
    seerr: (m, path) => (path === '/api/v1/request/count' ? [200, { total: 123, processing: 29 }] : undefined),
  });
  connected = () => t.app.sensors.announce();
  try {
    await until(
      () =>
        broker.retained.get('arr/state/requests_processing') === '29' && broker.retained.get('arr/status') === 'online',
    );
    const state = Object.fromEntries(
      [...broker.retained].filter(([k]) => k.startsWith('arr/state/')).map(([k, v]) => [k.slice(10), v]),
    );
    assert.deepEqual(state, {
      shows: '2',
      movies: '3',
      sonarr_queue: '20',
      radarr_queue: '1',
      requests: '123',
      requests_processing: '29',
    });
    const config = JSON.parse(broker.retained.get('homeassistant/sensor/arr/shows/config'));
    assert.deepEqual(config, discovery('shows'));
    assert.deepEqual(
      [
        config.device.identifiers,
        config.device.name,
        config.device.manufacturer,
        config.state_topic,
        config.availability_topic,
      ],
      [['arr'], 'arr', 'Courierr', 'arr/state/shows', 'arr/status'],
    );
    assert.equal(discovery('status').unit_of_measurement, undefined, 'the status is text');
    assert.deepEqual(broker.logins[0].will, { topic: 'arr/status', payload: 'offline' });
  } finally {
    await t.stop();
    await client.close();
    await broker.close();
  }
});

test('the healthcheck: healthy on a fresh status file (another app down is only said); unhealthy when stale or missing', async () => {
  const t = await setup({
    seerr: (m, path) =>
      path.startsWith('/api/v1/request') || path.startsWith('/api/v1/issue') ? [200, { results: [] }] : undefined,
  });
  const dir = mkdtempSync(join(tmpdir(), 'courierr-health-'));
  const health = (d) => {
    try {
      return {
        code: 0,
        out: execFileSync(process.execPath, [new URL('../src/health.mjs', import.meta.url).pathname, d], {
          encoding: 'utf8',
        }).trim(),
      };
    } catch (error) {
      return { code: error.status, out: error.stdout.trim() };
    }
  };
  try {
    assert.deepEqual(health(t.dir), { code: 0, out: 'ok' }, 'Courierr wrote it at start');
    writeFileSync(
      join(dir, 'status.json'),
      JSON.stringify({ at: new Date(Date.now() - 5 * 60000).toISOString(), ok: true }),
    );
    assert.equal(health(dir).code, 1);
    writeFileSync(
      join(dir, 'status.json'),
      JSON.stringify({ at: new Date().toISOString(), ok: false, problems: ['not connected to the MQTT broker'] }),
    );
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
  const { exec } = await import('../src/tracks/ffmpeg.mjs');
  const abort = new AbortController();
  const started = Date.now();
  const run = exec('sh', ['-c', 'trap "" TERM; exec sleep 30'], { signal: abort.signal });
  setTimeout(() => abort.abort(), 200);
  const r = await run;
  assert.ok(Date.now() - started < 5000, 'ended within seconds, not after its sleep');
  assert.notEqual(r.status, 0);
});
