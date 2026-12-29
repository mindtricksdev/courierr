// What Bazarr's language profiles want of each file, and which files the download client is still seeding.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { inode } from '../files.mjs';
import { languages } from '../languages.mjs';

/**
 * { bazarr (bazarr.mjs), client() (the download client, downloadclient.mjs, or null) } → { refresh() (read them again:
 * needed before anything else), profileOf(file), isSeeding(stat), code(tag), byName(name) (languages.mjs) }.
 */
export function languageIntent({ bazarr, client }) {
  let profiles = new Map();
  let assigned = null;
  let known = null;
  let seeding = new Set();

  async function refresh() {
    const [profileList, languageList, assignments] = await Promise.all([
      bazarr.profiles(),
      bazarr.languages(),
      bazarr.assigned(),
    ]);
    // All of it or nothing: with the client not answering, what it was seeding a moment ago still counts
    const files = await seededFiles();
    profiles = new Map(profileList.map((p) => [p.profileId, p]));
    known = languages(languageList);
    assigned = assignments;
    seeding = files;
  }

  /** The files the download client has, by their inodes. */
  async function seededFiles() {
    const files = new Set();
    for (const torrent of (await client()?.torrents()) ?? []) {
      for (const f of torrent.files ?? []) {
        try {
          files.add(inode(statSync(join(torrent.folder, f.name))));
        } catch {
          // Not on disk (or not mounted here): nothing to compare
        }
      }
    }
    return files;
  }

  /**
   * The id of the profile a file's movie or show has: by its id in the instance Bazarr follows (the first of its
   * kind), else by its IMDb (movie) or TVDB (show) id, as another instance's ids mean nothing to Bazarr.
   */
  function profileIdOf(f) {
    const isMovie = f.kind === 'movie';
    const followed = f.primary !== false;
    const byId = followed ? (isMovie ? assigned.movies : assigned.series).get(f.id) : null;
    if (byId != null) return byId;
    if (isMovie) return f.imdb ? assigned.byImdb?.get(String(f.imdb)) : null;
    return f.tvdb ? assigned.byTvdb?.get(Number(f.tvdb)) : null;
  }

  /** A file's Bazarr profile and its languages (639-2/T): { profile, wanted }; no profile: nothing wanted. */
  function profileOf(f) {
    const id = profileIdOf(f);
    const profile = id == null ? null : profiles.get(id);
    const wanted = (profile?.items ?? []).map((i) => known.code(i.language)).filter(Boolean);
    return { profile, wanted: [...new Set(wanted)] };
  }

  return {
    refresh,
    profileOf,
    isSeeding: (st) => st.nlink > 1 || seeding.has(inode(st)),
    code: (tag) => known.code(tag),
    byName: (name) => known.byName(name),
  };
}
