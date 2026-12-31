// Fakes for the tests: Radarr, Sonarr and Seerr as small HTTP servers that record every call; Jellyfin with its REST
// API and its socket (a real WebSocket endpoint, written here: no packages); an MQTT broker; and Courierr wired to
// them, with Seerr's settings pointing at the fakes.
import { createServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { courierr } from '../src/app.mjs';
import { readConfig } from '../src/config.mjs';
import { settingsStore } from '../src/settings.mjs';
import { packetReader, readPublish, packet, matches } from '../src/mqtt.mjs';

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

/**
 * A fake app: `route(method, path, body, headers)` answers [status, json] (undefined: 404). Every call is in `calls`
 * as { method, path, body, key }. `route` can be replaced later (`app.route = …`).
 */
export async function fakeApp(route = () => undefined) {
  const calls = [];
  const app = { calls, route };
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ method: req.method, path: req.url, body, key: req.headers['x-api-key'] });
      const [status, json] = app.route(req.method, req.url, body, req.headers) ?? [404, { message: 'not found' }];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(json === undefined ? '' : JSON.stringify(json));
    });
  });
  const port = await listen(server);
  return Object.assign(app, {
    port,
    url: `http://127.0.0.1:${port}`,
    /** The calls that change something (not GETs, not commands: a rescan changes nothing). */
    changes: () =>
      calls.filter(
        (c) =>
          c.method !== 'GET' && !(c.method === 'POST' && c.path === '/api/v3/command' && /^Rescan/.test(c.body?.name)),
      ),
    close: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  });
}

// ---- Jellyfin

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
export const USER_TOKEN = '5f0c1e7a9b3d4c62a8e1f7d05b9c3e24';

/** A server-side WebSocket text frame (unmasked). */
function frame(text, opcode = 0x1) {
  const data = Buffer.from(text);
  const head =
    data.length < 126
      ? Buffer.from([0x80 | opcode, data.length])
      : data.length < 65536
        ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff])
        : null;
  if (!head) throw new Error('frame too big for the fake');
  return Buffer.concat([head, data]);
}

/** Reads the client's (masked) frames: feed(chunk) → [{ opcode, text }]. */
function frameReader() {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const out = [];
    for (;;) {
      if (buf.length < 2) break;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) ((len = buf.readUInt16BE(2)), (at = 4));
      else if (len === 127) ((len = Number(buf.readBigUInt64BE(2))), (at = 10));
      const masked = buf[1] & 0x80;
      const need = at + (masked ? 4 : 0) + len;
      if (buf.length < need) break;
      const mask = masked ? buf.subarray(at, at + 4) : null;
      const data = Buffer.from(buf.subarray(at + (masked ? 4 : 0), need));
      if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      out.push({ opcode: buf[0] & 0x0f, text: data.toString() });
      buf = buf.subarray(need);
    }
    return out;
  };
}

/**
 * Jellyfin: `items` (its Items API, as Jellyfin's JSON: { Id, Type, Name, Path, ProviderIds, SeriesId, … }),
 * `folders` (virtual folders), `activity` (its log, newest last), `users`, `sessions`, `userData` (itemId → UserData).
 * Its socket takes the key in the Authorization header; `push(entries)` sends ActivityLogEntry to subscribers.
 */
