// What someone asked for, told once, as they live it: a movie when it arrives; a show once when the season they asked for
// is there (every episode released so far), then each new episode as it arrives, with when it was released. Each with
// the WhatsApp text for them. Seerr's own "available" comes minutes later (a show's only with the season's last
// episode, seerr.mjs): said already by then, it isn't told again.
//
// Which request a season belongs to is Seerr's to say, which of its episodes are released Sonarr's, what can be watched
// Jellyfin's. What was told is kept in /config/requested.json: { "<request>:<season>": { request, seriesId, season,
// known (the episodes that arrived), last (when one did), told (when the season was; null: not yet) } }; a movie's is
// "<request>:movie": { request, last, told }.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { shortAvailable } from './seerr.mjs';
import { fulfilled, reminder, homeRelease, firstRelease, poster, released, listed, numbered, withLink } from './text.mjs';

/** Some episodes never come: a season is told with what's there once nothing arrived for this long. */
const ENOUGH = 6 * 3600000;
/** A season with older episodes, asked for longer ago than this: followed already (before Courierr kept track). */
const FOLLOWED = 86400000;
/** In one it wasn't keeping track of, an episode released longer ago than this isn't news (a better copy of it). */
const NEWS = 30 * 86400000;
const KEPT = 400 * 86400000;
const DECLINED = 3;
const COMPLETED = 5;

/**
 * { seerr (api), radarrs(), sonarrs(), library, notify, log, publicUrl(), jellyfinUrl(), file, now } →
 * { arrived(records) → the ids of those it tells (or will) itself, check() (what still waits), finished(request id) →
 *   whether it's told here (Seerr says it's all there), releasedText(episodes) (when they were, in words) }.
 */
