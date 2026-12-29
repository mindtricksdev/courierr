// What Radarr and Sonarr know of what was asked for: which of a season's episodes are there and which are out, and when
// something was released.
import { firstRelease, homeRelease, released } from '../text.mjs';

/** { radarrs(), sonarrs(), library, log, now } → { season(record), releasedText(episodes), movie(tmdb, created) }. */
export function releases({ radarrs, sonarrs, library, log, now }) {
  /** Sonarr's episodes of a season ([] when no Sonarr has the show). Throws when Sonarr doesn't answer. */
  async function episodesOf(show, number) {
    if (!show?.tvdb) return [];
    for (const sonarr of sonarrs()) {
      const [series] = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(show.tvdb)}`)) ?? [];
      if (!series) continue;
      const episodes = (await sonarr.get(`/api/v3/episode?seriesId=${series.id}`)) ?? [];
      return episodes.filter((e) => e.seasonNumber === number);
    }
    return [];
  }

  /**
   * Whether everything released so far of a season can be watched: { ready, have, missing, more (some still to be
   * released), release (when the season came out: text.mjs's fulfilled()) }. `have`: how many episodes Jellyfin has. An
   * episode can arrive before its release time: one that's there counts.
   */
  async function season({ seriesId, season: number }, have) {
    const all = await episodesOf(library.get(seriesId), number);
    const wanted = all.filter((e) => e.hasFile || e.monitored);
    const isOut = (e) => e.airDateUtc && Date.parse(e.airDateUtc) <= now();
    const toCome = wanted.filter((e) => !e.hasFile);
    const missing = toCome.filter(isOut).length;
    // (two episodes in one file are one item in Jellyfin)
    const files = new Set(wanted.filter((e) => e.hasFile).map((e) => e.episodeFileId)).size;
    return {
      ready: have > 0 && !missing && have >= files,
      have,
      missing,
      more: toCome.length > missing,
      release: firstRelease(all),
    };
  }

  /** When a show's episodes of a season were released, in words: Sonarr says the moment, Jellyfin only the day. */
  async function releasedText(list) {
    const [{ seriesId, season: number }] = list;
    const known = await episodesOf(library.get(seriesId), number).catch(() => []);
    const dates = list.map((e) => {
      const theirs = known.find((k) => k.episodeNumber === e.episode);
      return { at: Date.parse(theirs?.airDateUtc), date: theirs?.airDate ?? e.released };
    });
    return released(dates, now());
  }

  /** When a movie can be had at home, as the Radarr that has it says (null: none does, or it doesn't answer). */
  async function movie(tmdb, created) {
    for (const radarr of radarrs()) {
      try {
        const [found] = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(tmdb)}`)) ?? [];
        if (found) return homeRelease(found, created);
      } catch (error) {
        log(`requested: couldn't ask when it was released (${error.message})`);
      }
    }
    return null;
  }

  return { season, releasedText, movie };
}