export async function fakeJellyfin({
  key = 'jellyfin-key',
  items = [],
  folders = FOLDERS,
  users = { u1: 'alex' },
  accounts = { admin: { password: 'right', admin: true }, kid: { password: 'kidpw', admin: false } },
} = {}) {
  const j = {
    key,
    items,
    folders,
    users,
    accounts,
    activity: [],
    sessions: [],
    userData: {},
    calls: [],
    sockets: new Set(),
    subscribed: 0,
    refuse: false,
    isStarting: false,
    loggedOut: [],
  };
  const authorized = (headers) => (headers.authorization ?? '').includes(`Token="${j.key}"`);
  // A plain user's own token, from signing in: it opens much (the user list too), but nothing for administrators only
  const isUser = (headers) => (headers.authorization ?? '').includes(`Token="${USER_TOKEN}"`);
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    j.calls.push(`${req.method} ${u.pathname}${u.search}`);
    const reply = (status, body) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    if (j.isStarting) return reply(503, {});
    // Signing in (the page's gate): a name and password, no token
    if (u.pathname === '/Users/AuthenticateByName' && req.method === 'POST') {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        const b = JSON.parse(text || '{}');
        const a = j.accounts[b.Username];
        if (!a || a.password !== b.Pw) return reply(401, {});
        reply(200, {
          User: { Name: b.Username, Policy: { IsAdministrator: a.admin } },
          AccessToken: `tok-${b.Username}`,
        });
      });
      return;
    }
    if (u.pathname === '/Sessions/Logout')
      return (j.loggedOut.push(req.headers.authorization.match(/Token="([^"]+)"/)?.[1]), reply(204));
    const p = u.pathname;
    if (isUser(req.headers)) return p === '/Users' ? reply(200, []) : reply(403, {});
    if (!authorized(req.headers)) return reply(401, {});
    if (p === '/Library/VirtualFolders') return reply(200, j.folders);
    if (p === '/Items') {
      const ids = u.searchParams.get('Ids');
      const user = u.searchParams.get('userId');
      const list = ids ? j.items.filter((i) => ids.split(',').includes(i.Id)) : j.items;
      return reply(200, {
        Items: user ? list.map((i) => ({ ...i, UserData: j.watched?.[user]?.[i.Id] ?? {} })) : list,
        TotalRecordCount: j.items.length,
      });
    }
    let m;
    if ((m = /^\/Items\/([^/]+)$/.exec(p))) {
      const it = j.items.find((i) => i.Id === m[1]);
      return it
        ? reply(200, {
            ...it,
            UserData: j.userData[it.Id] ?? { PlayCount: 0, PlaybackPositionTicks: 0, Played: false },
          })
        : reply(404, {});
    }
    if ((m = /^\/Users\/([^/]+)$/.exec(p)))
      return j.users[m[1]] ? reply(200, { Id: m[1], Name: j.users[m[1]] }) : reply(404, {});
    if (p === '/Sessions') return reply(200, j.sessions);
    if (p === '/System/ActivityLog/Entries')
      return reply(200, { Items: [...j.activity].reverse(), TotalRecordCount: j.activity.length });
    if (p === '/System/Info') return reply(200, { Version: '12.4.0' });
    if (p === '/Users')
      return reply(
        200,
        Object.entries(j.users).map(([Id, Name]) => ({ Id, Name })),
      );
    return reply(404, {});
  });
  server.on('upgrade', (req, socket) => {
    if (j.refuse || !authorized(req.headers) || !req.url.startsWith('/socket')) {
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + GUID)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const s = { socket, subscribed: false };
    j.sockets.add(s);
    const feed = frameReader();
    socket.on('data', (chunk) => {
      for (const f of feed(chunk)) {
        if (f.opcode === 0x8) return socket.end();
        const msg = JSON.parse(f.text);
        if (msg.MessageType === 'ActivityLogEntryStart') ((s.subscribed = true), j.subscribed++);
      }
    });
    socket.on('close', () => j.sockets.delete(s));
    socket.on('error', () => {});
    socket.write(frame(JSON.stringify({ MessageType: 'ForceKeepAlive', Data: 60 })));
  });
  const port = await listen(server);
  let nextId = 100;
  return Object.assign(j, {
    port,
    url: `http://127.0.0.1:${port}`,
    /** Adds entries to the log; sent on the socket unless `quiet` (as if the socket missed them). */
    log(entries, { quiet = false } = {}) {
      const list = entries.map((e) => ({
        Id: ++nextId,
        Date: new Date(j.now ? j.now() : Date.now()).toISOString(),
        Severity: 'Information',
        ...e,
      }));
      j.activity.push(...list);
      // As Jellyfin does: one signal per entry, without the entry (it's read over REST)
      if (!quiet)
        for (const s of j.sockets)
          if (s.subscribed)
            for (const _ of list) s.socket.write(frame(JSON.stringify({ MessageType: 'ActivityLogEntry', Data: [] })));
      return list;
    },
    /** Drops every socket (Jellyfin restarting). */
    kick: () => j.sockets.forEach((s) => s.socket.destroy()),
    connectedSockets: () => [...j.sockets].filter((s) => s.subscribed).length,
    close: () =>
      new Promise(
        (done) => (j.sockets.forEach((s) => s.socket.destroy()), server.close(done), server.closeAllConnections()),
      ),
  });
}

