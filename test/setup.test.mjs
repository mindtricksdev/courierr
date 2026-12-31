// The first start: the apps found on their usual names (private addresses only, no key sent); with their config folders
// mounted, connected by itself; without, one "Looks good" step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discover, isPrivate } from '../src/discover.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mountedKeys } from '../src/keys.mjs';
import { autoConnect } from '../src/auto.mjs';
import { settingsStore } from '../src/settings.mjs';
import { fromArr } from '../src/downloadclient.mjs';
import { setup, fakeApp } from './fakes.mjs';

test('private addresses only: a Docker network and the LAN yes, the internet no', () => {
  for (const ip of ['172.18.0.5', '10.0.0.2', '192.168.1.102', '127.0.0.1', '::1', 'fd00::5', '::ffff:172.20.0.3'])
    assert.ok(isPrivate(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '1.1.1.1']) assert.ok(!isPrivate(ip), ip);
});

test('discovery: what answers on the usual names, the first one preferred; a public address never asked; no key or password sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ main: { apiKey: 'from-file' } }));
    writeFileSync(join(dir, 'config.yaml'), 'auth:\n  apikey: bz\n');
    const asked = [];
    const addresses = {
      seerr: '8.8.8.8',
      jellyseerr: '172.18.0.4',
      bazarr: '172.18.0.5',
      transmission: '172.18.0.6',
      mosquitto: '192.168.1.2',
    };
    const resolve = async (h) => (addresses[h] ? [{ address: addresses[h] }] : Promise.reject(new Error('ENOTFOUND')));
    const fetchImpl = async (url, opts) => {
      asked.push({ url, headers: opts?.headers });
      const r = (status, text = '', headers = {}) => ({
        status,
        text: async () => text,
        headers: new Headers(headers),
      });
      if (url === 'http://jellyseerr:5055/api/v1/status') return r(200, '{"version":"2.7.0"}');
      if (url === 'http://bazarr:6767/api/system/ping') return r(200, '{"status": "OK"}');
      if (url === 'http://transmission:9091/transmission/rpc')
        return r(401, '', { 'www-authenticate': 'Basic realm="Transmission"' });
      throw new Error('ECONNREFUSED');
    };
    const probe = async ({ host }) => (host === 'mosquitto' ? 5 : Promise.reject(new Error('no')));
    const keys = mountedKeys({
      seerr: [join(dir, 'settings.json')],
      bazarr: [join(dir, 'missing.yaml'), join(dir, 'config.yaml')],
    });
    const found = await discover({ keys, resolve, fetchImpl, probe });
    assert.deepEqual(found, {
      seerr: { url: 'http://jellyseerr:5055', version: '2.7.0', keyFromFile: true },
      bazarr: { url: 'http://bazarr:6767', keyFromFile: true },
      downloadClient: { type: 'transmission', url: 'http://transmission:9091', needsLogin: true },
      mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: true },
    });
    assert.ok(!asked.some((a) => a.url.startsWith('http://seerr:')), 'seerr resolves to a public address: never asked');
    assert.ok(
      asked.every((a) => !a.headers),
      'nothing but a bare request',
    );
    assert.equal(keys.seerr(), 'from-file');
    assert.equal(keys.bazarr(), 'bz', 'the second place, when the first has none');
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ main: { apiKey: 'from-file-2' } }));
    assert.equal(keys.seerr(), 'from-file-2', 'a new key is followed');
    rmSync(join(dir, 'settings.json'));
    assert.equal(keys.seerr(), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the setup offers what was found (never over what's set), and Seerr's key from its settings.json needs no typing", async () => {
  const found = {
    seerr: null,
    bazarr: { url: 'http://bazarr:6767', keyFromFile: true },
    downloadClient: null,
    mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: false },
  };
  let key = null;
  const t = await setup({
    port: 0,
    settings: { seerr: null },
    discover: async () => ({ ...found, seerr: { url: t.seerr.url, version: '3', keyFromFile: true } }),
    keys: { seerr: () => key },
  });
  const base = `http://127.0.0.1:${t.app.page.port()}`;
  const post = (path, body) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify(body),
    });
  try {
    const token = t.app.page.setupToken();
    const view = await (await post('/api/v1/setup/check', { token })).json();
    assert.equal(view.found.seerr.url, t.seerr.url);
    assert.equal(view.found.bazarr.url, 'http://bazarr:6767');
    assert.equal(view.keyFiles.seerr, false);
    // No key typed, none in a file: refused
    assert.equal((await post('/api/v1/setup', { token, seerr: { url: t.seerr.url, apiKey: '' } })).status, 400);
    // Seerr's settings.json mounted: "Looks good" with no key typed
    key = 'seerr-key';
    const r = await post('/api/v1/setup', {
      token,
      seerr: { url: t.seerr.url, apiKey: '' },
      bazarr: { url: 'http://bazarr:6767', apiKey: '' },
      mqtt: { url: 'mqtt://mosquitto:1883', username: '', password: '' },
    });
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(t.store.connections().seerr, { url: t.seerr.url, key: 'seerr-key' });
    assert.equal(
      t.store.get().seerr.apiKey,
      '',
      'the key is never copied into settings.json: read from the file at each use',
    );
    key = 'rotated';
    assert.equal(t.store.connections().seerr.key, 'rotated', 'a new key in Seerr is followed');
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('with the config folders mounted it connects by itself: no token, no key kept, and what needs no login along with it', async () => {
  const bazarr = await fakeApp((m, path) =>
    path === '/api/system/status' ? [200, { data: { bazarr_version: '1.5' } }] : undefined,
  );
  const found = {
    bazarr: { url: bazarr.url },
    downloadClient: { type: 'transmission', url: 'http://transmission:9091', needsLogin: true },
    mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: false },
  };
  const t = await setup({
    port: 0,
    settings: { seerr: null },
    start: false,
    discover: async () => ({ ...found, seerr: { url: t.seerr.url } }),
    keys: { seerr: () => 'seerr-key', bazarr: () => 'bz' },
  });
  try {
    await t.app.start();
    assert.equal(t.app.page.setupToken(), null, 'nothing to set up by hand');
    const c = t.store.connections();
    assert.deepEqual(c.seerr, { url: t.seerr.url, key: 'seerr-key' });
    assert.deepEqual(c.bazarr, { url: bazarr.url, key: 'bz' });
    assert.equal(c.mqtt.host, 'mosquitto');
    assert.equal(c.downloadClient, null, 'it needs a login: left for the page');
    assert.equal(t.store.get().seerr.apiKey + t.store.get().bazarr.apiKey, '', 'the keys stay in their own files');
    assert.ok(t.app.services.current().jellyfin, 'the apps are read from it at once');
    const auth = await (await fetch(`http://127.0.0.1:${t.app.page.port()}/api/v1/auth`)).json();
    assert.equal(auth.setup, false);
  } finally {
    await t.app.page.close();
    await t.stop();
    await bazarr.close();
  }
});

