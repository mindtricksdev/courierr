// The page and its API: only a Jellyfin administrator (or a Jellyfin API key) gets in; a change must be JSON from the
// page itself; the settings are kept and their secrets never shown; the activity and the log stay bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from './fakes.mjs';
import { settingsStore, MASK } from '../src/settings.mjs';
import { journal } from '../src/journal.mjs';
import { outbox } from '../src/outbox.mjs';
import { newer } from '../src/page.mjs';

async function withPage(opts = {}) {
  const t = await setup({ port: 0, ...opts });
  const base = `http://127.0.0.1:${t.app.page.port()}`;
  const call = (path, { method = 'GET', body, cookie, headers = {} } = {}) =>
    fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const signIn = async (username = 'admin', password = 'right') => {
    const r = await call('/api/v1/login', { method: 'POST', body: { username, password } });
    return { r, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  return { t, base, call, signIn };
}

test('the page: open files and /ping; the API needs a Jellyfin administrator; the cookie is HttpOnly and SameSite=Strict', async () => {
  const { t, call, signIn } = await withPage();
  try {
    assert.equal(await (await call('/ping')).text(), 'OK');
    assert.match(await (await call('/')).text(), /<title>Courierr<\/title>/);
    assert.match(await (await call('/settings/features')).text(), /<title>Courierr<\/title>/, 'a page route is the page');
    assert.equal((await call('/api/v1/status')).status, 401);
    assert.deepEqual(await (await call('/api/v1/auth')).json(), { signedIn: false, user: null });
    assert.equal((await signIn('admin', 'wrong')).r.status, 401);
    assert.equal((await signIn('kid', 'kidpw')).r.status, 403, 'not an administrator');
    const { r, cookie } = await signIn();
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Path=\//);
    assert.ok(t.jellyfin.loggedOut.includes('tok-admin'), "Jellyfin's own session for it is closed");
    const s = await call('/api/v1/status', { cookie });
    assert.equal(s.status, 200);
    const body = await s.json();
    assert.ok(body.connections.find((c) => c.name === 'Jellyfin').ok);
    assert.equal(JSON.stringify(body).includes(t.jellyfin.key), false, 'no key anywhere');
    assert.equal((await call('/api/v1/logout', { method: 'POST', body: {}, cookie })).status, 200);
    assert.equal((await call('/api/v1/status', { cookie })).status, 401, 'signed out');
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the page: five wrong passwords and that address waits; a script gets in with a Jellyfin API key', async () => {
  const { t, call, signIn } = await withPage();
  try {
    for (let i = 0; i < 5; i++) assert.equal((await signIn('admin', `no${i}`)).r.status, 401);
    assert.equal((await signIn('admin', 'right')).r.status, 429);
    // That address can't try keys either
    assert.equal((await call('/api/v1/status', { headers: { 'X-Api-Key': t.jellyfin.key } })).status, 401);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
  const again = await withPage();
  try {
    assert.equal((await again.call('/api/v1/status', { headers: { 'X-Api-Key': 'not-a-jellyfin-key-at-all' } })).status, 401);
    assert.equal((await again.call('/api/v1/status', { headers: { 'X-Api-Key': again.t.jellyfin.key } })).status, 200);
  } finally {
    await again.t.app.page.close();
    await again.t.stop();
  }
});

test('the page: a change must be JSON from the page itself (no form from another site)', async () => {
  const { t, call, signIn, base } = await withPage();
  try {
    const { cookie } = await signIn();
    const form = await call('/api/v1/settings', { method: 'PUT', cookie, body: 'features=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(form.status, 403);
    const elsewhere = await call('/api/v1/settings', { method: 'PUT', cookie, body: { features: { notifications: false } }, headers: { Origin: 'http://evil.example' } });
    assert.equal(elsewhere.status, 403);
    assert.equal(t.store.feature('notifications'), true);
    const here = await call('/api/v1/settings', { method: 'PUT', cookie, body: { features: { notifications: false } }, headers: { Origin: base } });
    assert.equal(here.status, 200);
    assert.equal(t.store.feature('notifications'), false, 'applied at once');
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('settings: kept in settings.json, defaults for a new install, secrets masked and kept when sent back masked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-settings-'));
  const file = join(dir, 'settings.json');
  const s = settingsStore({ file });
  assert.deepEqual(s.get().features, { notifications: true, haSensors: true, cleanupOnDelete: false, cleanupDryRun: false, trimTracks: false, setSubtitles: false, cleanupDownloads: false });
  s.save({ features: { trimTracks: true, nope: true }, notifications: [{ type: 'telegram', name: 'Family', fields: { token: '123:secret', chat: '-100' } }] });
  const view = s.view();
  assert.equal(view.notifications[0].fields.token, MASK);
  assert.equal(view.notifications[0].fields.chat, '-100');
  // Sent back as the page has it: the token stays
  s.save({ notifications: view.notifications.map((c) => ({ ...c, name: 'Family chat' })) });
  const again = settingsStore({ file });
  assert.equal(again.feature('trimTracks'), true);
  assert.equal(again.get().features.nope, undefined);
  assert.equal(again.get().notifications[0].fields.token, '123:secret');
  assert.equal(again.get().notifications[0].name, 'Family chat');
  assert.throws(() => again.save({ notifications: [{ type: 'discord', fields: { url: 'not a url' } }] }), /Webhook URL must be an http\(s\) address/);
  assert.throws(() => again.save({ notifications: [{ type: 'carrier-pigeon', fields: {} }] }), /unknown connection type/);
  assert.match(readFileSync(file, 'utf8'), /"trimTracks": true/);
  rmSync(dir, { recursive: true, force: true });
});

test('notifications: each message goes to MQTT and every enabled connection, and to the activity list; off: nowhere', async () => {
  const sent = [];
  const published = [];
  const j = journal();
  let on = true;
  const conns = [{ id: 'a', type: 'ntfy', name: 'ntfy', enabled: true, fields: { topic: 't' } }, { id: 'b', type: 'gotify', name: 'Gotify', enabled: false, fields: {} }];
  const box = outbox({ publish: (topic, p) => published.push(topic), log: () => {}, notify: () => on, connections: () => conns, send: async (c, call) => sent.push([c.name, call.title]), journal: j });
  await box.notify({ title: 'The Glass Orchard was deleted', message: 'Removed from Radarr.', group: 'jellyfin_deleted' });
  await new Promise((d) => setImmediate(d));
  assert.deepEqual(published, ['arr/notify']);
  assert.deepEqual(sent, [['ntfy', 'The Glass Orchard was deleted']]);
  assert.equal(j.list()[0].subject, 'The Glass Orchard was deleted');
  on = false;
  await box.notify({ title: 'Something else', message: 'x' });
  assert.equal(published.length, 1);
  assert.equal(sent.length, 1);
  assert.equal(j.list().length, 2, 'still on the page');
});

test('the activity list keeps the last 500 (newest first), the log the last 1000; the update notice compares versions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-journal-'));
  const j = journal({ file: join(dir, 'journal.json') });
  for (let i = 0; i < 600; i++) j.add({ kind: 'tracks', subject: `file ${i}`, text: 'trimmed' });
  for (let i = 0; i < 1200; i++) j.log(`line ${i}`);
  assert.equal(j.list(1000).length, 500);
  assert.equal(j.list(1)[0].subject, 'file 599');
  assert.equal(j.lines('', 5000).length, 1000);
  assert.equal(j.lines('line 1199')[0].text, 'line 1199');
  j.flush();
  assert.equal(JSON.parse(readFileSync(join(dir, 'journal.json'), 'utf8')).length, 500);
  assert.equal(journal({ file: join(dir, 'journal.json') }).list(1)[0].subject, 'file 599');
  rmSync(dir, { recursive: true, force: true });
  assert.equal(newer('2.10.0', '2.9.3'), true);
  assert.equal(newer('2.4.0', '2.4.0'), false);
});

test("the page: Courierr's own API key (X-Api-Key), regenerated from Settings → General; local addresses only when allowed", async () => {
  const { t, call, signIn, base } = await withPage();
  try {
    const key = t.store.apiKey();
    assert.match(key, /^[0-9a-f]{32}$/);
    assert.equal((await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status, 200);
    const { cookie } = await signIn();
    const view = await (await call('/api/v1/settings', { cookie })).json();
    assert.equal(view.general.apiKey, key, 'shown to a signed-in administrator, like the *arr apps');
    const fresh = await (await call('/api/v1/settings/apikey', { method: 'POST', cookie, body: {}, headers: { Origin: base } })).json();
    assert.notEqual(fresh.general.apiKey, key);
    assert.equal((await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status, 401, 'the old key stops working');
    // The test's requests come from 127.0.0.1: local
    assert.equal((await call('/api/v1/status')).status, 401);
    assert.equal((await call('/api/v1/settings', { method: 'PUT', cookie, body: { general: { authRequired: 'never' } } })).status, 400);
    assert.equal((await call('/api/v1/settings', { method: 'PUT', cookie, body: { general: { authRequired: 'disabledForLocalAddresses' } } })).status, 200);
    assert.equal((await call('/api/v1/status')).status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('local addresses, and the log files rotated like the *arr apps', async () => {
  const { isLocal } = await import('../src/auth.mjs');
  for (const a of ['127.0.0.1', '10.1.2.3', '172.18.0.1', '192.168.4.20', '::1', '::ffff:192.168.1.5', 'fd00::1', 'fe80::1']) assert.equal(isLocal(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '', '::ffff:1.1.1.1']) assert.equal(isLocal(a), false, a);
  const dir = mkdtempSync(join(tmpdir(), 'courierr-logs-'));
  const j = journal({ logDir: join(dir, 'logs'), logBytes: 2000 });
  for (let i = 0; i < 400; i++) j.log(`line ${i} ${'x'.repeat(40)}`);
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(join(dir, 'logs')).sort();
  assert.deepEqual(files, ['courierr.0.txt', 'courierr.1.txt', 'courierr.2.txt', 'courierr.3.txt', 'courierr.4.txt', 'courierr.txt']);
  assert.match(readFileSync(join(dir, 'logs', 'courierr.txt'), 'utf8'), /\|Info\|line 399 /);
  rmSync(dir, { recursive: true, force: true });
});
