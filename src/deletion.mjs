// Something gone from Jellyfin's library (library.mjs tells it). With CLEANUP_ON_JELLYFIN_DELETE, a real deletion
// removes it from the whole system: the movie from Radarr, the show from Sonarr (with whatever files are left, no import
// exclusion), and its Seerr entry, so it can be requested again; a season or an episode (the show stays) is unmonitored
// in Sonarr, so it isn't downloaded again. Never a copy, and never a guess (README.md, "Never a copy, never a guess"):
//
//   - a copy in Janitorr's Leaving Soon libraries going away is never a deletion;
//   - it must still be gone after its settle time (30 s, config.mjs), and Jellyfin must not have it again by then (an upgrade replaces the
//     file: Jellyfin drops the old item and adds a new one);
//   - Radarr/Sonarr rescan that one movie or show (RescanMovie / RescanSeries, waited for) and are asked again: still
//     has a file → nothing removed (only a copy went); can't tell (no answer, the rescan failed or timed out, its root
//     folder unreachable) → nothing removed, and the message says so;
//   - imported, upgraded or renamed in its history in the last 10 minutes → nothing removed;
//   - the Seerr entry goes only with Radarr's/Sonarr's: they had it and don't now, or (not there: Janitorr removes from
//     Radarr/Sonarr first, then Jellyfin drops it) their log says they removed it in the last 24 hours.
import { size, eventItem, pad } from './text.mjs';

const DELETED = { icon: 'mdi:delete-circle', group: 'jellyfin' };
const GREEN = '#4CAF50';
const GREY = '#9E9E9E';
const RED = '#F44336';
const IMPORTED = new Set(['downloadFolderImported', 'movieFolderImported', 'seriesFolderImported']);
const RENAMED = new Set(['movieFileRenamed', 'episodeFileRenamed']);
const DELETED_FILE = new Set(['movieFileDeleted', 'episodeFileDeleted']);
const LATELY = 24 * 3600000;
const FAILED = new Set(['failed', 'aborted', 'cancelled', 'orphaned']);

/** Thrown when it can't be told whether it's still there: nothing is removed. */
export class CantTell extends Error {}

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const one = (list) => (list.length === 1 ? list[0] : null);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const folderName = (name, year) => (year ? `${name} (${year})` : name);

/**
 * { radarr, sonarr, seerr (api.mjs), library, notify, event, log, cleanup, dryRun, settleMs, changed(), now, sleep,
 *   commandMs (how long a rescan may take), commandPollMs }. Returns { handle(removed, { test }) }.
 */
