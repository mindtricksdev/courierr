// What Courierr did, for its page: the recent activity (human sentences, kept in /config/journal.json, the last 500)
// and the log (its lines, in memory, the last 1000). Both bounded, so they never grow.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export const KEEP_ACTIVITY = 500;
export const KEEP_LOG = 1000;

/** { file (journal.json or null), now }. Returns { add(entry), list(limit), log(line), lines(filter) }. */
export function journal({ file = null, now = () => Date.now(), keep = KEEP_ACTIVITY, keepLog = KEEP_LOG } = {}) {
  let entries = [];
  try {
    if (file) entries = JSON.parse(readFileSync(file, 'utf8')).slice(-keep);
  } catch {
    // None yet
  }
  const lines = [];
  let timer = null;
  const save = () => {
    timer = null;
    if (!file) return;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(entries));
      renameSync(`${file}.tmp`, file);
    } catch {
      // Kept in memory; the next one tries again
    }
  };
  return {
    /** { kind: tracks | downloads | deletion | subtitles | request | library | courierr, level?: info | warn | error, subject, text }. */
    add(entry) {
      entries.push({ at: new Date(now()).toISOString(), level: 'info', ...entry });
      if (entries.length > keep) entries.splice(0, entries.length - keep);
      // Written at most every 2 s (a library pass can add several a second)
      if (!timer) (timer = setTimeout(save, 2000)), timer.unref?.();
    },
    /** Newest first. */
    list: (limit = 100) => entries.slice(-limit).reverse(),
    flush: () => (clearTimeout(timer), save()),
    /** A log line, kept for the page's System → Logs. */
    log(line) {
      lines.push({ at: new Date(now()).toISOString(), level: /\b(failed|couldn't|can't|error|not ok|refus)/i.test(line) ? 'warn' : 'info', text: line });
      if (lines.length > keepLog) lines.splice(0, lines.length - keepLog);
    },
    /** Newest first, those whose text has `filter` (any case). */
    lines: (filter = '', limit = 500) => {
      const f = filter.toLowerCase();
      return lines.filter((l) => !f || l.text.toLowerCase().includes(f)).slice(-limit).reverse();
    },
  };
}
