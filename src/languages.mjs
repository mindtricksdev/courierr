// Language codes, made comparable. Files tag their tracks in ISO 639-2, often the bibliographic form (rum, fre, ger,
// chi), sometimes 639-1 (ro) or an IETF tag (ro-RO); Bazarr's profiles say 639-1 (ro, en; pb for Brazilian
// Portuguese); Radarr and Sonarr name a movie's or show's original language in English ("Romanian"); Jellyfin
// speaks ISO 639-2/T (ron), as its /Localization/Cultures says. Everything here becomes 639-2/T: ron, fra, deu, zho.
//
// Bazarr's own language list (/api/system/languages: name, code2, code3) is the table from 639-1 and from names; what
// it doesn't cover (the B forms, Norwegian's and Chinese's variants) is below.

// ISO 639-2/B → /T: the 20 languages whose two forms differ
const B_TO_T = {
  alb: 'sqi',
  arm: 'hye',
  baq: 'eus',
  bur: 'mya',
  chi: 'zho',
  cze: 'ces',
  dut: 'nld',
  fre: 'fra',
  geo: 'kat',
  ger: 'deu',
  gre: 'ell',
  ice: 'isl',
  mac: 'mkd',
  mao: 'mri',
  may: 'msa',
  per: 'fas',
  rum: 'ron',
  slo: 'slk',
  tib: 'bod',
  wel: 'cym',
};
// One language, several codes (a variant's own, one withdrawn): counted as the one Radarr and Sonarr mean
const SAME = {
  nob: 'nor',
  nno: 'nor',
  cmn: 'zho',
  yue: 'zho',
  nan: 'zho',
  zht: 'zho',
  zhs: 'zho',
  pob: 'por',
  spl: 'spa',
  fil: 'tgl',
  scr: 'hrv',
  scc: 'srp',
  mol: 'ron',
  pes: 'fas',
  prs: 'fas',
  arb: 'ara',
  zsm: 'msa',
  ekk: 'est',
  lvs: 'lav',
};
// Bazarr's own 639-1-like codes for variants, and the ones ISO replaced (old files have them)
const CODE2 = { pb: 'por', ea: 'spa', zt: 'zho', ze: 'zho', iw: 'heb', in: 'ind', ji: 'yid', mo: 'ron' };
// Untagged: no language at all, or a code that says so
const NONE = new Set(['', 'und', 'unk', 'mis', 'mul', 'zxx', 'qaa', 'none', 'unknown']);
// Radarr's and Sonarr's names that Bazarr spells differently
const FALLBACK_NAMES = {
  greek: 'ell',
  norwegian: 'nor',
  persian: 'fas',
  chinese: 'zho',
  filipino: 'tgl',
  flemish: 'nld',
  'portuguese brazil': 'por',
  'spanish latino': 'spa',
  romansh: 'roh',
};

const english = new Intl.DisplayNames(['en'], { type: 'language' });

/** A code's name in English, or null when Intl doesn't know it. */
function englishName(code) {
  try {
    return english.of(code) ?? null;
  } catch {
    return null;
  }
}

/** A three-letter code as the tables above have it: 639-2/T, one code per language. */
const oneCode = (code3) => B_TO_T[code3] ?? SAME[code3] ?? code3;

/**
 * `list`: Bazarr's languages ([{ name, code2, code3 }]). Returns { code(tag) → 639-2/T, '' (untagged) or null (not a
 * language code), byName(name) → 639-2/T or null }.
 */
export function languages(list = []) {
  const two = new Map(Object.entries(CODE2));
  const names = new Map();
  for (const { name, code2, code3 } of list) {
    const t = oneCode(code3);
    if (!t) continue;
    if (code2 && !two.has(code2)) two.set(code2.toLowerCase(), t);
    if (name) names.set(name.toLowerCase(), t);
    const inEnglish = code2 && englishName(code2)?.toLowerCase();
    if (inEnglish && !names.has(inEnglish)) names.set(inEnglish, t);
  }

  function code(tag) {
    const t = String(tag ?? '')
      .trim()
      .toLowerCase()
      .replace(/_/g, '-');
    const head = t.split('-')[0];
    if (NONE.has(head)) return '';
    if (head.length === 2) return two.get(head) ?? null;
    if (head.length === 3) return oneCode(head);
    return null;
  }

  function byName(name) {
    const n = String(name ?? '')
      .trim()
      .toLowerCase();
    if (!n || /^(unknown|any|original)$/.test(n)) return null;
    // "Portuguese (Brazil)", "Spanish (Latino)": the language itself
    const plain = n.replace(/\s*\(.*\)$/, '');
    return names.get(n) ?? names.get(plain) ?? FALLBACK_NAMES[plain] ?? null;
  }

  return { code, byName };
}

/** A language's English name from its code ("rus" → "Russian"); "untagged" and unknown codes as they are. */
export function languageName(code) {
  if (!code || code === 'untagged') return 'untagged';
  return englishName(code) ?? code;
}
