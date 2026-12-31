// What someone asked for, told once, as they live it: a movie when it arrives; a show once when the season they asked
// for is there (every episode released so far), then each new episode as it arrives, with when it was released. Each
// with the WhatsApp text for them. Seerr's own "available" comes minutes later (a show's only with the season's last
// episode, seerr.mjs): said already by then, it isn't told again.
//
// Which request a season belongs to is Seerr's to say, which of its episodes are released Sonarr's, what can be watched
// Jellyfin's. A 4K request is left to Seerr's own event: what arrives doesn't say which of the two copies it is.
//
// What was told is kept in /config/requested.json: { since (when Courierr began to keep track), allSince (when it began
// to note what Seerr's own event told too: with 3.16), told: { "<request>:<season>": { request, seriesId, season,
// known (the episodes that arrived), last (when one did), told (when the season was; null: not yet) } } }; a movie's is
// "<request>:movie": { request, last, told }, and that of a request Seerr's own event told, nothing of it having arrived
// here yet, "<request>:event" (what arrives later is no news).
//
// This file: what arrived, whose request it is and whether it's told. In requested/: what Radarr and Sonarr know of it
// (releases.mjs) and the messages (messages.mjs).
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { episodesNote, movieNote, seasonsNote } from './requested/messages.mjs';
import { releases } from './requested/releases.mjs';
import { REQUEST } from './seerr/payload.mjs';

/** Some episodes never come: a season is told with what's there once nothing arrived for this long. */
const ENOUGH = 6 * 3600000;
/**
 * In one it wasn't keeping track of, an episode is news when it was released less than this ago, else it's another copy
 * of it.
 */
const NEWS = 30 * 86400000;
/** Seerr can see the same file arrive before Courierr does: completed less than this ago, a request is always news. */
const JUST_DONE = 15 * 60000;
/** How long after the last arrival Seerr can still notice that it's all there (its full scan is daily). */
const NOTICED = 2 * 86400000;
/** What was told is forgotten this long after its last arrival. */
const KEPT = 400 * 86400000;

/**
 * { seerr (api), radarrs(), sonarrs(), library, notify, log, publicUrl(), jellyfinUrl(), file, now } →
 * { arrived(records) → the ids of those it tells (or will) itself, check() (what still waits), finished(request id) →
 *   whether it's told here (Seerr says it's all there), startOver() (another Seerr: nothing of what was told is its),
 *   releasedText(episodes) (when they were, in words) }.
 */
