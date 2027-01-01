// Tracks follow Bazarr's languages (the page's feature). Bazarr's language profile assigned to a movie or show says
// which languages its viewers read; each video file (mkv, mp4) keeps:
//   subtitles  the profile's languages (forced and SDH ones too); untagged ones only when the file has none in a
//              profile language; nothing else
//   audio      the original language (Radarr's movie / Sonarr's show), the profile's languages, and untagged audio;
//              other dubs go. Original language unknown, or no track in it: all of it stays
//   the rest   video, cover art, fonts (attachments), chapters, metadata: all of it
// A Matroska file with no audio track marked as default gets the mark on its original one: without it Jellyfin may send a
// browser sound it can't play. With nothing to drop either, that alone is worth the copy (unless the sound is AAC).
// A file with something to change is remuxed losslessly (ffmpeg, -c copy) next to itself under a name Radarr, Sonarr and
// Jellyfin ignore (.<name>.courierr.partial~), checked (ffprobe: the same duration within 1 s, or, when a dropped track
// was the longest, the copy as long as the kept tracks really are in the original, measured from its last packets;
// exactly the streams kept, the video untouched), and swapped in atomically with the original's owner, group and mode.
// Then Radarr/Sonarr rescan that movie or show and Jellyfin refreshes the item.
//
// A file still hardlinked elsewhere (a torrent being seeded: the download client still has it) is left for later:
// replacing it would only double the space. So is a file someone is watching in Jellyfin. One file at a time, ffmpeg at
// the lowest CPU and disk priority, a pause after each.
//
// Every file looked at is remembered in /config/tracks.json by its path, size and mtime, so nothing is probed twice; one
// that kept foreign subtitles for want of one in the profile's languages is looked at again once Bazarr's is there.
// Every Radarr and Sonarr instance's files (a 4K one too): the original language from the instance that has the file,
// its rescan there; Bazarr's profile by the movie's or show's id in the instance Bazarr follows (the first), else by
// its IMDb (movie) or TVDB (show) id. An instance that doesn't answer is left out of that pass.
// New imports (Jellyfin's library diff) go first; a pass over the whole library runs at start and every 6 hours.
//
// This file: the passes, and what the page shows of them. In tracks/: the rules (rules.mjs), what Bazarr wants of each
// file (intent.mjs), one file's trim (file.mjs), ffmpeg (ffmpeg.mjs) and the words (words.mjs).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { saveJson } from './files.mjs';
import { plainId } from './library/item.mjs';
import { arrFiles, arrFilesOf } from './media.mjs';
import { together, trouble } from './trouble.mjs';
import { exec, videoTools } from './tracks/ffmpeg.mjs';
import { fileTrimmer, removeIfThere } from './tracks/file.mjs';
import { languageIntent } from './tracks/intent.mjs';
import { filesView, firstRunNote } from './tracks/words.mjs';

const PASS_EVERY = 6 * 3600000;
/** At most this long between two looks at whether a pass is due. */
const LOOK_EVERY = 60000;

const iso = (ms) => new Date(ms).toISOString();
const totalSize = (files) => files.reduce((sum, f) => sum + (f.size ?? 0), 0);

/**
 * { radarrs(), sonarrs() (every instance; or radarr, sonarr: one each), jellyfin, bazarr (bazarr.mjs), client() (the
 *   download client, downloadclient.mjs, or null), library (library.mjs: all()), notify, log, journal, file
 *   (tracks.json, or null), now, sleep, run (exec, for the tests), pauseMs (after each trimmed file), uid, gids }.
 * Returns { start(), stop(), nudge(payload), runNow(), status(), files() } and, for check.mjs and the tests, {
 * refresh(), plan(file), handle(file), pass() }.
 */
