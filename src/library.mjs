// Jellyfin's library, as an index Courierr keeps: every movie, show, season and episode (id → name, type, year, provider
// ids, path, library, show and season numbers), so an item that's gone can still be described and looked up in Radarr
// or Sonarr. Jellyfin's socket doesn't tell an API key about library changes (it sends LibraryChanged only to users'
// sessions), so the index is read again every 30 s (one Items call, about 50 ms for 600 items) and
// compared. It's kept in /config/library.json, so what changed while Courierr was stopped is told when it starts
// again; the very first read (or a start without the file) tells nothing.
//
// What changed becomes exactly what Jellyfin's Webhook plugin would have sent (its data object, as "Send All
// Properties" posts it: NotificationType ItemAdded / ItemDeleted, ItemId, ItemType, Name, Year, SeriesName,
// SeasonNumber, Provider_tmdb, ...; webhookPayload() below), one payload per item, handed to the same handler a webhook
// would feed (items.mjs). Like the plugin, an added movie or show is held until Jellyfin has its provider ids (its
// metadata is fetched after the item appears), at most 10 reads (5 minutes), then sent as it is; its seasons and
// episodes wait with it, so a new show still arrives as one batch.
//
// Janitorr's Leaving Soon libraries (a Jellyfin library whose name says "leaving soon", or whose folder is
// leaving_soon / leaving-soon) hold copies (symlinks) of what's about to be deleted: their items are marked `leaving`.
// A copy going away is never a deletion. Each real item a copy stands for is marked `soon`, that very item only (a
// show's copy marks the show, a season's that season, an episode's that episode): when its copy was last seen, kept 3
// days after the copy goes (Janitorr rebuilds Leaving Soon from scratch, so the copy can go before the item does), so a
// deletion can say Janitorr did it.
//
// Each movie and episode keeps its `size` (bytes, Jellyfin's MediaSources; read once per item and file, only for what's
// new), each season and show the sum of its episodes': the space a deletion freed, even once Radarr/Sonarr forgot it.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';

const FIELDS = 'ProviderIds,Path,ParentId';
const TYPES = 'Movie,Series,Season,Episode';
// More than this many items appearing or vanishing at once isn't the library changing but Jellyfin (or its disk) having
// trouble, or a library added: taken in silently, nothing told, nothing removed
const MASS = { count: 50, share: 0.3 };
// The Webhook plugin's patience for an added item without provider ids (it retries every 30 s, 10 times)
const WAIT_READS = 10;
const DETAILS = 'Overview,ProviderIds,Genres,Taglines,PremiereDate';
// How long an item stays marked Leaving Soon after its copy went
const SOON_KEPT = 3 * 86400000;
// Sizes read for this many items per call
const SIZE_BATCH = 100;
/** A file replaced by another: the old item goes this long at most before the new one is told. */
const REPLACED = 3600000;

const hasIds = (r) => !!(r && (r.tmdb || r.tvdb || r.imdb));

/** What a Leaving Soon copy and its real item have in common: provider ids or name and year (a season or episode: its show's, and its numbers). */
export function matchKeys(r, all) {
  const of = (x, kind) => [x.tmdb && `${kind}:tmdb:${x.tmdb}`, x.tvdb && `${kind}:tvdb:${x.tvdb}`, x.imdb && `${kind}:imdb:${x.imdb}`, x.name && `${kind}:name:${x.name.toLowerCase()}|${x.year ?? ''}`].filter(Boolean);
  if (r.type === 'Movie') return of(r, 'movie');
  if (r.type === 'Series') return of(r, 'show');
  const show = r.seriesId ? all.get(r.seriesId) : null;
  if (!show || r.season == null) return [];
  const part = r.type === 'Season' ? `:S${r.season}` : r.type === 'Episode' && r.episode != null ? `:S${r.season}E${r.episode}` : null;
  return part ? of(show, 'show').map((k) => k + part) : [];
}
const pad2 = (n, w) => String(n).padStart(w, '0');

