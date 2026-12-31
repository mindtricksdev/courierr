// What the trimmer says: in the log, in the page's activity and Library, in the first run's message.
import { basename, extname } from 'node:path';
import { size } from '../format.mjs';

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
const ofType = (drop, type) => drop.filter((d) => d.type === type);

/** A file as people say it: a movie's title, an episode's file name (the show's title is in it). */
export const nameOf = (f) => (f.kind === 'movie' ? f.title : basename(f.path, extname(f.path)));

/** What was removed, in plain words: "40 subtitles, 1 audio track". */
export function removedSummary(drop) {
  const subtitles = ofType(drop, 'subtitle').length;
  const audio = ofType(drop, 'audio').length;
  return [subtitles && plural(subtitles, 'subtitle'), audio && plural(audio, 'audio track')].filter(Boolean).join(', ');
}

/** What was dropped, for the log: "2 audio (rus, ukr), 30 subtitles (ara, …)". */
export function dropped(drop) {
  const languages = (list) => {
    const each = [...new Set(list.map((d) => d.language))];
    return `(${each.slice(0, 8).join(', ')}${each.length > 8 ? ', …' : ''})`;
  };
  const audio = ofType(drop, 'audio');
  const subtitles = ofType(drop, 'subtitle');
  const parts = [];
  if (audio.length) parts.push(`${audio.length} audio ${languages(audio)}`);
  if (subtitles.length) parts.push(`${plural(subtitles.length, 'subtitle')} ${languages(subtitles)}`);
  return parts.join(', ');
}

/** Why a file was skipped, in plain words (the page's Library), from what went wrong. */
export function plainReason(why) {
  if (/cover image/.test(why))
    return "It has a cover image that a new copy wouldn't keep, so the file was left as it was.";
  if (/didn't check out|can't be read/.test(why))
    return "The new copy didn't match the original, so the file was left as it was.";
  if (/couldn't be replaced/.test(why)) return "The file couldn't be replaced, so it was left as it was.";
  return "The file couldn't be copied, so it was left as it was.";
}

/** The page's Library, from tracks.json: what was trimmed and what was skipped, each with its path. */
export function filesView({ files = {}, failed = {} }) {
  return {
    trimmed: Object.entries(files).map(([path, file]) => ({ path, ...file })),
    failed: Object.entries(failed).map(([path, { title, kind, instance, at, why, reason }]) => ({
      path,
      title,
      kind,
      instance,
      at,
      why,
      reason: reason ?? plainReason(why ?? ''),
    })),
  };
}

/** The first run's message: `trimmed` files, `freed` bytes, `waiting` (still seeding), `skipped` ([{ title }]). */
export function firstRunNote({ trimmed, freed, waiting, skipped }) {
  let title = 'Library checked: nothing to remove';
  let done = 'Every file already has only the languages you use.';
  if (trimmed) {
    title = `Library cleaned up: ${size(freed)} freed`;
    done = `Removed unused languages from ${plural(trimmed, 'file')}.`;
  } else if (skipped.length) {
    title = 'Library checked: nothing removed';
    done = '';
  }
  let left = '';
  if (skipped.length === 1) left = `1 file was skipped: ${skipped[0].title}.`;
  else if (skipped.length) left = `${skipped.length} files were skipped, see Library.`;
  const later = waiting ? `${waiting} still seeding will follow.` : '';
  return {
    title,
    message: [done, left, later].filter(Boolean).join(' '),
    tag: 'library_tracks',
    group: 'library_upkeep',
    channel: 'Media library',
    icon: 'mdi:content-cut',
    color: '#4caf50',
  };
}