test('connecting by itself: waits quietly for an app that starts later, never sends a key it was not given, never replaces what is set', async () => {
  let clock = 0;
  const logs = [];
  const keys = { seerr: null, bazarr: null };
  let found = {};
  let looked = 0;
  const tested = [];
  const store = settingsStore({ initial: {}, keys: { seerr: () => keys.seerr, bazarr: () => keys.bazarr } });
  const auto = autoConnect({
    store,
    find: async () => (looked++, found),
    test: async (k, c) => void tested.push([k, c]),
    log: (l) => logs.push(l),
    now: () => clock,
  });
  await auto.look();
  assert.equal(looked, 0, 'no key mounted: nothing is even looked for');
  keys.seerr = 's';
  await auto.look();
  assert.deepEqual(logs, [], 'still starting: not a word');
  clock = 6 * 60000;
  await auto.look();
  assert.match(logs[0], /nothing answers as "seerr"/);
  found = {
    seerr: { url: 'http://seerr:5055' },
    bazarr: { url: 'http://bazarr:6767' },
    mqtt: { url: 'mqtt://mqtt:1883', needsLogin: true },
  };
  await auto.look();
  assert.deepEqual(
    tested,
    [['seerr', { url: 'http://seerr:5055', key: 's' }]],
    "Bazarr's folder isn't mounted: not asked",
  );
  assert.equal(store.connections().mqtt, null, 'the broker needs a login');
  store.save({ bazarr: { url: 'http://elsewhere:6767', apiKey: 'typed' } });
  keys.bazarr = 'b';
  await auto.look();
  assert.deepEqual(store.connections().bazarr, { url: 'http://elsewhere:6767', key: 'typed' });
  assert.equal(tested.length, 1);
});

