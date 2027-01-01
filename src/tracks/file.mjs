// One video file: what it keeps, its copy without the rest, checked, then put in its place.
import {
  chmodSync,
  chownSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  statSync,
  statfsSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { size } from '../format.mjs';
import { lastLine } from './ffmpeg.mjs';
import {
  chooseStreams,
  externalLanguages,
  isCover,
  isDurationChange,
  languageTag,
  verifyRemux,
  withDefault,
} from './rules.mjs';
import { dropped, nameOf, plainReason, removedSummary } from './words.mjs';

/** The files it trims, and ffmpeg's name for each kind. */
const FORMATS = { '.mkv': 'matroska', '.mp4': 'mp4', '.m4v': 'mp4' };
// Errors of the machine, not of the file: tried again at the next pass, never remembered as the file's failure
const PASSING =
  /No space|ENOSPC|Input\/output|EIO|Permission denied|EACCES|Operation not permitted|EPERM|Killed|aborted|AbortError|Interrupted|signal/i;
/** Free space to leave besides the copy's own. */
const SPARE = 2 ** 30;

const statKey = (st) => `${st.size}:${Math.round(st.mtimeMs)}`;
/** The copy's name: one Radarr, Sonarr and Jellyfin ignore. */
const partialName = (path) => join(dirname(path), `.${basename(path)}.courierr.partial~`);
/** A file by its folder and name: Jellyfin has the folders mounted elsewhere (/media/movies vs /data/movies). */
const tailOf = (path) => `/${basename(dirname(path))}/${basename(path)}`;

export function removeIfThere(path) {
  try {
    unlinkSync(path);
  } catch {
    // Already gone
  }
}

/**
 * { state and save() (tracks.json: ../tracks.mjs), intent (intent.mjs), tools (ffmpeg.mjs), jellyfin, library,
 *   radarrs(), sonarrs(), log, journal, now, uid and gids (who Courierr runs as: its user, its groups), stopped() }.
 * Returns { handle(file) → what happened to it, a word (for the run's counts), plan(file) }.
 */
export function fileTrimmer(parts) {
  const { state, save, intent, tools, jellyfin, library, radarrs, sonarrs, log, journal, now, uid, stopped } = parts;
  const { gids } = parts;

  async function handle(f) {
    const format = FORMATS[extname(f.path).toLowerCase()];
    if (!format) return 'other';
    let before;
    try {
      if (lstatSync(f.path).isSymbolicLink()) return 'other';
      before = statSync(f.path);
    } catch {
      return 'missing';
    }
    const key = statKey(before);
    const leave = whyLeave(f, before, key);
    if (leave) return leave;

    const { probe: original, keep, drop, waits, mark, losesCover } = await plan(f);
    if (stopped()) return 'stopped';
    if (!drop.length && mark === null) {
      lookedAt(f.path, key, waits);
      save();
      return 'kept';
    }
    const probe = mark === null ? original : withDefault(original, mark);
    if (losesCover)
      return failed(f, key, { failure: "it has a cover image, which a copy wouldn't keep", permanent: true });
    if (await isPlaying(f)) return 'playing';
    if (!hasRoomFor(f.path, before.size)) {
      log(`${nameOf(f)}: waits, not enough free space for its copy`);
      return 'no space';
    }

    const copy = partialName(f.path);
    state.current = copy;
    save();
    const result = await replace(f, { format, before, key, probe, keep, copy });
    if (!result.replaced) removeIfThere(copy);
    state.current = null;
    if (result.failure) return failed(f, key, result);
    if (!result.replaced) return result.leave;
    if (drop.length) remember(f, { before, probe, keep, drop, waits });
    else rememberMarked(f, waits);
    await tellApps(f).catch((error) => log(`${nameOf(f)}: done, but ${error.message}`));
    return drop.length ? 'trimmed' : 'marked';
  }

  /** Why a file isn't even probed, or null. */
  function whyLeave(f, st, key) {
    if (state.done[f.path] === key) return 'done';
    if (state.failed[f.path]?.key === key) return 'failed';
    // No profile (or Bazarr doesn't know it yet): no intent, nothing done; asked again next pass
    const { wanted } = intent.profileOf(f);
    if (!wanted.length) return 'no profile';
    if (state.waiting[f.path] === key && !hasSubtitle(f.path, wanted)) return 'done';
    if (intent.isSeeding(st)) return 'seeding';
    // Not running as root: only its own files can keep their owner and group (README.md, "File owners"); others are left
    if (uid !== 0 && (st.uid !== uid || !canGive(f.path, st.gid))) return 'not ours';
    // Janitorr is about to delete it (its Leaving Soon copy): not worth a remux
    if (itemOf(f.path)?.soon) return 'leaving soon';
    return null;
  }

  /** Whether a subtitle file next to it (Bazarr's) is in a wanted language. */
  function hasSubtitle(path, wanted) {
    const external = externalLanguages(path, { code: intent.code });
    return wanted.some((language) => external.has(language));
  }

  /** Whether a file made next to it can have that group: one of Courierr's, or the folder gives it (setgid). */
  function canGive(path, gid) {
    if (gids.includes(gid)) return true;
    const trial = partialName(path);
    try {
      closeSync(openSync(trial, 'w'));
      return statSync(trial).gid === gid;
    } catch {
      // It can't write there: the copy says so
      return true;
    } finally {
      removeIfThere(trial);
    }
  }

  /**
   * Remembered as done; one that keeps its foreign subtitles until there's one in a wanted language, until a subtitle
   * file in one comes next to it.
   */
  function lookedAt(path, key, waits) {
    delete state.done[path];
    delete state.waiting[path];
    (waits ? state.waiting : state.done)[path] = key;
  }

  /**
   * What a file keeps, drops and marks as default, as a trim would decide it (check.mjs shows it too), and whether its
   * copy would lose its cover: probes it.
   */
  async function plan(f) {
    const { profile, wanted } = intent.profileOf(f);
    const { code } = intent;
    const probe = await tools.probe(f.path);
    const external = externalLanguages(f.path, { code });
    const original = intent.byName(f.original);
    const externalWanted = wanted.some((language) => external.has(language));
    const chosen = chooseStreams(probe, { wanted, original, code, externalWanted });
    const isMatroska = FORMATS[extname(f.path).toLowerCase()] === 'matroska';
    // ffmpeg would make its cover an ordinary video track (in an mp4 it stays a cover)
    const losesCover = isMatroska && probe.streams.some((s) => isCover(s) && chosen.keep.includes(s.index));
    // The mark alone is worth a copy only when a browser may not play the sound (AAC plays everywhere)
    const isAac = probe.streams.find((s) => s.index === chosen.mark)?.codec_name === 'aac';
    const isWorthIt = chosen.drop.length > 0 || (!losesCover && !isAac);
    return {
      profile,
      wanted,
      original,
      external: [...external],
      probe,
      ...chosen,
      mark: isMatroska && isWorthIt ? chosen.mark : null,
      losesCover,
    };
  }

  /**
   * Makes the copy, checks it and puts it in the file's place: { replaced: true }; or { leave } (a word: not now) or
   * { failure (why), permanent } and the file is as it was.
   */
  async function replace(f, { format, before, key, probe, keep, copy }) {
    const failure = (why, permanent = false) => ({ failure: why, permanent });
    const r = await tools.remux(f.path, copy, { keep, format, probed: probe });
    if (stopped()) return { leave: 'stopped' };
    // A signal (status null) is the machine's; anything else ffmpeg says is about this file
    if (r.status !== 0) return failure(`ffmpeg failed (${lastLine(r.stderr)})`, r.status > 0);

    let copied;
    try {
      copied = await tools.probe(copy);
    } catch (error) {
      return failure(`its copy can't be read (${error.message})`);
    }
    if (stopped()) return { leave: 'stopped' };
    const wrong = await whatsWrong(f, { probe, copied, keep });
    if (stopped()) return { leave: 'stopped' };
    if (wrong) return failure(`the copy didn't check out: ${wrong}`, true);

    // Asked first: the file is looked at last, right before the swap
    if (await isPlaying(f)) return { leave: 'playing' };
    if (stopped()) return { leave: 'stopped' };
    try {
      const leave = swap(copy, f.path, before, key);
      return leave ? { leave } : { replaced: true };
    } catch (error) {
      return failure(`it couldn't be replaced (${error.code ?? error.message})`);
    }
  }

  /** What's wrong with the copy, or null. */
  async function whatsWrong(f, { probe, copied, keep }) {
    const { code } = intent;
    const wrong = verifyRemux(probe, copied, keep, { code });
    if (!isDurationChange(wrong)) return wrong;
    // Shorter than the original: right only if a dropped track was the longest (the kept ones end where the copy does)
    const keptEnd = await tools.keptEnd(f.path, probe, keep);
    if (stopped()) return null;
    const stillWrong = verifyRemux(probe, copied, keep, { code, keptEnd });
    if (!stillWrong) {
      const lengths = `the copy is ${copied.format?.duration} s, the original ${probe.format?.duration} s`;
      log(`${nameOf(f)}: ${lengths}: its longest track was a dropped one (the kept ones end at ${keptEnd} s)`);
    }
    return stillWrong;
  }

  /**
   * The copy takes the file's place, with its owner, group and mode; unless the file was replaced or deleted since it
   * was copied (an upgrade, Janitorr): a word then, and nothing is touched.
   */
  function swap(copy, path, before, key) {
    chmodSync(copy, before.mode & 0o7777);
    if (before.uid !== uid || before.gid !== statSync(copy).gid) chownSync(copy, before.uid, before.gid);
    // On the disk before it takes the original's place, and the rename on the disk after
    syncToDisk(copy);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) return 'missing';
    if (statKey(st) !== key || st.ino !== before.ino) return 'changed';
    renameSync(copy, path);
    syncToDisk(dirname(path));
    return null;
  }

  /**
   * A failure of the file itself is remembered (not tried again until it changes); one of the machine (no space, a disk
   * error, a permission, a stop) is only tried again at the next pass.
   */
  function failed(f, key, { failure: why, permanent }) {
    // Gone meanwhile (Janitorr, an upgrade), or Courierr stopping: nothing failed
    if (!existsSync(f.path)) return 'missing';
    if (stopped()) return 'stopped';
    if (!permanent || PASSING.test(why)) {
      log(`${nameOf(f)}: skipped for now (${why}), tried again at the next run`);
      return 'retry';
    }
    const reason = plainReason(why);
    state.failed[f.path] = { key, why, reason, ...about(f) };
    save();
    log(`${nameOf(f)}: skipped, left as it was (${why})`);
    journal?.add({ kind: 'tracks', level: 'warn', subject: f.title, text: `${nameOf(f)}: skipped. ${reason}` });
    return 'failed';
  }

  /** A trimmed file, in tracks.json, the page's activity and the log. */
  function remember(f, { before, probe, keep, drop, waits }) {
    const after = statSync(f.path);
    const freed = Math.max(0, before.size - after.size);
    const kept = probe.streams.filter((s) => keep.includes(s.index));
    const droppedIn = (type) => unique(drop.filter((d) => d.type === type).map((d) => d.language));
    const keptIn = (type) =>
      unique(kept.filter((s) => s.codec_type === type).map((s) => intent.code(languageTag(s)) || 'untagged'));
    lookedAt(f.path, statKey(after), waits);
    delete state.failed[f.path];
    state.files[f.path] = {
      ...about(f),
      freed,
      dropped: { audio: droppedIn('audio'), subtitle: droppedIn('subtitle'), count: drop.length },
      kept: { audio: keptIn('audio'), subtitle: keptIn('subtitle') },
    };
    state.trimmed++;
    state.freed += freed;
    if (state.firstPass && !state.firstPass.done) {
      state.firstPass.trimmed++;
      state.firstPass.freed += freed;
    }
    const text = `${nameOf(f)}: removed ${removedSummary(drop)} (${size(freed)})`;
    journal?.add({ kind: 'tracks', subject: f.title, text });
    save();
    log(`${text}: ${dropped(drop)}`);
  }

  /** A file with nothing removed, only its audio marked as the default track: the page's activity and the log. */
  function rememberMarked(f, waits) {
    lookedAt(f.path, statKey(statSync(f.path)), waits);
    delete state.failed[f.path];
    save();
    const text = `${nameOf(f)}: audio marked as the default track, for sound in browsers`;
    journal?.add({ kind: 'tracks', subject: f.title, text });
    log(text);
  }

  /** How tracks.json names a file. */
  const about = (f) => ({
    title: f.title,
    kind: f.kind,
    ...(f.instance ? { instance: f.instance } : {}),
    at: new Date(now()).toISOString(),
  });

  /** The instance that has it (Radarr/Sonarr) rescans it, Jellyfin re-reads the item (its streams). */
  async function tellApps(f) {
    const isMovie = f.kind === 'movie';
    const app = f.app ?? (isMovie ? radarrs() : sonarrs())[0];
    const command = isMovie ? { name: 'RescanMovie', movieId: f.id } : { name: 'RescanSeries', seriesId: f.id };
    await app.post('/api/v3/command', command);
    const item = itemOf(f.path);
    if (!item) {
      log(`${nameOf(f)}: not in Jellyfin's library index, not refreshed there`);
      return;
    }
    const only = 'MetadataRefreshMode=Default&ImageRefreshMode=None&ReplaceAllMetadata=false&ReplaceAllImages=false';
    await jellyfin.post(`/Items/${item.id}/Refresh?${only}`);
  }

  /**
   * Someone is watching the file (or has it paused): replaced now, a seek or a resume would open the new file with the
   * old one's track numbers. It waits for the next pass; so does one Jellyfin can't tell about.
   */
  async function isPlaying(f) {
    try {
      const sessions = (await jellyfin.get('/Sessions')) ?? [];
      if (!sessions.some((s) => s.NowPlayingItem?.Path?.endsWith(tailOf(f.path)))) return false;
      log(`${nameOf(f)}: someone is watching it, left for the next run`);
    } catch (error) {
      log(`${nameOf(f)}: left for the next run, Jellyfin can't say if someone is watching it (${error.message})`);
    }
    return true;
  }

  /** Jellyfin's item for a file. */
  function itemOf(path) {
    const found = (library?.all() ?? []).filter((r) => r.path && !r.leaving && r.path.endsWith(tailOf(path)));
    return found.length === 1 ? found[0] : null;
  }

  return { handle, plan };
}

const unique = (list) => [...new Set(list)];

/** Whether the disk has room for a copy of `bytes`. Can't tell: yes, ffmpeg says so if it runs out. */
function hasRoomFor(path, bytes) {
  try {
    const disk = statfsSync(dirname(path));
    return disk.bavail * disk.bsize >= bytes + SPARE;
  } catch {
    return true;
  }
}

function syncToDisk(path) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
