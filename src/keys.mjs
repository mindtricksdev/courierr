// The keys nobody has to type: Seerr's, from its settings.json, Bazarr's, from its config.yaml, and the download
// client's login, from Radarr's (or Sonarr's) database, when their config folders are mounted read-only at /seerr,
// /bazarr and /radarr (or /sonarr). Asked for at each use, so a new key is followed; never copied into Courierr's own
// settings, never shown.
import { existsSync, readFileSync, statSync, accessSync, constants } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fromArr } from './downloadclient.mjs';

/** Where each is looked for (Bazarr keeps its config.yaml in config/ inside its config folder: either folder works). */
export const KEY_FILES = {
  seerr: ['/seerr/settings.json'],
  bazarr: ['/bazarr/config.yaml', '/bazarr/config/config.yaml'],
  radarr: ['/radarr/radarr.db'],
  sonarr: ['/sonarr/sonarr.db'],
};

/** The app writes to its database: how long to wait for it (ms), and how SQLite says that it still does. */
const BUSY_FOR = 200;
const SQLITE_BUSY = 5;

/** In the order they're asked for the download client. */
const ARRS = [
  ['radarr', 'Radarr'],
  ['sonarr', 'Sonarr'],
];

/** Seerr's: main.apiKey. */
export const seerrKey = (text) => JSON.parse(text)?.main?.apiKey;

/** Bazarr's: the `apikey` of its `auth:` section. */
export function bazarrKey(text) {
  let inAuth = false;
  for (const line of String(text).split('\n')) {
    if (/^\S/.test(line)) inAuth = /^auth:\s*$/.test(line);
    else if (inAuth) {
      const m = line.match(/^\s+apikey:\s*['"]?([^'"\s]*)['"]?\s*$/);
      if (m) return m[1] || null;
    }
  }
  return null;
}

/**
 * The download client in Radarr's or Sonarr's database, its password too (their API hides it): fromArr's shape, or
 * null. Only read, also while the app writes to it. Stopped, it leaves no -wal file, and SQLite would want to make one
 * on the read-only mount: then the file is read as it is (immutable).
 */
export function arrClient(file) {
  const path = existsSync(`${file}-wal`) ? file : `file:${file}?immutable=1`;
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_FOR });
  try {
    const rows = db.prepare('SELECT Enable, Priority, Implementation, Settings FROM DownloadClients').all();
    return fromArr(
      rows.map((r) => ({
        enable: !!r.Enable,
        priority: r.Priority,
        implementation: r.Implementation,
        fields: Object.entries(JSON.parse(r.Settings)).map(([name, value]) => ({ name, value })),
      })),
    );
  } finally {
    db.close();
  }
}

/**
 * { seerr(), bazarr(), downloadClient() }: each app's key now, or null; the client as { type, url, username, password,
 * from: 'Radarr' }. A key file is read again only when it changed; one that's there but not ours to read is said once;
 * a database busy just now is as it was last read.
 */
export function mountedKeys(files = KEY_FILES, log = () => {}) {
  const read = new Map();
  const clients = new Map();
  const said = new Set();
  function sayOnce(file, line) {
    if (said.has(file)) return;
    said.add(file);
    log(`setup: ${file} ${line}`);
  }
  const refused = (file) => sayOnce(file, 'is there, but this user may not read it (PUID: the user that app runs as)');

  function keyIn(file, parse) {
    try {
      const { size, mtimeMs } = statSync(file);
      const stamp = `${size}:${mtimeMs}`;
      if (read.get(file)?.stamp !== stamp) {
        const key = parse(readFileSync(file, 'utf8'));
        read.set(file, { stamp, key: typeof key === 'string' && key ? key : null });
      }
      return read.get(file).key;
    } catch (error) {
      if (error.code === 'EACCES') refused(file);
      return null;
    }
  }
  const firstKey = (list, parse) => list.reduce((key, file) => key ?? keyIn(file, parse), null);

  function clientIn(file) {
    try {
      accessSync(file, constants.R_OK);
      const client = arrClient(file);
      clients.set(file, client);
      return client;
    } catch (error) {
      if (error.errcode === SQLITE_BUSY) return clients.get(file) ?? null;
      if (error.code === 'EACCES') refused(file);
      else if (error.code !== 'ENOENT')
        sayOnce(file, `can't be read (${error.message}): the download client's login has to be typed`);
      return null;
    }
  }

  function firstClient() {
    for (const [app, from] of ARRS) {
      for (const file of files[app] ?? []) {
        const found = clientIn(file);
        if (!found) continue;
        const { type, url, username, password = '' } = found;
        return { type, url, username, password, from };
      }
    }
    return null;
  }

  return {
    seerr: () => firstKey(files.seerr, seerrKey),
    bazarr: () => firstKey(files.bazarr, bazarrKey),
    downloadClient: firstClient,
  };
}
