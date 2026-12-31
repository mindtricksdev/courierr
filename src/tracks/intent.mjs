// What Bazarr's language profiles want of each file, and which files the download client is still seeding.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { inode } from '../files.mjs';
import { languages } from '../languages.mjs';

const lookup = (list) => ({
  byRef: new Map(list.filter((x) => x.ref).map((x) => [x.ref, x])),
  byId: new Map(list.map((x) => [x.id, x])),
});

/**
 * { bazarr (bazarr.mjs), client() (the download client, downloadclient.mjs, or null) } → { refresh() (read them again:
 * needed before anything else), profileOf(file), isSeeding(stat), code(tag), byName(name) (languages.mjs) }.
 */
export function languageIntent({ bazarr, client }) {
  let profiles = new Map();
  // Who has which profile (bazarr.mjs's assigned()): { movie, series }, each { byRef, byId } (Maps)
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
    assigned = { movie: lookup(assignments.movies), series: lookup(assignments.series) };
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
   * The id of the profile a file's movie or show has: by its IMDb (movie) or TVDB (show) id. Only when Bazarr's or the
   * file's has none, by its id in Radarr or Sonarr, for a file of the instance Bazarr should follow (the first of its
   * kind): were it another one, or its database made again, that id would be another title's.
   */
  function profileIdOf(f) {
    const isMovie = f.kind === 'movie';
    const { byRef, byId } = isMovie ? assigned.movie : assigned.series;
    const ref = String((isMovie ? f.imdb : f.tvdb) || '');
    if (ref && byRef.has(ref)) return byRef.get(ref).profile;
    const own = f.primary !== false ? byId.get(f.id) : null;
    return own && !(own.ref && ref) ? own.profile : null;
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
