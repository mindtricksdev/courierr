// Bazarr: its language profiles are the intent for which languages a file keeps (tracks.mjs) and which subtitle
// language Jellyfin prefers (subtitles.mjs). Its address and key: Settings → Connections (or COURIERR__BAZARR__URL and
// COURIERR__BAZARR__APIKEY; without one, Bazarr's own from its mounted config folder: keys.mjs).
import { api } from './api.mjs';

/** `conn()` → { url, key } at each call (null: not set up) → Bazarr's API, with its profiles and items. */
export function bazarrApi({ conn, timeout = 30000 }) {
  const target = () => {
    const c = conn();
    if (!c?.url) throw Object.assign(new Error("Bazarr isn't set up (Settings → Connections)"), { status: 0 });
    if (!c.key) throw Object.assign(new Error('Bazarr: no API key (Settings → Connections, or its config folder mounted at /bazarr)'), { status: 0 });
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
     * The profile each show and movie has: { series: Map(sonarrSeriesId → profileId), movies: Map(radarrId → profileId),
     * byTvdb: Map(tvdbId → profileId), byImdb: Map(imdbId → profileId) }. Bazarr follows one Radarr and one Sonarr:
     * another instance's movie or show (a 4K one) is found by its TVDB or IMDb id instead (Bazarr's movies have no TMDB id).
     */
    async assigned() {
      const [series, movies] = await Promise.all([http.get('/api/series?start=0&length=-1'), http.get('/api/movies?start=0&length=-1')]);
      return {
        series: new Map((series?.data ?? []).map((s) => [s.sonarrSeriesId, s.profileId ?? null])),
        movies: new Map((movies?.data ?? []).map((m) => [m.radarrId, m.profileId ?? null])),
        byTvdb: new Map((series?.data ?? []).filter((s) => s.tvdbId).map((s) => [Number(s.tvdbId), s.profileId ?? null])),
        byImdb: new Map((movies?.data ?? []).filter((m) => m.imdbId).map((m) => [String(m.imdbId), m.profileId ?? null])),
      };
    },
    /** The profile new shows and movies get (its settings: general.serie_default_profile, movie_default_profile). */
    async defaultProfile() {
      const g = (await http.get('/api/system/settings'))?.general ?? {};
      if (g.serie_default_enabled && g.serie_default_profile != null && g.serie_default_profile !== '') return Number(g.serie_default_profile);
      if (g.movie_default_enabled && g.movie_default_profile != null && g.movie_default_profile !== '') return Number(g.movie_default_profile);
      return null;
    },
  };
}
