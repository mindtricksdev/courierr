// Why Radarr or Sonarr didn't import a download. Asked of the one it belongs to, whose manual import looks at every
// file again there and then (the note in its queue can be days old: the better copy it speaks of may be gone since). It
// only looks: nothing is imported.
import { inode } from './files.mjs';
import { listed, numbered } from './text.mjs';

/**
 * Their words for "what you have is as good or better" (quality, a proper or repack, custom formats). Not when it would
 * be better but for its name ("AfterRename: … even though BeforeRename: …").
 */
const NO_BETTER = /^not an? (quality revision |custom format )?upgrade for existing(?!.*(afterrename|even though))/is;
/** Imported once, and replaced by a better one since. */
const WAS_IMPORTED = /^(episode|movie) file already imported at/i;
const NO_MATCH = /^(unknown (series|movie)|unable to (parse|identify)|invalid season)/i;
const unique = (list) => [...new Set(list)];
const said = (i) => (i?.rejections ?? []).map((r) => String(r.reason ?? ''));
/** Imported before, and nothing else against it but, for some, that the library has it as good or better. */
const used = (i) => said(i).length > 0 && said(i).every((r) => NO_BETTER.test(r) || WAS_IMPORTED.test(r));
/**
 * The library has it as good or better. Imported before isn't enough: the library's can be a worse one put there since.
 */
const have = (i) => used(i) && said(i).some((r) => NO_BETTER.test(r));
/** What can go unaccounted for, in all: subtitles, pictures. A sample too, next to the biggest file. */
const SMALL = 50e6;
const SAMPLE = /(^|[/._ -])samples?([/._ -]|$)/i;

/**
 * { arr      its API (api.mjs),
 *   kind     'movie' | 'tv',
 *   id       the torrent's,
 *   files    all of it: [{ name, path, size, st, linked (in the library) }],
 *   left     its videos that aren't in the library,
 *   stat(path) → fs.Stats or null }.
 * Resolves to null when the arr doesn't know the download, else to {
 *   title    the whole download's ("Harbor Lights season 2"), or null,
 *   reason   a sentence, or null when it has nothing against it,
 *   grabbed  this arr downloaded it,
 *   imported it did import it, and says no more than that,
 *   better   it can go: the library has all of it as good or better. Any doubt about it is a reason instead (doubt())
 *            }.
 * Throws when the arr doesn't answer.
 */
export async function whyNot({ arr, kind, id, files, left, stat }) {
  const download = `downloadId=${encodeURIComponent(String(id).toUpperCase())}`;
  const events = (await arr.get(`/api/v3/history?${download}&pageSize=500`))?.records ?? [];
  const grabs = events.filter((e) => e.eventType === 'grabbed');
  // Every movie or episode it was grabbed for
  const what = (e) => e.episodeId ?? e.movieId;
  const brought = new Set(events.filter((e) => e.eventType === 'downloadFolderImported').map(what));
  const imported = grabs.length > 0 && grabs.every((g) => brought.has(what(g)));
  // Of one it imported, it can have forgotten the files once it restarted: nothing listed, or an error
  const items =
    (await arr.get(`/api/v3/manualimport?${download}&filterExistingFiles=false`).catch((error) => {
      if (!imported) throw error;
    })) ?? [];
  const of = (f) => items.find((i) => i.path === f.path);
  const known = left.map(of).filter(Boolean);
  if (!known.length) return grabs.length ? { title: null, reason: null, grabbed: true, imported, better: false } : null;
  const answer = {
    title: kind === 'movie' ? movieTitle(items) : showTitle(items),
    grabbed: grabs.length > 0,
    better: false,
  };
  if (known.every(have)) {
    const reason = await doubt({ arr, kind, grabs, known, of, files, left, stat });
    return { ...answer, better: !reason, reason };
  }
  if (known.length === left.length && known.every(used)) return { ...answer, reason: null, imported: true };
  return { ...answer, reason: objection({ arr, kind, known }) };
}

