// Downloads don't pile up (the page's feature "Clean up finished downloads"). Radarr and Sonarr remove a torrent only
// once the download client calls it finished by its seeding rules, so a torrent stopped by hand, or never seeded,
// stays forever with its data. Every 10 minutes Courierr looks at the client's torrents (downloadclient.mjs:
// Transmission or qBittorrent):
//   removed, with its data   stopped or finished, complete, in Radarr's or Sonarr's download folder (their category's
//                            folder in the client), every video in it (samples, trailers and extras aside) hardlinked
//                            into the library: imported. The library keeps its own link, so nothing it plays goes. Never
//                            when another torrent shares a file with it (a cross-seed): removing one would take the
//                            other's data
//   not imported             complete for 2 days and its videos never imported (not all of them, or files missing): the
//                            arr it belongs to is asked why (whynot.mjs). Already in the library, as good or better (a
//                            720p that came before the 1080p): removed too, under the same conditions, and only on an
//                            answer from that moment. Anything else is told, once, with the reason: one message for all
//                            of them, never removed. A torrent outside the arrs' folders (added by hand) is only ever
//                            told about
// Anything else (downloading, seeding with nothing wrong, no video at all) is left alone.
// Every Radarr and Sonarr instance Seerr knows counts (a 4K one too): a torrent in any instance's folder is the arrs',
// imported means hardlinked into any instance's library. An instance that doesn't answer: nothing is told that round
// (its torrents would look added by hand, its imports missing); a torrent with every video imported is still removed.
import { statSync, readFileSync } from 'node:fs';
import { saveJson, trimSlash as trim, inode } from './files.mjs';
import { join, extname } from 'node:path';
import { arrFiles } from './media.mjs';
import { ARR_NAME } from './downloadclient.mjs';
import { size as sayBytes, duration } from './format.mjs';
import { rounds, together, trouble } from './trouble.mjs';
import { whyNot } from './whynot.mjs';

