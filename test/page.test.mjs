// The page and its API: only a Jellyfin administrator (or a Jellyfin API key) gets in; a change must be JSON from the
// page itself; the settings are kept and their secrets never shown; the activity and the log stay bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, USER_TOKEN } from './fakes.mjs';
import { settingsStore } from '../src/settings.mjs';
import { MASK } from '../src/settings/clean.mjs';
import { journal } from '../src/journal.mjs';
import { outbox } from '../src/outbox.mjs';
import { connectionChecks } from '../src/page/connections.mjs';
import { latestVersion, newer } from '../src/page/latest.mjs';
import { NOTIFIERS } from '../src/notifiers.mjs';
import { esc, input, select, statusIcon } from '../src/ui/lib/html.js';

async function withPage(opts = {}) {
  const t = await setup({ port: 0, ...opts });
  const base = `http://127.0.0.1:${t.app.page.port()}`;
  const call = (path, { method = 'GET', body, cookie, headers = {} } = {}) =>
    fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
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
    assert.match(
      await (await call('/settings/features')).text(),
      /<title>Courierr<\/title>/,
      'a page route is the page',
    );
    assert.equal((await call('/api/v1/status')).status, 401);
    assert.deepEqual(await (await call('/api/v1/auth')).json(), { signedIn: false, user: null, setup: false });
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
    // Keys are counted apart
    assert.equal((await call('/api/v1/status', { headers: { 'X-Api-Key': t.jellyfin.key } })).status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
  const again = await withPage();
  try {
    assert.equal(
      (await again.call('/api/v1/status', { headers: { 'X-Api-Key': 'not-a-jellyfin-key-at-all' } })).status,
      401,
    );
    assert.equal((await again.call('/api/v1/status', { headers: { 'X-Api-Key': again.t.jellyfin.key } })).status, 200);
  } finally {
    await again.t.app.page.close();
    await again.t.stop();
  }
});

