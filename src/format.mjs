// Numbers as people say them: sizes ("12 GB", "4.2 GB", "850 MB") and durations ("2 hours 5 minutes", "3 days", "2
// weeks", "11 months", "a year"). Every size and duration in Courierr's messages and events' text comes from here.

const UNITS = ['MB', 'GB', 'TB', 'PB'];
const MB = 1048576;

/** A number with one decimal only when it isn't .0 and it's under 100: 4.2, 12, 850. */
const say = (n) => {
  const tenth = Math.round(n * 10) / 10;
  return tenth < 100 && !Number.isInteger(tenth) ? String(tenth) : String(Math.round(n));
};

/**
 * Bytes (binary units, as Jellyfin and the arrs count them): "0 MB", "850 MB", "1 GB", "4.2 GB", "12 GB", "1.3 TB".
 * Whole MB below a gigabyte; a unit up once the number would read 1000 or more ("1000 MB" reads "1 GB").
 */
export function size(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b > 0 && b < MB / 2) return 'under 1 MB';
  let n = b / MB;
  let u = 0;
  const shown = () => (u === 0 ? Math.round(n) : Math.round(n * 10) / 10);
  while (u < UNITS.length - 1 && shown() >= 1000) {
    n /= 1024;
    u++;
  }
  return `${u === 0 ? Math.round(n) : say(n)} ${UNITS[u]}`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Seconds in the natural unit: under a minute; 42 minutes; 2 hours, 2 hours 5 minutes (under a day); then rounded to
 * one unit: 1 to 13 days, 2 to 7 weeks (under 8 weeks), 2 to 11 months, then "a year", "2 years".
 */
export function duration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  if (s < 60) return 'under a minute';
  const minutes = Math.round(s / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  if (minutes < 24 * 60) {
    const hours = plural(Math.floor(minutes / 60), 'hour');
    return minutes % 60 ? `${hours} ${plural(minutes % 60, 'minute')}` : hours;
  }
  const days = Math.max(1, Math.round(s / 86400));
  if (days <= 13) return plural(days, 'day');
  if (days < 56) return plural(Math.round(days / 7), 'week');
  const months = Math.round(days / 30.4375);
  if (months < 12) return plural(Math.max(2, months), 'month');
  const years = Math.max(1, Math.round(days / 365.25));
  return years === 1 ? 'a year' : `${years} years`;
}

/** How long ago, from seconds: "under a minute ago", "3 minutes ago", "2 days ago". */
export const ago = (seconds) => `${duration(seconds)} ago`;
