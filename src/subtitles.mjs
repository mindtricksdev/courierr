// Jellyfin's subtitles follow Bazarr (the page's feature): every Jellyfin user's preferred subtitle language is the
// first language of Bazarr's default profile (the one new shows and movies get), in the code Jellyfin itself uses (its
// /Localization/Cultures: spa for Spanish, as it tags the streams it reads), and every user's subtitle mode is Smart.
//
// Smart, as Jellyfin's MediaStreamSelector does it: when the audio track it plays is NOT in the preferred subtitle
// language, it turns on a subtitle in that language (an external one first, then one flagged default, then a full one
// before a forced one); when the audio IS in that language, only a forced subtitle in it (or an untagged forced one).
// The audio track is the file's default-flagged one (users' "Play default audio track" is on), else the one in the
// user's preferred audio language: Courierr never sets an audio preference, so the original audio stays first.
//
// The language is set when the profile's first language changes and for each new user (a user who picks another one
// afterwards is left alone); Smart is kept for everyone, checked every 10 minutes. /config/subtitles.json remembers
// the language and the users done.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { languages, languageName } from './languages.mjs';
import { rounds } from './trouble.mjs';

const EVERY = 10 * 60000;

/**
 * Jellyfin's code for a Bazarr language (es, or a variant of Bazarr's own: pb, zt), from its cultures; null if it has
 * none. `code`: languages().code (Bazarr's list), which knows Bazarr's variants.
 */
export function jellyfinCode(cultures, bazarrCode, code = (x) => x) {
  const list = cultures ?? [];
  const two = String(bazarrCode ?? '')
    .toLowerCase()
    .split('-')[0];
  const three = code(bazarrCode);
  const c =
    list.find((x) => x.TwoLetterISOLanguageName === two) ??
    list.find((x) => three && (x.ThreeLetterISOLanguageNames ?? [x.ThreeLetterISOLanguageName]).includes(three));
  return c?.ThreeLetterISOLanguageName ?? null;
}

export const MODE = 'Smart';

/**
 * Which users to change: the language for all of them when it changed, else for the new ones; Smart for anyone not on
 * it. `users`: Jellyfin's (with Configuration); `done`: { lang, users: [ids] }. Returns [{ id, name, config }].
 */
export function preferenceChanges(users, code, done) {
  const fresh = (u) => done?.lang !== code || !(done.users ?? []).includes(u.Id);
  const out = [];
  for (const u of users) {
    if (!u.Configuration) continue;
    const lang = fresh(u) ? code : u.Configuration.SubtitleLanguagePreference;
    if (lang === u.Configuration.SubtitleLanguagePreference && u.Configuration.SubtitleMode === MODE) continue;
    out.push({
      id: u.Id,
      name: u.Name,
      config: { ...u.Configuration, SubtitleLanguagePreference: lang, SubtitleMode: MODE },
    });
  }
  return out;
}

/** { jellyfin, bazarr, log, file, now }. Returns { run(), start(), stop(), status() }. */
export function subtitlePreference({ jellyfin, bazarr, log, journal = null, file = null, now = () => Date.now() }) {
  let done = null;
  try {
    if (file) done = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet
  }

  /** `all`: every user again, as if the language had just changed (the page's System → Tasks). */
  async function run({ all = false } = {}) {
    const id = await bazarr.defaultProfile();
    const profile = (await bazarr.profiles()).find((p) => p.profileId === id);
    const first = profile?.items?.[0]?.language;
    if (!first) throw new Error('Bazarr has no default language profile (Settings → Languages → Default profiles)');
    const code = jellyfinCode(
      await jellyfin.get('/Localization/Cultures'),
      first,
      languages(await bazarr.languages()).code,
    );
    if (!code) throw new Error(`Jellyfin knows no language "${first}" (Bazarr's profile ${profile.name})`);
    const users = (await jellyfin.get('/Users')) ?? [];
    const changes = preferenceChanges(users, code, all ? null : done);
    for (const { id: userId, name, config } of changes) {
      await jellyfin.post(`/Users/Configuration?userId=${userId}`, config);
      const lang = config.SubtitleLanguagePreference;
      log(`subtitles: ${name}: ${lang || 'no'} subtitles, mode Smart (Bazarr's profile ${profile.name})`);
      const which = lang ? languageName(lang) : 'no';
      journal?.add({
        kind: 'subtitles',
        subject: name,
        text: `${name}: ${which} subtitles when the audio is in another language`,
      });
    }
    done = { lang: code, profile: profile.name, users: users.map((u) => u.Id) };
    if (file) saveJson(file, done);
    return changes;
  }

  const job = rounds({ name: 'subtitles', run: () => run(), every: EVERY, log, now });
  return {
    run,
    runNow: () => run({ all: true }),
    start: job.start,
    stop: job.stop,
    status: () => ({
      language: done?.lang ?? null,
      users: done?.users?.length ?? 0,
      lastOk: job.lastOk(),
      problem: job.problem() && `subtitles: ${job.problem()}`,
    }),
  };
}
