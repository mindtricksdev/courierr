// Tracks follow Bazarr's languages (the page's feature). Bazarr's language profile assigned to a movie or show says
// which languages its viewers read; each video file (mkv, mp4) keeps:
//   subtitles  the profile's languages (forced and SDH ones too); untagged ones only when the file has none in a
//              profile language; nothing else
//   audio      the original language (Radarr's movie / Sonarr's show), the profile's languages, and untagged audio;
//              other dubs go. Never a file without audio: if nothing would be left, all of it stays. Original language
//              unknown: all of it stays
//   the rest   video, cover art, fonts (attachments), chapters, metadata: all of it
// A file with something to drop is remuxed losslessly (ffmpeg, -c copy) next to itself under a name Radarr, Sonarr and
// Jellyfin ignore (.<name>.courierr.partial~), checked (ffprobe: the same duration within 1 s, or, when a dropped track
// was the longest, the copy as long as the kept tracks really are in the original, measured from its last packets;
// exactly the streams kept, the video untouched), and swapped in atomically with the original's owner, group and mode. Then Radarr/Sonarr
// rescan that movie or show and Jellyfin refreshes the item.
//
// A file still hardlinked elsewhere (a torrent being seeded: the download client still has it) is left for later: replacing
// it would only double the space. So is a file someone is watching in Jellyfin. One file at a time, ffmpeg at the lowest CPU and disk priority, a pause after each.
// Every file looked at is remembered in /config/tracks.json by its path, size and mtime, so nothing is probed twice.
// Every Radarr and Sonarr instance's files (a 4K one too): the original language from the instance that has the file,
// its rescan there; Bazarr's profile by the movie's or show's id in the instance Bazarr follows (the first), else by
// its IMDb (movie) or TVDB (show) id. An instance that doesn't answer is left out of that pass.
// New imports (Jellyfin's library diff) go first; a pass over the whole library runs at start and every 6 hours.
import { spawn } from 'node:child_process';
import { readdirSync, openSync, fsyncSync, closeSync, existsSync, readFileSync, writeFileSync, renameSync, statSync, lstatSync, statfsSync, unlinkSync, chmodSync, chownSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { languages } from './languages.mjs';
import { saveJson, inode } from './files.mjs';
import { arrFiles, arrFilesOf } from './media.mjs';
import { size as sayBytes } from './format.mjs';
import { together, trouble } from './trouble.mjs';

const PASS_EVERY = 6 * 3600000;
const EXTENSIONS = { '.mkv': 'matroska', '.mp4': 'mp4', '.m4v': 'mp4' };
// The video stream's properties a remux must not change
const VIDEO_SAME = ['codec_name', 'profile', 'width', 'height', 'pix_fmt', 'level', 'field_order', 'color_range', 'color_space', 'color_transfer', 'color_primaries', 'avg_frame_rate'];

const lang = (s) => s.tags?.language ?? s.tags?.LANGUAGE ?? '';
const SUB_FILES = new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt', '.sup', '.idx']);

/** The languages of the subtitle files next to a video (Bazarr's: "<name>.es.srt", "<name>.es.forced.srt"). */
export function externalLanguages(videoPath, { code, list = readdirSync }) {
  const dir = dirname(videoPath);
  const stem = basename(videoPath, extname(videoPath));
  const out = new Set();
  let names = [];
  try {
    names = list(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (!n.startsWith(`${stem}.`) || !SUB_FILES.has(extname(n).toLowerCase())) continue;
    for (const part of n.slice(stem.length + 1, -extname(n).length).split('.')) {
      const c = code(part);
      if (c) out.add(c);
    }
  }
  return out;
}

// Errors of the machine, not of the file: tried again at the next pass, never remembered as the file's failure
const PASSING = /No space|ENOSPC|Input\/output|EIO|Permission denied|EACCES|Operation not permitted|EPERM|Killed|aborted|AbortError|Interrupted|signal/i;
const describe = (s, code) => code(lang(s)) || 'untagged';

/**
 * Which streams a file keeps. `probe`: ffprobe's JSON (-show_streams -show_format); `wanted`: the profile's languages
 * (639-2/T); `original`: the original language (639-2/T) or null (unknown: all audio stays); `code`: languages().code;
 * `externalWanted`: a subtitle file next to it (Bazarr's) is in a profile language. Until the file has a subtitle in a
 * profile language (in it, or next to it), every subtitle in it stays.
 * Returns { keep: [stream index], drop: [{ index, type, language }] }.
 */
export function chooseStreams(probe, { wanted, original, code, externalWanted = false }) {
  const streams = probe.streams ?? [];
  const want = new Set(wanted);
  // An unknown code (not a language) counts as untagged: kept like one
  const of = (s) => code(lang(s)) ?? '';
  const subs = streams.filter((s) => s.codec_type === 'subtitle');
  const hasWantedSub = subs.some((s) => want.has(of(s)));
  const anyWanted = hasWantedSub || externalWanted;
  const keepSub = (s) => !anyWanted || want.has(of(s)) || (of(s) === '' && !hasWantedSub);
  const audio = streams.filter((s) => s.codec_type === 'audio');
  const keepAudio = (s) => !original || of(s) === '' || of(s) === original || want.has(of(s));
  const allAudio = want.size === 0 || !audio.some(keepAudio);
  const keep = [];
  const drop = [];
  for (const s of streams) {
    const kept = s.codec_type === 'subtitle' ? want.size === 0 || keepSub(s) : s.codec_type === 'audio' ? allAudio || keepAudio(s) : true;
    if (kept) keep.push(s.index);
    else drop.push({ index: s.index, type: s.codec_type, language: of(s) || 'untagged' });
  }
  return { keep, drop };
}

/**
 * Whether a remux kept what it should: `before` and `after` ffprobe's JSON, `keep` the indexes kept. A file's duration
 * is its longest track's: when the copy is shorter than the original, it's still right if it's as long as the kept
 * tracks are in the original (`keptEnd`, in seconds from the file's start: keptEnd()), within 1 s. Returns null when
 * it's right, else what's wrong.
 */
export function verifyRemux(before, after, keep, { code = (x) => x, keptEnd = null } = {}) {
  const d0 = Number(before.format?.duration);
  const d1 = Number(after.format?.duration);
  if (!(Math.abs(d0 - d1) <= 1) && !(Number.isFinite(keptEnd) && Math.abs(keptEnd - d1) <= 1)) return `its duration changed (${d0} s → ${d1} s${Number.isFinite(keptEnd) ? `; its kept tracks end at ${keptEnd} s` : ''})`;
  const out = after.streams ?? [];
  if (out.length !== keep.length) return `${out.length} streams instead of ${keep.length}`;
  for (let i = 0; i < keep.length; i++) {
    const a = before.streams.find((s) => s.index === keep[i]);
    const b = out[i];
    if (!a || a.codec_type !== b.codec_type || (a.codec_name ?? '') !== (b.codec_name ?? '')) return `stream ${i} is ${b.codec_type} ${b.codec_name}, not ${a?.codec_type} ${a?.codec_name}`;
    if (a.codec_type === 'audio' && a.channels !== b.channels) return `audio stream ${i} has ${b.channels} channels, not ${a.channels}`;
    if ((a.codec_type === 'audio' || a.codec_type === 'subtitle') && (code(lang(a)) ?? '') !== (code(lang(b)) ?? '')) return `stream ${i} is in ${lang(b) || 'no language'}, not ${lang(a)}`;
    if (a.codec_type === 'video' && !a.disposition?.attached_pic) {
      for (const k of VIDEO_SAME) if ((a[k] ?? null) !== (b[k] ?? null)) return `the video's ${k} changed (${a[k]} → ${b[k]})`;
      const side = (s) => (s.side_data_list ?? []).map((x) => x.side_data_type).sort().join(',');
      if (side(a) !== side(b)) return `the video's side data changed (${side(a) || 'none'} → ${side(b) || 'none'})`;
    }
  }
  return null;
}

/**
 * Where the kept tracks end in the original: ffprobe's packets (JSON, -show_entries packet=stream_index,pts_time,
 * duration_time) read near the end; `start`: the file's start time. The latest end of a kept stream's packet, in
 * seconds from the start, or null when no kept stream has a packet there (it can't be told).
 */
export function keptEndFrom(packets, keep, start = 0) {
  let end = null;
  for (const p of packets?.packets ?? []) {
    if (!keep.includes(Number(p.stream_index))) continue;
    const t = Number(p.pts_time) + (Number(p.duration_time) || 0);
    if (Number.isFinite(t) && (end === null || t > end)) end = t;
  }
  return end === null ? null : Math.round((end - (Number(start) || 0)) * 1000) / 1000;
}

/** What was removed, in plain words: "40 subtitles, 1 audio track". */
export function removedSummary(drop) {
  const n = (type) => drop.filter((d) => d.type === type).length;
  const a = n('audio');
  const s = n('subtitle');
  return [s ? `${s} subtitle${s > 1 ? 's' : ''}` : null, a ? `${a} audio track${a > 1 ? 's' : ''}` : null].filter(Boolean).join(', ');
}

/** A file as people say it: a movie's title, an episode's file name (the show's title is in it). */
const named = (f) => (f.kind === 'movie' ? f.title : basename(f.path, extname(f.path)));

/** Why a file was skipped, in plain words (the page's Library), from what went wrong. */
export function plainReason(why) {
  if (/didn't check out|can't be read/.test(why)) return "The new copy didn't match the original, so the file was left as it was.";
  if (/couldn't be replaced/.test(why)) return "The file couldn't be replaced, so it was left as it was.";
  return "The file couldn't be copied, so it was left as it was.";
}

/** What was dropped, for the log: "2 audio (rus, ukr), 30 subtitles (ara, …)". */
export function dropped(drop) {
  const part = (type, word) => {
    const list = drop.filter((d) => d.type === type).map((d) => d.language);
    if (!list.length) return null;
    const uniq = [...new Set(list)];
    return `${list.length} ${word}${list.length > 1 && word === 'subtitle' ? 's' : ''} (${uniq.slice(0, 8).join(', ')}${uniq.length > 8 ? ', …' : ''})`;
  };
  return [part('audio', 'audio'), part('subtitle', 'subtitle')].filter(Boolean).join(', ');
}

/** Runs a command: resolves { status, stdout, stderr } (stdout whole, stderr's tail). */
export function exec(cmd, args, { signal } = {}) {
  return new Promise((done) => {
    // Stopped: killed outright (its unfinished copy is thrown away anyway), so a stop never waits on ffmpeg
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    const out = [];
    let err = '';
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => (err = (err + c).slice(-4000)));
    p.on('error', (error) => done({ status: -1, stdout: '', stderr: error.message }));
    p.on('close', (status) => done({ status, stdout: Buffer.concat(out).toString(), stderr: err }));
  });
}

// The lowest CPU priority and the lowest best-effort disk priority, when the tools are there (busybox has both). Not
// the idle disk class: on a busy disk an idle reader can wait for minutes, and a container stop can't end until it does
const LOW = existsSync('/bin/ionice') || existsSync('/usr/bin/ionice') ? ['nice', '-n', '19', 'ionice', '-c', '2', '-n', '7'] : existsSync('/bin/nice') || existsSync('/usr/bin/nice') ? ['nice', '-n', '19'] : [];
const low = (cmd, args) => (LOW.length ? [LOW[0], [...LOW.slice(1), cmd, ...args]] : [cmd, args]);

const statKey = (st) => `${st.size}:${Math.round(st.mtimeMs)}`;

/**
 * { radarrs(), sonarrs() (every instance; or radarr, sonarr: one each), jellyfin, bazarr (bazarr.mjs), client() (the download client, downloadclient.mjs, or null), library (library.mjs: all()), notify, log,
 *   file (tracks.json, or null), now, sleep, run (exec, for the tests) }.
 * Returns { start(), stop(), nudge(payload), handle(file) (one file, for the tests), status(), pass() }.
 */
export function trimmer({ radarr, sonarr, radarrs = () => (radarr ? [radarr] : []), sonarrs = () => (sonarr ? [sonarr] : []), jellyfin, bazarr, client = () => null, library = null, notify, log, journal = null, file = null, now = () => Date.now(), sleep = (ms) => new Promise((d) => setTimeout(d, ms)), run = exec, pauseMs = 5000, uid = process.getuid?.() ?? 0 }) {
  // files: what was trimmed in each file (the page's Library), by path
  let state = { done: {}, failed: {}, files: {}, firstPass: null, trimmed: 0, freed: 0, passes: 0 };
  try {
    if (file) state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    // None yet
  }
  // A remux a stop cut short: its partial file goes
  if (state.current) {
    try {
      unlinkSync(state.current);
    } catch {
      // Already gone
    }
    state.current = null;
  }
  const save = () => {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`languages: couldn't keep ${file} (${error.message})`);
    }
  };

  let stopped = false;
  // A stop ends a running ffmpeg (its partial file goes now, or at the next start)
  const abort = new AbortController();
  let wake = null;
  const urgent = [];
  let progress = { at: 0, of: 0, started: 0, waiting: 0 };
  const wrong = trouble({ name: 'languages', log, now });
  // Some instances not answering
  const missing = trouble({ name: 'languages', log, now });
  let lastOk = 0;
  let intent = null;
  let seeding = new Set();

  /** Bazarr's profiles, languages and assignments; the download client's files (their inodes). */
  async function refresh() {
    const [profiles, list, assigned] = await Promise.all([bazarr.profiles(), bazarr.languages(), bazarr.assigned()]);
    intent = { profiles: new Map(profiles.map((p) => [p.profileId, p])), lang: languages(list), assigned };
    seeding = new Set();
    const dc = client();
    if (dc) {
      for (const t of await dc.torrents()) {
        for (const f of t.files ?? []) {
          try {
            seeding.add(inode(statSync(join(t.folder, f.name))));
          } catch {
            // Not on disk (or not mounted here): nothing to compare
          }
        }
      }
    }
  }

  /** What one file keeps, and the remux when something goes. Resolves to what happened: a word, for the counts. */
  async function handle(f) {
    const kind = EXTENSIONS[extname(f.path).toLowerCase()];
    if (!kind) return 'other';
    let st;
    try {
      if (lstatSync(f.path).isSymbolicLink()) return 'other';
      st = statSync(f.path);
    } catch {
      return 'missing';
    }
    const key = statKey(st);
    if (state.done[f.path] === key) return 'done';
    if (state.failed[f.path]?.key === key) return 'failed';
    const { wanted } = profileOf(f);
    // No profile (or Bazarr doesn't know it yet): no intent, nothing done; asked again next pass
    if (!wanted.length) return 'no profile';
    const { code } = intent.lang;
    if (st.nlink > 1 || seeding.has(inode(st))) return 'seeding';
    // Not running as root: only its own files can keep their owner (README.md, "PUID and PGID"); others are left
    if (uid !== 0 && st.uid !== uid) return 'not ours';
    // Janitorr is about to delete it (its Leaving Soon copy): not worth a remux
    if (jellyfinItem(f.path)?.soon) return 'leaving soon';

    const { probe, keep, drop } = await plan(f);
    if (stopped) return 'stopped';
    if (!drop.length) {
      state.done[f.path] = key;
      save();
      return 'kept';
    }
    if (await playing(f)) return 'playing';
    // A failure of the file itself is remembered (not tried again until it changes); one of the machine (no space, a
    // disk error, a permission, a stop) is only tried again at the next pass
    const fail = (why, { permanent = false } = {}) => {
      // Gone meanwhile (Janitorr, an upgrade), or Courierr stopping: nothing failed
      if (!existsSync(f.path)) return 'missing';
      if (stopped) return 'stopped';
      if (!permanent || PASSING.test(why)) {
        log(`${named(f)}: skipped for now (${why}), tried again at the next run`);
        return 'retry';
      }
      state.failed[f.path] = { key, why, reason: plainReason(why), title: f.title, kind: f.kind, ...(f.instance ? { instance: f.instance } : {}), at: new Date(now()).toISOString() };
      save();
      log(`${named(f)}: skipped, left as it was (${why})`);
      journal?.add({ kind: 'tracks', level: 'warn', subject: f.title, text: `${named(f)}: skipped. ${plainReason(why)}` });
      return 'failed';
    };
    try {
      const fs = statfsSync(dirname(f.path));
      if (fs.bavail * fs.bsize < st.size + 2 ** 30) {
        log(`${named(f)}: waits, not enough free space for its copy`);
        return 'no space';
      }
    } catch {
      // Can't tell: ffmpeg says so if it runs out
    }
    const tmp = join(dirname(f.path), `.${basename(f.path)}.courierr.partial~`);
    state.current = tmp;
    save();
    const cleanup = () => {
      try {
        unlinkSync(tmp);
      } catch {
        // Not there
      }
      state.current = null;
    };
    const [cmd, args] = low('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-y', '-i', f.path, ...keep.flatMap((i) => ['-map', `0:${i}`]), '-map_metadata', '0', '-map_chapters', '0', '-c', 'copy', '-max_muxing_queue_size', '9999', '-f', kind, tmp]);
    const r = await run(cmd, args, { signal: abort.signal });
    if (stopped) return cleanup(), 'stopped';
    // A signal (status null) is the machine's; anything else ffmpeg says is about this file
    if (r.status !== 0) return cleanup(), fail(`ffmpeg failed (${r.stderr.trim().split('\n').pop()})`, { permanent: r.status > 0 });
    let after;
    try {
      after = await ffprobe(tmp);
    } catch (error) {
      return cleanup(), fail(`its copy can't be read (${error.message})`);
    }
    if (stopped) return cleanup(), 'stopped';
    let wrong = verifyRemux(probe, after, keep, { code });
    // Shorter than the original: right only if a dropped track was the longest (the kept ones end where the copy does)
    if (wrong?.startsWith('its duration changed')) {
      const end = await keptEnd(f.path, probe, keep);
      if (stopped) return cleanup(), 'stopped';
      wrong = verifyRemux(probe, after, keep, { code, keptEnd: end });
      if (!wrong) log(`${named(f)}: the copy is ${after.format?.duration} s, the original ${probe.format?.duration} s: its longest track was a dropped one (the kept ones end at ${end} s)`);
    }
    if (wrong) return cleanup(), fail(`the copy didn't check out: ${wrong}`, { permanent: true });
    // Changed meanwhile (an upgrade, a rename): the copy is of an old file
    let now_;
    try {
      now_ = statSync(f.path);
    } catch {
      return cleanup(), 'missing';
    }
    if (statKey(now_) !== key || now_.ino !== st.ino) return cleanup(), 'changed';
    // Someone started it during the copy
    if (await playing(f)) return cleanup(), 'playing';
    if (stopped) return cleanup(), 'stopped';
    try {
      chmodSync(tmp, st.mode & 0o7777);
      if (st.uid !== uid || st.gid !== statSync(tmp).gid) chownSync(tmp, st.uid, st.gid);
      // On the disk before it takes the original's place, and the rename on the disk after
      syncFile(tmp);
      renameSync(tmp, f.path);
      syncFile(dirname(f.path));
    } catch (error) {
      return cleanup(), fail(`it couldn't be replaced (${error.code ?? error.message})`);
    }
    state.current = null;
    const fresh = statSync(f.path);
    const freed = Math.max(0, st.size - fresh.size);
    state.done[f.path] = statKey(fresh);
    delete state.failed[f.path];
    const langs = (type) => [...new Set(drop.filter((d) => d.type === type).map((d) => d.language))];
    const keptLangs = (type) => [...new Set(probe.streams.filter((x) => x.codec_type === type && keep.includes(x.index)).map((x) => code(lang(x)) || 'untagged'))];
    state.files[f.path] = { title: f.title, kind: f.kind, ...(f.instance ? { instance: f.instance } : {}), at: new Date(now()).toISOString(), freed, dropped: { audio: langs('audio'), subtitle: langs('subtitle'), count: drop.length }, kept: { audio: keptLangs('audio'), subtitle: keptLangs('subtitle') } };
    journal?.add({ kind: 'tracks', subject: f.title, text: `${named(f)}: removed ${removedSummary(drop)} (${sayBytes(freed)})` });
    state.trimmed++;
    state.freed += freed;
    if (state.firstPass && !state.firstPass.done) (state.firstPass.trimmed++, (state.firstPass.freed += freed));
    save();
    log(`${named(f)}: removed ${removedSummary(drop)} (${sayBytes(freed)}): ${dropped(drop)}`);
    await afterwards(f).catch((error) => log(`${named(f)}: done, but ${error.message}`));
    return 'trimmed';
  }

  /** The Bazarr profile a file's movie or show has, and its languages (639-2/T); none: no intent. */
  function profileOf(f) {
    const a = intent.assigned;
    // By its id in the instance Bazarr follows (the first of its kind), else by IMDb (movie) or TVDB (show) id: another
    // instance's ids mean nothing to Bazarr
    let pid = f.primary === false ? undefined : f.kind === 'movie' ? a.movies.get(f.id) : a.series.get(f.id);
    if (pid == null) pid = f.kind === 'movie' ? (f.imdb ? a.byImdb?.get(String(f.imdb)) : undefined) : f.tvdb ? a.byTvdb?.get(Number(f.tvdb)) : undefined;
    const profile = pid != null ? intent.profiles.get(pid) : null;
    const wanted = profile ? [...new Set((profile.items ?? []).map((i) => intent.lang.code(i.language)).filter(Boolean))] : [];
    return { profile, wanted };
  }

  /** What a file keeps and drops, as a trim would decide it (check.mjs shows it too): probes it. */
  async function plan(f) {
    const { profile, wanted } = profileOf(f);
    const { code, byName } = intent.lang;
    const probe = await ffprobe(f.path);
    const external = externalLanguages(f.path, { code });
    const original = byName(f.original);
    return { profile, wanted, original, external: [...external], probe, ...chooseStreams(probe, { wanted, original, code, externalWanted: wanted.some((w) => external.has(w)) }) };
  }

  function syncFile(path) {
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /** Where the kept tracks end in the original, from its last packets only (never the whole file); null: can't tell. */
  async function keptEnd(path, probe, keep) {
    const d = Number(probe.format?.duration);
    if (!Number.isFinite(d)) return null;
    for (const back of [120, 900]) {
      const from = Math.max(0, d - back);
      const [cmd, args] = low('ffprobe', ['-v', 'error', '-read_intervals', `${from}%`, '-show_entries', 'packet=stream_index,pts_time,duration_time', '-of', 'json', path]);
      const r = await run(cmd, args, { signal: abort.signal });
      if (r.status !== 0) return null;
      let end;
      try {
        end = keptEndFrom(JSON.parse(r.stdout), keep, probe.format?.start_time);
      } catch {
        return null;
      }
      if (end !== null) return end;
      if (from === 0) return null;
    }
    return null;
  }

  async function ffprobe(path) {
    const [cmd, args] = low('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path]);
    const r = await run(cmd, args, { signal: abort.signal });
    if (r.status !== 0) throw new Error(`ffprobe: ${r.stderr.trim().split('\n').pop() || r.status}`);
    return JSON.parse(r.stdout);
  }

  /** The instance that has it (Radarr/Sonarr) rescans it, Jellyfin re-reads the item (its streams). */
  async function afterwards(f) {
    const app = f.app ?? (f.kind === 'movie' ? radarrs() : sonarrs())[0];
    if (f.kind === 'movie') await app.post('/api/v3/command', { name: 'RescanMovie', movieIds: [f.id] });
    else await app.post('/api/v3/command', { name: 'RescanSeries', seriesId: f.id });
    const item = jellyfinItem(f.path);
    if (item) await jellyfin.post(`/Items/${item.id}/Refresh?MetadataRefreshMode=Default&ImageRefreshMode=None&ReplaceAllMetadata=false&ReplaceAllImages=false`);
    else log(`${named(f)}: not in Jellyfin's library index, not refreshed there`);
  }

  /**
   * Someone is watching the file (or has it paused): replaced now, a seek or a resume would open the new file with the old
   * one's track numbers. It waits for the next pass; so does one Jellyfin can't tell about.
   */
  async function playing(f) {
    try {
      const sessions = (await jellyfin.get('/Sessions')) ?? [];
      if (!sessions.some((x) => x.NowPlayingItem?.Path?.endsWith(tailOf(f.path)))) return false;
      log(`${named(f)}: someone is watching it, left for the next run`);
    } catch (error) {
      log(`${named(f)}: left for the next run, Jellyfin can't say if someone is watching it (${error.message})`);
    }
    return true;
  }

  /** A file by its folder and name: Jellyfin has the folders mounted elsewhere (/media/movies vs /data/movies). */
  function tailOf(path) {
    return `/${basename(dirname(path))}/${basename(path)}`;
  }

  /** Jellyfin's item for a file. */
  function jellyfinItem(path) {
    const found = (library?.all() ?? []).filter((r) => r.path && !r.leaving && r.path.endsWith(tailOf(path)));
    return found.length === 1 ? found[0] : null;
  }

  async function each(files, counts) {
    for (const f of files) {
      if (stopped) return;
      while (urgent.length && !stopped) await nudged();
      let what;
      try {
        what = await handle(f);
      } catch (error) {
        what = 'error';
        log(`languages: "${basename(f.path)}": ${error.message}`);
      }
      counts[what] = (counts[what] ?? 0) + 1;
      progress.at++;
      // Files already done (remembered) take no time: left out of the time left, which is reckoned on bytes
      if (what === 'done') progress.bytes -= f.size ?? 0;
      else progress.bytesDone += f.size ?? 0;
      if (what === 'seeding') progress.waiting++;
      if (what === 'trimmed') await sleep(pauseMs);
    }
  }

  async function nudged() {
    const ids = urgent.shift();
    try {
      await refresh();
      for (const f of await arrFilesOf({ radarrs: radarrs(), sonarrs: sonarrs() }, ids)) {
        if (stopped) return;
        await handle(f).catch((error) => log(`languages: "${basename(f.path)}": ${error.message}`));
      }
    } catch (error) {
      log(`languages: a new import couldn't be looked at (${error.message}); the next pass will`);
    }
  }

  /** The whole library, once. */
  async function pass() {
    await refresh();
    const apps = { radarrs: radarrs(), sonarrs: sonarrs() };
    const { files, failed } = await arrFiles(apps);
    // Every instance failing, or one that may be back in a minute: the pass fails (tried again soon). One that stays
    // away: the others' files are looked at
    if (failed.length === 0) missing.ok();
    else if (failed.length === apps.radarrs.length + apps.sonarrs.length) throw together(failed);
    else if (missing.failed(together(failed, `${failed.map((x) => x.name).join(', ')} couldn't be read (${failed.map((x) => x.error).join('; ')}): ${failed.length > 1 ? 'their' : 'its'} files wait for the next pass`))) throw together(failed);
    if (!state.firstPass) state.firstPass = { started: now(), done: false, trimmed: 0, freed: 0, files: files.length };
    progress = { at: 0, of: files.length, started: now(), bytesDone: 0, bytes: files.reduce((n, f) => n + (f.size ?? 0), 0), waiting: 0 };
    log(`languages: looking at ${files.length} files${state.passes ? '' : ' (the first run: each one is read once, then remembered)'}`);
    const counts = {};
    await each(files, counts);
    if (stopped) return;
    // Forget what isn't in the library any more (only from a whole list: an instance that didn't answer still has its files)
    if (!failed.length) {
      const paths = new Set(files.map((f) => f.path));
      for (const p of Object.keys(state.done)) if (!paths.has(p)) delete state.done[p];
      for (const p of Object.keys(state.failed)) if (!paths.has(p)) delete state.failed[p];
      for (const p of Object.keys(state.files)) if (!paths.has(p)) delete state.files[p];
    }
    state.passes++;
    progress.done = now();
    const said = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');
    // The first run's count covers every file cleaned up since it began (before a restart too): said alongside this
    // run's own, so the log and the message never disagree
    const since = state.firstPass && !state.firstPass.done && state.firstPass.trimmed !== (counts.trimmed ?? 0) ? `; ${state.firstPass.trimmed} cleaned up since the first run began, before a restart too` : '';
    log(`languages: run done (${said || 'nothing'}${since})`);
    if (!state.firstPass.done) {
      const skipped = Object.values(state.failed);
      state.firstPass = { ...state.firstPass, done: true, finished: now(), waiting: counts.seeding ?? 0, failed: skipped.length };
      const fp = state.firstPass;
      const skip = skipped.length === 1 ? `1 file was skipped: ${skipped[0].title}.` : skipped.length ? `${skipped.length} files were skipped, see Library.` : '';
      const wait = fp.waiting ? `${fp.waiting} still seeding will follow.` : '';
      await notify({
        title: fp.trimmed ? `Library cleaned up: ${sayBytes(fp.freed)} freed` : skipped.length ? 'Library checked: nothing removed' : 'Library checked: nothing to remove',
        message: [fp.trimmed ? `Removed unused languages from ${fp.trimmed} file${fp.trimmed > 1 ? 's' : ''}.` : skipped.length ? '' : 'Every file already has only the languages you use.', skip, wait].filter(Boolean).join(' '),
        tag: 'library_tracks',
        group: 'library_upkeep',
        channel: 'Media library',
        icon: 'mdi:content-cut',
        color: '#4caf50',
      }).catch((error) => log(`languages: ${error.message}`));
    }
    save();
  }

  let next = 0;
  let passing = false;
  async function loop() {
    while (!stopped) {
      if (urgent.length) await nudged();
      else if (now() >= next) {
        try {
          passing = true;
          await pass();
          wrong.ok();
          lastOk = now();
          next = now() + (missing.failing() ? missing.retryIn() : PASS_EVERY);
        } catch (error) {
          wrong.failed(error);
          next = now() + wrong.retryIn();
        } finally {
          passing = false;
        }
      } else {
        await new Promise((done) => {
          const t = setTimeout(done, Math.min(next - now(), 60000));
          t.unref?.();
          wake = () => (clearTimeout(t), done());
        });
        wake = null;
      }
    }
  }

  return {
    handle,
    plan,
    pass,
    refresh,
    start() {
      loop().catch((error) => log(`languages: stopped (${error.stack ?? error.message})`));
    },
    stop() {
      stopped = true;
      abort.abort();
      wake?.();
    },
    /** A pass now (the page's System → Tasks); false when one is already running. */
    runNow() {
      if (passing) return false;
      next = 0;
      wake?.();
      return true;
    },
    /** What was trimmed, file by file, and what couldn't be (the page's Library). */
    files: () => ({ trimmed: Object.entries(state.files).map(([path, x]) => ({ path, ...x })), failed: Object.entries(state.failed).map(([path, x]) => ({ path, title: x.title, kind: x.kind, instance: x.instance, at: x.at, why: x.why, reason: x.reason ?? plainReason(x.why ?? '') })) }),
    /** A new import (Jellyfin's ItemAdded payload): its movie's or show's files go first. */
    nudge(p) {
      if (p.ItemType === 'Movie' && p.Provider_tmdb) urgent.push({ tmdb: p.Provider_tmdb });
      else if (p.ItemType === 'Episode' || p.ItemType === 'Series') {
        const show = p.ItemType === 'Series' ? p : library?.get(String(p.SeriesId ?? '').replaceAll('-', '').toLowerCase());
        const tvdb = show?.Provider_tvdb ?? show?.tvdb;
        if (tvdb && !urgent.some((u) => u.tvdb === tvdb)) urgent.push({ tvdb });
      } else return;
      wake?.();
    },
    status: () => ({
      trimmed: state.trimmed,
      freed: state.freed,
      failed: Object.keys(state.failed).length,
      pass: progress.of ? { at: progress.at, of: progress.of, since: new Date(progress.started).toISOString(), running: passing, eta: passing && progress.bytesDone > 0 && progress.bytes > progress.bytesDone ? new Date(now() + ((now() - progress.started) * (progress.bytes - progress.bytesDone)) / progress.bytesDone).toISOString() : null, done: progress.done ? new Date(progress.done).toISOString() : null } : null,
      firstPassDone: !!state.firstPass?.done,
      waiting: progress.waiting ?? 0,
      next: !passing && next ? new Date(next).toISOString() : null,
      lastOk,
      problem: (wrong.problem() ?? missing.problem()) && `Unused languages: ${wrong.problem() ?? missing.problem()}`,
    }),
  };
}