export function requestedItems({ seerr, radarrs = () => [], sonarrs, library, notify, log, publicUrl = () => '', jellyfinUrl = () => '', file = null, now = () => Date.now() }) {
  let state = {};
  try {
    if (file) state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet
  }
  function save() {
    for (const [k, r] of Object.entries(state)) if (now() - r.last > KEPT) delete state[k];
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`requested: couldn't keep what was told (${error.message})`);
    }
  }
  // Requests Seerr's event told, nothing of them having arrived here yet: what arrives later is no news
  const byEvent = new Set();
  // One at a time: an arrival, the check and Seerr's event look at the same seasons
  let last = Promise.resolve();
  const inTurn = (fn) => (last = last.then(fn, fn));

  const here = (seriesId, season) => library.all().filter((r) => r.type === 'Episode' && !r.leaving && r.seriesId === seriesId && r.season === season);

  /** Sonarr's episodes of a season ([] when no Sonarr has the show). Throws when Sonarr doesn't answer. */
  async function episodes(show, season) {
    if (!show?.tvdb) return [];
    for (const sonarr of sonarrs()) {
      const [series] = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(show.tvdb)}`)) ?? [];
      if (series) return ((await sonarr.get(`/api/v3/episode?seriesId=${series.id}`)) ?? []).filter((e) => e.seasonNumber === season);
    }
    return [];
  }

  /**
   * Whether everything released so far of a season can be watched: { ready, have, missing, more (some still to be
   * released), release (when the season came out: fulfilled()) }. An episode can arrive before its release time: one
   * that's there counts.
   */
  async function look(rec) {
    const have = here(rec.seriesId, rec.season).length;
    const all = await episodes(library.get(rec.seriesId), rec.season);
    const list = all.filter((e) => e.hasFile || e.monitored);
    const out = (e) => e.airDateUtc && Date.parse(e.airDateUtc) <= now();
    const missing = list.filter((e) => !e.hasFile && out(e)).length;
    // (two episodes in one file are one item in Jellyfin)
    const files = new Set(list.filter((e) => e.hasFile).map((e) => e.episodeFileId)).size;
    return { ready: have > 0 && !missing && have >= files, have, missing, more: list.some((e) => !e.hasFile && !out(e)), release: firstRelease(all) };
  }

  /** A season's page in Jellyfin, or the show's when it has none. */
  const seasonOf = (show, season) => library.all().find((r) => r.type === 'Season' && r.seriesId === show?.id && r.season === season) ?? show;
  const nameOf = (show, rec) => show?.name ?? rec.series ?? '';
  const dress = (show, uri, title) => ({ image: poster({ id: show?.id }, jellyfinUrl()), tag: `requested ${show?.id ?? ''}`, ...(uri ? { actions: [{ action: 'URI', title, uri }] } : {}) });
  /** Who asked: { to (their email or name in Seerr), name, created }. */
  async function asker(id) {
    const r = await seerr.get(`/api/v1/request/${id}`);
    const by = r?.requestedBy ?? {};
    return { to: by.email || by.displayName || by.username, name: by.displayName || by.username || by.email, created: Date.parse(r?.createdAt) };
  }

  /** "Harbor Lights season 2 is now available", for the seasons of one request that are there. */
  async function tellSeasons(recs, looks) {
    const [rec] = recs;
    const show = library.get(rec.seriesId);
    const who = await asker(rec.request);
    const several = recs.length > 1;
    const seasons = `${nameOf(show, rec)} season${several ? 's' : ''} ${listed(recs.map((r) => r.season).sort((a, b) => a - b))}`;
    const have = looks.reduce((n, l) => n + l.have, 0);
    const missing = looks.reduce((n, l) => n + l.missing, 0);
    const count = missing ? `${have} of ${have + missing} episodes` : looks.some((l) => l.more) ? `${have} episode${have > 1 ? 's' : ''} so far` : '';
    // Several: the first that came out (not known for one: for none)
    const release = looks.every((l) => l.release) ? { at: Math.min(...looks.map((l) => l.release.at)) } : null;
    const times = { created: who.created, arrived: Math.max(...recs.map((r) => r.last)), release };
    const story = fulfilled({ name: who.name, ...times });
    // Saved first: a crash mid-way never tells it twice
    for (const r of recs) r.told = now();
    save();
    const base = publicUrl();
    await notify({
      title: `${seasons} ${several ? 'are' : 'is'} now available`,
      message: [story, count && `${count}.`].filter(Boolean).join(' ') || 'Ready to watch.',
      icon: 'mdi:check-circle',
      color: '#2196F3',
      group: 'jellyseerr',
      channel: 'Media requests',
      ...dress(show, base && show?.tmdb ? `${base}/tv/${show.tmdb}` : '', 'View'),
      ...(who.to ? { whatsapp_to: who.to, whatsapp_message: withLink(`${seasons} ${several ? 'are' : 'is'} ready to watch${count ? ` (${count})` : ''}${reminder({ ...times, now: now(), several })}`, several ? show : seasonOf(show, rec.season), jellyfinUrl()) } : {}),
    });
  }

  /** When a show's episodes of a season were released, in words: Sonarr says the moment, Jellyfin only the day. */
  async function releasedText(list) {
    const [{ seriesId, season }] = list;
    const known = await episodes(library.get(seriesId), season).catch(() => []);
    return released(
      list.map((e) => {
        const s = known.find((x) => x.episodeNumber === e.episode);
        return { at: Date.parse(s?.airDateUtc), date: s?.airDate ?? e.released };
      }),
      now(),
    );
  }

  /** When a movie can be had at home, as the Radarr that has it says (null: none does, or it doesn't answer). */
  async function movieRelease(tmdb, created) {
    for (const radarr of radarrs()) {
      const [found] = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(tmdb)}`).catch((error) => void log(`requested: couldn't ask when it was released (${error.message})`))) ?? [];
      if (found) return homeRelease(found, created);
    }
    return null;
  }

  /** "The Glass Orchard (2024) is now available": a movie someone asked for. */
  async function tellMovie(it, request) {
    const who = await asker(request.id);
    const times = { created: who.created, arrived: now(), release: await movieRelease(it.tmdb, who.created) };
    const story = fulfilled({ name: who.name, ...times });
    state[`${request.id}:movie`] = { request: request.id, last: now(), told: now() };
    save();
    const title = `${it.name}${it.year ? ` (${it.year})` : ''}`;
    const base = publicUrl();
    const actions = [base && { action: 'URI', title: 'View', uri: `${base}/movie/${it.tmdb}` }, it.imdb && { action: 'URI', title: 'View on IMDB', uri: `https://www.imdb.com/title/${it.imdb}` }].filter(Boolean);
    await notify({
      title: `${title} is now available`,
      message: [story, String(it.overview ?? '').trim()].filter(Boolean).join('\n') || 'Ready to watch.',
      icon: 'mdi:check-circle',
      color: '#2196F3',
      group: 'jellyseerr',
      channel: 'Media requests',
      ...dress(it),
      ...(actions.length ? { actions } : {}),
      ...(who.to ? { whatsapp_to: who.to, whatsapp_message: withLink(shortAvailable(title) + reminder({ ...times, now: now() }), it, jellyfinUrl()) } : {}),
    });
  }

  /** A movie that arrived: whether it's told here. A better copy of one that was there already is no news. */
  async function movie(it) {
    if (!it.tmdb) return false;
    const [request] = ((await seerr.get(`/api/v1/movie/${encodeURIComponent(it.tmdb)}`))?.mediaInfo?.requests ?? []).filter((r) => r.status !== DECLINED).sort((a, b) => b.id - a.id);
    if (!request) return false;
    if (state[`${request.id}:movie`] || byEvent.has(String(request.id))) return true;
    // Done before Courierr kept track: told as any other
    if (request.status === COMPLETED) return false;
    await tellMovie(it, request);
    return true;
  }

  /** "New episode of Harbor Lights", for the episodes that arrived together. */
  async function tellEpisodes(rec, list) {
    const show = library.get(rec.seriesId);
    const who = await asker(rec.request);
    const sorted = [...list].sort((a, b) => a.episode - b.episode);
    const when = await releasedText(sorted);
    save();
    const one = sorted.length === 1 ? sorted[0] : null;
    const text = [one ? `${numbered(one)}${one.name ? ` "${one.name}"` : ''} is ready to watch.` : `${listed(sorted.map(numbered))} are ready to watch.`, when].filter(Boolean).join(' ');
    const title = `${one ? 'New episode' : `${sorted.length} new episodes`} of ${nameOf(show, rec)}`;
    await notify({
      title,
      message: [text, String(one?.overview ?? '').trim()].filter(Boolean).join('\n'),
      icon: 'mdi:plus-circle',
      color: '#2196F3',
      group: 'jellyfin',
      channel: 'Media library',
      ...dress(show, show?.imdb ? `https://www.imdb.com/title/${show.imdb}` : '', 'View on IMDB'),
      ...(who.to ? { whatsapp_to: who.to, whatsapp_message: withLink(`${title}: ${text}`, one ?? seasonOf(show, rec.season), jellyfinUrl()) } : {}),
    });
  }

  /** The seasons that wait and are there now, told: a request's together. all: a request's, whatever Sonarr says. */
  async function settle(all = null) {
    const ready = new Map();
    for (const rec of Object.values(state)) {
      if (rec.told || (all && rec.request !== all)) continue;
      const found = await look(rec).catch((error) => (log(`requested: ${error.message}`), { ready: false, have: here(rec.seriesId, rec.season).length, missing: 0, more: false }));
      if (all ? found.have : found.ready || (found.have && now() - rec.last > ENOUGH)) ready.set(rec.request, [...(ready.get(rec.request) ?? []), { rec, found: all ? { ...found, missing: 0 } : found }]);
    }
    for (const list of ready.values()) await tellSeasons(list.map((x) => x.rec), list.map((x) => x.found));
  }

  async function arrived(added) {
    const mine = new Set();
    const shows = Map.groupBy(added.filter((r) => !r.leaving && ['Series', 'Season', 'Episode'].includes(r.type)), (r) => r.seriesId ?? r.id);
    const news = [];
    for (const it of added) if (it.type === 'Movie' && !it.leaving && (await movie(it).catch((error) => (log(`requested: ${error.message}: told as any other`), false)))) mine.add(it.id);
    for (const [seriesId, records] of shows) {
      const show = library.get(seriesId);
      if (!show?.tmdb) continue;
      const requests = ((await seerr.get(`/api/v1/tv/${encodeURIComponent(show.tmdb)}`))?.mediaInfo?.requests ?? []).filter((r) => r.status !== DECLINED).sort((a, b) => b.id - a.id);
      for (const [season, list] of Map.groupBy(records.filter((r) => r.season != null), (r) => r.season)) {
        const request = requests.find((r) => r.seasons?.some((s) => s.seasonNumber === season));
        if (!request) continue;
        const key = `${request.id}:${season}`;
        const eps = list.filter((r) => r.type === 'Episode');
        const ids = new Set(eps.map((r) => r.id));
        let rec = state[key];
        let fresh = eps;
        if (!rec) {
          const before = here(seriesId, season).filter((r) => !ids.has(r.id));
          const followed = before.length && now() - Date.parse(request.createdAt) > FOLLOWED;
          rec = { request: request.id, seriesId, series: show.name, season, known: before.map((r) => r.episode), last: now(), told: followed || byEvent.has(String(request.id)) ? now() : null };
          if (followed) fresh = eps.filter((r) => !r.released || now() - Date.parse(r.released) < NEWS);
          if (followed && !fresh.length) continue;
          if (byEvent.has(String(request.id))) fresh = [];
          state[key] = rec;
        }
        fresh = fresh.filter((r) => !rec.known.includes(r.episode));
        rec.known.push(...fresh.map((r) => r.episode));
        rec.seriesId = seriesId;
        rec.last = now();
        for (const r of list) mine.add(r.id);
        // The show itself came with it
        mine.add(seriesId);
        if (rec.told && fresh.length) news.push([rec, fresh]);
      }
    }
    if (!mine.size) return mine;
    save();
    for (const [rec, list] of news) await tellEpisodes(rec, list);
    // (what couldn't be told now is tried again: check())
    await settle().catch((error) => log(`requested: ${error.message}`));
    return mine;
  }

  return {
    releasedText,
    arrived: (added) => inTurn(() => arrived(added)),
    check: () => inTurn(() => (Object.values(state).some((r) => !r.told) ? settle() : null)),
    finished: (id) =>
      inTurn(async () => {
        const mine = () => Object.values(state).filter((r) => String(r.request) === String(id));
        if (!mine().length) return byEvent.add(String(id)), false;
        await settle(mine()[0].request);
        return mine().some((r) => r.told);
      }),
  };
}
