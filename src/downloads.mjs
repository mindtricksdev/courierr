// Downloads don't pile up (the page's feature "Clean up finished downloads"). Radarr and Sonarr remove a torrent only
// once the download client calls it finished by its seeding rules, so a torrent stopped by hand, or never seeded,
// stays forever with its data. Every 10 minutes Courierr looks at the client's torrents (downloadclient.mjs:
// Transmission or qBittorrent):
//   removed, with its data   stopped or finished, complete, in Radarr's or Sonarr's download folder (their category's
//                            folder in the client), every video in it (samples, trailers and extras aside) hardlinked
//                            into the library: imported. The library keeps its own link, so nothing it plays goes. Never
//                            when another torrent shares a file with it (a cross-seed): removing one would take the
//                            other's data
//   told, once               complete for 2 days and its videos never imported (not all of them, or files missing):
//                            one message for all of them. Never removed. A torrent outside the arrs' folders (added by
//                            hand) is only ever told about
// Anything else (downloading, seeding with nothing wrong, no video at all) is left alone.
import { statSync, readFileSync } from 'node:fs';
import { saveJson, trimSlash as trim, inode } from './files.mjs';
import { join, extname } from 'node:path';
import { arrFiles } from './media.mjs';
import { ARR_NAME } from './downloadclient.mjs';
import { size as sayBytes, duration } from './format.mjs';

