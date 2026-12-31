// The rules: what to do with each torrent, from the download client's list, the disk and the library.
import { basename, extname, join } from 'node:path';
import { inode, trimSlash } from '../files.mjs';

/** A torrent whose videos weren't imported is only looked into after this long. */
export const NOT_IMPORTED_AFTER = 2 * 86400000;

// The ones Radarr and Sonarr import (their MediaFileExtensions), a disk's image too
const VIDEO = new Set(
  (
    '.mkv .mk3d .mp4 .m4v .avi .divx .xvid .ts .m2ts .mov .qt .wmv .asf .webm .mpg .mpeg .m2v .vob .iso .img .flv .f4v ' +
    '.rm .rmvb .ogm .ogv .3gp .wtv .dvr-ms .dv .nsv .nuv'
  ).split(' '),
);
// Not the movie or episode itself: a sample, a trailer, the extras. Titles have those words too ("The Interview")
const SAMPLE = /(^|[._ -])sample([._ -]|$)/i;
const EXTRA =
  /(^|[._ -])(trailer|teaser|featurettes?|extras?|bonus|interviews?|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)([._ -]|$)/i;
const SAMPLES_FOLDER = /\/samples?\//i;
const EXTRAS_FOLDER =
  /\/(trailers?|teasers?|featurettes?|extras?|bonus|interviews|behind[._ -]the[._ -]scenes|deleted[._ -]scenes)\//i;
const EPISODE = /(^|[^a-z0-9])(s\d{1,4}[._ -]?e\d{1,4}|\d{1,2}x\d{2,3})([^0-9]|$)/i;
/** The same, but not a special's (season 0): those can be extras. */
const REGULAR_EPISODE = /(^|[^a-z0-9])(s0*[1-9]\d*[._ -]?e\d{1,4}|0*[1-9]\d*x\d{2,3})([^0-9]|$)/i;

/** An extra is small, and much smaller than the biggest video with it: within both numbers of one of these. */
const SMALL = [
  { bytes: 200e6, share: 0.1 },
  { bytes: 50e6, share: 0.25 },
];

const isVideo = (name) => VIDEO.has(extname(name).toLowerCase());
const isUnder = (dir, folder) => dir === folder || dir.startsWith(`${folder}/`);

/**
 * A torrent's videos ({ name, size }) but its extras:
 *   - what's in a folder of them, but a season's episode (a show can be called "Extras");
 *   - what's small and has its own file named as one. Unless it's a sample, that name says nothing when it has an
 *     episode's number ("Harbor.Lights.S01E02.The.Interview.mkv"), or when the biggest video is named so too: it's
 *     their title.
 * Nothing but extras: they are what was downloaded.
 */
function withoutExtras(videos) {
  if (!videos.length) return videos;
  const biggest = videos.reduce((a, b) => (b.size > a.size ? b : a));
  const isTitle = EXTRA.test(basename(biggest.name));
  const isSmall = ({ size }) => SMALL.some((s) => size <= s.bytes && size <= biggest.size * s.share);
  const isNamedSo = (file) => SAMPLE.test(file) || (!isTitle && EXTRA.test(file) && !EPISODE.test(file));
  const isInTheirFolder = (name) =>
    SAMPLES_FOLDER.test(name) || (EXTRAS_FOLDER.test(name) && !REGULAR_EPISODE.test(basename(name)));
  const isExtra = (v) => isInTheirFolder(v.name) || (isSmall(v) && isNamedSo(basename(v.name)));
  const own = videos.filter((v) => !isExtra(v));
  return own.length ? own : videos;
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
 * library files' inodes (Set of "dev:ino"), `libraryPaths` their paths (a Set); `now` in ms. Returns [{ torrent, action:
 * 'remove' | 'report' | 'keep', why, outside (of the arrs' folders), missing (files), videos, app, instance }]; one to
 * report also has `files` (all of them: [{ name, path, size, st, linked (in the library) }]), `left` (its videos that
 * aren't in the library), `shared` (with another torrent), and `owners`, the arrs it can belong to: [{ arr (its API),
 * kind ('movie' | 'tv') }], several when they share a folder.
 */
export function decide(torrents, { folders, stat, library, libraryPaths = new Set(), now }) {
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
    const videos = withoutExtras(files.filter((f) => isVideo(f.name)));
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
    // Imported where it lies: removing it would take the library's own file, whatever else is linked to it
    if (files.some((f) => libraryPaths.has(f.path))) return decision('keep', "its files are the library's own");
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
