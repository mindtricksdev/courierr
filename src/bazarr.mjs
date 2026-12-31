// Bazarr: its language profiles are the intent for which languages a file keeps (tracks.mjs) and which subtitle
// language Jellyfin prefers (subtitles.mjs). Its address and key: Settings → Connections (or COURIERR__BAZARR__URL and
// COURIERR__BAZARR__APIKEY; without one, Bazarr's own from its mounted config folder: keys.mjs).
import { api } from './api.mjs';

const notReady = (message) => Object.assign(new Error(message), { status: 0 });

/** `conn()` → { url, key } at each call (null: not set up) → Bazarr's API, with its profiles and items. */
export function bazarrApi({ conn, timeout = 30000 }) {
  const target = () => {
    const c = conn();
    if (!c?.url) throw notReady("Bazarr isn't set up (Settings → Connections)");
    if (!c.key) throw notReady('Bazarr: no API key (Settings → Connections, or its config folder mounted at /bazarr)');
    return { base: c.url, key: c.key };
  };
  const http = api('Bazarr', target, { timeout });
  return {
    get: http.get,
    /** Its language profiles: [{ profileId, name, items: [{ language: 'ro', forced, hi }] }]. */
    profiles: async () => (await http.get('/api/system/languages/profiles')) ?? [],
    /** Every language it knows: [{ name, code2, code3 }]. */
    languages: async () => (await http.get('/api/system/languages')) ?? [],
    /**
     * The profile each show and movie has: { series, movies }, each [{ id (its Sonarr's or Radarr's), ref (its TVDB or
     * IMDb id, '' when it has none; Bazarr's movies have no TMDB id), profile (an id, or null) }]. Bazarr follows one
     * Radarr and one Sonarr: `id` is that one's.
     */
    async assigned() {
      const all = async (kind) => (await http.get(`/api/${kind}?start=0&length=-1`))?.data ?? [];
      const [series, movies] = await Promise.all([all('series'), all('movies')]);
      const entry = (id, ref, profileId) => ({ id, ref: String(ref || ''), profile: profileId ?? null });
      return {
        series: series.map((s) => entry(s.sonarrSeriesId, s.tvdbId, s.profileId)),
        movies: movies.map((m) => entry(m.radarrId, m.imdbId, m.profileId)),
      };
    },
    /** The profile new shows and movies get (its settings: general.serie_default_profile, movie_default_profile). */
    async defaultProfile() {
      const general = (await http.get('/api/system/settings'))?.general ?? {};
      for (const kind of ['serie', 'movie']) {
        const profile = general[`${kind}_default_profile`] ?? '';
        if (general[`${kind}_default_enabled`] && profile !== '') return Number(profile);
      }
      return null;
    },
  };
}