export const FOLDERS = [
  { Name: 'Movies', ItemId: 'lib-movies', CollectionType: 'movies', Locations: ['/media/movies'] },
  { Name: 'Shows', ItemId: 'lib-shows', CollectionType: 'tvshows', Locations: ['/media/episodes'] },
  {
    Name: 'Movies (Leaving Soon)',
    ItemId: 'lib-ls-movies',
    CollectionType: 'movies',
    Locations: ['/data/leaving_soon/movies/media'],
  },
  {
    Name: 'Shows (Leaving Soon)',
    ItemId: 'lib-ls-shows',
    CollectionType: 'tvshows',
    Locations: ['/data/leaving_soon/tv/media'],
  },
];

/** Jellyfin items, as its API gives them. */
export const jf = {
  movie: (
    id,
    name,
    year,
    tmdb,
    { path = `/media/movies/${name} (${year})/${name} (${year}).mkv`, imdb, runtime, size } = {},
  ) => ({
    Id: id,
    Type: 'Movie',
    Name: name,
    ProductionYear: year,
    Path: path,
    ProviderIds: { Tmdb: String(tmdb), ...(imdb ? { Imdb: imdb } : {}) },
    ...(runtime ? { RunTimeTicks: runtime } : {}),
    ...(size ? { MediaSources: [{ Path: path, Size: size }] } : {}),
  }),
  series: (id, name, year, { tvdb, tmdb, path = `/media/episodes/${name} (${year})` } = {}) => ({
    Id: id,
    Type: 'Series',
    Name: name,
    ProductionYear: year,
    Path: path,
    ProviderIds: { ...(tvdb ? { Tvdb: String(tvdb) } : {}), ...(tmdb ? { Tmdb: String(tmdb) } : {}) },
  }),
  season: (id, series, n) => ({
    Id: id,
    Type: 'Season',
    Name: `Season ${n}`,
    IndexNumber: n,
    SeriesId: series.Id,
    SeriesName: series.Name,
    ProviderIds: {},
  }),
  episode: (id, series, s, e, name, { path, size } = {}) => ({
    Id: id,
    Type: 'Episode',
    Name: name,
    IndexNumber: e,
    ParentIndexNumber: s,
    SeriesId: series.Id,
    SeriesName: series.Name,
    Path: path ?? `${series.Path}/Season ${String(s).padStart(2, '0')}/${series.Name} S${s}E${e}.mkv`,
    ProviderIds: {},
    ...(size ? { MediaSources: [{ Size: size }] } : {}),
  }),
};

// ---- MQTT

/** Listens on `port`, again and again for a while: a port let go of may be another connection's for a moment. */
async function listenOn(server, port, tries = 100) {
  const error = await new Promise((done) => {
    server.once('error', done);
    server.listen(port, '127.0.0.1', () => (server.off('error', done), done(null)));
  });
  if (!error) return;
  if (error.code !== 'EADDRINUSE' || !tries) throw error;
  await new Promise((done) => setTimeout(done, 20));
  await listenOn(server, port, tries - 1);
}

/** A broker that takes one user, keeps retained messages, records every PUBLISH, answers pings. */
export async function fakeBroker({ username = 'courierr', password = 'secret', port = 0 } = {}) {
  const published = [];
  const retained = new Map();
  const clients = new Set();
  const logins = [];
  const server = tcpServer((s) => {
    clients.add(s);
    const feed = packetReader();
    s.on('close', () => clients.delete(s));
    s.on('error', () => {});
    s.on('data', (chunk) => {
      for (const p of feed(chunk)) {
        if (p.type === 1) {
          let at = 2 + p.body.readUInt16BE(0) + 1;
          const flags = p.body[at];
          at += 3;
          const read = () => {
            const n = p.body.readUInt16BE(at);
            const v = p.body.subarray(at + 2, at + 2 + n).toString();
            at += 2 + n;
            return v;
          };
          const login = { clientId: read() };
          if (flags & 0x04) login.will = { topic: read(), payload: read() };
          if (flags & 0x80) login.username = read();
          if (flags & 0x40) login.password = read();
          logins.push(login);
          s.write(Buffer.from([0x20, 2, 0, login.username === username && login.password === password ? 0 : 5]));
        } else if (p.type === 3) {
          const m = readPublish(p);
          published.push({ topic: m.topic, payload: m.payload.toString(), qos: m.qos, retain: m.retain });
          // An empty retained message clears the topic (MQTT 3.1.1, 3.3.1.3)
          if (m.retain) m.payload.length ? retained.set(m.topic, m.payload.toString()) : retained.delete(m.topic);
          if (m.qos === 1) s.write(packet(0x40, Buffer.from([m.id >> 8, m.id & 0xff])));
        } else if (p.type === 8) {
          const id = p.body.readUInt16BE(0);
          const n = p.body.readUInt16BE(2);
          const filter = p.body.subarray(4, 4 + n).toString();
          s.write(packet(0x90, Buffer.from([id >> 8, id & 0xff, 1])));
          for (const [topic, payload] of retained) {
            if (!matches(filter, topic)) continue;
            const t = Buffer.from(topic);
            s.write(packet(0x31, Buffer.from([t.length >> 8, t.length & 0xff]), t, Buffer.from(payload)));
          }
        } else if (p.type === 12) s.write(Buffer.from([0xd0, 0]));
      }
    });
  });
  await listenOn(server, port);
  return {
    port: server.address().port,
    published,
    retained,
    logins,
    kick: () => clients.forEach((c) => c.destroy()),
    close: () => new Promise((done) => (clients.forEach((c) => c.destroy()), server.close(done))),
  };
}