const EVERY = 10 * 60000;
const VIDEO = new Set(['.mkv', '.mp4', '.m4v', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.webm']);
// Not the movie or episode itself: a sample, a trailer, the extras
export const EXTRA = /(^|[/._ -])(sample|trailer|teaser|featurettes?|extras?|bonus|interviews?|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)([/._ -]|$)/i;
export const NOT_IMPORTED_AFTER = 2 * 86400000;
/** Why one wasn't imported is asked again after this long. */
const ASK_AGAIN = 6 * 3600000;
const HAVE = 'the library has it in the same or better quality';

const under = (dir, folder) => dir === folder || dir.startsWith(`${folder}/`);

/**
 * What to do with each torrent. `torrents`: the download client's (downloadclient.mjs); `folders`: the arrs' download
 * folders (paths, or { dir, instance, app, arr, kind }); `stat(path)` → fs.Stats or null; `library`: the library files'
 * inodes (Set of "dev:ino"); `now` in ms. Returns [{ torrent, action: 'remove' | 'report' | 'keep', why, outside, missing, instance }];
 * one to report also has `left` (its videos that aren't in the library), `shared` (with another torrent), and the arr
 * it belongs to: `arr` (its API), `kind` ('movie' | 'tv').
 */
export function decide(torrents, { folders: given, stat, library, now }) {
  const folders = given.map((f) => (typeof f === 'string' ? { dir: f } : f));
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
    const owner = folders.filter((f) => under(dir, f.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
    const outside = !owner;
    const videos = (t.files ?? []).filter((f) => VIDEO.has(extname(f.name).toLowerCase()) && !EXTRA.test(f.name)).map((f) => ({ path: join(dir, f.name), st: stat(join(dir, f.name)) }));
    const missing = videos.filter((v) => !v.st).length;
    const left = videos.filter((v) => !(v.st && v.st.nlink > 1 && library.has(inode(v.st))));
    const imported = videos.length - left.length;
    const complete = t.complete;
    const done = t.done || t.added || 0;
    const base = { torrent: t, outside, missing, videos: videos.length, ...(owner?.app ? { app: owner.app } : {}), ...(owner?.instance ? { instance: owner.instance } : {}) };
    if (!complete || !videos.length) return { ...base, action: 'keep', why: complete ? 'no video' : 'not complete' };
    if (imported === videos.length) {
      if (outside) return { ...base, action: 'keep', why: "imported, but not in Radarr's or Sonarr's folder" };
      if (t.active) return { ...base, action: 'keep', why: 'imported, still seeding' };
      if (shared(t)) return { ...base, action: 'keep', why: 'imported, but another torrent shares its files (a cross-seed)' };
      return { ...base, action: 'remove', why: 'imported' };
    }
    if (now - done < NOT_IMPORTED_AFTER) return { ...base, action: 'keep', why: 'not imported yet' };
    return { ...base, left, shared: shared(t), ...(owner?.arr ? { arr: owner.arr, kind: owner.kind } : {}), action: 'report', why: missing ? 'files missing' : imported ? 'partly imported' : 'never imported' };
  });
}

/**
 * One message for the torrents never imported. `client`: its name (Transmission, qBittorrent). One can have a `title`
 * (what it is, instead of the release's name) and a `reason` (whynot.mjs).
 */
export function reportNote(reports, now, client = 'the download client') {
  const reason = (d) => {
    const t = d.torrent;
    const ago_ = `finished ${duration((now - (t.done || t.added)) / 1000)} ago`;
    if (d.missing) return 'Its files are missing.';
    if (d.reason) return `${d.why === 'partly imported' ? 'Only part of it is in the library. ' : ''}${d.reason}`;
    if (d.why === 'partly imported') return `Only part of it is in the library, ${ago_}.`;
    if (d.outside) return `Added by hand, ${ago_}.`;
    return `Not in the library, ${ago_}.`;
  };
  // Where to import it: the instance whose folder it's in, else Radarr or Sonarr
  const where = (list) => {
    const apps = [...new Set(list.map((d) => d.app).filter(Boolean))];
    return apps.length === 1 && list.every((d) => d.app) ? apps[0] : 'Radarr or Sonarr';
  };
  const one = reports.length === 1;
  const name = (d) => d.title ?? d.torrent.name;
  // In a list it follows a colon (an app's name keeps its capital)
  const short = (d) => reason(d).replace(/\.$/, '').replace(/^(Its|Only|Added|Not)\b/, (w) => w.toLowerCase());
  return {
    title: one ? `${name(reports[0])} was never imported` : `${reports.length} downloads were never imported`,
    message: one ? `${reason(reports[0])} Import it ${reports[0].reason ? 'by hand ' : ''}in ${where(reports)}, or remove it from ${client}.` : `${reports.map((d) => `• ${name(d)} (${sayBytes(d.torrent.size)}): ${short(d)}`).join('\n')}\nImport them in ${where(reports)}, or remove them from ${client}.`,
    icon: 'mdi:download-off',
    color: '#ff9800',
    tag: 'downloads_not_imported',
    group: 'library_upkeep',
    channel: 'Media library',
  };
}

/**
 * { client() (downloadclient.mjs, or null: read at each round, so a change on the page applies), radarrs(), sonarrs()
 *   (every instance; or radarr, sonarr: one each),
 *   notify, log, journal, file (downloads.json or null), now }. Returns { run(), runNow(), decisions(), start(), stop(), status() }.
 */
export function downloadCleanup({ client, radarr, sonarr, radarrs = () => (radarr ? [radarr] : []), sonarrs = () => (sonarr ? [sonarr] : []), notify, log, journal = null, file = null, now = () => Date.now(), stat = (p) => { try { return statSync(p); } catch { return null; } } }) {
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
  let last = { torrents: 0, notImported: 0, decisions: [], at: 0, client: null };
  let saidFolders = '';
  // Some instances not answering: the others' torrents are still looked at
  let partial = null;
  const missing = trouble({ name: 'downloads', log, now });

  /**
   * Every instance's download folders in the client: their directory (Transmission), else their category's folder.
   * Resolves to { folders: [{ dir, app, arr, kind, instance }], failed: [{ name, error }] }.
   */
  async function folders(dc, apps) {
    const out = [];
    const failed = [];
    for (const [app, field, several] of apps) {
      try {
        for (const c of (await app.get('/api/v3/downloadclient')) ?? []) {
          if (c.implementation !== ARR_NAME[dc.type] || !c.enable) continue;
          const v = (n) => c.fields?.find((x) => x.name === n)?.value;
          const dir = trim(v(`${field}Directory`)) || (v(`${field}Category`) ? await dc.categoryFolder(v(`${field}Category`)) : '');
          if (dir) out.push({ dir, app: app.name, arr: app, kind: field, ...(several ? { instance: app.name } : {}) });
        }
      } catch (error) {
        failed.push({ name: app.name, error: error.message, status: error.status });
      }
    }
    if (failed.length && failed.length === apps.length) throw together(failed);
    for (const { dir } of out) if (!stat(dir) && !stat(dir.replace(/\/[^/]+$/, ''))) throw new Error(`${dc.name}'s download folder ${dir} isn't mounted in Courierr at that path`);
    const said = [...new Set(out.map((f) => (f.instance ? `${f.dir} (${f.instance})` : f.dir)))].join(', ');
    if (said !== saidFolders && !failed.length) log(`downloads: Radarr's and Sonarr's torrents are in ${said || `no folder of their own (no category set in their ${dc.name} client): nothing is removed`}`);
    if (!failed.length) saidFolders = said;
    return { folders: out, failed };
  }

  /**
   * Why one wasn't imported (whynot.mjs), or null when that isn't known; undefined the first time the arr fails to say
   * (nothing is told that round). Never an old answer for one that would be removed.
   */
  const asked = new Map();
  async function why(d) {
    const { id, name, active } = d.torrent;
    const hit = asked.get(id);
    if (hit && !hit.failed && now() - hit.at < ASK_AGAIN && (!hit.answer?.better || active || d.shared)) return hit.answer;
    try {
      const answer = await whyNot({ arr: d.arr, kind: d.kind, id, videos: d.left, stat });
      asked.set(id, { at: now(), answer });
      return answer;
    } catch (error) {
      log(`${name}: couldn't ask ${d.app} why it wasn't imported (${error.message})`);
      asked.set(id, { at: now(), answer: null, failed: !hit?.failed });
      return hit?.failed ? null : undefined;
    }
  }

  async function run() {
    const dc = client();
    if (!dc) throw new Error('no download client set up (Settings → Connections)');
    // The library's files: read again at most every 30 minutes (one Sonarr call per show); a torrent imported meanwhile
    // is simply removed a round or two later
    const rs = radarrs();
    const ss = sonarrs();
    const apps = [...rs.map((a) => [a, 'movie', rs.length > 1]), ...ss.map((a) => [a, 'tv', ss.length > 1])];
    const [torrents, read] = await Promise.all([dc.torrents(), arrFiles({ radarrs: rs, sonarrs: ss }, { maxAge: 30 * 60000 })]);
    if (read.failed.length && read.failed.length === apps.length) throw together(read.failed);
    const files = read.files;
    const { folders: where, failed: folderFailed } = await folders(dc, apps);
    // An instance that didn't answer: its torrents look added by hand and its imports missing, so nothing is told
    const down = [...new Set([...read.failed, ...folderFailed].map((x) => x.name))];
    partial = down.length ? `${down.join(', ')} couldn't be read (${[...read.failed, ...folderFailed].map((x) => x.error).join('; ')}): nothing reported until ${down.length > 1 ? 'they answer' : 'it answers'}` : null;
    if (partial) missing.failed(together([...read.failed, ...folderFailed], partial));
    else missing.ok();
    const library = new Set();
    for (const f of files) {
      const st = stat(f.path);
      if (st) library.add(inode(st));
    }
    const decisions = decide(torrents, { folders: where, stat, library, now: now() });
    for (const d of decisions.filter((x) => x.action === 'report' && x.arr && !x.missing)) {
      const answer = await why(d);
      if (answer === undefined) Object.assign(d, { action: 'keep', why: `${d.why} (${d.app} didn't say why: asked again)` });
      if (!answer) continue;
      Object.assign(d, { title: answer.title, reason: answer.reason });
      if (!answer.better) continue;
      const stays = d.torrent.active ? ', still seeding' : d.shared ? ', but another torrent shares its files (a cross-seed)' : '';
      Object.assign(d, { action: stays ? 'keep' : 'remove', why: HAVE + stays, have: true });
    }
    for (const d of decisions.filter((x) => x.action === 'remove')) {
      try {
        await dc.remove(d.torrent.id);
        state.removed++;
        log(`${d.torrent.name}: removed from ${dc.name} with its data (${sayBytes(d.torrent.size)}), ${d.have ? `not needed, ${HAVE}` : 'imported, the library keeps its copy'}`);
        d.done = 'removed';
        journal?.add({ kind: 'downloads', subject: d.torrent.name, text: d.have ? `${d.title ?? d.torrent.name}: a download that wasn't needed removed from ${dc.name}, ${HAVE} (${sayBytes(d.torrent.size)})` : `${d.torrent.name}: removed from ${dc.name} after import (${sayBytes(d.torrent.size)})` });
      } catch (error) {
        log(`${d.torrent.name}: couldn't be removed from ${dc.name} (${error.message})`);
      }
    }
    const reports = partial ? [] : decisions.filter((x) => x.action === 'report');
    const fresh = reports.filter((d) => !state.reported.includes(d.torrent.id));
    if (fresh.length) {
      for (const d of fresh) {
        log(`${d.torrent.name}: ${d.why}${d.outside ? ', added by hand (never removed)' : ''}, told${d.reason ? ` (${d.reason})` : ''}`);
        journal?.add({ kind: 'downloads', level: 'warn', subject: d.torrent.name, text: `${d.title ?? d.torrent.name}: ${d.why}${d.outside ? ', added by hand' : ''}${d.reason ? `. ${d.reason}` : ''}` });
      }
      await notify(reportNote(fresh, now(), dc.name));
    }
    // Remembered while the client has them
    const have = new Set(torrents.map((t) => t.id));
    state.reported = [...new Set([...state.reported, ...fresh.map((d) => d.torrent.id)])].filter((h) => have.has(h));
    for (const id of asked.keys()) if (!have.has(id)) asked.delete(id);
    save();
    last = { client: dc.name, torrents: torrents.length, notImported: reports.length, at: now(), decisions: decisions.map((d) => ({ name: d.torrent.name, size: d.torrent.size ?? 0, state: d.torrent.state, complete: d.torrent.complete, finished: d.torrent.done ? new Date(d.torrent.done).toISOString() : null, folder: d.torrent.folder, ...(d.instance ? { instance: d.instance } : {}), action: d.done ?? (partial && d.action === 'report' ? 'keep' : d.action), why: partial && d.action === 'report' ? `${d.why} (not told: ${partial.split(' couldn')[0]} didn't answer)` : d.action === 'report' && d.reason ? d.reason : d.why, outside: d.outside, missing: d.missing })) };
    return decisions;
  }

  const job = rounds({ name: 'downloads', run, every: EVERY, first: 60000, log, now });
  return {
    run,
    /** A round now (the page's System → Tasks): what's wrong is said to whoever asked, at once. */
    async runNow() {
      const error = await job.tick();
      if (error) throw error;
    },
    /** The torrents as last seen and what was decided for each (the page's Downloads). */
    decisions: () => ({ at: last.at ? new Date(last.at).toISOString() : null, client: last.client, torrents: last.decisions }),
    start: job.start,
    stop: job.stop,
    status() {
      const problem = job.problem() ?? missing.problem();
      return { client: last.client, removed: state.removed, torrents: last.torrents, notImported: last.notImported, lastOk: job.lastOk(), problem: problem && `downloads: ${problem}` };
    },
  };
}