export function deletions({ radarr, sonarr, seerr, library, notify, event, log, cleanup = false, dryRun = false, settleMs = 30000, recentMs = 10 * 60000, changed = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), commandMs = 180000, commandPollMs = 1000 }) {
  const told = (it, outcome, extra = {}, test = false) => event('jellyfin', 'item_deleted', { item: eventItem(it, { ids: true }), outcome, ...extra }, { test });

  /** Everything removed in one read of the library: movies one by one, shows gathered (show, seasons, episodes). */
  function handle(removed, { test = false } = {}) {
    const jobs = [];
    const shows = new Map();
    for (const r of removed) {
      if (r.type === 'Movie') jobs.push(movie(r, test));
      else if (['Series', 'Season', 'Episode'].includes(r.type)) {
        const key = r.type === 'Series' ? r.id : (r.seriesId ?? `name:${r.series}`);
        if (!shows.has(key)) shows.set(key, []);
        shows.get(key).push(r);
      }
    }
    for (const [key, items] of shows) jobs.push(show(key, items, test));
    return Promise.all(jobs.map((j) => j.catch((error) => log(`deletion failed: ${error.stack ?? error.message}`))));
  }

  /** The common start: a Leaving Soon copy, or cleanup off → told and done (true). */
  function notOurs(subject, items, what, test) {
    if (items.every((i) => i.leaving)) {
      log(`${what}: a Leaving Soon copy went: not a deletion`);
      told(subject, 'copy', { detail: 'a Leaving Soon copy' }, test);
      return true;
    }
    if (!cleanup && !test) {
      log(`${what}: removed from Jellyfin (CLEANUP_ON_JELLYFIN_DELETE is off: nothing else done)`);
      told(subject, 'cleanup_off', {}, test);
      return true;
    }
    return false;
  }

  /** Jellyfin's index read again after the wait (a replaced file comes back as a new item). */
  async function fresh() {
    try {
      await library.refresh();
    } catch (error) {
      throw new CantTell(`Jellyfin's library can't be read again (${error.message})`);
    }
    return library.all().filter((r) => !r.leaving);
  }

  // ---- a movie

  async function movie(it, test) {
    const what = `jellyfin: movie "${it.name}"${it.year ? ` (${it.year})` : ''} removed${test ? ' (test)' : ''}`;
    if (notOurs(it, [it], what, test)) return null;
    const note = (color, lines) => ({ title: `🗑️ ${it.name} deleted`, message: lines.join('\n'), ...DELETED, color, tag: `jellyfin_deleted#${it.name}` });
    const cantTell = (why) => {
      log(`${what}: can't tell whether it's still there (${why}): nothing removed`);
      const lines = [`Couldn't check whether it's still there (${why}): nothing was removed from Radarr or Jellyseerr.`];
      told(it, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(RED, lines), { test });
    };

    let m = null;
    try {
      if (it.tmdb) m = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(it.tmdb)}`))?.[0] ?? null;
      else if (it.year) m = one((await radarr.get('/api/v3/movie')).filter((x) => same(x.title, it.name) && String(x.year) === String(it.year)));
    } catch (error) {
      return cantTell(error.message);
    }

    let again = {};
    try {
      if (settleMs) await sleep(settleMs);
      const back = (await fresh()).find((r) => r.type === 'Movie' && r.id !== it.id && (it.tmdb ? r.tmdb === it.tmdb : same(r.name, it.name) && r.year === it.year));
      if (back) {
        log(`${what}: Jellyfin has it again ("${back.name}", replaced): not a deletion`);
        told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
        return null;
      }
      if (m) again = await askAgain(radarr, 'movie', m);
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
    if (again.keep) {
      log(`${what}: ${again.keep}: ${again.copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(it, again.copy ? 'copy' : 'not_deleted', { detail: again.keep }, test);
      return null;
    }

    let removed = false;
    let line;
    if (!m) line = "Radarr: wasn't in it";
    else if (again.gone) (removed = true), (line = 'Radarr: already removed');
    else if (test || dryRun) line = `Radarr: would be removed (${test ? 'test' : 'dry run'})`;
    else {
      try {
        await radarr.del(`/api/v3/movie/${m.id}?deleteFiles=true&addImportExclusion=false`);
        removed = true;
        line = 'Radarr: removed';
      } catch (error) {
        line = `Radarr: couldn't remove it (${error.message})`;
      }
    }
    const why = m ? (removed || test || dryRun ? null : 'Radarr still has it') : await removedLately(radarr, { tmdb: it.tmdb, folder: folderName(it.name, it.year) });
    const s = why ? { line: `Jellyseerr: left as it is (${why})` } : await forgetInSeerr('movie', it.tmdb || m?.tmdbId, test);
    log(`${what}: gone; ${line}; ${s.line}`);
    const lines = [];
    if (removed && !again.gone && m.sizeOnDisk > 0) lines.push(`Freed ${size(m.sizeOnDisk)}`);
    if (s.requester) lines.push(`Requested by ${s.requester}`);
    lines.push(line, s.line);
    told(it, removed ? 'removed' : 'not_removed', { detail: lines.join('\n') }, test);
    if (removed && !test) changed();
    return notify(note(removed ? GREEN : GREY, lines), { test });
  }

  // ---- a show, or its seasons and episodes

  async function show(key, items, test) {
    const whole = items.find((i) => i.type === 'Series');
    const current = whole ?? (key.startsWith('name:') ? null : library.get(key));
    const name = whole?.name ?? current?.name ?? items[0].series ?? '';
    const subject = whole ?? current ?? { ...items[0], type: 'Series', name, id: key };
    const what = `jellyfin: ${whole ? 'show' : 'parts of'} "${name}" removed (${items.length} item${items.length > 1 ? 's' : ''})${test ? ' (test)' : ''}`;
    if (notOurs(subject, items, what, test)) return null;
    const note = (title, color, lines) => ({ title: `🗑️ ${title} deleted`, message: lines.join('\n'), ...DELETED, color, tag: `jellyfin_deleted#${name}` });
    const cantTell = (why) => {
      log(`${what}: can't tell whether it's still there (${why}): nothing removed`);
      const lines = [`Couldn't check whether it's still there (${why}): nothing was removed from Sonarr or Jellyseerr.`];
      told(subject, 'cant_tell', { detail: lines.join('\n') }, test);
      return notify(note(name, RED, lines), { test });
    };

    let series = null;
    let how = '';
    try {
      const ids = whole ?? current;
      if (ids?.tvdb) {
        series = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(ids.tvdb)}`))?.[0] ?? null;
        how = `TVDB id ${ids.tvdb}`;
      } else {
        const year = ids?.year;
        series = year ? one((await sonarr.get('/api/v3/series')).filter((s) => same(s.title, name) && String(s.year) === String(year))) : null;
        how = year ? `its title and year (${year})` : 'its title, without a year';
      }
    } catch (error) {
      return cantTell(error.message);
    }
    try {
      if (whole) return await deletedSeries(whole, series, { what, note, test });
      if (!series) {
        log(`${what}: no single show in Sonarr by ${how}: nothing to do`);
        return null;
      }
      return await deletedParts(subject, items, series, { what, note, test });
    } catch (error) {
      if (error instanceof CantTell) return cantTell(error.message);
      throw error;
    }
  }

  async function deletedSeries(it, series, { what, note, test }) {
    if (settleMs) await sleep(settleMs);
    const back = (await fresh()).find((r) => r.type === 'Series' && r.id !== it.id && (it.tvdb ? r.tvdb === it.tvdb : same(r.name, it.name) && r.year === it.year));
    if (back) {
      log(`${what}: Jellyfin has it again ("${back.name}"): not a deletion`);
      told(it, 'not_deleted', { detail: 'Jellyfin has it again' }, test);
      return null;
    }
    const again = series ? await askAgain(sonarr, 'series', series) : {};
    if (again.keep) {
      log(`${what}: ${again.keep}: ${again.copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(it, again.copy ? 'copy' : 'not_deleted', { detail: again.keep }, test);
      return null;
    }
    let removed = false;
    let line;
    if (!series) line = "Sonarr: wasn't in it";
    else if (again.gone) (removed = true), (line = 'Sonarr: already removed');
    else if (test || dryRun) line = `Sonarr: would be removed (${test ? 'test' : 'dry run'})`;
    else {
      try {
        await sonarr.del(`/api/v3/series/${series.id}?deleteFiles=true&addImportListExclusion=false`);
        removed = true;
        line = 'Sonarr: removed';
      } catch (error) {
        line = `Sonarr: couldn't remove it (${error.message})`;
      }
    }
    const why = series ? (removed || test || dryRun ? null : 'Sonarr still has it') : await removedLately(sonarr, { folder: folderName(it.name, it.year) });
    const s = why ? { line: `Jellyseerr: left as it is (${why})` } : await forgetInSeerr('tv', it.tmdb || series?.tmdbId, test);
    log(`${what}: gone; ${line}; ${s.line}`);
    const bytes = again.gone ? 0 : (series?.statistics?.sizeOnDisk ?? 0);
    const lines = [];
    if (removed && bytes > 0) lines.push(`Freed ${size(bytes)}`);
    if (s.requester) lines.push(`Requested by ${s.requester}`);
    lines.push(line, s.line);
    told(it, removed ? 'removed' : 'not_removed', { detail: lines.join('\n') }, test);
    if (removed && !test) changed();
    return notify(note(it.name, removed ? GREEN : GREY, lines), { test });
  }

  /** Seasons and episodes (the show stays): unmonitored in Sonarr, so they aren't downloaded again. */
  async function deletedParts(subject, items, series, { what, note, test }) {
    const name = subject.name;
    let seasons = [...new Set(items.filter((i) => i.type === 'Season' && i.season != null).map((i) => i.season))].sort((a, b) => a - b);
    let episodes = items.filter((i) => i.type === 'Episode' && i.season != null && i.episode != null && !seasons.includes(i.season)).map((i) => ({ season: i.season, episode: i.episode }));
    if (!seasons.length && !episodes.length) return null;

    if (settleMs) await sleep(settleMs);
    // Jellyfin has them again (a replaced file is a new item): not deleted
    const now_ = await fresh();
    const seriesId = items[0].seriesId;
    seasons = seasons.filter((n) => !now_.some((r) => r.type === 'Season' && r.seriesId === seriesId && r.season === n));
    episodes = episodes.filter((e) => !now_.some((r) => r.type === 'Episode' && r.seriesId === seriesId && r.season === e.season && r.episode === e.episode));
    if (!seasons.length && !episodes.length) {
      log(`${what}: Jellyfin has them again: not a deletion`);
      told(subject, 'not_deleted', { detail: 'Jellyfin has them again' }, test);
      return null;
    }

    // Sonarr rescans the show, then says which episodes still have a file
    await reachable(sonarr, series.path);
    await rescan(sonarr, { name: 'RescanSeries', seriesId: series.id });
    let eps;
    try {
      eps = await sonarr.get(`/api/v3/episode?seriesId=${series.id}`);
    } catch (error) {
      throw new CantTell(error.message);
    }
    const has = (n, e) => eps.some((x) => x.seasonNumber === n && (e == null || x.episodeNumber === e) && x.hasFile);
    let gs = seasons.filter((n) => !has(n));
    let ge = episodes.flatMap((e) => {
      const ep = eps.find((x) => x.seasonNumber === e.season && x.episodeNumber === e.episode);
      return ep && !ep.hasFile ? [{ ...e, id: ep.id }] : [];
    });
    if (gs.length || ge.length) {
      const busy = (await recentlyChanged(sonarr, `/api/v3/history/series?seriesId=${series.id}&includeEpisode=true`)).filter((r) => r.episode);
      const touched = (n, e) => busy.find((r) => r.episode.seasonNumber === n && (e == null || r.episode.episodeNumber === e));
      for (const n of gs.filter((x) => touched(x))) log(`${what}: season ${n}: ${said(sonarr, touched(n))}: not a deletion`);
      for (const e of ge.filter((x) => touched(x.season, x.episode))) log(`${what}: S${pad(e.season)}E${pad(e.episode)}: ${said(sonarr, touched(e.season, e.episode))}: not a deletion`);
      gs = gs.filter((n) => !touched(n));
      ge = ge.filter((e) => !touched(e.season, e.episode));
    }
    if (!gs.length && !ge.length) {
      log(`${what}: Sonarr still has their files: only copies went, nothing changed`);
      told(subject, 'copy', { detail: 'Sonarr still has their files' }, test);
      return null;
    }

    const label = [gs.length ? `season${gs.length > 1 ? 's' : ''} ${gs.join(', ')}` : null, ge.length === 1 ? `S${pad(ge[0].season)}E${pad(ge[0].episode)}` : ge.length ? `${ge.length} episodes` : null].filter(Boolean).join(' and ');
    let line;
    let done = false;
    if (test || dryRun) line = `Sonarr: ${label} would be unmonitored (${test ? 'test' : 'dry run'})`;
    else {
      try {
        const ids = ge.map((e) => e.id);
        for (const n of gs) ids.push(...eps.filter((x) => x.seasonNumber === n).map((x) => x.id));
        if (gs.length) {
          const full = await sonarr.get(`/api/v3/series/${series.id}`);
          for (const s of full.seasons) if (gs.includes(s.seasonNumber)) s.monitored = false;
          await sonarr.put(`/api/v3/series/${series.id}`, full);
        }
        if (ids.length) await sonarr.put('/api/v3/episode/monitor', { episodeIds: ids, monitored: false });
        done = true;
        line = `Sonarr: ${label} unmonitored, so ${gs.length + ge.length > 1 ? "they aren't" : "it isn't"} downloaded again`;
      } catch (error) {
        line = `Sonarr: couldn't unmonitor ${label} (${error.message})`;
      }
    }
    log(`${what}: ${label} gone; ${line}`);
    const bytes = gs.reduce((sum, n) => sum + (series.seasons?.find((s) => s.seasonNumber === n)?.statistics?.sizeOnDisk ?? 0), 0);
    const lines = [];
    if (done && bytes > 0) lines.push(`Freed ${size(bytes)}`);
    lines.push(line);
    told(subject, done ? 'unmonitored' : 'not_unmonitored', { seasons: gs, episodes: ge.map((e) => `S${pad(e.season)}E${pad(e.episode)}`), detail: lines.join('\n') }, test);
    if (done && !test) changed();
    return notify(note(ge.length > 1 && !gs.length ? `${name}: ${label}` : `${name} ${label}`, done ? GREEN : GREY, lines), { test });
  }

  // ---- asking Radarr and Sonarr

  /** Its root folder must be reachable by the app (a disk not mounted reads as "every file gone"). */
  async function reachable(app, path) {
    let roots;
    try {
      roots = await app.get('/api/v3/rootfolder');
    } catch (error) {
      throw new CantTell(`${app.name}'s root folders can't be read (${error.message})`);
    }
    const root = (roots ?? []).filter((r) => path && (path === r.path || path.startsWith(`${r.path.replace(/\/+$/, '')}/`))).sort((a, b) => b.path.length - a.path.length)[0];
    if (root && root.accessible === false) throw new CantTell(`${app.name} can't reach its folder ${root.path}`);
  }

  /** Runs a command (RescanMovie, RescanSeries) and waits for it to finish. */
  async function rescan(app, body) {
    let cmd;
    try {
      cmd = await app.post('/api/v3/command', body);
    } catch (error) {
      throw new CantTell(`${app.name} didn't take the rescan (${error.message})`);
    }
    const deadline = now() + commandMs;
    for (;;) {
      let state = cmd;
      if (cmd?.id != null) {
        try {
          state = await app.get(`/api/v3/command/${cmd.id}`);
        } catch (error) {
          throw new CantTell(`${app.name}'s rescan can't be followed (${error.message})`);
        }
      }
      if (state?.status === 'completed' && state.result !== 'unsuccessful') return;
      if (FAILED.has(state?.status) || state?.result === 'unsuccessful') throw new CantTell(`${app.name}'s rescan ${state.status}`);
      if (now() > deadline) throw new CantTell(`${app.name}'s rescan didn't finish in ${Math.round(commandMs / 1000)} s`);
      await new Promise((r) => setTimeout(r, commandPollMs));
    }
  }

  /**
   * After the wait: Radarr or Sonarr rescans the movie or show, then is asked again: { keep: why, copy } when it isn't a
   * deletion (it still has a file: only a copy went; it imported, upgraded or renamed it a moment ago), { gone: true }
   * when it doesn't have it any more, else {}. Throws CantTell when it can't be asked.
   */
  async function askAgain(app, kind, was) {
    await reachable(app, was.path);
    await rescan(app, kind === 'movie' ? { name: 'RescanMovie', movieId: was.id } : { name: 'RescanSeries', seriesId: was.id });
    let now_;
    try {
      now_ = await app.get(`/api/v3/${kind}/${was.id}`);
    } catch (error) {
      if (error.status === 404) return { gone: true };
      throw new CantTell(error.message);
    }
    if (kind === 'movie' && now_.hasFile) return { keep: `${app.name} still has its file (after a rescan)`, copy: true };
    const files = now_.statistics?.episodeFileCount ?? 0;
    if (kind === 'series' && files > 0) return { keep: `${app.name} still has ${files} episode file${files > 1 ? 's' : ''} (after a rescan)`, copy: true };
    const recent = await recentlyChanged(app, kind === 'movie' ? `/api/v3/history/movie?movieId=${was.id}` : `/api/v3/history/series?seriesId=${was.id}`);
    if (recent.length) return { keep: said(app, recent[0]) };
    return {};
  }

  /** What Radarr or Sonarr imported, upgraded or renamed in the last 10 minutes (its history at `path`), newest first. */
  async function recentlyChanged(app, path) {
    let list;
    try {
      list = await app.get(path);
    } catch (error) {
      throw new CantTell(`${app.name}'s history can't be read (${error.message})`);
    }
    const t = now();
    return (Array.isArray(list) ? list : (list?.records ?? []))
      .filter((r) => t - Date.parse(r.date) < recentMs && (IMPORTED.has(r.eventType) || RENAMED.has(r.eventType) || (DELETED_FILE.has(r.eventType) && r.data?.reason === 'Upgrade')))
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  }
  const said = (app, r) => `${app.name} ${IMPORTED.has(r.eventType) ? 'imported' : RENAMED.has(r.eventType) ? 'renamed' : 'upgraded'} it ${Math.max(0, Math.round((now() - Date.parse(r.date)) / 60000))} min ago`;

  /**
   * Whether Radarr or Sonarr removed it lately (Janitorr removes it there first, then Jellyfin drops it): null when its
   * log says so within 24 hours (Radarr: "Deleted movie [Title (year)][imdb, tmdb]"; both: its folder, under one of
   * their root folders, deleted), else why the Seerr entry is left as it is.
   */
  async function removedLately(app, { tmdb = '', folder }) {
    const t = now();
    let roots = [];
    try {
      roots = ((await app.get('/api/v3/rootfolder')) ?? []).map((r) => r.path.replace(/\/+$/, ''));
    } catch {
      // Then by the TMDB id alone
    }
    const byPath = roots.map((root) => new RegExp(`${escape(`${root}/${folder}`)}(?:$|[/\\s"'])`));
    const byTmdb = tmdb ? new RegExp(`^Deleted movie \\[.*\\]\\[[^\\]]*\\b${escape(String(tmdb))}\\]$`) : null;
    try {
      for (let page = 1; page <= 5; page++) {
        const { records = [] } = (await app.get(`/api/v3/log?page=${page}&pageSize=2000&sortKey=time&sortDirection=descending`)) ?? {};
        for (const r of records) {
          if (t - Date.parse(r.time) > LATELY) return `not in ${app.name}, and its log doesn't say it was removed lately`;
          const m = r.message ?? '';
          if (byPath.some((p) => p.test(m)) || byTmdb?.test(m)) return null;
        }
        if (records.length < 2000) break;
      }
    } catch (error) {
      return `not in ${app.name}, and its log can't be read (${error.message})`;
    }
    return `not in ${app.name}, and its log doesn't say it was removed lately`;
  }

  /** Seerr's entry for a movie or show deleted, so it can be requested again: { line, requester }. */
  async function forgetInSeerr(kind, tmdb, test) {
    if (!tmdb) return { line: 'Jellyseerr: no request' };
    let info;
    try {
      info = (await seerr.get(`/api/v1/${kind}/${encodeURIComponent(tmdb)}`))?.mediaInfo ?? null;
    } catch (error) {
      if (error.status !== 404) return { line: `Jellyseerr: couldn't ask (${error.message})` };
      info = null;
    }
    if (!info) return { line: 'Jellyseerr: no request' };
    const requester = info.requests?.[0]?.requestedBy?.email ?? '';
    if (test || dryRun) return { line: `Jellyseerr: its entry would be removed (${test ? 'test' : 'dry run'})`, requester };
    try {
      await seerr.del(`/api/v1/media/${info.id}`);
      return { line: 'Jellyseerr: request removed', requester };
    } catch (error) {
      return { line: `Jellyseerr: couldn't remove it (${error.message})`, requester };
    }
  }

  return { handle };
}