/** An MQTT client that only records: published = [{ topic, payload (parsed when JSON), qos, retain }]. */
export function fakeMqtt() {
  const published = [];
  return {
    published,
    publish(topic, payload, { qos = 0, retain = false } = {}) {
      let body = Buffer.isBuffer(payload)
        ? payload.toString()
        : typeof payload === 'string'
          ? payload
          : JSON.stringify(payload);
      try {
        body = JSON.parse(body);
      } catch {
        // A plain value (a sensor's state)
      }
      published.push({ topic, payload: body, qos, retain });
    },
    downSince: () => null,
  };
}

export const until = async (what, ms = 4000) => {
  const deadline = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
};

/** Radarr's rescan: a command, completed when asked about. */
/** What Radarr's (Sonarr's: with the episode's id) history says once a rescan found a file missing from the disk. */
export const missing = (episodeId, minutesAgo = 0) => ({
  eventType: episodeId ? 'episodeFileDeleted' : 'movieFileDeleted',
  date: new Date(Date.now() - minutesAgo * 60000).toISOString(),
  data: { reason: 'MissingFromDisk' },
  ...(episodeId && { episodeId }),
});

export const command = (method, path, body, { status = 'completed', result } = {}) => {
  if (method === 'POST' && path === '/api/v3/command') return [201, { id: 42, name: body.name, status: 'queued' }];
  if (method === 'GET' && path === '/api/v3/command/42') return [200, { id: 42, status, result }];
};

/**
 * Courierr with fakes. `radarr`, `sonarr`, `seerr`: routes; `jellyfin`: fakeJellyfin options; `env`: more settings.
 * Seerr's settings point at the fake Radarr, Sonarr and Jellyfin. Returns everything, plus helpers and stop().
 */
/** A published message: exactly a notify action's data (title, message, data; nothing else at the top), flattened. */
export function flat(call) {
  const extra = Object.keys(call).filter((k) => !['title', 'message', 'data'].includes(k));
  if (extra.length) throw new Error(`arr/notify: ${extra.join(', ')} at the top level`);
  if (typeof call.message !== 'string' || !call.message)
    throw new Error('arr/notify: no message (a notify action needs one)');
  if (call.data?.icon) throw new Error('arr/notify: icon is notification_icon');
  return { title: call.title, message: call.message, ...call.data, icon: call.data?.notification_icon };
}

