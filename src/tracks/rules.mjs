// The rules, on ffprobe's JSON: which streams a file keeps, and whether its copy is right.
import { readdirSync } from 'node:fs';
import { basename, dirname, extname } from 'node:path';

const SUBTITLE_FILES = new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt', '.sup', '.idx']);
// The video stream's properties a remux must not change
const VIDEO_SAME = [
  'codec_name',
  'profile',
  'width',
  'height',
  'pix_fmt',
  'level',
  'field_order',
  'color_range',
  'color_space',
  'color_transfer',
  'color_primaries',
  'avg_frame_rate',
];

/** A stream's language tag, as the file has it. */
export const languageTag = (stream) => stream.tags?.language ?? stream.tags?.LANGUAGE ?? '';

/** The languages of the subtitle files next to a video (Bazarr's: "<name>.es.srt", "<name>.es.forced.srt"). */
export function externalLanguages(videoPath, { code, list = readdirSync }) {
  const stem = basename(videoPath, extname(videoPath));
  const found = new Set();
  let names = [];
  try {
    names = list(dirname(videoPath));
  } catch {
    return found;
  }
  for (const name of names) {
    const ext = extname(name);
    if (!name.startsWith(`${stem}.`) || !SUBTITLE_FILES.has(ext.toLowerCase())) continue;
    let isNamed = false;
    for (const part of name.slice(stem.length + 1, -ext.length).split('.')) {
      const language = code(part);
      // After a language "hi" is "hearing impaired", not Hindi ("<name>.en.hi.srt")
      if (!language || (isNamed && part.toLowerCase() === 'hi')) continue;
      found.add(language);
      isNamed = true;
    }
  }
  return found;
}

/**
 * Which streams a file keeps. `probe`: ffprobe's JSON (-show_streams -show_format); `wanted`: the profile's languages
 * (639-2/T); `original`: the original language (639-2/T) or null (unknown: all audio stays); `code`: languages().code;
 * `externalWanted`: a subtitle file next to it (Bazarr's) is in a profile language. Until the file has a subtitle in a
 * profile language (in it, or next to it), every subtitle in it stays. No audio track in the original language, nor an
 * untagged one that may be it: all audio stays (it may be there under a code this doesn't know).
 * Returns { keep: [stream index], drop: [{ index, type, language }], waits (whether subtitles would go too once there's
 * a subtitle file in a profile language next to it) }.
 */
export function chooseStreams(probe, { wanted, original, code, externalWanted = false }) {
  const streams = probe.streams ?? [];
  const profile = new Set(wanted);
  const ofType = (type) => streams.filter((s) => s.codec_type === type);
  // An unknown code (not a language) counts as untagged: kept like one
  const languageOf = (s) => code(languageTag(s)) ?? '';

  const inProfile = ofType('subtitle').some((s) => profile.has(languageOf(s)));
  const allSubtitles = !profile.size || (!inProfile && !externalWanted);
  const keepSubtitle = (s) => profile.has(languageOf(s)) || (languageOf(s) === '' && !inProfile);
  const mayBeOriginal = (s) => ['', original].includes(languageOf(s));
  const keepAudio = (s) => mayBeOriginal(s) || profile.has(languageOf(s));
  // Never a file without audio, nor without its original one
  const allAudio = !profile.size || !original || !ofType('audio').some(mayBeOriginal);

  const keeps = (s) => {
    if (s.codec_type === 'subtitle') return allSubtitles || keepSubtitle(s);
    if (s.codec_type === 'audio') return allAudio || keepAudio(s);
    return true;
  };
  return {
    keep: streams.filter(keeps).map((s) => s.index),
    drop: streams
      .filter((s) => !keeps(s))
      .map((s) => ({ index: s.index, type: s.codec_type, language: languageOf(s) || 'untagged' })),
    waits: profile.size > 0 && allSubtitles && ofType('subtitle').some((s) => !keepSubtitle(s)),
  };
}

