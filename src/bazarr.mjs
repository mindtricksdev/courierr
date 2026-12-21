// Bazarr: its language profiles are the intent for which languages a file keeps (tracks.mjs) and which subtitle
// language Jellyfin prefers (subtitles.mjs). Its address and key: Settings → Connections (or COURIERR__BAZARR__URL and
// COURIERR__BAZARR__APIKEY); without a key, it's read from Bazarr's own config.yaml (mounted read-only at /bazarr, the
// folder that holds it, so a new key is followed) at every call.
import { readFileSync } from 'node:fs';
import { api } from './api.mjs';

/** Bazarr's own key from its config.yaml: the `apikey` of its `auth:` section. */
export function keyFromConfig(text) {
  let inAuth = false;
  for (const line of String(text).split('\n')) {
    if (/^\S/.test(line)) inAuth = /^auth:\s*$/.test(line);
    else if (inAuth) {
      const m = line.match(/^\s+apikey:\s*['"]?([^'"\s]*)['"]?\s*$/);
      if (m) return m[1] || null;
    }
  }
  return null;
}

/**
 * { url, key (or null: read from `configFile`), configFile }, or `conn()` giving { url, key } at each call (null: not set
 * up) → Bazarr's API, with its profiles and items.
 */
export function bazarrApi({ url, key = null, conn = null, configFile = '/bazarr/config.yaml', timeout = 30000 }) {
  const target = () => {
    const c = conn ? conn() : { url, key };
    if (!c?.url) throw Object.assign(new Error("Bazarr isn't set up (Settings → Connections)"), { status: 0 });
    let k = c.key;
    if (!k) {
      try {
        k = keyFromConfig(readFileSync(configFile, 'utf8'));
      } catch {
        k = null;
      }
    }
    if (!k) throw Object.assign(new Error(`Bazarr: no API key (Settings → Connections, or its config.yaml mounted at ${configFile})`), { status: 0 });
    return { base: c.url, key: k };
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