export function trimmer({
  radarr,
  sonarr,
  radarrs = () => (radarr ? [radarr] : []),
  sonarrs = () => (sonarr ? [sonarr] : []),
  jellyfin,
  bazarr,
  client = () => null,
  library = null,
  notify,
  log,
  journal = null,
  file = null,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  run = exec,
  pauseMs = 5000,
  uid = process.getuid?.() ?? 0,
  gids = process.getgroups?.() ?? [],
}) {
  const state = loadState(file);
  let stopped = false;
  // A stop ends a running ffmpeg (its partial file goes now, or at the next start)
  const abort = new AbortController();
  // Movies and shows just imported ({ tmdb } or { tvdb }): their files go first
  const urgent = [];
  let progress = { at: 0, of: 0, started: 0, waiting: 0 };
  let passing = false;
  let nextPass = 0;
  let lastOk = 0;
  // Ends the wait for the next pass
  let wake = null;
  const passTrouble = trouble({ name: 'languages', log, now });
  // Some instances not answering
  const instanceTrouble = trouble({ name: 'languages', log, now });

  const intent = languageIntent({ bazarr, client });
  const { handle, plan } = fileTrimmer({
    state,
    save,
    intent,
    tools: videoTools({ run, signal: abort.signal }),
    jellyfin,
    library,
    radarrs,
    sonarrs,
    log,
    journal,
    now,
    uid,
    gids,
    stopped: () => stopped,
  });

  function save() {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`languages: couldn't keep ${file} (${error.message})`);
    }
  }

  // ---- a new import

  /** A new import (Jellyfin's ItemAdded payload): its movie's or show's files go first. */
  function nudge(payload) {
    const { ItemType: type } = payload;
    if (type === 'Movie' && payload.Provider_tmdb) urgent.push({ tmdb: payload.Provider_tmdb });
    else if (type === 'Series' || type === 'Episode') {
      const tvdb =
        type === 'Series' ? payload.Provider_tvdb : library?.get(plainId(String(payload.SeriesId ?? '')))?.tvdb;
      if (tvdb && !urgent.some((u) => u.tvdb === tvdb)) urgent.push({ tvdb });
    } else return;
    wake?.();
  }

  async function handleUrgent() {
    const ids = urgent.shift();
    try {
      await intent.refresh();
      for (const f of await arrFilesOf({ radarrs: radarrs(), sonarrs: sonarrs() }, ids)) {
        if (stopped) return;
        await handle(f).catch((error) => log(`languages: "${basename(f.path)}": ${error.message}`));
      }
    } catch (error) {
      log(`languages: a new import couldn't be looked at (${error.message}); the next pass will`);
    }
  }

  // ---- a pass over the whole library

  async function pass() {
    await intent.refresh();
    const { files, failed } = await libraryFiles();
    state.firstPass ??= { started: now(), done: false, trimmed: 0, freed: 0, files: files.length };
    progress = { at: 0, of: files.length, started: now(), bytesDone: 0, bytes: totalSize(files), waiting: 0 };
    const first = state.passes ? '' : ' (the first run: each one is read once, then remembered)';
    log(`languages: looking at ${files.length} files${first}`);
    const counts = await handleAll(files);
    if (stopped) return;
    // Only from a whole list: an instance that didn't answer still has its files
    if (!failed.length) forgetOthers(files);
    state.passes++;
    progress.done = now();
    logPass(counts);
    if (!state.firstPass.done) await endFirstPass(counts);
    save();
  }

  /**
   * Every file Radarr and Sonarr have. Throws when no instance answers, or when one that doesn't may be back in a
   * minute (the pass is tried again soon); one that stays away: the others' files are looked at.
   */
  async function libraryFiles() {
    const apps = { radarrs: radarrs(), sonarrs: sonarrs() };
    const { files, failed } = await arrFiles(apps);
    if (!failed.length) instanceTrouble.ok();
    else if (failed.length === apps.radarrs.length + apps.sonarrs.length) throw together(failed);
    else {
      const names = failed.map((x) => x.name).join(', ');
      const errors = failed.map((x) => x.error).join('; ');
      const their = failed.length > 1 ? 'their' : 'its';
      const text = `${names} couldn't be read (${errors}): ${their} files wait for the next pass`;
      if (instanceTrouble.failed(together(failed, text))) throw together(failed);
    }
    return { files, failed };
  }

  /** One file after another, new imports first. Resolves to how many ended each way: { trimmed: 2, done: 40, … }. */
  async function handleAll(files) {
    const counts = {};
    for (const f of files) {
      if (stopped) break;
      while (urgent.length && !stopped) await handleUrgent();
      let outcome;
      try {
        outcome = await handle(f);
      } catch (error) {
        outcome = 'error';
        log(`languages: "${basename(f.path)}": ${error.message}`);
      }
      counts[outcome] = (counts[outcome] ?? 0) + 1;
      progress.at++;
      // Files already done (remembered) take no time: left out of the time left, which is reckoned on bytes
      if (outcome === 'done') progress.bytes -= f.size ?? 0;
      else progress.bytesDone += f.size ?? 0;
      if (outcome === 'seeding') progress.waiting++;
      if (outcome === 'trimmed' || outcome === 'marked') await sleep(pauseMs);
    }
    return counts;
  }

  /** Forgets what isn't in the library any more. */
  function forgetOthers(files) {
    const paths = new Set(files.map((f) => f.path));
    for (const byPath of [state.done, state.waiting, state.failed, state.files])
      for (const path of Object.keys(byPath)) if (!paths.has(path)) delete byPath[path];
  }

  function logPass(counts) {
    const said = Object.entries(counts).map(([outcome, n]) => `${n} ${outcome}`);
    // The first run's count covers every file cleaned up since it began (before a restart too): said alongside this
    // run's own, so the log and the message never disagree
    const { done, trimmed } = state.firstPass;
    const since =
      !done && trimmed !== (counts.trimmed ?? 0)
        ? `; ${trimmed} cleaned up since the first run began, before a restart too`
        : '';
    log(`languages: run done (${said.join(', ') || 'nothing'}${since})`);
  }

  async function endFirstPass(counts) {
    const skipped = Object.values(state.failed);
    const waiting = counts.seeding ?? 0;
    state.firstPass = { ...state.firstPass, done: true, finished: now(), waiting, failed: skipped.length };
    const { trimmed, freed } = state.firstPass;
    await notify(firstRunNote({ trimmed, freed, waiting, skipped })).catch((error) =>
      log(`languages: ${error.message}`),
    );
  }

  // ---- when

  async function loop() {
    while (!stopped) {
      if (urgent.length) await handleUrgent();
      else if (now() >= nextPass) await passInTurn();
      else await waitForNext();
    }
  }

  async function passInTurn() {
    passing = true;
    try {
      await pass();
      passTrouble.ok();
      lastOk = now();
      nextPass = now() + (instanceTrouble.failing() ? instanceTrouble.retryIn() : PASS_EVERY);
    } catch (error) {
      passTrouble.failed(error);
      nextPass = now() + passTrouble.retryIn();
    } finally {
      passing = false;
    }
  }

  async function waitForNext() {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, Math.min(nextPass - now(), LOOK_EVERY));
      timer.unref?.();
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    wake = null;
  }

  // ---- what the page shows

  /** What was trimmed, file by file, and what couldn't be (the page's Library). */
  function passStatus() {
    if (!progress.of) return null;
    const { at, of, started, bytes, bytesDone, done } = progress;
    const canTell = passing && bytesDone > 0 && bytes > bytesDone;
    return {
      at,
      of,
      since: iso(started),
      running: passing,
      eta: canTell ? iso(now() + ((now() - started) * (bytes - bytesDone)) / bytesDone) : null,
      done: done ? iso(done) : null,
    };
  }

  function status() {
    const problem = passTrouble.problem() ?? instanceTrouble.problem();
    return {
      trimmed: state.trimmed,
      freed: state.freed,
      failed: Object.keys(state.failed).length,
      pass: passStatus(),
      firstPassDone: !!state.firstPass?.done,
      waiting: progress.waiting ?? 0,
      next: !passing && nextPass ? iso(nextPass) : null,
      lastOk,
      problem: problem && `Unused languages: ${problem}`,
    };
  }

  return {
    start() {
      loop().catch((error) => log(`languages: stopped (${error.stack ?? error.message})`));
    },
    stop() {
      stopped = true;
      abort.abort();
      wake?.();
    },
    nudge,
    /** A pass now (the page's System → Tasks); false when one is already running. */
    runNow() {
      if (passing) return false;
      nextPass = 0;
      wake?.();
      return true;
    },
    status,
    files: () => filesView(state),
    refresh: intent.refresh,
    plan,
    handle,
    pass,
  };
}

/**
 * tracks.json: { done and failed (every file looked at, by path: its size and mtime, and why it failed), waiting (done
 * but for its foreign subtitles, which wait for one in the profile's languages: the same as done), files (what was
 * trimmed in each, by path: the page's Library), firstPass, trimmed, freed, passes, current (the copy being made), marks
 * (whether the files done were looked at for a default audio track too) }.
 */
function loadState(file) {
  const state = { done: {}, waiting: {}, failed: {}, files: {}, firstPass: null, trimmed: 0, freed: 0, passes: 0 };
  try {
    if (file) Object.assign(state, JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    // None yet
  }
  // Before 3.18 a file without a default audio track was done: each one is looked at once more
  if (!state.marks) Object.assign(state, { done: {}, waiting: {}, marks: true });
  // Before 3.16 the chapters of an mp4 were taken for a missing track: worth another try
  for (const [path, { why }] of Object.entries(state.failed))
    if (/\.(mp4|m4v)$/i.test(path) && /streams instead of/.test(why)) delete state.failed[path];
  // A copy a stop cut short goes
  if (state.current) {
    removeIfThere(state.current);
    state.current = null;
  }
  return state;
}
