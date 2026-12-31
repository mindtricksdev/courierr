// The download clients behind one interface: Transmission (its RPC and its session-id guard) and qBittorrent (its Web
// API and login cookie), each against a small fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { downloadClient, fromUrl } from '../src/downloadclient.mjs';

const serve = (handler) =>
  new Promise((done) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => handler(req, res, body));
    });
    server.listen(0, '127.0.0.1', () =>
      done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }),
    );
  });

test('COURIERR__DOWNLOADCLIENT__URL → the connection', () => {
  assert.deepEqual(fromUrl('qbittorrent://admin:p%40ss@qbittorrent:8080'), {
    type: 'qbittorrent',
    url: 'http://qbittorrent:8080',
    username: 'admin',
    password: 'p@ss',
  });
  assert.deepEqual(fromUrl('transmission://pi:pw@transmission:9091'), {
    type: 'transmission',
    url: 'http://transmission:9091',
    username: 'pi',
    password: 'pw',
  });
  assert.throws(() => fromUrl('http://pi:pw@transmission:9091'), /unknown download client/);
  assert.equal(fromUrl(''), null);
  assert.throws(() => fromUrl('deluge://x:y@h:8112'), /unknown download client/);
});

test('Transmission: the session id asked for, the login sent, torrents in the common shape, remove with data', async () => {
  const calls = [];
  const fake = await serve((req, res, body) => {
    if (req.headers['x-transmission-session-id'] !== 's1')
      return res.writeHead(409, { 'X-Transmission-Session-Id': 's1' }).end();
    assert.equal(req.headers.authorization, `Basic ${Buffer.from('pi:pw').toString('base64')}`);
    const { method, arguments: args } = JSON.parse(body);
    calls.push([method, args.ids]);
    const reply = (a) =>
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ result: 'success', arguments: a }));
    if (method === 'torrent-get')
      return reply({
        torrents: [
          {
            hashString: 'h1',
            name: 'Show.S01',
            status: 0,
            isFinished: true,
            percentDone: 1,
            downloadDir: '/data/complete/sonarr/',
            doneDate: 1700000000,
            addedDate: 1690000000,
            sizeWhenDone: 5e9,
            error: 0,
            files: [{ name: 'Show.S01/e1.mkv', length: 5e9 }],
          },
          {
            hashString: 'h2',
            name: 'New',
            status: 4,
            percentDone: 0.5,
            downloadDir: '/data/incomplete',
            doneDate: 0,
            addedDate: 1700000000,
            sizeWhenDone: 1e9,
            error: 0,
            files: [],
          },
        ],
      });
    if (method === 'session-get') return reply({ 'download-dir': '/data/complete/', version: '4.0.5' });
    return reply({});
  });
  const c = downloadClient({ type: 'transmission', url: fake.url, username: 'pi', password: 'pw' });
  const list = await c.torrents();
  assert.deepEqual(list[0], {
    id: 'h1',
    name: 'Show.S01',
    state: 'finished',
    active: false,
    complete: true,
    folder: '/data/complete/sonarr',
    files: [{ name: 'Show.S01/e1.mkv', size: 5e9 }],
    size: 5e9,
    done: 1700000000000,
    added: 1690000000000,
  });
  assert.equal(list[1].state, 'downloading');
  assert.equal(list[1].active, true);
  assert.equal(await c.categoryFolder('sonarr'), '/data/complete/sonarr');
  assert.equal(await c.test(), '4.0.5');
  await c.remove('h1');
  assert.deepEqual(calls.at(-1), ['torrent-remove', ['h1']]);
  fake.close();
});

