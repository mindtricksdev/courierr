// Jellyfin's subtitle preference follows Bazarr (SET_JELLYFIN_SUBTITLES=true): every Jellyfin user's preferred
// subtitle language is the first language of Bazarr's default profile (the one new shows and movies get), in the code
// Jellyfin itself uses (its /Localization/Cultures: ron for Romanian, as it tags the streams it reads). Each user's
// subtitle mode stays as they have it (only an unset one becomes Smart: subtitles when the audio isn't their
// language). Set when the profile's language changes and for a user who's new; a user who picks another language
// afterwards is left alone. Checked every 10 minutes; /config/subtitles.json remembers the language and the users done.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

const EVERY = 10 * 60000;

/** Jellyfin's code for a Bazarr language (639-1, e.g. ro), from its cultures; null if it has none. */
export function jellyfinCode(cultures, code2) {
  const c = (cultures ?? []).find((x) => x.TwoLetterISOLanguageName === code2) ?? (cultures ?? []).find((x) => (x.ThreeLetterISOLanguageNames ?? []).includes(code2));
  return c?.ThreeLetterISOLanguageName ?? null;
}

/**
 * Which users to set: all when the language changed, else the new ones; each only if it differs.
 * `users`: Jellyfin's (with Configuration); `done`: { lang, users: [ids] }. Returns [{ id, name, config }].
 */
export function preferenceChanges(users, code, done) {
  const targets = done?.lang === code ? users.filter((u) => !(done.users ?? []).includes(u.Id)) : users;
  return targets
    .filter((u) => u.Configuration && (u.Configuration.SubtitleLanguagePreference !== code || !u.Configuration.SubtitleMode))
    .map((u) => ({ id: u.Id, name: u.Name, config: { ...u.Configuration, SubtitleLanguagePreference: code, SubtitleMode: u.Configuration.SubtitleMode || 'Smart' } }));
}

/** { jellyfin, bazarr, log, file, now }. Returns { run(), start(), stop(), status() }. */
export function subtitlePreference({ jellyfin, bazarr, log, journal = null, file = null, now = () => Date.now() }) {
  let done = null;
  try {
    if (file) done = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet
  }
  let timer = null;
  let lastOk = 0;
  let lastError = null;

  /** `all`: every user again, as if the language had just changed (the page's System → Tasks). */
  async function run({ all = false } = {}) {
    const id = await bazarr.defaultProfile();
    const profile = (await bazarr.profiles()).find((p) => p.profileId === id);
    const first = profile?.items?.[0]?.language;
    if (!first) throw new Error("Bazarr has no default language profile (Settings → Languages → Default profiles)");
    const code = jellyfinCode(await jellyfin.get('/Localization/Cultures'), first.split('-')[0]);
    if (!code) throw new Error(`Jellyfin knows no language "${first}" (Bazarr's profile ${profile.name})`);
    const users = (await jellyfin.get('/Users')) ?? [];
    const changes = preferenceChanges(users, code, all ? null : done);
    for (const c of changes) {
      await jellyfin.post(`/Users/Configuration?userId=${c.id}`, c.config);
      log(`subtitles: ${c.name} now prefers ${code} subtitles (Bazarr's profile ${profile.name}; mode ${c.config.SubtitleMode})`);
      journal?.add({ kind: 'subtitles', subject: c.name, text: `${c.name} now prefers ${code} subtitles in Jellyfin (Bazarr's profile ${profile.name})` });
    }
    done = { lang: code, profile: profile.name, users: users.map((u) => u.Id) };
    if (file) {
      writeFileSync(`${file}.tmp`, JSON.stringify(done));
      renameSync(`${file}.tmp`, file);
    }
    return changes;
  }

  async function tick() {
    try {
      await run();
      lastOk = now();
      if (lastError) log('subtitles: works again');
      lastError = null;
    } catch (error) {
      if (lastError !== error.message) log(`subtitles: ${error.message}`);
      lastError = error.message;
    }
  }

  return {
    run,
    runNow: () => run({ all: true }),
    start() {
      tick();
      timer = setInterval(tick, EVERY);
      timer.unref?.();
    },
    stop: () => clearInterval(timer),
    status: () => ({ language: done?.lang ?? null, users: done?.users?.length ?? 0, lastOk, problem: lastError ? `subtitles: ${lastError}` : null }),
  };
}
