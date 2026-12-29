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
     * The profile each show and movie has: { series: Map(sonarrSeriesId → profileId), movies: Map(radarrId →
     * profileId), byTvdb: Map(tvdbId → profileId), byImdb: Map(imdbId → profileId) }. Bazarr follows one Radarr and one
     * Sonarr: another instance's movie or show (a 4K one) is found by its TVDB or IMDb id instead (Bazarr's movies have
     * no TMDB id).
     */
    async assigned() {
      const all = async (kind) => (await http.get(`/api/${kind}?start=0&length=-1`))?.data ?? [];
      const [series, movies] = await Promise.all([all('series'), all('movies')]);
      const byId = (list, id) => new Map(list.map((x) => [id(x), x.profileId ?? null]));
      return {
        series: byId(series, (s) => s.sonarrSeriesId),
        movies: byId(movies, (m) => m.radarrId),
        byTvdb: byId(
          series.filter((s) => s.tvdbId),
          (s) => Number(s.tvdbId),
        ),
        byImdb: byId(
          movies.filter((m) => m.imdbId),
          (m) => String(m.imdbId),
        ),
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
