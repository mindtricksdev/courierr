// Numbers, times and languages as the page says them.

const UNITS = ['MB', 'GB', 'TB'];
const LANGUAGES = new Intl.DisplayNames(['en'], { type: 'language' });

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Bytes: "850 MB", "4.2 GB", "12 GB". */
export function size(bytes) {
  let n = Math.max(0, Number(bytes) || 0) / 1048576;
  if (n > 0 && n < 0.5) return 'under 1 MB';
  let unit = 0;
  const tenths = () => (unit === 0 ? Math.round(n) : Math.round(n * 10) / 10);
  while (unit < UNITS.length - 1 && tenths() >= 1000) {
    n /= 1024;
    unit++;
  }
  // One decimal, only under 100
  return `${tenths() < 100 ? tenths() : Math.round(n)} ${UNITS[unit]}`;
}

/** Seconds: "42 min", "2 h 5 min", "3 days", "a year". */
function duration(seconds) {
  const s = Math.max(0, seconds);
  if (s < 60) return 'under a minute';
  const minutes = Math.round(s / 60);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  const days = Math.round(s / 86400);
  if (days <= 13) return plural(days, 'day');
  if (days < 56) return `${Math.round(days / 7)} weeks`;
  const months = Math.round(days / 30.44);
  if (months < 12) return `${Math.max(2, months)} months`;
  const years = Math.round(days / 365.25);
  return years <= 1 ? 'a year' : `${years} years`;
}

// Of a time as the API gives it (ISO, or nothing yet)
export const ago = (iso) => (iso ? `${duration((Date.now() - Date.parse(iso)) / 1000)} ago` : '');
export const until = (iso) => duration((Date.parse(iso) - Date.now()) / 1000);
export const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A language's name from its code ("rus" → "Russian"). */
export function languageName(code) {
  if (!code || code === 'untagged') return 'untagged';
  try {
    return LANGUAGES.of(code) ?? code;
  } catch {
    return code;
  }
}