const EVERY = 10 * 60000;
const VIDEO = new Set(['.mkv', '.mp4', '.m4v', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.webm']);
// Not the movie or episode itself: a sample, a trailer, the extras
export const EXTRA = /(^|[/._ -])(sample|trailer|teaser|featurettes?|extras?|bonus|interviews?|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)([/._ -]|$)/i;
export const NOT_IMPORTED_AFTER = 2 * 86400000;

const under = (dir, folder) => dir === folder || dir.startsWith(`${folder}/`);

/**
 * What to do with each torrent. `torrents`: the download client's (downloadclient.mjs); `folders`: the arrs' download folders; `stat(path)` →
 * fs.Stats or null; `library`: the library files' inodes (Set of "dev:ino"); `now` in ms.
 * Returns [{ torrent, action: 'remove' | 'report' | 'keep', why, outside, missing }].
 */
export function decide(torrents, { folders, stat, library, now }) {
  // Every file of every torrent, by path and by inode: one seen in two torrents is shared (a cross-seed)
  const seen = new Map();
  const count = (k) => seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const t of torrents) {
    for (const f of t.files ?? []) {
      const path = join(trim(t.folder), f.name);
      count(`path:${path}`);
      const st = stat(path);
      if (st) count(`inode:${inode(st)}`);
    }
  }
  const shared = (t) => (t.files ?? []).some((f) => {
    const path = join(trim(t.folder), f.name);
    const st = stat(path);
    return seen.get(`path:${path}`) > 1 || (st && seen.get(`inode:${inode(st)}`) > 1);
  });
  return torrents.map((t) => {
    const dir = trim(t.folder);
    const outside = !folders.some((f) => under(dir, f));
    const videos = (t.files ?? []).filter((f) => VIDEO.has(extname(f.name).toLowerCase()) && !EXTRA.test(f.name)).map((f) => ({ path: join(dir, f.name), st: stat(join(dir, f.name)) }));
    const missing = videos.filter((v) => !v.st).length;
    const imported = videos.filter((v) => v.st && v.st.nlink > 1 && library.has(inode(v.st))).length;
    const complete = t.complete;
    const done = t.done || t.added || 0;
    const base = { torrent: t, outside, missing, videos: videos.length };
    if (!complete || !videos.length) return { ...base, action: 'keep', why: complete ? 'no video' : 'not complete' };
    if (imported === videos.length) {
      if (outside) return { ...base, action: 'keep', why: "imported, but not in Radarr's or Sonarr's folder" };
      if (t.active) return { ...base, action: 'keep', why: 'imported, still seeding' };
      if (shared(t)) return { ...base, action: 'keep', why: 'imported, but another torrent shares its files (a cross-seed)' };
      return { ...base, action: 'remove', why: 'imported' };
    }
    if (now - done < NOT_IMPORTED_AFTER) return { ...base, action: 'keep', why: 'not imported yet' };
    return { ...base, action: 'report', why: missing ? 'files missing' : imported ? 'partly imported' : 'never imported' };
  });
}

/** One message for the torrents never imported. `client`: its name (Transmission, qBittorrent). */
export function reportNote(reports, now, client = 'the download client') {
  const line = (d) => {
    const t = d.torrent;
    const facts = [sayBytes(t.size), `finished ${duration((now - (t.done || t.added)) / 1000)} ago`];
    if (d.missing) facts.push('its files are missing');
    else if (d.why === 'partly imported') facts.push('only partly imported');
    if (d.outside) facts.push('added by hand');
    return `${t.name} (${facts.join(', ')})`;
  };
  const one = reports.length === 1;
  return {
    title: one ? `A download was never imported` : `${reports.length} downloads were never imported`,
    message: `${one ? line(reports[0]) : reports.map((d) => `• ${line(d)}`).join('\n')}\n${one ? 'It is' : 'They are'} still in ${client}: import ${one ? 'it' : 'them'} in Radarr or Sonarr (Wanted → Manual Import), or remove ${one ? 'it' : 'them'} in ${client}.`,
    icon: 'mdi:download-off',
    color: '#ff9800',
    tag: 'downloads_not_imported',
    group: 'library_upkeep',
    channel: 'Media library',
  };
}

/**
 * { client() (downloadclient.mjs, or null: read at each round, so a change on the page applies), radarr, sonarr,
 *   notify, log, journal, file (downloads.json or null), now }. Returns { run(), runNow(), decisions(), start(), stop(), status() }.
 */
export function downloadCleanup({ client, radarr, sonarr, notify, log, journal = null, file = null, now = () => Date.now(), stat = (p) => { try { return statSync(p); } catch { return null; } } }) {
  let state = { reported: [], removed: 0 };
  try {
    if (file) state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    // None yet
  }
  const save = () => {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`downloads: couldn't keep ${file} (${error.message})`);
    }
  };
  let timer = null;
  let first = null;
  let lastOk = 0;
  let lastError = null;
  let last = { torrents: 0, notImported: 0, decisions: [], at: 0, client: null };
  let saidFolders = '';

  /** Radarr's and Sonarr's download folders in the client: their directory (Transmission), else their category's folder. */
  async function folders(dc) {
    const out = [];
    for (const [app, field] of [[radarr, 'movie'], [sonarr, 'tv']]) {
      for (const c of (await app.get('/api/v3/downloadclient')) ?? []) {
        if (c.implementation !== ARR_NAME[dc.type] || !c.enable) continue;
        const v = (n) => c.fields?.find((x) => x.name === n)?.value;
        const dir = trim(v(`${field}Directory`)) || (v(`${field}Category`) ? await dc.categoryFolder(v(`${field}Category`)) : '');
        if (dir) out.push(dir);
      }
    }
    for (const dir of out) if (!stat(dir) && !stat(dir.replace(/\/[^/]+$/, ''))) throw new Error(`${dc.name}'s download folder ${dir} isn't mounted in Courierr at that path`);
    const said = out.join(', ');
    if (said !== saidFolders) log(`downloads: Radarr's and Sonarr's torrents are in ${said || `no folder of their own (no category set in their ${dc.name} client): nothing is removed`}`);
    saidFolders = said;
    return out;
  }

  async function run() {
    const dc = client();
    if (!dc) throw new Error('no download client set up (Settings → Connections)');
    // The library's files: read again at most every 30 minutes (one Sonarr call per show); a torrent imported meanwhile
    // is simply removed a round or two later
    const [torrents, files] = await Promise.all([dc.torrents(), arrFiles({ radarr, sonarr }, { maxAge: 30 * 60000 })]);
    const where = await folders(dc);
    const library = new Set();
    for (const f of files) {
      const st = stat(f.path);
      if (st) library.add(inode(st));
    }
    const decisions = decide(torrents, { folders: where, stat, library, now: now() });
    for (const d of decisions.filter((x) => x.action === 'remove')) {
      try {
        await dc.remove(d.torrent.id);
        state.removed++;
        log(`downloads: removed "${d.torrent.name}" and its data from ${dc.name} (${sayBytes(d.torrent.size)}; imported, the library keeps its copy)`);
        d.done = 'removed';
        journal?.add({ kind: 'downloads', subject: d.torrent.name, text: `${d.torrent.name}: torrent removed after import (${sayBytes(d.torrent.size)})` });
      } catch (error) {
        log(`downloads: couldn't remove "${d.torrent.name}" (${error.message})`);
      }
    }
    const reports = decisions.filter((x) => x.action === 'report');
    const fresh = reports.filter((d) => !state.reported.includes(d.torrent.id));
    if (fresh.length) {
      for (const d of fresh) {
        log(`downloads: "${d.torrent.name}" ${d.why}${d.outside ? ' (added by hand: never removed)' : ''}: told`);
        journal?.add({ kind: 'downloads', level: 'warn', subject: d.torrent.name, text: `${d.torrent.name}: ${d.why}${d.outside ? ' (added by hand)' : ''}` });
      }
      await notify(reportNote(fresh, now(), dc.name));
    }
    // Remembered while the client has them
    const have = new Set(torrents.map((t) => t.id));
    state.reported = [...new Set([...state.reported, ...fresh.map((d) => d.torrent.id)])].filter((h) => have.has(h));
    save();
    last = { client: dc.name, torrents: torrents.length, notImported: reports.length, at: now(), decisions: decisions.map((d) => ({ name: d.torrent.name, size: d.torrent.size ?? 0, state: d.torrent.state, complete: d.torrent.complete, finished: d.torrent.done ? new Date(d.torrent.done).toISOString() : null, folder: d.torrent.folder, action: d.done ?? d.action, why: d.why, outside: d.outside, missing: d.missing })) };
    return decisions;
  }

  async function tick() {
    try {
      await run();
      lastOk = now();
      if (lastError) log('downloads: works again');
      lastError = null;
    } catch (error) {
      if (lastError !== error.message) log(`downloads: ${error.message}`);
      lastError = error.message;
    }
  }

  return {
    run,
    /** A round now (the page's System → Tasks). */
    runNow: () => tick(),
    /** The torrents as last seen and what was decided for each (the page's Downloads). */
    decisions: () => ({ at: last.at ? new Date(last.at).toISOString() : null, client: last.client, torrents: last.decisions }),
    start() {
      first = setTimeout(tick, 60000);
      first.unref?.();
      timer = setInterval(tick, EVERY);
      timer.unref?.();
    },
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
    status: () => ({ client: last.client, removed: state.removed, torrents: last.torrents, notImported: last.notImported, lastOk, problem: lastError ? `downloads: ${lastError}` : null }),
  };
}