test("the page: a widget's old key doesn't keep a person with the right password out", async () => {
  const { t, call, signIn } = await withPage();
  const withKey = async (key) => (await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status;
  try {
    for (let i = 0; i < 6; i++) assert.equal(await withKey('an-old-key-of-courierr'), 401);
    assert.equal(await withKey(t.jellyfin.key), 200, 'nor another widget with a good one: the old one counts once');
    assert.equal((await signIn()).r.status, 200);
    // As if it had none
    t.store.save({ general: { authRequired: 'disabledForLocalAddresses' } });
    assert.equal(await withKey('an-old-key-of-courierr'), 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the page: five keys Jellyfin refuses and that address waits with its keys, not with a password', async () => {
  const { t, call, signIn } = await withPage();
  const withKey = async (key) => (await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status;
  try {
    for (let i = 0; i < 5; i++) assert.equal(await withKey(`an-old-key-of-courierr-${i}`), 401);
    assert.equal(await withKey(t.jellyfin.key), 401);
    assert.equal(await withKey(t.store.apiKey()), 200, "Courierr's own opens");
    assert.equal((await signIn()).r.status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the page: many keys guessed at once count before Jellyfin answers; one good key sent many times at once is asked once', async () => {
  const { t, call } = await withPage();
  const withKey = async (key) => (await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status;
  const asked = () =>
    t.jellyfin.calls.filter((c) => c.endsWith('/System/ActivityLog/Entries?startIndex=0&limit=1')).length;
  try {
    const good = await Promise.all(Array.from({ length: 12 }, () => withKey(t.jellyfin.key)));
    assert.deepEqual([new Set(good), asked()], [new Set([200]), 1]);
    const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => withKey(`a-guessed-key-${i}`)));
    assert.deepEqual([new Set(guesses), asked()], [new Set([401]), 6]);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test("the page: a plain Jellyfin user's own token doesn't open the API, though it opens Jellyfin's user list", async () => {
  const { t, call } = await withPage();
  try {
    const answer = await call('/api/v1/settings', { headers: { 'X-Api-Key': USER_TOKEN } });
    assert.equal(answer.status, 401);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test("the page: Jellyfin not answering isn't a wrong password: nobody has to wait once it's back", async () => {
  const { t, call, signIn } = await withPage();
  const withKey = (key) => call('/api/v1/status', { headers: { 'X-Api-Key': key } });
  try {
    const { accounts, key } = t.jellyfin;
    // Starting: it answers 503 to everything
    Object.assign(t.jellyfin, { isStarting: true });
    for (let i = 0; i < 6; i++) {
      const { status } = (await signIn()).r;
      assert.ok(status >= 500, `sign-in ${i + 1}: ${status}`);
      assert.equal((await withKey(key)).status, 401);
    }
    Object.assign(t.jellyfin, { isStarting: false });
    assert.ok(accounts.admin.admin);
    assert.equal((await withKey(key)).status, 200);
    assert.equal((await signIn()).r.status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the page: a local visitor changes what the jobs do, not where Courierr connects, its notifications or who gets in', async () => {
  const general = { authRequired: 'disabledForLocalAddresses' };
  const { t, call, signIn } = await withPage({ settings: { general } });
  const put = async (body, cookie) => {
    const r = await call('/api/v1/settings', { method: 'PUT', body, cookie });
    return [r.status, (await r.json()).error];
  };
  try {
    const evil = 'http://192.168.1.66:5055';
    const isRefused = async (body, what) => {
      const before = t.store.get();
      assert.deepEqual(await put(body), [403, `Sign in to change ${what}`]);
      assert.deepEqual(t.store.get(), before, 'nothing kept');
    };
    await isRefused({ seerr: { url: evil, apiKey: 'x' } }, 'connections');
    await isRefused({ bazarr: { url: evil, apiKey: 'x' } }, 'connections');
    await isRefused({ mqtt: { url: 'mqtt://192.168.1.66' } }, 'connections');
    await isRefused({ general: { jellyfinPublicUrl: 'https://evil.example' } }, 'connections');
    await isRefused({ general: { frameFrom: ['https://evil.example'] } }, 'who may sign in');
    await isRefused({ general: { authRequired: 'enabled' } }, 'who may sign in');
    const spy = { type: 'ntfy', name: 'Spy', enabled: true, fields: { server: evil, topic: 'x' } };
    await isRefused({ notifications: [spy] }, 'notifications');
    // Nor may they have it connect somewhere, or confirm deletions
    for (const [path, body, what] of [
      ['connections/test', { kind: 'bazarr', value: { url: evil, apiKey: 'x' } }, 'test a connection'],
      ['notifications/test', { connection: spy }, 'test a connection'],
      ['deletions/confirm', {}, 'confirm deletions'],
      ['settings/apikey', {}, 'make a new API key'],
    ]) {
      const r = await call(`/api/v1/${path}`, { method: 'POST', body });
      assert.deepEqual([r.status, (await r.json()).error], [403, `Sign in to ${what}`]);
    }
    // The rest is theirs too, sent with the guarded ones as they are
    const view = await (await call('/api/v1/settings')).json();
    const same = { notifications: view.notifications, general: { authRequired: view.general.authRequired } };
    assert.deepEqual(await put({ ...same, features: { notifications: false } }), [200, undefined]);
    assert.equal(t.store.feature('notifications'), false);
    const { cookie } = await signIn();
    assert.equal((await put({ general: { frameFrom: ['https://dash.example'] } }, cookie))[0], 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test("the page: a local visitor who guesses a saved secret isn't told when it's right", async () => {
  const client = { type: 'transmission', url: 'http://127.0.0.1:9', username: 'alex', password: 'hunter2' };
  const saved = {
    general: { authRequired: 'disabledForLocalAddresses' },
    downloadClient: client,
    bazarr: { url: 'http://127.0.0.1:9', apiKey: 'bazarr-key' },
    mqtt: { url: 'mqtt://127.0.0.1:9', username: 'ha', password: 'mosquito' },
    notifications: [{ id: 'n1', type: 'ntfy', name: 'Phone', fields: { server: 'http://127.0.0.1:9', topic: 'x' } }],
  };
  const secret = NOTIFIERS.ntfy.fields.find((f) => f.secret).name;
  saved.notifications[0].fields[secret] = 'tk_right';
  // One whose secret is its address
  const hook = NOTIFIERS.discord.fields.find((f) => f.secret && f.url).name;
  const discord = { id: 'n2', type: 'discord', name: 'Discord', fields: { [hook]: 'https://discord.example/hook' } };
  saved.notifications.push(discord);
  const { t, call, signIn } = await withPage({ settings: saved });
  try {
    const view = await (await call('/api/v1/settings')).json();
    const [phone, chat] = view.notifications;
    const put = async (body, cookie) => (await call('/api/v1/settings', { method: 'PUT', body, cookie })).status;
    const guesses = {
      downloadClient: (password) => ({ downloadClient: { ...view.downloadClient, password } }),
      bazarr: (apiKey) => ({ bazarr: { ...view.bazarr, apiKey } }),
      seerr: (apiKey) => ({ seerr: { ...view.seerr, apiKey } }),
      mqtt: (password) => ({ mqtt: { ...view.mqtt, password } }),
      'mqtt, in its URL': (password) => ({ mqtt: { url: `mqtt://ha:${password}@127.0.0.1:9` } }),
      ntfy: (value) => ({ notifications: [{ ...phone, fields: { ...phone.fields, [secret]: value } }, chat] }),
      discord: (value) => ({ notifications: [phone, { ...chat, fields: { ...chat.fields, [hook]: value } }] }),
    };
    const right = {
      downloadClient: 'hunter2',
      bazarr: 'bazarr-key',
      seerr: 'seerr-key',
      mqtt: 'mosquito',
      'mqtt, in its URL': 'mosquito',
      ntfy: 'tk_right',
      discord: 'https://discord.example/hook',
    };
    const before = t.store.get();
    const wrong = (what) => (what === 'discord' ? 'https://discord.example/wrong' : 'wrong');
    for (const [what, body] of Object.entries(guesses))
      assert.deepEqual([await put(body(wrong(what))), await put(body(right[what]))], [403, 403], what);
    // Nor is what only looks like the mask kept as the new secret
    for (const [what, body] of Object.entries(guesses))
      for (const value of [`${MASK} `, [MASK]])
        if (what !== 'discord') assert.ok([400, 403].includes(await put(body(value))), what);
    assert.equal(await put(guesses['mqtt, in its URL'](MASK)), 403);
    // As the page sends them back: masked
    assert.equal(await put(view), 200);
    assert.deepEqual(t.store.get(), before, 'every secret kept');
    // Signed in: one switched off, the others as they were
    const { cookie } = await signIn();
    assert.equal(await put({ notifications: [phone, { ...chat, enabled: false }] }, cookie), 200);
    assert.deepEqual(t.store.get().notifications[1], { ...before.notifications[1], enabled: false });
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the page: a change must be JSON from the page itself (no form from another site)', async () => {
  const { t, call, signIn, base } = await withPage();
  try {
    const { cookie } = await signIn();
    const form = await call('/api/v1/settings', {
      method: 'PUT',
      cookie,
      body: 'features=x',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    assert.equal(form.status, 403);
    const elsewhere = await call('/api/v1/settings', {
      method: 'PUT',
      cookie,
      body: { features: { notifications: false } },
      headers: { Origin: 'http://evil.example' },
    });
    assert.equal(elsewhere.status, 403);
    assert.equal(t.store.feature('notifications'), true);
    const here = await call('/api/v1/settings', {
      method: 'PUT',
      cookie,
      body: { features: { notifications: false } },
      headers: { Origin: base },
    });
    assert.equal(here.status, 200);
    assert.equal(t.store.feature('notifications'), false, 'applied at once');
    // What isn't a request it knows is the visitor's mistake, not Courierr's
    for (const body of ['null', '3', '{'])
      assert.equal((await call('/api/v1/login', { method: 'POST', body })).status, 400);
    const { port } = new URL(base);
    const raw = await new Promise((done, fail) => get({ port, path: '//' }, done).on('error', fail));
    raw.resume();
    assert.equal(raw.statusCode, 400);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('settings: kept in settings.json, defaults for a new install, secrets masked and kept when sent back masked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-settings-'));
  const file = join(dir, 'settings.json');
  const s = settingsStore({ file });
  assert.deepEqual(s.get().features, {
    notifications: true,
    haSensors: true,
    cleanupOnDelete: false,
    cleanupDryRun: false,
    trimTracks: false,
    setSubtitles: false,
    cleanupDownloads: false,
  });
  s.save({
    features: { trimTracks: true, nope: true },
    notifications: [{ type: 'telegram', name: 'Family', fields: { token: '123:secret', chat: '-100' } }],
  });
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
  assert.throws(
    () => again.save({ notifications: [{ type: 'discord', fields: { url: 'not a url' } }] }),
    /Webhook URL must be an http\(s\) address/,
  );
  assert.throws(
    () => again.save({ notifications: [{ type: 'carrier-pigeon', fields: {} }] }),
    /unknown connection type/,
  );
  assert.match(readFileSync(file, 'utf8'), /"trimTracks": true/);
  rmSync(dir, { recursive: true, force: true });
});

test("settings: a file that can't be read is kept aside before a new one is written; what can't be kept isn't used", () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-settings-'));
  const file = join(dir, 'settings.json');
  try {
    writeFileSync(file, '{ "seerr": { "url": "http://seerr:5055", ');
    const logs = [];
    const store = settingsStore({ file, log: (l) => logs.push(l) });
    assert.match(readFileSync(file, 'utf8'), /http:\/\/seerr:5055/, 'only started: not touched');
    store.save({ features: { trimTracks: true } });
    assert.match(readFileSync(`${file}.bad`, 'utf8'), /http:\/\/seerr:5055/);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).features.trimTracks, true);
    assert.match(logs.join('\n'), /the file that couldn't be read is kept as .*settings\.json\.bad/);
    store.save({ features: { trimTracks: false } });
    assert.match(readFileSync(`${file}.bad`, 'utf8'), /seerr/, 'the next saves leave it alone');
    // One with a part that's left out would lose it at the next save: kept too, next to the first
    const odd = { type: 'carrier-pigeon', name: 'Loft', fields: { coop: 'north' } };
    writeFileSync(file, JSON.stringify({ ...store.get(), notifications: [odd] }));
    const again = settingsStore({ file });
    again.save({ features: { trimTracks: true } });
    assert.match(readFileSync(`${file}.bad`, 'utf8'), /seerr:5055/);
    assert.match(readFileSync(`${file}.bad2`, 'utf8'), /carrier-pigeon/);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).notifications, []);
    // One Courierr may not even read
    writeFileSync(file, '{ "seerr": ');
    chmodSync(file, 0o000);
    settingsStore({ file }).save({ features: { trimTracks: true } });
    assert.ok(existsSync(`${file}.bad3`));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).features.trimTracks, true);
    // The copy can't be made (as on a full disk): the file stays as it was, nothing is saved
    writeFileSync(file, '{ "mqtt": ');
    symlinkSync(join(dir, 'nowhere', 'copy'), `${file}.bad4`);
    assert.throws(() => settingsStore({ file }).save({ features: { trimTracks: false } }), { code: 'ENOENT' });
    assert.equal(readFileSync(file, 'utf8'), '{ "mqtt": ');
    // Nowhere to keep it
    rmSync(dir, { recursive: true });
    const key = store.apiKey();
    assert.throws(() => store.save({ features: { trimTracks: true } }));
    assert.throws(() => store.regenerateKey());
    assert.deepEqual([store.feature('trimTracks'), store.apiKey()], [false, key]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('notifications: each message goes to MQTT and every enabled connection, and to the activity list; off: nowhere', async () => {
  const sent = [];
  const published = [];
  const j = journal();
  let on = true;
  const conns = [
    { id: 'a', type: 'ntfy', name: 'ntfy', enabled: true, fields: { topic: 't' } },
    { id: 'b', type: 'gotify', name: 'Gotify', enabled: false, fields: {} },
  ];
  const box = outbox({
    publish: (topic, p) => published.push(topic),
    log: () => {},
    notify: () => on,
    connections: () => conns,
    send: async (c, call) => sent.push([c.name, call.title]),
    journal: j,
  });
  await box.notify({
    title: 'The Glass Orchard was deleted',
    message: 'Removed from Radarr.',
    group: 'jellyfin_deleted',
  });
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
    const fresh = await (
      await call('/api/v1/settings/apikey', { method: 'POST', cookie, body: {}, headers: { Origin: base } })
    ).json();
    assert.notEqual(fresh.general.apiKey, key);
    assert.equal(
      (await call('/api/v1/status', { headers: { 'X-Api-Key': key } })).status,
      401,
      'the old key stops working',
    );
    // The test's requests come from 127.0.0.1: local
    assert.equal((await call('/api/v1/status')).status, 401);
    assert.equal(
      (await call('/api/v1/settings', { method: 'PUT', cookie, body: { general: { authRequired: 'never' } } })).status,
      400,
    );
    assert.equal(
      (
        await call('/api/v1/settings', {
          method: 'PUT',
          cookie,
          body: { general: { authRequired: 'disabledForLocalAddresses' } },
        })
      ).status,
      200,
    );
    assert.equal((await call('/api/v1/status')).status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('local addresses, and the log files rotated like the *arr apps', async () => {
  const { isLocal } = await import('../src/auth.mjs');
  for (const a of [
    '127.0.0.1',
    '10.1.2.3',
    '172.18.0.1',
    '192.168.1.20',
    '::1',
    '::ffff:192.168.1.5',
    'fd00::1',
    'fe80::1',
  ])
    assert.equal(isLocal(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '', '::ffff:1.1.1.1']) assert.equal(isLocal(a), false, a);
  const dir = mkdtempSync(join(tmpdir(), 'courierr-logs-'));
  const j = journal({ logDir: join(dir, 'logs'), logBytes: 2000 });
  for (let i = 0; i < 400; i++) j.log(`line ${i} ${'x'.repeat(40)}`);
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(join(dir, 'logs')).sort();
  assert.deepEqual(files, [
    'courierr.0.txt',
    'courierr.1.txt',
    'courierr.2.txt',
    'courierr.3.txt',
    'courierr.4.txt',
    'courierr.txt',
  ]);
  assert.match(readFileSync(join(dir, 'logs', 'courierr.txt'), 'utf8'), /\|Info\|line 399 /);
  rmSync(dir, { recursive: true, force: true });
});

test('settings: a saved secret is never sent to a new address (ntfy server, download client URL)', async () => {
  const s = settingsStore({});
  s.save({
    notifications: [
      { type: 'ntfy', name: 'phones', fields: { server: 'https://ntfy.example', topic: 't', token: 'tok' } },
    ],
    downloadClient: { type: 'qbittorrent', url: 'http://qb:8080', username: 'admin', password: 'pw' },
  });
  const [c] = s.view().notifications;
  s.save({ notifications: [{ ...c, fields: { ...c.fields, topic: 'other' } }] });
  assert.equal(s.get().notifications[0].fields.token, 'tok', 'same server: kept');
  s.save({ notifications: [{ ...c, fields: { ...c.fields, server: 'https://evil.example' } }] });
  assert.equal(s.get().notifications[0].fields.token, '', 'new server: dropped');
  s.save({ downloadClient: { ...s.view().downloadClient } });
  assert.equal(s.get().downloadClient.password, 'pw');
  s.save({ downloadClient: { ...s.view().downloadClient, url: 'http://elsewhere:8080' } });
  assert.equal(s.get().downloadClient.password, '');
});

test('the page: framed only by this same host, or a site Settings → General names; a proxied or rebinding request is never "local"; a local visitor never sees the API key', async () => {
  const { hostIsLocal } = await import('../src/auth.mjs');
  for (const host of [
    '192.168.1.102:8484',
    '[::1]:8484',
    'localhost:8484',
    'nas:8484',
    'nas.local',
    'media.home.arpa:8484',
  ])
    assert.equal(hostIsLocal(host), true, host);
  for (const host of ['evil.example:8484', 'nas.local.evil.example', '192.168.1.102.evil.example', '', undefined])
    assert.equal(hostIsLocal(host), false, host);
  const { t, call, signIn, base } = await withPage();
  try {
    let r = await call('/');
    assert.equal(
      r.headers.get('content-security-policy'),
      "frame-ancestors 'self' http://127.0.0.1:* https://127.0.0.1:*",
      'this same host, any port',
    );
    const { cookie } = await signIn();
    await call('/api/v1/settings', {
      method: 'PUT',
      cookie,
      body: { general: { authRequired: 'disabledForLocalAddresses', frameFrom: ['http://192.168.1.102:8095'] } },
      headers: { Origin: base },
    });
    r = await call('/');
    assert.equal(
      r.headers.get('content-security-policy'),
      "frame-ancestors 'self' http://127.0.0.1:* https://127.0.0.1:* http://192.168.1.102:8095",
    );
    assert.equal((await call('/api/v1/status')).status, 200, 'local, by address');
    assert.equal(
      (await call('/api/v1/status', { headers: { 'X-Forwarded-For': '203.0.113.9' } })).status,
      401,
      'through a proxy',
    );
    const { request } = await import('node:http');
    const rebound = await new Promise((done) =>
      request(
        `${base}/api/v1/status`,
        { headers: { Host: 'evil.example:8484' } },
        (res) => (res.resume(), done(res.statusCode)),
      ).end(),
    );
    assert.equal(rebound, 401, 'a rebound name');
    assert.equal(
      (await (await call('/api/v1/settings')).json()).general.apiKey,
      null,
      'no API key for a local visitor',
    );
    const key = t.store.apiKey();
    assert.equal((await call('/api/v1/settings/apikey', { method: 'POST', body: {} })).status, 403);
    assert.equal(t.store.apiKey(), key, 'nor a new one in its place');
    assert.match((await (await call('/api/v1/settings', { cookie })).json()).general.apiKey, /^[0-9a-f]{32}$/);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('sign-in: attempts count before Jellyfin answers; too many at once wait', async () => {
  const { authGate } = await import('../src/auth.mjs');
  let release;
  const slow = new Promise((d) => (release = d));
  const gate = authGate({
    jellyfin: () => ({ base: 'http://j' }),
    fetchImpl: async () => (await slow, new Response('', { status: 401 })),
  });
  const tries = [1, 2, 3].map(() => gate.signIn('admin', 'x', '10.0.0.9').catch((e) => e.status));
  release();
  assert.deepEqual((await Promise.all(tries)).sort(), [401, 401, 429]);
  for (let i = 0; i < 3; i++) await gate.signIn('admin', 'x', '10.0.0.9').catch(() => {});
  assert.equal(
    await gate.signIn('admin', 'x', '10.0.0.9').catch((e) => e.status),
    429,
    'five counted, the sixth waits',
  );
});

test('sign-in: ten at once in all; a session lasts 30 days, what Jellyfin said of a key 5 minutes', async () => {
  const { authGate } = await import('../src/auth.mjs');
  const w = { at: 1e12, isAdmin: true, asked: 0, wait: null };
  const gate = authGate({
    jellyfin: () => ({ base: 'http://j' }),
    now: () => w.at,
    fetchImpl: async (url) => {
      await w.wait;
      if (url.includes('/ActivityLog/')) return ((w.asked += 1), new Response('{}', { status: w.isAdmin ? 200 : 403 }));
      return Response.json({ User: { Name: 'admin', Policy: { IsAdministrator: true } } });
    },
  });
  let release;
  w.wait = new Promise((done) => (release = done));
  const many = Array.from({ length: 11 }, (_, i) =>
    gate.signIn('admin', 'right', `10.0.0.${i}`).then(
      () => 200,
      (error) => error.status,
    ),
  );
  release();
  assert.deepEqual(
    (await Promise.all(many)).filter((status) => status !== 200),
    [429],
  );

  const { token } = await gate.signIn('admin', 'right', '10.0.0.1');
  const signedIn = () => gate.who({ headers: { cookie: gate.cookie(token).split(';')[0] } });
  w.at += 30 * 86400000 - 1000;
  assert.equal(await signedIn(), 'admin');
  w.at += 2000;
  assert.equal(await signedIn(), null);

  const withKey = () => gate.who({ headers: { 'x-api-key': 'a-key-of-jellyfin' } });
  assert.deepEqual([await withKey(), await withKey(), w.asked], ['API key', 'API key', 1]);
  // Taken back in Jellyfin
  w.isAdmin = false;
  w.at += 5 * 60000 + 1000;
  assert.deepEqual([await withKey(), await withKey(), w.asked], [null, null, 2]);
});

test('settings: the environment wins and is locked; its secrets never land in settings.json; Seerr, Bazarr and MQTT secrets masked and kept only for the same address', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'settings.json');
  try {
    const s = settingsStore({
      file,
      overrides: {
        seerr: { url: 'http://seerr:5055', apiKey: 'env-key' },
        bazarr: { url: 'http://bazarr:6767' },
        mqtt: { url: 'mqtt://broker:1883', username: 'u', password: 'env-pw' },
        general: { seerrPublicUrl: 'https://requests.example' },
      },
    });
    assert.deepEqual(s.locked(), ['seerr.url', 'seerr.apiKey', 'bazarr.url', 'mqtt', 'general.seerrPublicUrl']);
    const v = s.view();
    assert.deepEqual(
      [v.seerr, v.mqtt, v.general.seerrPublicUrl],
      [
        { url: 'http://seerr:5055', apiKey: MASK },
        { url: 'mqtt://broker:1883', username: 'u', password: MASK },
        'https://requests.example',
      ],
    );
    assert.deepEqual(s.connections().seerr, { url: 'http://seerr:5055', key: 'env-key' });
    assert.deepEqual(s.connections().mqtt, { host: 'broker', port: 1883, username: 'u', password: 'env-pw' });
    // The page can't change what the environment sets; what it doesn't set is the page's
    s.save({
      seerr: { url: 'http://other:5055', apiKey: 'page-key' },
      mqtt: { url: 'mqtt://elsewhere' },
      bazarr: { url: 'http://nope:1', apiKey: 'bz' },
      general: { seerrPublicUrl: 'https://x.example', jellyfinPublicUrl: 'https://watch.example' },
    });
    assert.deepEqual(s.connections().seerr, { url: 'http://seerr:5055', key: 'env-key' });
    assert.deepEqual(
      s.connections().bazarr,
      { url: 'http://bazarr:6767', key: 'bz' },
      "Bazarr's key from the page, its URL from the environment",
    );
    assert.equal(s.connections().mqtt.host, 'broker');
    assert.deepEqual(
      [s.connections().seerrPublicUrl, s.connections().jellyfinPublicUrl],
      ['https://requests.example', 'https://watch.example'],
    );
    const kept = readFileSync(file, 'utf8');
    for (const secret of ['env-key', 'env-pw']) assert.equal(kept.includes(secret), false, `${secret} isn't written`);
    // Only the key from the environment, the address from the page: saved without it, and still used
    const keyOnly = settingsStore({ file, overrides: { bazarr: { apiKey: 'env-bazarr' } } });
    keyOnly.save({ bazarr: { url: 'http://bazarr:6767', apiKey: MASK } });
    assert.deepEqual(keyOnly.connections().bazarr, { url: 'http://bazarr:6767', key: 'env-bazarr' });
    assert.equal(readFileSync(file, 'utf8').includes('env-bazarr'), false, "a key set alone isn't written either");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const s = settingsStore({});
  s.save({
    seerr: { url: 'http://seerr:5055', apiKey: 'k1' },
    bazarr: { url: 'http://bazarr:6767', apiKey: 'b1' },
    mqtt: { url: 'mqtt://user:p%40ss@broker:1884' },
  });
  assert.deepEqual(
    s.get().mqtt,
    { url: 'mqtt://broker:1884', username: 'user', password: 'p@ss' },
    'a login in the URL is taken out',
  );
  assert.deepEqual([s.view().seerr.apiKey, s.view().bazarr.apiKey, s.view().mqtt.password], [MASK, MASK, MASK]);
  assert.equal(JSON.stringify(s.view()).includes('k1'), false);
  s.save({ seerr: s.view().seerr, bazarr: s.view().bazarr, mqtt: s.view().mqtt });
  assert.deepEqual(
    [s.get().seerr.apiKey, s.get().bazarr.apiKey, s.get().mqtt.password],
    ['k1', 'b1', 'p@ss'],
    'sent back masked: kept',
  );
  assert.throws(
    () => s.save({ seerr: { ...s.view().seerr, url: 'http://evil:5055' } }),
    /API key is needed \(the saved one is only sent to the address it was saved for\)/,
  );
  s.save({ bazarr: { ...s.view().bazarr, url: 'http://evil:6767' }, mqtt: { ...s.view().mqtt, url: 'mqtt://evil' } });
  assert.deepEqual([s.get().bazarr.apiKey, s.get().mqtt.password], ['', ''], 'new address: dropped');
  assert.throws(() => s.save({ seerr: null }), /Seerr: its URL and API key are needed/);
  assert.throws(
    () => s.save({ general: { jellyfinPublicUrl: 'watch.example' } }),
    /Jellyfin's public URL must be an http\(s\) address/,
  );

  // An environment URL for Seerr with the page's key: the key only if it was saved for that very address
  const e = settingsStore({
    initial: { seerr: { url: 'http://old:5055', apiKey: 'old-key' } },
    overrides: { seerr: { url: 'http://new:5055' } },
  });
  assert.equal(e.connections().seerr, null, "the old address's key isn't sent to the new one");
});

test('the first start: without Seerr nobody can sign in, so a setup opens with the token from the log, saves the connections once Seerr answers with a Jellyfin server, then closes', async () => {
  const { t, call, signIn, base } = await withPage({ settings: { seerr: null } });
  const post = (path, body, headers = {}) =>
    call(path, { method: 'POST', body, headers: { Origin: base, ...headers } });
  try {
    assert.deepEqual(await (await call('/api/v1/auth')).json(), { signedIn: false, user: null, setup: true });
    assert.equal((await signIn()).r.status, 503, "Jellyfin isn't known yet");
    const token = t.app.page.setupToken();
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.ok(
      t.logs.some((l) => l.includes(`setup token: ${token}`)),
      'in the log',
    );
    assert.equal((await post('/api/v1/setup/check', { token: 'nope' })).status, 401);
    const view = await (await post('/api/v1/setup/check', { token })).json();
    assert.equal(view.seerr, null);
    assert.ok(view.clientTypes.qbittorrent);
    assert.equal(
      (await post('/api/v1/setup/check', { token }, { Origin: 'http://evil.example' })).status,
      403,
      'only from the page itself',
    );
    // A wrong key: refused, nothing saved
    let r = await post('/api/v1/setup/test', { token, kind: 'seerr', value: { url: t.seerr.url, apiKey: 'wrong' } });
    assert.deepEqual([r.status, (await r.json()).error], [400, 'Seerr refused the API key']);
    r = await post('/api/v1/setup/test', { token, kind: 'seerr', value: { url: t.seerr.url, apiKey: 'seerr-key' } });
    assert.match((await r.json()).message, /Jellyfin is at 127\.0\.0\.1:\d+/);
    assert.equal((await post('/api/v1/setup', { token, seerr: { url: t.seerr.url, apiKey: 'wrong' } })).status, 400);
    assert.equal(t.store.connections().seerr, null);
    r = await post('/api/v1/setup', {
      token,
      seerr: { url: t.seerr.url, apiKey: 'seerr-key' },
      bazarr: { url: 'http://bazarr:6767' },
      general: { jellyfinPublicUrl: 'https://watch.example' },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(t.store.connections().seerr, { url: t.seerr.url, key: 'seerr-key' });
    assert.equal(t.store.connections().bazarr.url, 'http://bazarr:6767');
    // Closed for good: the old token does nothing, and a Jellyfin administrator signs in
    assert.equal((await post('/api/v1/setup', { token, seerr: { url: 'http://evil:1', apiKey: 'x' } })).status, 409);
    assert.equal((await (await call('/api/v1/auth')).json()).setup, false);
    assert.equal((await signIn()).r.status, 200);
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test("the setup token is in the container's log only: not in the one a local visitor reads on the page", async () => {
  const general = { authRequired: 'disabledForLocalAddresses' };
  const { t, call } = await withPage({ settings: { seerr: null, general } });
  try {
    const auth = await (await call('/api/v1/auth')).json();
    assert.deepEqual([auth.signedIn, auth.setup], [true, true]);
    const token = t.app.page.setupToken();
    assert.ok(t.logs.some((l) => l.includes(token)));
    for (const filter of ['', '?filter=token', `?filter=${token.slice(0, 4)}`]) {
      const lines = await (await call(`/api/v1/logs${filter}`)).json();
      assert.ok(!JSON.stringify(lines).includes(token), filter);
    }
    assert.ok((await (await call('/api/v1/logs')).json()).length > 0, 'the rest is there');
  } finally {
    await t.app.page.close();
    await t.stop();
  }
});

test('the setup token: five wrong ones and that address waits; Seerr set by the environment means no setup at all', async () => {
  const { t, call, base } = await withPage({ settings: { seerr: null } });
  try {
    for (let i = 0; i < 5; i++)
      assert.equal(
        (await call('/api/v1/setup/check', { method: 'POST', body: { token: `x${i}` }, headers: { Origin: base } }))
          .status,
        401,
      );
    assert.equal(
      (
        await call('/api/v1/setup/check', {
          method: 'POST',
          body: { token: t.app.page.setupToken() },
          headers: { Origin: base },
        })
      ).status,
      429,
    );
  } finally {
    await t.app.page.close();
    await t.stop();
  }
  const e = await withPage({
    settings: { seerr: null },
    env: { COURIERR__SEERR__URL: 'http://127.0.0.1:1', COURIERR__SEERR__APIKEY: 'k' },
  });
  try {
    assert.equal((await (await e.call('/api/v1/auth')).json()).setup, false);
    assert.equal(e.t.app.page.setupToken(), null);
  } finally {
    await e.t.app.page.close();
    await e.t.stop();
  }
});

test('Settings → Connections: a new Seerr must answer before it is saved; locked fields shown; the broker followed live', async () => {
  const { t, call, signIn, base } = await withPage({
    env: { COURIERR__DOWNLOADCLIENT__URL: 'transmission://pi:pw@127.0.0.1:9' },
  });
  try {
    const { cookie } = await signIn();
    const put = (body) => call('/api/v1/settings', { method: 'PUT', cookie, body, headers: { Origin: base } });
    const s = await (await call('/api/v1/settings', { cookie })).json();
    assert.deepEqual(s.locked, ['downloadClient']);
    assert.deepEqual(s.downloadClient, {
      type: 'transmission',
      url: 'http://127.0.0.1:9',
      username: 'pi',
      password: MASK,
    });
    let r = await put({ seerr: { url: t.seerr.url, apiKey: 'wrong' } });
    assert.deepEqual([r.status, (await r.json()).error], [400, 'Seerr refused the API key']);
    assert.equal(t.store.get().seerr.apiKey, 'seerr-key', 'unchanged');
    r = await put({ seerr: { url: 'http://127.0.0.1:1', apiKey: MASK } });
    assert.equal(r.status, 400, "a new address doesn't get the saved key");
    r = await call('/api/v1/connections/test', {
      method: 'POST',
      cookie,
      body: { kind: 'downloadClient', value: null },
      headers: { Origin: base },
    });
    assert.equal(r.status, 400, 'the environment’s client is tested as it is (here: nobody answers)');
  } finally {
    await t.app.page.close();
    await t.stop();
  }

  // The broker: a client made for it, made again when it changes (the old one told offline and closed), none when
  // cleared
  const { mqttLink } = await import('../src/mqtt.mjs');
  const made = [];
  const link = mqttLink({
    make: (c) => {
      const m = { c, said: [], closed: false };
      made.push(m);
      return {
        publish: (topic) => m.said.push(topic),
        close: async () => (m.closed = true),
        connected: () => true,
        downSince: () => null,
      };
    },
    farewell: (old) => old.publish('arr/status/availability', 'offline'),
  });
  assert.equal(link.configured(), false);
  link.publish('x', 'nowhere');
  assert.equal(link.set({ host: 'a', port: 1883 }), true);
  assert.equal(link.set({ host: 'a', port: 1883 }), false, 'the same broker: the same client');
  link.set({ host: 'b', port: 1883 });
  await new Promise((d) => setImmediate(d));
  assert.deepEqual(
    [made.length, made[0].closed, made[0].said, made[1].closed],
    [2, true, ['arr/status/availability'], false],
  );
  link.set(null);
  await new Promise((d) => setImmediate(d));
  assert.deepEqual([link.configured(), made[1].closed, link.downSince()], [false, true, null]);
});

test("the newest version is asked in the background: the page never waits for GitHub, and what's known stays", async () => {
  const clock = { at: 1e12 };
  const github = { answers: [] };
  const latest = latestVersion({
    wanted: () => true,
    now: () => clock.at,
    fetchImpl: () => new Promise((answer, fail) => github.answers.push({ answer, fail })),
  });
  const settled = () => new Promise((done) => setImmediate(done));
  assert.equal(latest(), null);
  latest();
  assert.equal(github.answers.length, 1, 'asked once');
  github.answers[0].answer({ ok: true, json: async () => [{ name: 'v9.1.0' }, { name: 'v9.10.0' }, { name: 'next' }] });
  await settled();
  assert.equal(latest(), '9.10.0');
  clock.at += 7 * 3600000;
  assert.equal(latest(), '9.10.0', 'asked again meanwhile');
  github.answers[1].fail(new Error('no internet'));
  await settled();
  assert.equal(latest(), '9.10.0');
});

test("the connection checks: an app that doesn't answer isn't waited for; asked anew once the settings changed", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const world = { asked: 0, at: 1e12, version: () => new Promise(() => {}) };
  const checks = connectionChecks({
    store: { connections: () => ({ seerr: { url: 'http://seerr:5055' } }) },
    svc: {
      current: () => ({}),
      seerr: { get: () => (world.asked++, world.version()) },
      sonarrs: () => [],
      radarrs: () => [],
    },
    mqtt: { configured: () => false },
    hasBazarr: () => false,
    client: () => null,
    now: () => world.at,
  });
  const seerr = async (list) => (await list).find((c) => c.name === 'Seerr');
  const [first, second] = [checks.list(), checks.list()];
  t.mock.timers.tick(5000);
  assert.deepEqual(await seerr(first), {
    name: 'Seerr',
    configured: true,
    ok: false,
    detail: 'no answer in 5 seconds',
    where: 'http://seerr:5055',
  });
  await second;
  assert.equal(world.asked, 1, 'two pages at once: asked once');
  // Another address saved while the old one is still asked: its answer isn't kept
  world.at += 31000;
  const old = checks.list({ isFresh: true });
  checks.forget();
  world.version = async () => ({ version: '3.1.0' });
  assert.equal((await seerr(checks.list())).version, '3.1.0');
  t.mock.timers.tick(5000);
  assert.equal((await seerr(old)).ok, false);
  assert.equal((await seerr(checks.list())).version, '3.1.0');
  assert.equal(world.asked, 3);
  // Not answering any more: the last answer meanwhile, the new one for whoever waits for it
  world.version = () => new Promise(() => {});
  world.at += 31000;
  assert.equal((await seerr(checks.list())).version, '3.1.0');
  const fresh = checks.list({ isFresh: true });
  t.mock.timers.tick(5000);
  assert.equal((await seerr(fresh)).ok, false);
  assert.equal(world.asked, 4);
  // After a long while nothing old is given
  world.at += 31000;
  world.version = async () => ({ version: '3.1.0' });
  assert.equal((await seerr(checks.list({ isFresh: true }))).ok, true);
  world.version = () => new Promise(() => {});
  world.at += 3600000;
  const late = checks.list();
  world.version = null;
  t.mock.timers.tick(5000);
  assert.equal((await seerr(late)).ok, false);
});

test("the page's HTML: text from outside is never markup", () => {
  const evil = `"><img src=x onerror='alert(1)'>&`;
  const safe = '&quot;&gt;&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;';
  assert.equal(esc(evil), safe);
  assert.equal(esc(null), '');
  for (const html of [
    input('a', { value: evil, placeholder: evil }),
    select('b', { x: evil }),
    statusIcon('x', '', evil),
  ])
    assert.ok(html.includes(safe) && !html.includes('<img'), html);
});