export async function setup({
  radarr,
  sonarr,
  radarr4k,
  sonarr4k,
  seerr,
  jellyfin = {},
  env = {},
  settings: pageSettings = {},
  features = {},
  notifications = [],
  cfg: override = {},
  dataDir,
  mqtt,
  start = true,
  now,
  sleep,
  commandMs,
  itemBatchMs = 0,
  port = null,
  notifySend,
  discover = async () => ({}),
  keys = {},
} = {}) {
  const apps = { radarr: await fakeApp(radarr), sonarr: await fakeApp(sonarr) };
  // A second, 4K instance of each when asked for (`radarr4k`, `sonarr4k`: its routes)
  if (radarr4k) apps.radarr4k = await fakeApp(radarr4k);
  if (sonarr4k) apps.sonarr4k = await fakeApp(sonarr4k);
  const jelly = await fakeJellyfin(jellyfin);
  // Its log's dates on the test's clock
  if (now) jelly.now = now;
  const host = (a) => ({ hostname: '127.0.0.1', port: a.port, useSsl: false });
  const settings = {
    // Seerr lists the 4K one first here: Courierr still puts the default non-4K one first
    '/api/v1/settings/radarr': [
      ...(radarr4k
        ? [{ name: 'Radarr 4K', ...host(apps.radarr4k), apiKey: 'radarr4k-key', isDefault: true, is4k: true, id: 1 }]
        : []),
      { name: 'Radarr', ...host(apps.radarr), apiKey: 'radarr-key', isDefault: true, is4k: false, id: 0 },
    ],
    '/api/v1/settings/sonarr': [
      { name: 'Sonarr', ...host(apps.sonarr), baseUrl: '', apiKey: 'sonarr-key', isDefault: true, is4k: false, id: 0 },
      ...(sonarr4k
        ? [
            {
              name: 'Sonarr 4K',
              ...host(apps.sonarr4k),
              baseUrl: '',
              apiKey: 'sonarr4k-key',
              isDefault: true,
              is4k: true,
              id: 1,
            },
          ]
        : []),
    ],
    '/api/v1/settings/jellyfin': {
      name: 'J',
      ip: '127.0.0.1',
      port: jelly.port,
      useSsl: false,
      urlBase: '',
      externalHostname: '',
      apiKey: jelly.key,
    },
    '/api/v1/settings/main': { applicationUrl: '' },
  };
  const seerrRoute = seerr ?? (() => undefined);
  apps.seerr = await fakeApp((method, path, body, headers) =>
    method === 'GET' && settings[path]
      ? headers['x-api-key'] === 'seerr-key'
        ? [200, settings[path]]
        : [401, { message: 'Unauthorized' }]
      : seerrRoute(method, path, body),
  );
  apps.seerr.settings = settings;
  apps.seerr.userRoute = seerrRoute;
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), 'courierr-'));
  const logs = [];
  const client = mqtt ?? fakeMqtt();
  const cfg = {
    ...readConfig(env),
    // The internal values a test sets: its own state directory, no settle time, the other apps up
    dataDir: dir,
    settleMs: 0,
    startingMs: 0,
    ...override,
  };
  // The page's settings: the cleanup on (most tests are about it), the rest as a new install has them
  // Seerr and the links set as on the page (`env`: the environment's COURIERR__… overrides, `settings`: more of the
  // page's)
  const store = settingsStore({
    initial: {
      features: { cleanupOnDelete: true, ...features },
      notifications,
      seerr: { url: apps.seerr.url, apiKey: 'seerr-key' },
      general: {
        seerrPublicUrl: 'https://seerr.example',
        jellyfinPublicUrl: 'https://watch.example',
        checkUpdates: false,
      },
      ...pageSettings,
    },
    overrides: cfg.overrides,
    keys: { seerr: () => null, bazarr: () => null, ...keys },
  });
  const app = courierr(cfg, {
    mqtt: client,
    settings: store,
    port,
    notifySend,
    discover,
    log: (l) => logs.push(l),
    commandMs,
    commandPollMs: 5,
    sensorsSoonMs: 3600000,
    socketBackoff: [0.05],
    stopDelayMs: 0,
    itemBatchMs,
    ...(now ? { now } : {}),
    ...(sleep ? { sleep } : {}),
  });
  if (start) await app.start();
  const t = {
    ...apps,
    jellyfin: jelly,
    app,
    cfg,
    store,
    dir,
    logs,
    mqtt: client,
    /**
     * The messages sent (arr/notify), each checked to be a notify action's data, then flattened for reading: { title,
     * message, ...data, icon }.
     */
    notes: () => (client.published ?? []).filter((m) => m.topic === 'arr/notify').map((m) => flat(m.payload)),
    /** The messages as published: { title, message, data }. */
    calls: () => (client.published ?? []).filter((m) => m.topic === 'arr/notify').map((m) => m.payload),
    /** The events told (arr/event/…): [{ topic, payload }]. */
    events: () =>
      (client.published ?? [])
        .filter((m) => m.topic.startsWith('arr/event/'))
        .map(({ topic, payload }) => ({ topic, payload })),
    /** The library read again (as the timer would), and whatever followed handled. */
    async rescan() {
      await app.library.refresh();
      await app.idle();
    },
    async stop({ keep = false } = {}) {
      await app.stop();
      await app.idle();
      await Promise.all([
        apps.radarr.close(),
        apps.sonarr.close(),
        apps.radarr4k?.close(),
        apps.sonarr4k?.close(),
        apps.seerr.close(),
        jelly.close(),
      ]);
      if (!keep && !dataDir) rmSync(dir, { recursive: true, force: true });
    },
  };
  return t;
}
