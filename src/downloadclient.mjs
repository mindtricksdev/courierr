// The download client, behind one small interface, so the downloads cleanup (downloads.mjs) and the "still seeding"
// check (tracks.mjs) don't care which client it is. Supported: Transmission and qBittorrent (not yet: Deluge, SABnzbd,
// NZBGet). Where it is and its login: Settings → Connections (settings.json), or COURIERR__DOWNLOADCLIENT__URL in the
// environment (transmission://user:password@host:9091, qbittorrent://user:password@host:8080) for a login kept with
// your other secrets. Radarr's and Sonarr's own settings give everything but the password (their APIs hide it): the page
// fills the rest in (fromArr).
//
// Every client gives:
//   torrents()       [{ id, name, active, complete, folder, files: [{ name, size }], size, done (ms or null),
//                      added (ms), state: 'downloading' | 'seeding' | 'stopped' | 'finished' | 'queued' | 'checking' | 'error' }]
//                    `active`: it's still downloading or seeding; a stopped or finished torrent isn't
//   categoryFolder(category)   the folder a category's downloads go to (Radarr's and Sonarr's folders)
//   remove(id)       removes the torrent and its data
//   test()           its version, or throws

export const CLIENTS = { transmission: 'Transmission', qbittorrent: 'qBittorrent' };
// The name Radarr and Sonarr give each in their download client settings (implementation)
export const ARR_NAME = { transmission: 'Transmission', qbittorrent: 'QBittorrent' };

/** transmission://user:password@host:9091 (COURIERR__DOWNLOADCLIENT__URL) → { type, url, username, password }; null when unset. */
export function fromUrl(text) {
  if (!text) return null;
  const u = new URL(text);
  const type = u.protocol.replace(/:$/, '');
  if (!CLIENTS[type]) throw new Error(`unknown download client "${type}" (transmission:// or qbittorrent://)`);
  return { type, url: `http://${u.host}${u.pathname.replace(/\/+$/, '')}`, username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
}

/**
 * The client Radarr or Sonarr downloads with, from its /api/v3/downloadclient (the password hidden) or its database
 * (keys.mjs): { type, url, username, password?, needsLogin }, the enabled one it prefers; null when it isn't one of ours,
 * or is on the arr's own localhost (not ours).
 */
export function fromArr(list) {
  const value = (c, name) => c.fields?.find((f) => f.name === name)?.value;
  for (const c of (list ?? []).filter((x) => x.enable).sort((a, b) => a.priority - b.priority)) {
    const type = Object.keys(ARR_NAME).find((k) => ARR_NAME[k] === c.implementation);
    const host = value(c, 'host');
    if (!type || !host || /^(localhost|127\..*|::1|\[::1\])$/i.test(host)) continue;
    // Transmission's usual path is ours too: left out
    const path = String(value(c, 'urlBase') ?? '').replace(/^\/+|\/+$/g, '');
    const url = `${value(c, 'useSsl') ? 'https' : 'http'}://${host}:${value(c, 'port')}${path && !(type === 'transmission' && path === 'transmission') ? `/${path}` : ''}`;
    const username = value(c, 'username') ?? '';
    const password = value(c, 'password') ?? '';
    const hidden = /^\*+$/.test(password);
    return { type, url, username, ...(password && !hidden ? { password } : {}), needsLogin: !!username && (hidden || !password) };
  }
  return null;
}

/** { type, url, username, password } → the client; null when it isn't set up. */
export function downloadClient(conn, { timeout = 30000 } = {}) {
  if (!conn?.type || !conn.url) return null;
  if (conn.type === 'transmission') return transmission(conn, timeout);
  if (conn.type === 'qbittorrent') return qbittorrent(conn, timeout);
  throw new Error(`unknown download client "${conn.type}"`);
}

import { trimSlash as trim } from './files.mjs';
const noAnswer = (name, error) => Object.assign(new Error(`${name} doesn't answer (${error.cause?.code ?? error.name})`), { status: 0 });

// ---- Transmission: its RPC (/transmission/rpc); its CSRF guard answers 409 with the session id to use
function transmission({ url, username, password }, timeout) {
  const u = new URL(url);
  const rpc = `${u.protocol}//${u.host}${u.pathname && u.pathname !== '/' ? (/\/rpc$/.test(u.pathname) ? u.pathname : `${trim(u.pathname)}/rpc`) : '/transmission/rpc'}`;
  const auth = username ? `Basic ${Buffer.from(`${username}:${password ?? ''}`).toString('base64')}` : null;
  let session = '';
  async function call(method, args = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(rpc, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Transmission-Session-Id': session, ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify({ method, arguments: args }), signal: AbortSignal.timeout(timeout) });
      } catch (error) {
        throw noAnswer('Transmission', error);
      }
      if (r.status === 409) {
        session = r.headers.get('x-transmission-session-id') ?? '';
        continue;
      }
      if (r.status === 401) throw new Error('Transmission refused the login');
      if (!r.ok) throw new Error(`Transmission ${method}: ${r.status}`);
      const body = await r.json();
      if (body.result !== 'success') throw new Error(`Transmission ${method}: ${body.result}`);
      return body.arguments ?? {};
    }
    throw new Error(`Transmission ${method}: no session`);
  }
  // Its status numbers: 0 stopped, 1/3/5 queued, 2 checking, 4 downloading, 6 seeding
  const STATE = { 1: 'queued', 2: 'checking', 3: 'queued', 4: 'downloading', 5: 'queued', 6: 'seeding' };
  return {
    type: 'transmission',
    name: 'Transmission',
    async torrents() {
      const list = (await call('torrent-get', { fields: ['hashString', 'name', 'status', 'isFinished', 'percentDone', 'downloadDir', 'doneDate', 'addedDate', 'sizeWhenDone', 'error', 'files'] })).torrents ?? [];
      return list.map((t) => ({
        id: t.hashString,
        name: t.name,
        state: t.error ? 'error' : t.status === 0 ? (t.isFinished || t.percentDone === 1 ? 'finished' : 'stopped') : STATE[t.status] ?? 'queued',
        active: t.status !== 0,
        complete: t.percentDone === 1,
        folder: trim(t.downloadDir),
        files: (t.files ?? []).map((f) => ({ name: f.name, size: f.length })),
        size: t.sizeWhenDone ?? 0,
        done: t.doneDate ? t.doneDate * 1000 : null,
        added: (t.addedDate ?? 0) * 1000,
      }));
    },
    async categoryFolder(category) {
      return `${trim((await call('session-get', { fields: ['download-dir'] }))['download-dir'])}/${category}`;
    },
    remove: (id) => call('torrent-remove', { ids: [id], 'delete-local-data': true }),
    test: async () => (await call('session-get', { fields: ['version'] })).version ?? 'answers',
  };
}

