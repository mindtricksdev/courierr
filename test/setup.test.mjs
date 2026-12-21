// The first start, faster: the apps found on their usual names (private addresses only, no key sent), Seerr's key read
// from its mounted settings.json, one "Looks good" step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discover, isPrivate, seerrKeyFrom } from '../src/discover.mjs';
import { setup } from './fakes.mjs';

test('private addresses only: a Docker network and the LAN yes, the internet no', () => {
  for (const ip of ['172.18.0.5', '10.0.0.2', '192.168.1.102', '127.0.0.1', '::1', 'fd00::5', '::ffff:172.20.0.3']) assert.ok(isPrivate(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '1.1.1.1']) assert.ok(!isPrivate(ip), ip);
});

test('discovery: what answers on the usual names, the first one preferred; a public address never asked; no key or password sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ main: { apiKey: 'from-file' } }));
    writeFileSync(join(dir, 'config.yaml'), 'auth:\n  apikey: bz\n');
    const asked = [];
    const addresses = { seerr: '8.8.8.8', jellyseerr: '172.18.0.4', bazarr: '172.18.0.5', transmission: '172.18.0.6', mosquitto: '192.168.1.2' };
    const resolve = async (h) => (addresses[h] ? [{ address: addresses[h] }] : Promise.reject(new Error('ENOTFOUND')));
    const fetchImpl = async (url, opts) => {
      asked.push({ url, headers: opts?.headers });
      const r = (status, text = '', headers = {}) => ({ status, text: async () => text, headers: new Headers(headers) });
      if (url === 'http://jellyseerr:5055/api/v1/status') return r(200, '{"version":"2.7.0"}');
      if (url === 'http://bazarr:6767/api/system/ping') return r(200, '{"status": "OK"}');
      if (url === 'http://transmission:9091/transmission/rpc') return r(401, '', { 'www-authenticate': 'Basic realm="Transmission"' });
      throw new Error('ECONNREFUSED');
    };
    const probe = async ({ host }) => (host === 'mosquitto' ? 5 : Promise.reject(new Error('no')));
    const found = await discover({ seerrSettings: join(dir, 'settings.json'), bazarrConfig: join(dir, 'config.yaml'), resolve, fetchImpl, probe });
    assert.deepEqual(found, {
      seerr: { url: 'http://jellyseerr:5055', version: '2.7.0', keyFromFile: true },
      bazarr: { url: 'http://bazarr:6767', keyFromFile: true },
      downloadClient: { type: 'transmission', url: 'http://transmission:9091', needsLogin: true },
      mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: true },
    });
    assert.ok(!asked.some((a) => a.url.startsWith('http://seerr:')), 'seerr resolves to a public address: never asked');
    assert.ok(asked.every((a) => !a.headers), 'nothing but a bare request');
    assert.equal(seerrKeyFrom(join(dir, 'settings.json')), 'from-file');
    assert.equal(seerrKeyFrom(join(dir, 'missing.json')), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the setup offers what was found (never over what's set), and Seerr's key from its settings.json needs no typing", async () => {
  const found = { seerr: null, bazarr: { url: 'http://bazarr:6767', keyFromFile: true }, downloadClient: null, mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: false } };
  let key = null;
  const t = await setup({ port: 0, settings: { seerr: null }, discover: async () => ({ ...found, seerr: { url: t.seerr.url, version: '3', keyFromFile: true } }), seerrKey: () => key });
  const base = `http://127.0.0.1:${t.app.page.port()}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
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
    const r = await post('/api/v1/setup', { token, seerr: { url: t.seerr.url, apiKey: '' }, bazarr: { url: 'http://bazarr:6767', apiKey: '' }, mqtt: { url: 'mqtt://mosquitto:1883', username: '', password: '' } });
    assert.equal(r.status, 200, await r.clone().text());
    assert.deepEqual(t.store.connections().seerr, { url: t.seerr.url, key: 'seerr-key' });
    assert.equal(t.store.get().seerr.apiKey, '', 'the key is never copied into settings.json: read from the file at each use');
    key = 'rotated';
    assert.equal(t.store.connections().seerr.key, 'rotated', 'a new key in Seerr is followed');
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});
