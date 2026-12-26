// Why Radarr or Sonarr didn't import a download. Asked of the one it belongs to, whose manual import looks at every file
// again there and then (the note in its queue can be days old: the better copy it speaks of may be gone since). It only
// looks: nothing is imported.
import { inode } from './files.mjs';
import { listed, numbered } from './text.mjs';

/** Their words for "what you have is as good or better" (quality, a proper or repack, custom formats). */
const NO_BETTER = /^not an? (quality revision |custom format )?upgrade for existing/i;
const NO_MATCH = /^(unknown (series|movie)|unable to (parse|identify)|invalid season)/i;
const unique = (list) => [...new Set(list)];

/**
 * arr: its API (api.mjs); kind: 'movie' | 'tv'; id: the torrent's; videos: [{ path, st }], those of it that aren't in
 * the library; stat(path) → fs.Stats or null. Resolves to { title (the whole download's: "Harbor Lights season 2", or
 * null), reason (a sentence, or null when it has nothing against it), better: every one of them is in the library
 * already, as good or better, and that copy is really on the disk }; null when the arr doesn't know the download. Throws
 * when it doesn't answer.
 */
export async function whyNot({ arr, kind, id, videos, stat }) {
  const items = (await arr.get(`/api/v3/manualimport?downloadId=${encodeURIComponent(String(id).toUpperCase())}&filterExistingFiles=false`)) ?? [];
  const each = videos.map((v) => items.find((i) => i.path === v.path));
  const known = each.filter(Boolean);
  if (!known.length) return null;
  const said = (i) => (i?.rejections ?? []).map((r) => String(r.reason ?? ''));
  const title = kind === 'movie' ? movieTitle(items) : showTitle(items);
  if (each.every((i) => said(i).length && said(i).every((r) => NO_BETTER.test(r)))) {
    const better = await onDisk({ arr, kind, items: known, videos, stat });
    return { title, better, reason: better ? null : `${arr.name} says the library has it as good or better, but that copy isn't on the disk.` };
  }
  const against = known.flatMap(said).filter((r) => !NO_BETTER.test(r));
  const unmatched = known.some((i) => (kind === 'movie' ? !i.movie : !i.series || !i.episodes?.length)) || against.some((r) => NO_MATCH.test(r));
  const reason = unmatched ? `${arr.name} couldn't ${kind === 'movie' ? 'tell which movie it is' : 'match its files to episodes'}.` : against.length ? `${arr.name} says: "${against[0].replace(/\.$/, '')}".` : null;
  return { title, better: false, reason };
}

/** Whether the library's copy of every one of them is a file on the disk, and not the download's own. */
async function onDisk({ arr, kind, items, videos, stat }) {
  const own = new Set(videos.map((v) => inode(v.st)));
  const there = (f) => {
    const st = f?.path ? stat(f.path) : null;
    return !!st?.size && !own.has(inode(st));
  };
  if (kind === 'movie') {
    for (const id of unique(items.map((i) => i.movie?.id))) {
      const files = id ? ((await arr.get(`/api/v3/moviefile?movieId=${id}`)) ?? []) : [];
      if (!files.length || !files.every(there)) return false;
    }
    return true;
  }
  const ids = unique(items.flatMap((i) => (i.episodes?.length ? i.episodes.map((e) => e.episodeFileId) : [0])));
  if (ids.some((id) => !id)) return false;
  const files = (await arr.get(`/api/v3/episodefile?${ids.map((id) => `episodeFileIds=${id}`).join('&')}`)) ?? [];
  return ids.every((id) => there(files.find((f) => f.id === id)));
}

function movieTitle(items) {
  const [movie, other] = unique(items.map((i) => i.movie?.title && `${i.movie.title}${i.movie.year ? ` (${i.movie.year})` : ''}`).filter(Boolean));
  return movie && !other ? movie : null;
}

/** "Harbor Lights S2E4" for one episode, "Harbor Lights season 2" for more; null when it isn't (one) known show. */
function showTitle(items) {
  const [show, other] = unique(items.map((i) => i.series?.title).filter(Boolean));
  if (!show || other) return null;
  const seasons = unique(items.filter((i) => i.series).map((i) => i.seasonNumber)).filter((n) => n != null).sort((a, b) => a - b);
  const episodes = unique(items.flatMap((i) => i.episodes ?? []).map((e) => e.episodeNumber));
  if (episodes.length === 1 && seasons.length === 1 && items.every((i) => i.episodes?.length)) return `${show} ${numbered({ season: seasons[0], episode: episodes[0] })}`;
  return seasons.length ? `${show} season${seasons.length > 1 ? 's' : ''} ${listed(seasons)}` : show;
}