test('qBittorrent: logs in (and again when its cookie expires), torrents and files in the common shape, categories, delete with files', async () => {
  let logins = 0;
  let expired = false;
  const deleted = [];
  const fake = await serve((req, res, body) => {
    const u = new URL(req.url, 'http://x');
    const json = (x) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(x));
    if (u.pathname === '/api/v2/auth/login') {
      const f = new URLSearchParams(body);
      if (f.get('username') !== 'admin' || f.get('password') !== 'secret') return res.writeHead(200).end('Fails.');
      logins++;
      const cookie = { 'Set-Cookie': `SID=s${logins}; HttpOnly; path=/` };
      // "Ok." until 5.1, nothing (204) since 5.2
      return logins % 2 ? res.writeHead(200, cookie).end('Ok.') : res.writeHead(204, cookie).end();
    }
    if (req.headers.cookie !== `SID=s${logins}` || expired) {
      expired = false;
      return res.writeHead(403).end('Forbidden');
    }
    if (u.pathname === '/api/v2/torrents/info')
      return json([
        {
          hash: 'q1',
          name: 'Film.2024',
          state: 'pausedUP',
          progress: 1,
          save_path: '/data/complete/radarr/',
          completion_on: 1700000000,
          added_on: 1690000000,
          size: 8e9,
        },
        {
          hash: 'q2',
          name: 'Seeding',
          state: 'stalledUP',
          progress: 1,
          save_path: '/data/complete/radarr',
          completion_on: 1700000000,
          added_on: 1690000000,
          size: 2e9,
        },
        {
          hash: 'q3',
          name: 'Half',
          state: 'downloading',
          progress: 0.4,
          save_path: '/data/incomplete',
          completion_on: -1,
          added_on: 1700000000,
          size: 3e9,
        },
      ]);
    if (u.pathname === '/api/v2/torrents/files')
      return json(u.searchParams.get('hash') === 'q1' ? [{ name: 'Film.2024/film.mkv', size: 8e9 }] : []);
    if (u.pathname === '/api/v2/torrents/categories')
      return json({
        radarr: { name: 'radarr', savePath: '/data/complete/radarr' },
        'tv-sonarr': { name: 'tv-sonarr', savePath: '' },
      });
    if (u.pathname === '/api/v2/app/defaultSavePath') return res.writeHead(200).end('/data/complete');
    if (u.pathname === '/api/v2/app/version') return res.writeHead(200).end('v5.0.2');
    if (u.pathname === '/api/v2/torrents/delete')
      return (deleted.push(Object.fromEntries(new URLSearchParams(body))), res.writeHead(200).end());
    res.writeHead(404).end();
  });
  const c = downloadClient({ type: 'qbittorrent', url: fake.url, username: 'admin', password: 'secret' });
  const list = await c.torrents();
  assert.deepEqual(list[0], {
    id: 'q1',
    name: 'Film.2024',
    state: 'finished',
    active: false,
    complete: true,
    folder: '/data/complete/radarr',
    files: [{ name: 'Film.2024/film.mkv', size: 8e9 }],
    size: 8e9,
    done: 1700000000000,
    added: 1690000000000,
  });
  assert.deepEqual(
    list.slice(1).map((t) => [t.state, t.active, t.complete, t.done]),
    [
      ['seeding', true, true, 1700000000000],
      ['downloading', true, false, null],
    ],
  );
  assert.equal(await c.categoryFolder('radarr'), '/data/complete/radarr');
  assert.equal(await c.categoryFolder('tv-sonarr'), '/data/complete/tv-sonarr');
  expired = true;
  assert.equal(await c.test(), 'v5.0.2');
  assert.equal(logins, 2, 'logged in again once its cookie was refused');
  await c.remove('q1');
  assert.deepEqual(deleted, [{ hashes: 'q1', deleteFiles: 'true' }]);
  await assert.rejects(
    downloadClient({ type: 'qbittorrent', url: fake.url, username: 'admin', password: 'nope' }).torrents(),
    /refused the login/,
  );
  fake.close();
});

test("qBittorrent: a category's relative folder is under the default one; a torrent's files are asked once", async () => {
  let fileCalls = 0;
  const fake = await serve((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (x) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(x));
    if (u.pathname === '/api/v2/torrents/categories') return json({ tv: { savePath: 'tv-sonarr/' } });
    if (u.pathname === '/api/v2/app/defaultSavePath') return res.writeHead(200).end('/downloads/');
    if (u.pathname === '/api/v2/torrents/info')
      return json([
        {
          hash: 'a',
          name: 'A',
          state: 'stalledUP',
          progress: 1,
          save_path: '/downloads',
          completion_on: 1,
          added_on: 1,
          size: 5,
        },
      ]);
    if (u.pathname === '/api/v2/torrents/files') return (fileCalls++, json([{ name: 'A/a.mkv', size: 5 }]));
    res.writeHead(404).end();
  });
  const c = downloadClient({ type: 'qbittorrent', url: fake.url });
  assert.equal(await c.categoryFolder('tv'), '/downloads/tv-sonarr');
  await c.torrents();
  await c.torrents();
  assert.equal(fileCalls, 1);
  fake.close();
});