/**
 * Whether a remux kept what it should: `before` and `after` ffprobe's JSON, `keep` the indexes kept. A file's duration
 * is its longest track's: when the copy is shorter than the original, it's still right if it's as long as the kept
 * tracks are in the original (`keptEnd`, in seconds from the file's start: keptEndFrom()), within 1 s. Returns null
 * when it's right, else what's wrong.
 */
export function verifyRemux(before, after, keep, { code = (x) => x, keptEnd = null } = {}) {
  const wrongDuration = durationChange(Number(before.format?.duration), Number(after.format?.duration), keptEnd);
  if (wrongDuration) return wrongDuration;
  const copied = after.streams ?? [];
  if (copied.length !== keep.length) return `${copied.length} streams instead of ${keep.length}`;
  for (let i = 0; i < keep.length; i++) {
    const original = before.streams.find((s) => s.index === keep[i]);
    const wrong = streamChange(i, original, copied[i], code);
    if (wrong) return wrong;
  }
  return null;
}

/** Whether what verifyRemux() found is a duration (a dropped track may have been the longest: `keptEnd` tells). */
export const isDurationChange = (wrong) => !!wrong?.startsWith('its duration changed');

function durationChange(before, after, keptEnd) {
  const within = (a, b) => Math.abs(a - b) <= 1;
  const known = Number.isFinite(keptEnd);
  if (within(before, after) || (known && within(keptEnd, after))) return null;
  return `its duration changed (${before} s → ${after} s${known ? `; its kept tracks end at ${keptEnd} s` : ''})`;
}

/** What's wrong with one stream of the copy (`b`) against the one it was copied from (`a`), or null. */
function streamChange(i, a, b, code) {
  const type = a?.codec_type;
  if (!a || type !== b.codec_type || (a.codec_name ?? '') !== (b.codec_name ?? ''))
    return `stream ${i} is ${b.codec_type} ${b.codec_name}, not ${type} ${a?.codec_name}`;
  if (type === 'audio' && a.channels !== b.channels)
    return `audio stream ${i} has ${b.channels} channels, not ${a.channels}`;
  const languageOf = (s) => code(languageTag(s)) ?? '';
  if ((type === 'audio' || type === 'subtitle') && languageOf(a) !== languageOf(b))
    return `stream ${i} is in ${languageTag(b) || 'no language'}, not ${languageTag(a)}`;
  // (a cover is a video stream too)
  return type === 'video' && !a.disposition?.attached_pic ? videoChange(a, b) : null;
}

function videoChange(a, b) {
  const changed = VIDEO_SAME.find((k) => (a[k] ?? null) !== (b[k] ?? null));
  if (changed) return `the video's ${changed} changed (${a[changed]} → ${b[changed]})`;
  const sideData = (s) => {
    const types = (s.side_data_list ?? []).map((x) => x.side_data_type);
    return types.sort().join(',');
  };
  if (sideData(a) === sideData(b)) return null;
  return `the video's side data changed (${sideData(a) || 'none'} → ${sideData(b) || 'none'})`;
}

/**
 * Where the kept tracks end in the original: ffprobe's packets (JSON, -show_entries packet=stream_index,pts_time,
 * duration_time) read near the end; `start`: the file's start time. The latest end of a kept stream's packet, in
 * seconds from the start, or null when no kept stream has a packet there (it can't be told).
 */
export function keptEndFrom(packets, keep, start = 0) {
  const ends = (packets?.packets ?? [])
    .filter((p) => keep.includes(Number(p.stream_index)))
    .map((p) => Number(p.pts_time) + (Number(p.duration_time) || 0))
    .filter(Number.isFinite);
  if (!ends.length) return null;
  const end = ends.reduce((a, b) => Math.max(a, b));
  return Math.round((end - (Number(start) || 0)) * 1000) / 1000;
}