/** What the arr has against the files it looked at (`known`), as a sentence, or null. */
function objection({ arr, kind, known }) {
  const against = known.flatMap(said).filter((r) => !NO_BETTER.test(r));
  const isMatched = (i) => (kind === 'movie' ? !!i.movie : !!i.series && !!i.episodes?.length);
  if (!known.every(isMatched) || against.some((r) => NO_MATCH.test(r)))
    return `${arr.name} couldn't ${kind === 'movie' ? 'tell which movie it is' : 'match its files to episodes'}.`;
  if (!against.length) return null;
  // Their sentence, without the custom formats' scores after it
  const sentence = against[0].replace(/\. AfterRename: .*$/s, '').replace(/\.$/, '');
  return `${arr.name} says: "${sentence}".`;
}

/**
 * Why one the arr calls no better than the library's shouldn't go all the same, or null when it can. Everything in it
 * has to be accounted for, by the arr's word and not by the look of its name. And that word is about the movie or
 * episode it took each file for, so each has to have one of its own: a trilogy grabbed for one movie is that movie
 * three times to Radarr, and a file with two episodes is turned down at the first that's better.
 */
async function doubt({ arr, kind, grabs, known, of, files, left, stat }) {
  if ([...left, ...files.filter((f) => f.linked)].some((f) => !of(f)))
    return `${arr.name} didn't look at all of its files.`;
  const there = files.filter((f) => f.linked || (of(f) && have(of(f))));
  const rest = files.filter((f) => !there.includes(f));
  const biggest = Math.max(...files.map((f) => f.size));
  // One it turned down for anything else, however small, or too much it said nothing of
  if (
    rest.some((f) => of(f) && !said(of(f)).includes('Sample')) ||
    rest.filter((f) => !(SAMPLE.test(f.name) && f.size < biggest / 20)).reduce((n, f) => n + f.size, 0) > SMALL
  )
    return "Some of its files aren't in the library.";
  const parts = there
    .map(of)
    .flatMap((i) =>
      kind === 'movie'
        ? [i.movie?.id]
        : unique((i.episodes ?? []).map((e) => `${i.series?.id}|${i.seasonNumber}|${e.episodeNumber}`)),
    );
  if (unique(parts).length < parts.length)
    return `${arr.name} took several of its files for the same ${kind === 'movie' ? 'movie' : 'episode'}.`;
  if (known.some((i) => unique((i.episodes ?? []).map((e) => e.episodeFileId)).length > 1))
    return `${arr.name} compared only one of the episodes in a file that has several.`;
  const byHand = (how) => `It was ${how} by hand, but the library already has it as good or better.`;
  if (!grabs.length) return byHand('added');
  // Picked by hand, it was wanted: not when it was imported, all or part of it
  const wasUsed = files.some((f) => f.linked) || known.every((i) => said(i).some((r) => WAS_IMPORTED.test(r)));
  if (!wasUsed && grabs.some((g) => g.data?.releaseSource === 'InteractiveSearch')) return byHand('picked');
  if (!(await onDisk({ arr, kind, items: known, mine: files, stat })))
    return `${arr.name} says the library has it as good or better, but that copy isn't on the disk.`;
  return null;
}

/** Whether the library's copy of every one of them is a file on the disk, and not the download's own. */
async function onDisk({ arr, kind, items, mine, stat }) {
  const own = new Set(mine.filter((f) => f.st).map((f) => inode(f.st)));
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
  const [movie, other] = unique(
    items.map((i) => i.movie?.title && `${i.movie.title}${i.movie.year ? ` (${i.movie.year})` : ''}`).filter(Boolean),
  );
  return movie && !other ? movie : null;
}

/** "Harbor Lights S2E4" for one episode, "Harbor Lights season 2" for more; null when it isn't (one) known show. */
function showTitle(items) {
  const [show, other] = unique(items.map((i) => i.series?.title).filter(Boolean));
  if (!show || other) return null;
  const seasons = unique(items.filter((i) => i.series).map((i) => i.seasonNumber))
    .filter((n) => n != null)
    .sort((a, b) => a - b);
  const episodes = unique(items.flatMap((i) => i.episodes ?? []).map((e) => e.episodeNumber));
  if (episodes.length === 1 && seasons.length === 1 && items.every((i) => i.episodes?.length))
    return `${show} ${numbered({ season: seasons[0], episode: episodes[0] })}`;
  return seasons.length ? `${show} season${seasons.length > 1 ? 's' : ''} ${listed(seasons)}` : show;
}