export function requestedItems({
  seerr,
  radarrs = () => [],
  sonarrs,
  library,
  notify,
  log,
  publicUrl = () => '',
  jellyfinUrl = () => '',
  file = null,
  now = () => Date.now(),
}) {
  let since = now();
  let allSince = since;
  let state = {};
  try {
    if (file) ({ since, allSince, told: state } = load(JSON.parse(readFileSync(file, 'utf8'))));
  } catch {
    // None yet: it keeps track from now on
    save();
  }
  const known = releases({ radarrs, sonarrs, library, log, now });
  // One at a time: an arrival, the check and Seerr's event look at the same seasons
  let last = Promise.resolve();
  function inTurn(fn) {
    last = last.then(fn, fn);
    return last;
  }

  /** The file's; before 3.16 it had no `since`: from the first arrival in it. */
  function load(saved) {
    if (saved.told) return { allSince: saved.since, ...saved };
    const since = Math.min(now(), ...Object.values(saved).map((rec) => rec.last));
    return { since, allSince: now(), told: saved };
  }

  function save() {
    for (const [key, rec] of Object.entries(state)) if (now() - rec.last > KEPT) delete state[key];
    if (!file) return;
    try {
      saveJson(file, { since, allSince, told: state });
    } catch (error) {
      log(`requested: couldn't keep what was told (${error.message})`);
    }
  }

  // ---- what Jellyfin and Seerr have

  /** The episodes of a season that can be watched (not those a plugin lists as missing: they have no path). */
  const episodesHere = (seriesId, season) =>
    library
      .all()
      .filter((r) => r.type === 'Episode' && r.path && !r.leaving && r.seriesId === seriesId && r.season === season);

  /** A season's page in Jellyfin, or the show's when it has none. */
  const seasonPage = (show, season) =>
    library.all().find((r) => r.type === 'Season' && r.seriesId === show?.id && r.season === season) ?? show;

  /** The requests for a movie or a show ('movie' | 'tv'), newest first. */
  async function requestsFor(kind, tmdb) {
    const media = await seerr.get(`/api/v1/${kind}/${encodeURIComponent(tmdb)}`);
    const requests = media?.mediaInfo?.requests ?? [];
    return requests.filter((r) => r.status !== REQUEST.DECLINED && !r.is4k).sort((a, b) => b.id - a.id);
  }

  /** Made before Courierr kept track: some of it may have been there already. */
  const isOlder = (request) => Date.parse(request.createdAt) < since;

  /**
   * Whether it was all there before what arrived now, so that's another copy. If Courierr never told it and would know,
   * it came unseen (Courierr was off): news for a while.
   */
  function wasDone(request) {
    const done = Date.parse(request.updatedAt);
    const wouldKnow = !isOlder(request) && done >= allSince;
    return request.status === REQUEST.COMPLETED && !(now() - done < (wouldKnow ? NEWS : JUST_DONE));
  }

  const isToldByEvent = (request) => `${request.id}:event` in state;

  /** Who asked: { to (their email or name in Seerr), name, created }. */
  async function asker(id) {
    const request = await seerr.get(`/api/v1/request/${id}`);
    const by = request?.requestedBy ?? {};
    return {
      to: by.email || by.displayName || by.username,
      name: by.displayName || by.username || by.email,
      created: Date.parse(request?.createdAt),
    };
  }

  // ---- telling

  const urls = () => ({ seerrUrl: publicUrl(), jellyfinUrl: jellyfinUrl() });

  /** The seasons of one request that are there: [{ rec, look (releases.mjs's season()) }]. */
  async function tellSeasons(list) {
    const recs = list.map((x) => x.rec);
    const [rec] = recs;
    const show = library.get(rec.seriesId);
    const who = await asker(rec.request);
    // Saved first: a crash mid-way never tells it twice
    for (const r of recs) r.told = now();
    save();
    await notify(
      seasonsNote({
        name: show?.name ?? rec.series ?? '',
        show,
        seasons: recs.map((r) => r.season),
        looks: list.map((x) => x.look),
        who,
        arrived: Math.max(...recs.map((r) => r.last)),
        page: recs.length > 1 ? show : seasonPage(show, rec.season),
        ...urls(),
        now: now(),
      }),
    );
  }

  async function tellMovie(movie, request) {
    const who = await asker(request.id);
    const release = await known.movie(movie.tmdb, who.created);
    state[`${request.id}:movie`] = { request: request.id, last: now(), told: now() };
    save();
    await notify(movieNote({ movie, who, release, ...urls(), now: now() }));
  }

  async function tellEpisodes(rec, fresh) {
    const episodes = fresh.toSorted((a, b) => a.episode - b.episode);
    const show = library.get(rec.seriesId);
    const who = await asker(rec.request);
    const when = await known.releasedText(episodes);
    save();
    await notify(
      episodesNote({
        name: show?.name ?? rec.series ?? '',
        show,
        episodes,
        who,
        when,
        page: seasonPage(show, rec.season),
        ...urls(),
      }),
    );
  }

  /**
   * The seasons that wait and are there now, told: a request's together. `all`: this request's alone, whatever Sonarr
   * says. One that can't be told now keeps none of the others (then it throws); one deleted in Seerr is forgotten.
   */
  async function settle(all = null) {
    const waiting = Object.values(state).filter((rec) => !rec.told && (!all || rec.request === all));
    const ready = [];
    for (const rec of waiting) {
      const have = episodesHere(rec.seriesId, rec.season).length;
      const look = await known.season(rec, have).catch((error) => {
        log(`requested: ${error.message}`);
        return { ready: false, have, missing: 0, more: false };
      });
      if (all && have) ready.push({ rec, look: { ...look, missing: 0 } });
      if (!all && (look.ready || (have && now() - rec.last > ENOUGH))) ready.push({ rec, look });
    }
    let failure = null;
    for (const [request, list] of Map.groupBy(ready, (x) => x.rec.request)) {
      try {
        await tellSeasons(list);
      } catch (error) {
        if (error.status === 404) forget(request);
        else failure = error;
      }
    }
    if (failure) throw failure;
  }

  function forget(request) {
    log(`requested: request ${request} isn't in Seerr any more: forgotten`);
    for (const [key, rec] of Object.entries(state)) if (rec.request === request) delete state[key];
    save();
  }

  // ---- what arrived

  /** A movie that arrived: whether it's told here. A better copy of one that was there already is no news. */
  async function takeMovie(movie) {
    if (!movie.tmdb) return false;
    const [request] = await requestsFor('movie', movie.tmdb);
    if (!request) return false;
    if (state[`${request.id}:movie`] || isToldByEvent(request)) return true;
    // Done before Courierr kept track: told as any other
    if (wasDone(request)) return false;
    await tellMovie(movie, request);
    return true;
  }

  /**
   * What arrived of a season someone asked for, noted: { rec, fresh (the episodes it didn't have) }; null when it's not
   * for here to tell.
   */
  function takeSeason({ show, season, records, request }) {
    const key = `${request.id}:${season}`;
    let fresh = records.filter((r) => r.type === 'Episode');
    if (!state[key]) {
      const ids = new Set(fresh.map((r) => r.id));
      const before = episodesHere(show.id, season).filter((r) => !ids.has(r.id));
      // Followed already, before Courierr kept track; or all there once, and this is another copy of it
      const isFollowed = wasDone(request) || (before.length > 0 && isOlder(request));
      const isTold = isToldByEvent(request);
      if (isTold) fresh = [];
      else if (isFollowed) {
        fresh = fresh.filter((r) => now() - Date.parse(r.released) < NEWS);
        if (!fresh.length) return null;
      }
      state[key] = {
        request: request.id,
        seriesId: show.id,
        series: show.name,
        season,
        known: before.map((r) => r.episode),
        last: now(),
        told: isFollowed || isTold ? now() : null,
      };
    }
    const rec = state[key];
    fresh = fresh.filter((r) => !rec.known.includes(r.episode));
    rec.known.push(...fresh.map((r) => r.episode));
    rec.seriesId = show.id;
    rec.last = now();
    return { rec, fresh };
  }

  async function arrived(added) {
    const mine = new Set();
    const real = added.filter((r) => !r.leaving);
    for (const movie of real.filter((r) => r.type === 'Movie')) {
      const isTold = await takeMovie(movie).catch((error) => {
        log(`requested: ${error.message}: told as any other`);
        return false;
      });
      if (isTold) mine.add(movie.id);
    }

    const news = [];
    const parts = real.filter((r) => ['Series', 'Season', 'Episode'].includes(r.type));
    for (const [seriesId, records] of Map.groupBy(parts, (r) => r.seriesId ?? r.id)) {
      const show = library.get(seriesId);
      if (!show?.tmdb) continue;
      const requests = await requestsFor('tv', show.tmdb).catch((error) => {
        log(`requested: ${error.message}: told as any other`);
        return [];
      });
      const numbered = records.filter((r) => r.season != null);
      for (const [season, list] of Map.groupBy(numbered, (r) => r.season)) {
        const request = requests.find((r) => r.seasons?.some((s) => s.seasonNumber === season));
        const taken = request && takeSeason({ show, season, records: list, request });
        if (!taken) continue;
        for (const r of list) mine.add(r.id);
        // The show itself came with it
        mine.add(seriesId);
        if (taken.rec.told && taken.fresh.length) news.push(taken);
      }
    }
    if (!mine.size) return mine;
    save();
    for (const { rec, fresh } of news) {
      try {
        await tellEpisodes(rec, fresh);
      } catch (error) {
        log(`requested: ${error.message}: told as any other`);
        for (const r of fresh) mine.delete(r.id);
      }
    }
    // (what couldn't be told now is tried again: check())
    await settle().catch((error) => log(`requested: ${error.message}`));
    return mine;
  }

  /**
   * Whether all of a request that's there now was told here, from what was told of it. A season that came unseen
   * (Courierr was off, or Seerr didn't answer then) is left to Seerr's event.
   */
  async function isAllTold(id, told) {
    if (told.some((r) => r.season === undefined)) return true;
    const request = await seerr.get(`/api/v1/request/${id}`).catch(() => null);
    const asked = request?.seasons?.map((s) => s.seasonNumber) ?? [];
    if (asked.length && asked.every((n) => told.some((r) => r.season === n))) return true;
    if (request && !isOlder(request)) return false;
    // (one told long ago says nothing about the one that came now)
    return told.some((r) => now() - r.last < NOTICED);
  }

  /** Seerr says a request is all there: told now, whatever waits. Whether it's told here. */
  async function finished(requestId) {
    const id = Number(requestId);
    const event = `${id}:event`;
    const mine = () => Object.entries(state).flatMap(([key, r]) => (r.request === id && key !== event ? [r] : []));
    if (!mine().length) {
      state[event] = { request: id, last: now(), told: now() };
      save();
      return false;
    }
    try {
      await settle(id);
    } catch (error) {
      // Seerr's own event tells it, then
      log(`requested: ${error.message}`);
      for (const r of mine()) r.told ??= now();
      save();
      return false;
    }
    return isAllTold(
      id,
      mine().filter((r) => r.told),
    );
  }

  function startOver() {
    since = allSince = now();
    state = {};
    save();
  }

  return {
    releasedText: known.releasedText,
    arrived: (added) => inTurn(() => arrived(added)),
    check: () => inTurn(() => (Object.values(state).some((r) => !r.told) ? settle() : null)),
    finished: (id) => inTurn(() => finished(id)),
    startOver: () => inTurn(startOver),
  };
}
