// What Courierr did, for its page: the recent activity (human sentences, kept in /config/journal.json, the last 500)
// and the log (its lines, in memory, the last 1000, and in /config/logs/courierr.txt, rotated at 1 MB into
// courierr.0.txt … courierr.4.txt like the *arr apps' log files). All bounded, so they never grow.
import { readFileSync, renameSync, appendFileSync, statSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './files.mjs';

export const KEEP_ACTIVITY = 500;
export const KEEP_LOG = 1000;
const SAVE_AFTER = 2000;
export const LOG_BYTES = 1024 * 1024;
export const LOG_FILES = 5;

/**
 * { file (journal.json or null), logDir (the log files' folder or null), now }. Returns { add(entry), list(limit),
 * log(line), lines(filter, limit), flush() }.
 */
export function journal({
  file = null,
  logDir = null,
  now = () => Date.now(),
  keep = KEEP_ACTIVITY,
  keepLog = KEEP_LOG,
  logBytes = LOG_BYTES,
} = {}) {
  let logFile = logDir ? join(logDir, 'courierr.txt') : null;
  try {
    if (logFile) mkdirSync(logDir, { recursive: true });
  } catch {
    // Not ours to write: the page alone has the log
    logFile = null;
  }

  /** courierr.txt → courierr.0.txt, .0 → .1, …; the oldest goes. */
  function rotate() {
    const old = (n) => join(logDir, `courierr.${n}.txt`);
    if (existsSync(old(LOG_FILES - 1))) unlinkSync(old(LOG_FILES - 1));
    for (let n = LOG_FILES - 2; n >= 0; n--) if (existsSync(old(n))) renameSync(old(n), old(n + 1));
    renameSync(logFile, old(0));
  }

  let entries = [];
  try {
    if (file) entries = JSON.parse(readFileSync(file, 'utf8')).slice(-keep);
  } catch {
    // None yet
  }
  const lines = [];
  let timer = null;

  function save() {
    timer = null;
    if (!file) return;
    try {
      saveJson(file, entries);
    } catch {
      // Kept in memory; the next one tries again
    }
  }

  return {
    /**
     * { kind: tracks | downloads | deletion | subtitles | request | library | courierr, level?: info | warn | error,
     * subject, text }.
     */
    add(entry) {
      entries.push({ at: new Date(now()).toISOString(), level: 'info', ...entry });
      if (entries.length > keep) entries.splice(0, entries.length - keep);
      // Written at most every 2 s (a library pass can add several a second)
      timer ??= setTimeout(save, SAVE_AFTER).unref();
    },
    /** Newest first. */
    list: (limit = 100) => entries.slice(-limit).reverse(),
    /** Writes the activity now (a stop). */
    flush() {
      clearTimeout(timer);
      save();
    },
    /** A log line, kept for the page's System → Logs. */
    log(line) {
      const entry = {
        at: new Date(now()).toISOString(),
        level: /\b(failed|couldn't|can't|error|not ok|refus)/i.test(line) ? 'warn' : 'info',
        text: line,
      };
      lines.push(entry);
      if (lines.length > keepLog) lines.splice(0, lines.length - keepLog);
      if (!logFile) return;
      try {
        appendFileSync(logFile, `${entry.at}|${entry.level === 'warn' ? 'Warn' : 'Info'}|${line}\n`);
        if (statSync(logFile).size > logBytes) rotate();
      } catch {
        // The page still has it
      }
    },
    /** Newest first, those whose text has `filter` (any case). */
    lines: (filter = '', limit = 500) => {
      const f = filter.toLowerCase();
      return lines
        .filter((l) => !f || l.text.toLowerCase().includes(f))
        .slice(-limit)
        .reverse();
    },
  };
}