test('an app taken out on the page is never connected again by itself, also after a restart; one set there again is', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-auto-'));
  const file = join(dir, 'settings.json');
  const seerr = { url: 'http://seerr:5055', apiKey: 'k' };
  writeFileSync(file, JSON.stringify({ seerr, bazarr: { url: 'http://bazarr:6767', apiKey: '' } }));
  const tested = [];
  const started = () => {
    const store = settingsStore({ file, keys: { bazarr: () => 'b' } });
    const auto = autoConnect({
      store,
      find: async () => ({ bazarr: { url: 'http://bazarr:6767' } }),
      test: async (k) => void tested.push(k),
      log: () => {},
      now: () => 0,
    });
    return { store, look: auto.look };
  };
  try {
    const first = started();
    first.store.save({ bazarr: null });
    await first.look();
    const second = started();
    await second.look();
    second.store.save({ features: { trimTracks: true } });
    await second.look();
    assert.equal(second.store.connections().bazarr, null);
    assert.deepEqual(tested, [], 'not even asked');
    second.store.save({ bazarr: { url: 'http://bazarr:6767', apiKey: '' } });
    assert.deepEqual(started().store.get().disconnected, []);
    // Nor along with Seerr, found again (its saved part was damaged, say)
    writeFileSync(file, JSON.stringify({ disconnected: ['mqtt', 'downloadClient'] }));
    const store = settingsStore({ file, keys: { seerr: () => 'k' } });
    const found = {
      seerr: { url: 'http://seerr:5055' },
      mqtt: { url: 'mqtt://broker:1883' },
      downloadClient: { type: 'transmission', url: 'http://transmission:9091' },
    };
    await autoConnect({ store, find: async () => found, test: async () => {}, log: () => {}, now: () => 0 }).look();
    const { seerr: isThere, mqtt, downloadClient } = store.connections();
    assert.deepEqual([!!isThere, mqtt, downloadClient], [true, null, null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Seerr that's still starting counts as away, one that refuses the key doesn't", async () => {
  let status = 503;
  const seerr = await fakeApp(() => [status, {}]);
  const t = await setup({ port: 0 });
  try {
    const tested = () => t.app.page.test('seerr', { url: seerr.url, key: 'k' });
    await assert.rejects(tested(), { status: 503 });
    status = 401;
    await assert.rejects(tested(), (e) => e.message === 'Seerr refused the API key' && !e.status);
  } finally {
    await t.app.page.close();
    await t.stop();
    await seerr.close();
  }
});

test("the download client as Radarr and Sonarr have it: the preferred one that's enabled and ours, everything but the password", () => {
  const c = (implementation, priority, fields, enable = true) => ({
    implementation,
    priority,
    enable,
    fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
  });
  const tr = {
    host: 'transmission',
    port: 9091,
    useSsl: false,
    urlBase: '/transmission/',
    username: 'me',
    password: '********',
  };
  assert.deepEqual(
    fromArr([
      c('Sabnzbd', 1, { host: 'sab', port: 8080 }),
      c('Transmission', 2, tr),
      c('QBittorrent', 1, { host: 'qb', port: 8080 }, false),
    ]),
    { type: 'transmission', url: 'http://transmission:9091', username: 'me', needsLogin: true },
  );
  assert.deepEqual(fromArr([c('QBittorrent', 1, { host: 'qb', port: 443, useSsl: true, urlBase: '/qbt/' })]), {
    type: 'qbittorrent',
    url: 'https://qb:443/qbt',
    username: '',
    needsLogin: false,
  });
  assert.equal(
    fromArr([c('Transmission', 1, { ...tr, host: 'localhost' })]),
    null,
    "the arr's own localhost isn't ours",
  );
  assert.equal(fromArr(null), null);
});

test('Settings → Connections is offered what is not set yet, the client from Radarr first', async () => {
  const list = [
    {
      implementation: 'QBittorrent',
      priority: 1,
      enable: true,
      fields: [
        { name: 'host', value: 'qb' },
        { name: 'port', value: 8080 },
        { name: 'username', value: 'me' },
      ],
    },
  ];
  const t = await setup({
    radarr: (m, path) => (path === '/api/v3/downloadclient' ? [200, list] : undefined),
    settings: { mqtt: { url: 'mqtt://set:1883' } },
    discover: async () => ({
      bazarr: { url: 'http://bazarr:6767', keyFromFile: false },
      downloadClient: { type: 'transmission', url: 'http://transmission:9091', needsLogin: true },
      mqtt: { url: 'mqtt://other:1883' },
    }),
  });
  try {
    assert.deepEqual(await t.app.page.api['GET /api/v1/connections/found'](), {
      bazarr: { url: 'http://bazarr:6767', keyFromFile: false },
      downloadClient: { type: 'qbittorrent', url: 'http://qb:8080', username: 'me', needsLogin: true, from: 'Radarr' },
    });
    // One whose API doesn't hide the password
    list[0].fields.push({ name: 'password', value: 'in-the-clear' });
    const found = await t.app.page.api['GET /api/v1/connections/found']();
    assert.ok(!JSON.stringify(found).includes('in-the-clear'));
    assert.equal(found.downloadClient.needsLogin, true, 'it has to be typed');
  } finally {
    await t.stop();
  }
});

/** A Radarr database with one Transmission in it; returns it open (as a running Radarr has it). */
function arrDb(file, settings) {
  const db = new DatabaseSync(file);
  db.exec(
    'PRAGMA journal_mode = WAL; CREATE TABLE DownloadClients (Id INTEGER PRIMARY KEY, Enable INTEGER, Name TEXT, Implementation TEXT, Settings TEXT, ConfigContract TEXT, Priority INTEGER)',
  );
  db.prepare(
    "INSERT INTO DownloadClients (Enable, Name, Implementation, Settings, Priority) VALUES (1, 'T', 'Transmission', ?, 1)",
  ).run(JSON.stringify(settings));
  return db;
}

test("the download client's login from Radarr's own database, while it runs and stopped: read at each use, kept nowhere, sent only to that client", () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'radarr.db');
  const settings = {
    host: 'transmission',
    port: 9091,
    useSsl: false,
    urlBase: '/transmission/',
    username: 'me',
    password: 'pw',
  };
  try {
    const logs = [];
    const keys = mountedKeys({ seerr: [], bazarr: [], radarr: [file], sonarr: [join(dir, 'sonarr.db')] }, (l) =>
      logs.push(l),
    );
    assert.equal(keys.downloadClient(), null, 'not mounted: not a word');
    assert.deepEqual(logs, []);
    const db = arrDb(file, settings);
    const own = {
      type: 'transmission',
      url: 'http://transmission:9091',
      username: 'me',
      password: 'pw',
      from: 'Radarr',
    };
    assert.deepEqual(keys.downloadClient(), own, 'Radarr running (the row still in its -wal)');
    const store = settingsStore({ initial: { downloadClient: { type: own.type, url: own.url } }, keys });
    const used = () => store.connections().downloadClient;
    assert.deepEqual(used(), { type: own.type, url: own.url, username: 'me', password: 'pw' });
    assert.equal(store.get().downloadClient.password, '', 'never copied into settings.json');
    assert.equal(store.view().keyFiles.downloadClient, 'Radarr');
    assert.equal(JSON.stringify(store.view()).includes('"pw"'), false, 'never shown');
    db.prepare('UPDATE DownloadClients SET Settings = ?').run(JSON.stringify({ ...settings, password: 'new' }));
    assert.equal(used().password, 'new', 'a new password is followed');
    db.close();
    chmodSync(dir, 0o555);
    assert.deepEqual(readdirSync(dir), ['radarr.db'], 'Radarr stopped: no -wal left');
    assert.equal(used().password, 'new');
    chmodSync(dir, 0o755);
    // Another address, another user or a typed password: as given
    store.save({ downloadClient: { type: 'transmission', url: 'http://elsewhere:9091' } });
    assert.equal(used().password, '', "Radarr's password never goes to another address");
    assert.equal(store.view().keyFiles.downloadClient, null);
    store.save({ downloadClient: { type: own.type, url: own.url, username: 'other' } });
    assert.equal(used().password, '');
    store.save({ downloadClient: { type: own.type, url: own.url, username: 'me', password: 'typed' } });
    assert.equal(used().password, 'typed');
    writeFileSync(file, 'not a database');
    assert.equal(keys.downloadClient(), null);
    keys.downloadClient();
    assert.equal(logs.length, 1, 'said once');
    assert.match(logs[0], /radarr\.db can't be read/);
  } finally {
    chmodSync(dir, 0o755);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Radarr's database busy just now: the login as it was last read, nothing said", () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'radarr.db');
  const logs = [];
  const keys = mountedKeys({ seerr: [], bazarr: [], radarr: [file], sonarr: [] }, (l) => logs.push(l));
  const db = arrDb(file, { host: 'transmission', port: 9091, username: 'me', password: 'pw' });
  const locked = (work) => {
    db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE DownloadClients SET Priority = 2; COMMIT');
    const seen = work();
    db.exec('PRAGMA locking_mode = NORMAL; UPDATE DownloadClients SET Priority = 1');
    return seen;
  };
  try {
    assert.equal(
      locked(() => keys.downloadClient()),
      null,
      'never read yet',
    );
    assert.equal(keys.downloadClient().password, 'pw');
    assert.equal(locked(() => keys.downloadClient()).password, 'pw');
    assert.deepEqual(logs, []);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with Radarr's folder mounted the download client connects by itself, tried with its login first", async () => {
  const own = { type: 'transmission', url: 'http://transmission:9091', username: 'me', password: 'pw', from: 'Radarr' };
  const keys = { seerr: () => 's', downloadClient: () => own };
  const store = settingsStore({ initial: { seerr: { url: 'http://seerr:5055', apiKey: '' } }, keys });
  const logs = [];
  const tested = [];
  let refuse = true;
  const find = () =>
    discover({ keys: { bazarr: () => null, ...keys }, resolve: async () => Promise.reject(new Error('ENOTFOUND')) });
  assert.deepEqual(
    (await find()).downloadClient,
    { type: own.type, url: own.url, username: 'me', needsLogin: false, from: 'Radarr' },
    'the password never leaves with it',
  );
  const auto = autoConnect({
    store,
    find,
    test: async (k, c) => (
      tested.push([k, c.password]),
      refuse && Promise.reject(new Error('Transmission refused the login'))
    ),
    log: (l) => logs.push(l),
    now: () => 0,
  });
  await auto.look();
  assert.equal(store.connections().downloadClient, null, "a login that doesn't work isn't kept");
  refuse = false;
  await auto.look();
  assert.deepEqual(tested, [
    ['downloadClient', 'pw'],
    ['downloadClient', 'pw'],
  ]);
  assert.equal(store.connections().downloadClient.password, 'pw');
  assert.equal(store.get().downloadClient.password, '');
  assert.ok(
    logs.some((l) => /connected by itself: the download client at http:\/\/transmission:9091/.test(l)),
    logs.join('; '),
  );
});
