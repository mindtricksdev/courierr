// ffmpeg and ffprobe, at the lowest CPU and disk priority.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { keptEndFrom } from './rules.mjs';

/** Runs a command: resolves { status, stdout, stderr } (stdout whole, stderr's tail). */
export function exec(command, args, { signal } = {}) {
  return new Promise((done) => {
    // Stopped: killed outright (its unfinished copy is thrown away anyway), so a stop never waits on ffmpeg
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    const out = [];
    let err = '';
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => (err = (err + chunk).slice(-4000)));
    child.on('error', (error) => done({ status: -1, stdout: '', stderr: error.message }));
    child.on('close', (status) => done({ status, stdout: Buffer.concat(out).toString(), stderr: err }));
  });
}

/**
 * What a command starts with for the lowest CPU priority and the lowest best-effort disk priority, when the tools are
 * there (busybox has both). Not the idle disk class: on a busy disk an idle reader can wait for minutes, and a
 * container stop can't end until it does.
 */
const LOW_PRIORITY = [
  ...(isInstalled('nice') || isInstalled('ionice') ? ['nice', '-n', '19'] : []),
  ...(isInstalled('ionice') ? ['ionice', '-c', '2', '-n', '7'] : []),
];

function isInstalled(tool) {
  return existsSync(`/bin/${tool}`) || existsSync(`/usr/bin/${tool}`);
}

/**
 * A stream's flags ("default+forced", "0": none) as ffmpeg's -disposition takes them. Always given: by itself ffmpeg
 * marks the first track of a kind as the default one when none is.
 */
function flagsOf(stream) {
  const set = Object.entries(stream?.disposition ?? {}).filter(([, on]) => on);
  return set.map(([name]) => name).join('+') || '0';
}

/** What went wrong, from a command's stderr: its last line. */
export const lastLine = (stderr) => stderr.trim().split('\n').pop();

/** { run (exec, or the tests'), signal (ends a running one) } → { probe(path), remux(from, to, …), keptEnd(…) }. */
export function videoTools({ run, signal }) {
  function low(command, args) {
    const [first, ...rest] = [...LOW_PRIORITY, command, ...args];
    return run(first, rest, { signal });
  }

  /** ffprobe's JSON for a file: its streams, chapters and format. */
  async function probe(path) {
    const args = ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_chapters', '-show_format', path];
    const r = await low('ffprobe', args);
    if (r.status !== 0) throw new Error(`ffprobe: ${lastLine(r.stderr) || r.status}`);
    return JSON.parse(r.stdout);
  }

  /**
   * Copies the streams of `keep` (their indexes), the chapters and the metadata, as they are: run()'s result. `probed`:
   * probe()'s of the original.
   */
  function remux(from, to, { keep, format, probed }) {
    return low('ffmpeg', [
      ...['-nostdin', '-hide_banner', '-v', 'error', '-y'],
      ...['-i', from],
      ...keep.flatMap((i) => ['-map', `0:${i}`]),
      ...['-map_metadata', '0', '-map_chapters', '0'],
      ...['-c', 'copy', '-max_muxing_queue_size', '9999'],
      ...keep.flatMap((i, n) => [`-disposition:${n}`, flagsOf(probed.streams.find((s) => s.index === i))]),
      ...['-f', format, to],
    ]);
  }

  /** Where the kept tracks end in the original, from its last packets only (never the whole file); null: can't tell. */
  async function keptEnd(path, probed, keep) {
    const duration = Number(probed.format?.duration);
    if (!Number.isFinite(duration)) return null;
    for (const seconds of [120, 900]) {
      const from = Math.max(0, duration - seconds);
      const r = await low('ffprobe', [
        ...['-v', 'error', '-read_intervals', `${from}%`],
        ...['-show_entries', 'packet=stream_index,pts_time,duration_time', '-of', 'json', path],
      ]);
      if (r.status !== 0) return null;
      let end;
      try {
        end = keptEndFrom(JSON.parse(r.stdout), keep, probed.format?.start_time);
      } catch {
        return null;
      }
      if (end !== null) return end;
      if (from === 0) return null;
    }
    return null;
  }

  return { probe, remux, keptEnd };
}
