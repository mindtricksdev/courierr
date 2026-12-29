// The rules: what to do with each torrent, from the download client's list, the disk and the library.
import { basename, extname, join } from 'node:path';
import { inode, trimSlash } from '../files.mjs';

/** A torrent whose videos weren't imported is only looked into after this long. */
export const NOT_IMPORTED_AFTER = 2 * 86400000;

const VIDEO = new Set(['.mkv', '.mp4', '.m4v', '.avi', '.ts', '.m2ts', '.mov', '.wmv', '.webm']);
// Not the movie or episode itself: a sample, a trailer, the extras
const EXTRA =
  /(^|[/._ -])(sample|trailer|teaser|featurettes?|extras?|bonus|interviews?|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)([/._ -]|$)/i;
const EXTRAS_FOLDER =
  /\/(samples?|trailers?|teasers?|featurettes?|extras?|bonus|interviews?|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)\//i;
const EPISODE = /(^|[^a-z0-9])(s\d{1,4}[._ -]?e\d{1,4}|\d{1,2}x\d{2,3})([^0-9]|$)/i;

const isVideo = (name) => VIDEO.has(extname(name).toLowerCase());
const isUnder = (dir, folder) => dir === folder || dir.startsWith(`${folder}/`);

/**
 * The names of a torrent's videos but its extras. A title can have those words too: an episode's
 * ("Harbor.Lights.S01E02.The.Interview.mkv") is no extra, and when there's one, the word can be the show's own: then
 * only a sample, or what's in a folder of extras, is one.
 */
function withoutExtras(names) {
  const surelyExtra = (n) => EXTRAS_FOLDER.test(n) || (EXTRA.test(n) && /sample/i.test(basename(n)));
  const inTitles = names.some((n) => EXTRA.test(n) && EPISODE.test(basename(n)) && !surelyExtra(n));
  return new Set(names.filter((n) => !surelyExtra(n) && (inTitles || !EXTRA.test(n))));
}

/** Whether a torrent shares a file with another one (a cross-seed), by path or by inode: a function of the torrent. */
function sharedFiles(torrents, stat) {
  const seen = new Map();
  const count = (key) => seen.set(key, (seen.get(key) ?? 0) + 1);
  const keysOf = (torrent) =>
    (torrent.files ?? []).flatMap((f) => {
      const path = join(trimSlash(torrent.folder), f.name);
      const st = stat(path);
      return [`path:${path}`, ...(st ? [`inode:${inode(st)}`] : [])];
    });
  for (const torrent of torrents) for (const key of keysOf(torrent)) count(key);
  return (torrent) => keysOf(torrent).some((key) => seen.get(key) > 1);
}

/**
 * What to do with each torrent. `torrents`: the download client's (../downloadclient.mjs); `folders`: the arrs'
 * download folders (paths, or { dir, instance, app, arr, kind }); `stat(path)` → fs.Stats or null; `library`: the
 * library files' inodes (Set of "dev:ino"); `now` in ms. Returns [{ torrent, action: 'remove' | 'report' | 'keep', why,
 * outside (of the arrs' folders), missing (files), videos, app, instance }]; one to report also has `files` (all of
 * them: [{ name, path, size, st, linked (in the library) }]), `left` (its videos that aren't in the library), `shared`
 * (with another torrent), and `owners`, the arrs it can belong to: [{ arr (its API), kind ('movie' | 'tv') }], several
 * when they share a folder.
 */
export function decide(torrents, { folders, stat, library, now }) {
  const places = folders.map((f) => (typeof f === 'string' ? { dir: f } : f));
  const isShared = sharedFiles(torrents, stat);

  return torrents.map((torrent) => {
    const dir = trimSlash(torrent.folder);
    const around = places.filter((f) => isUnder(dir, f.dir)).sort((a, b) => b.dir.length - a.dir.length);
    const [owner] = around;
    const files = (torrent.files ?? []).map((f) => {
      const path = join(dir, f.name);
      const st = stat(path);
      const linked = !!st && st.nlink > 1 && library.has(inode(st));
      return { name: f.name, path, size: f.size ?? st?.size ?? 0, st, linked };
    });
    const names = withoutExtras(files.map((f) => f.name).filter(isVideo));
    const videos = files.filter((f) => names.has(f.name));
    const missing = videos.filter((v) => !v.st).length;
    const left = videos.filter((v) => !v.linked);
    const decision = (action, why, more = {}) => ({
      torrent,
      outside: !owner,
      missing,
      videos: videos.length,
      ...(owner?.app ? { app: owner.app } : {}),
      ...(owner?.instance ? { instance: owner.instance } : {}),
      action,
      why,
      ...more,
    });

    if (!torrent.complete) return decision('keep', 'not complete');
    if (!videos.length) return decision('keep', 'no video');
    if (!left.length) {
      if (!owner) return decision('keep', "imported, but not in Radarr's or Sonarr's folder");
      if (torrent.active) return decision('keep', 'imported, still seeding');
      if (isShared(torrent)) return decision('keep', 'imported, but another torrent shares its files (a cross-seed)');
      return decision('remove', 'imported');
    }
    if (now - (torrent.done || torrent.added || 0) < NOT_IMPORTED_AFTER) return decision('keep', 'not imported yet');
    let why = left.length < videos.length ? 'partly imported' : 'never imported';
    if (missing) why = 'files missing';
    return decision('report', why, {
      files,
      left,
      shared: isShared(torrent),
      owners: around.filter((f) => f.arr && f.dir === owner.dir).map(({ arr, kind }) => ({ arr, kind })),
    });
  });
}