/** Jellyfin's id as a .NET Guid prints it (the plugin's ItemId): 8-4-4-4-12. Other ids as they are. */
export const guid = (id) => (typeof id === 'string' && /^[0-9a-f]{32}$/i.test(id) ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`.toLowerCase() : id);
/** Back to the API's form (32 hex digits, no dashes). */
export const plainId = (id) => (typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id.replaceAll('-', '').toLowerCase() : id);

/** A date as .NET's DateTime.Now serializes it: local time with its offset. */
function localStamp(t) {
  const d = new Date(t);
  const off = -d.getTimezoneOffset();
  const local = new Date(t + off * 60000).toISOString().slice(0, -1);
  return `${local}${off >= 0 ? '+' : '-'}${pad2(Math.floor(Math.abs(off) / 60), 2)}:${pad2(Math.abs(off) % 60, 2)}`;
}

/**
 * What Jellyfin's Webhook plugin sends for an item (DataObjectHelpers.GetBaseDataObject + AddBaseItemData, field for
 * field, without the media streams): `rec` an index record, `item` Jellyfin's own item when read (overview, genres,
 * tagline, premiere date), `show` the show's record (a season's or episode's Year is its show's), `server` /System/Info.
 */
export function webhookPayload(type, rec, { item = {}, show = null, server = {}, serverUrl = '', now = Date.now() } = {}) {
  const ticks = rec.runtimeTicks ?? item.RunTimeTicks ?? 0;
  const secs = Math.floor(ticks / 1e7);
  const p = {
    ServerId: server.Id,
    ServerName: server.ServerName,
    ServerVersion: server.Version,
    ServerUrl: serverUrl || undefined,
    NotificationType: type,
    Timestamp: localStamp(now),
    UtcTimestamp: new Date(now).toISOString(),
    Name: rec.name,
    Overview: item.Overview ?? '',
    Tagline: item.Taglines?.[0] ?? '',
    ItemId: guid(rec.id),
    ItemType: rec.type,
    RunTimeTicks: ticks,
    RunTime: `${pad2(Math.floor(secs / 3600), 2)}:${pad2(Math.floor((secs % 3600) / 60), 2)}:${pad2(secs % 60, 2)}`,
  };
  if (rec.year != null) p.Year = rec.year;
  if (item.PremiereDate) p.PremiereDate = String(item.PremiereDate).slice(0, 10);
  if (item.Genres?.length) p.Genres = item.Genres.join(', ');
  if (rec.type === 'Season' || rec.type === 'Episode') {
    if (rec.series) p.SeriesName = rec.series;
    if (show?.year != null) p.Year = show.year;
    if (rec.seriesId) p.SeriesId = guid(rec.seriesId);
    if (rec.type === 'Episode' && item.SeasonId) p.SeasonId = guid(item.SeasonId);
    if (rec.season != null) Object.assign(p, { SeasonNumber: rec.season, SeasonNumber00: pad2(rec.season, 2), SeasonNumber000: pad2(rec.season, 3) });
    if (rec.type === 'Episode' && rec.episode != null) Object.assign(p, { EpisodeNumber: rec.episode, EpisodeNumber00: pad2(rec.episode, 2), EpisodeNumber000: pad2(rec.episode, 3) });
  }
  const ids = item.ProviderIds ?? { Tmdb: rec.tmdb, Imdb: rec.imdb, Tvdb: rec.tvdb };
  for (const [k, v] of Object.entries(ids)) if (v) p[`Provider_${k.toLowerCase()}`] = String(v);
  for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
  return p;
}

export const isLeavingSoon = (folder) => /leaving[\s_-]*soon/i.test(folder.Name ?? '') || (folder.Locations ?? []).some((l) => /leaving[\s_-]*soon/i.test(l));

/** An index record from Jellyfin's item (its library: the virtual folder whose location holds its path). */
export function record(item, folders, series = null) {
  const p = item.ProviderIds ?? {};
  const s = (v) => (v === undefined || v === null || v === '' ? undefined : String(v));
  let folder = item.Path ? folders.find((f) => f.locations.some((l) => item.Path === l || item.Path.startsWith(`${l}/`))) : null;
  const rec = {
    id: item.Id,
    type: item.Type,
    name: item.Name ?? '',
    year: item.ProductionYear ?? undefined,
    tmdb: s(p.Tmdb),
    imdb: s(p.Imdb),
    tvdb: s(p.Tvdb),
    path: s(item.Path),
    seriesId: s(item.SeriesId),
    series: s(item.SeriesName),
    season: item.Type === 'Season' ? (item.IndexNumber ?? undefined) : item.Type === 'Episode' ? (item.ParentIndexNumber ?? undefined) : undefined,
    episode: item.Type === 'Episode' ? (item.IndexNumber ?? undefined) : undefined,
    runtimeTicks: item.RunTimeTicks ?? undefined,
  };
  // A season has no path of its own: its show's library
  if (!folder && series) return { ...rec, library: series.library, leaving: series.leaving };
  return { ...rec, library: folder?.name, leaving: !!folder?.leaving };
}

/**
 * { jellyfin (api.mjs), file (library.json, or null), log, onItem(payload) (each change, as the Webhook plugin's
 *   payload: items.mjs handles it), onRemoved(records) (what went, before library.json forgets it: deletion.mjs keeps
 *   it, so a stop in between loses nothing), serverUrl() (the plugin's ServerUrl: Jellyfin's public address) }.
 * Returns { refresh(), get(id), gone(id), another(record, but), all(), folders(), loaded(), details(ids), lastOk(), waiting() }.
 */
export function libraryIndex({ jellyfin, file = null, log, onItem = () => {}, onRemoved = () => {}, serverUrl = () => '', now = () => Date.now() }) {
  let items = new Map();
  let folders = [];
  let known = false;
  let lastOk = 0;
  let running = null;
  // The index changed beyond what's added and removed (a size read, a Leaving Soon mark set or dropped): kept
  let dirty = false;
  // Added, not told yet: id → reads waited for its (or its show's) provider ids
  let waiting = new Map();
  // Removed lately: id → its record (a deletion is described from it; kept a day)
  const removedLately = new Map();
  let server = null;
  try {
    if (file) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      items = new Map(saved.items.map((r) => [r.id, r]));
      waiting = new Map(saved.waiting ?? []);
      known = true;
    }
  } catch {
    // None yet: the first read builds it and tells nothing
  }

  function save() {
    dirty = false;
    if (!file) return;
    try {
      saveJson(file, { savedAt: new Date(now()).toISOString(), items: [...items.values()], waiting: [...waiting] });
    } catch (error) {
      log(`library: couldn't keep the index (${error.message})`);
    }
  }

  /** Jellyfin's libraries and items now: a new Map. Throws when Jellyfin can't be read. */
  async function read() {
    const vf = await jellyfin.get('/Library/VirtualFolders');
    folders = (vf ?? []).map((f) => ({ id: f.ItemId, name: f.Name, type: f.CollectionType, locations: (f.Locations ?? []).map((l) => l.replace(/\/+$/, '')), leaving: isLeavingSoon(f) }));
    const list = (await jellyfin.get(`/Items?Recursive=true&IncludeItemTypes=${TYPES}&Fields=${FIELDS}&EnableImages=false&EnableUserData=false`))?.Items;
    if (!Array.isArray(list)) throw new Error("Jellyfin's item list isn't a list");
    const next = new Map();
    // Shows first, so their seasons and episodes can take their library
    const order = { Series: 0, Movie: 1, Season: 2, Episode: 3 };
    for (const it of [...list].sort((a, b) => (order[a.Type] ?? 9) - (order[b.Type] ?? 9))) next.set(it.Id, record(it, folders, it.SeriesId ? next.get(it.SeriesId) : null));
    markLeaving(next);
    await sizes(next);
    return next;
  }

  /** Every real item with a Leaving Soon copy now: `soon` = now; one whose copy went lately keeps its mark. */
  function markLeaving(next) {
    const t = now();
    const copies = new Set();
    for (const r of next.values()) if (r.leaving) for (const k of matchKeys(r, next)) copies.add(k);
    for (const r of next.values()) {
      if (r.leaving) continue;
      const was = items.get(r.id)?.soon;
      if (matchKeys(r, next).some((k) => copies.has(k))) r.soon = t;
      else if (was && t - was < SOON_KEPT) r.soon = was;
      if (!r.soon !== !was) dirty = true;
    }
  }

  /**
   * Movies' and episodes' sizes: kept from the last read for the same file, read from Jellyfin for the rest (0: it
   * doesn't say); seasons and shows: the sum of their episodes'. A failed read leaves them for the next one.
   */
  async function sizes(next) {
    const missing = [];
    for (const r of next.values()) {
      if (r.leaving || (r.type !== 'Movie' && r.type !== 'Episode')) continue;
      const was = items.get(r.id);
      if (was?.size !== undefined && was.path === r.path) r.size = was.size;
      else missing.push(r);
    }
    for (let i = 0; i < missing.length; i += SIZE_BATCH) {
      const chunk = missing.slice(i, i + SIZE_BATCH);
      try {
        const list = (await jellyfin.get(`/Items?Ids=${chunk.map((r) => r.id).join(',')}&Fields=MediaSources&EnableImages=false&EnableUserData=false`))?.Items ?? [];
        const byId = new Map(list.map((it) => [it.Id, it]));
        for (const r of chunk) {
          const it = byId.get(r.id);
          if (it) (r.size = (it.MediaSources ?? []).reduce((sum, m) => sum + (Number(m.Size) || 0), 0)), (dirty = true);
        }
      } catch (error) {
        log(`library: couldn't read ${missing.length} item size${missing.length > 1 ? 's' : ''} (${error.message}): next time`);
        break;
      }
    }
    const sums = new Map();
    const add = (k, n) => sums.set(k, (sums.get(k) ?? 0) + n);
    for (const r of next.values()) {
      if (r.type !== 'Episode' || r.leaving || !r.size) continue;
      add(r.seriesId, r.size);
      add(`${r.seriesId}:${r.season}`, r.size);
    }
    for (const r of next.values()) {
      const n = r.type === 'Series' ? sums.get(r.id) : r.type === 'Season' ? sums.get(`${r.seriesId}:${r.season}`) : undefined;
      if (n) r.size = n;
    }
  }

  /** Jellyfin's name, id and version (the plugin's ServerId, ServerName, ServerVersion): read once. */
  async function serverInfo() {
    if (!server) server = await jellyfin.get('/System/Info').catch(() => null);
    return server ?? {};
  }

  /** The changes as the Webhook plugin's payloads, handed on one by one (added: with Jellyfin's overview and genres). */
  async function emit(added, removed) {
    let details = new Map();
    try {
      details = await libraryApi.details(added.map((r) => r.id));
    } catch (error) {
      log(`library: couldn't read the new items' overviews (${error.message})`);
    }
    const info = await serverInfo();
    const base = { server: info, serverUrl: serverUrl(), now: now() };
    const showOf = (r, from) => (r.seriesId ? from.get(r.seriesId) : null);
    for (const r of removed) onItem(webhookPayload('ItemDeleted', r, { ...base, show: showOf(r, removedLately) ?? showOf(r, items) }));
    for (const r of added) onItem(webhookPayload('ItemAdded', r, { ...base, item: details.get(r.id), show: showOf(r, items) }));
  }

  /** The waiting items whose movie or show has its provider ids now (or that waited long enough): told. */
  function ready() {
    const out = [];
    for (const [id, reads] of waiting) {
      const r = items.get(id);
      if (!r) {
        // Gone before it was told
        waiting.delete(id);
        continue;
      }
      const head = r.type === 'Movie' || r.type === 'Series' ? r : (items.get(r.seriesId) ?? r);
      if (hasIds(head) || reads + 1 >= WAIT_READS) {
        if (!hasIds(head)) log(`library: ${r.type} "${r.name}" still has no provider ids after ${WAIT_READS} reads: told as it is`);
        out.push(r);
        waiting.delete(id);
      } else waiting.set(id, reads + 1);
    }
    return out;
  }

  /** Reads it again and tells what changed. Resolves to { added, removed } (empty the first time). */
  function refresh() {
    if (running) return running;
    running = (async () => {
      const next = await read();
      lastOk = now();
      if (!known) {
        items = next;
        known = true;
        save();
        log(`library: ${items.size} items indexed (${folders.map((f) => `${f.name}${f.leaving ? ' [leaving soon]' : ''}`).join(', ')})`);
        return { added: [], removed: [] };
      }
      const fresh = [...next.values()].filter((r) => !items.has(r.id));
      const removed = [...items.values()].filter((r) => !next.has(r.id));
      const before = items;
      const waited = waiting.size;
      items = next;
      for (const [id, r] of removedLately) if (now() - r.at > 86400000) removedLately.delete(id);
      for (const r of removed) removedLately.set(r.id, { ...r, at: now() });
      const mass = (n) => n > MASS.count && n > before.size * MASS.share;
      if (mass(fresh.length) || mass(removed.length)) {
        save();
        log(`library: ${fresh.length} items appeared and ${removed.length} vanished at once: taken as they are, nothing told or removed (Jellyfin rescanning a library, or its disk?)`);
        return { added: [], removed: [] };
      }
      for (const r of fresh) waiting.set(r.id, 0);
      const added = ready();
      const held = fresh.filter((r) => waiting.has(r.id));
      if (held.length) log(`library: ${held.length} new item${held.length > 1 ? 's' : ''} waiting for ${held.length > 1 ? 'their' : 'its'} metadata (provider ids) before being told`);
      // What went is kept elsewhere first (deletion.mjs), then forgotten here
      if (removed.length) onRemoved(removed.map((r) => removedLately.get(r.id)));
      if (fresh.length || removed.length || waited || dirty) save();
      if (!added.length && !removed.length) return { added, removed };
      // Handed on, not handled here: a deletion waits out its settle time and reads the index again meanwhile
      await emit(added, removed).catch((error) => log(`library: ${error.message}`));
      return { added, removed };
    })().finally(() => (running = null));
    return running;
  }

  const libraryApi = {
    refresh,
    get: (id) => items.get(id),
    /** An item removed in the last day, as the index had it. */
    gone: (id) => removedLately.get(id),
    /**
     * Whether a movie or episode is another copy of one its library has, or had until just now (a file replaced by a
     * better one is a new item, and the old one goes just before or after). Not of a missing episode's placeholder, which
     * has no file. but: ids that don't count (added with it).
     */
    another(rec, but = new Set()) {
      const same = (r) =>
        r.id !== rec.id && !but.has(r.id) && r.type === rec.type && !!r.path && r.library === rec.library &&
        (rec.type === 'Movie' ? !!rec.tmdb && r.tmdb === rec.tmdb : rec.type === 'Episode' && rec.season != null && rec.episode != null && r.seriesId === rec.seriesId && r.season === rec.season && r.episode === rec.episode);
      return !rec.leaving && ([...items.values()].some(same) || [...removedLately.values()].some((r) => now() - r.at < REPLACED && same(r)));
    },
    waiting: () => [...waiting.keys()],
    all: () => [...items.values()],
    folders: () => folders,
    loaded: () => known,
    lastOk: () => lastOk,
    /** Overviews and runtimes (not kept in the index): id → Jellyfin's item. */
    async details(ids) {
      if (!ids.length) return new Map();
      const list = (await jellyfin.get(`/Items?Ids=${ids.join(',')}&Fields=${DETAILS}&EnableImages=false&EnableUserData=false`))?.Items ?? [];
      return new Map(list.map((i) => [i.Id, i]));
    },
  };
  return libraryApi;
}