// ---- qBittorrent: its Web API v2 (a login gives a session cookie, asked again when it expires)
function qbittorrent({ url, username, password }, timeout) {
  const base = trim(url);
  let cookie = '';
  async function login() {
    let r;
    try {
      r = await fetch(`${base}/api/v2/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: base }, body: new URLSearchParams({ username: username ?? '', password: password ?? '' }), signal: AbortSignal.timeout(timeout) });
    } catch (error) {
      throw noAnswer('qBittorrent', error);
    }
    const text = await r.text();
    if (!r.ok || !/^Ok/i.test(text.trim())) throw new Error('qBittorrent refused the login');
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  }
  async function call(path, { form } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!cookie && (username || attempt)) await login();
      let r;
      try {
        r = await fetch(`${base}/api/v2${path}`, { method: form ? 'POST' : 'GET', headers: { Referer: base, ...(cookie ? { Cookie: cookie } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined, signal: AbortSignal.timeout(timeout) });
      } catch (error) {
        throw noAnswer('qBittorrent', error);
      }
      if (r.status === 403 && attempt === 0) {
        cookie = '';
        continue;
      }
      if (!r.ok) throw new Error(`qBittorrent ${path.split('?')[0]}: ${r.status}`);
      const text = await r.text();
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return text;
      }
    }
    throw new Error('qBittorrent refused the login');
  }
  // A torrent's files don't change once it has them: asked once per torrent (and size, for a torrent still fetching
  // its metadata)
  const fileCache = new Map();
  const STATE = (s) =>
    /^(error|missingFiles)$/.test(s) ? 'error' : /^(pausedUP|stoppedUP)$/.test(s) ? 'finished' : /^(pausedDL|stoppedDL)$/.test(s) ? 'stopped' : /^(uploading|stalledUP|forcedUP)$/.test(s) ? 'seeding' : /^(queuedUP|queuedDL)$/.test(s) ? 'queued' : /^checking/.test(s) ? 'checking' : 'downloading';
  return {
    type: 'qbittorrent',
    name: 'qBittorrent',
    async torrents() {
      const list = (await call('/torrents/info')) ?? [];
      const out = [];
      for (const t of list) {
        const key = `${t.hash}:${t.size}`;
        let files = fileCache.get(key);
        if (!files) {
          files = (await call(`/torrents/files?hash=${t.hash}`)) ?? [];
          if (files.length) fileCache.set(key, files);
        }
        const state = STATE(t.state);
        out.push({
          id: t.hash,
          name: t.name,
          state,
          active: !['stopped', 'finished', 'error'].includes(state),
          complete: t.progress === 1,
          folder: trim(t.save_path),
          files: files.map((f) => ({ name: f.name, size: f.size })),
          size: t.size ?? 0,
          done: t.completion_on > 0 ? t.completion_on * 1000 : null,
          added: (t.added_on ?? 0) * 1000,
        });
      }
      const live = new Set(list.map((t) => `${t.hash}:${t.size}`));
      for (const k of fileCache.keys()) if (!live.has(k)) fileCache.delete(k);
      return out;
    },
    async categoryFolder(category) {
      const cats = (await call('/torrents/categories')) ?? {};
      const base = trim(await call('/app/defaultSavePath'));
      const path = cats[category]?.savePath;
      // A category's folder may be relative to the default one
      if (path) return path.startsWith('/') ? trim(path) : `${base}/${trim(path)}`;
      return `${base}/${category}`;
    },
    remove: (id) => call('/torrents/delete', { form: { hashes: id, deleteFiles: 'true' } }),
    test: async () => (await call('/app/version')) || 'answers',
  };
}
