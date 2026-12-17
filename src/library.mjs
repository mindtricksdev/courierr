// Jellyfin's library, as an index Courierr keeps: every movie, show, season and episode (id → name, type, year, provider
// ids, path, library, show and season numbers), so an item that's gone can still be described and looked up in Radarr
// or Sonarr. Jellyfin's socket doesn't tell an API key about library changes (it sends LibraryChanged only to users'
// sessions), so the index is read again every LIBRARY_POLL_SECONDS (one Items call, about 50 ms for 600 items) and
// compared: what's new was added, what's missing was removed. It's kept in DATA_DIR/library.json, so what changed while
// Courierr was stopped is told when it starts again; the very first read tells nothing.
//
// Janitorr's Leaving Soon libraries (a Jellyfin library whose name says "leaving soon", or whose folder is
// leaving_soon / leaving-soon) hold copies (symlinks) of what's about to be deleted: their items are marked `leaving`.
// A copy going away is never a deletion.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

const FIELDS = 'ProviderIds,Path,ParentId';
const TYPES = 'Movie,Series,Season,Episode';
// More than this many items appearing or vanishing at once isn't the library changing but Jellyfin (or its disk) having
// trouble, or a library added: taken in silently, nothing told, nothing removed
const MASS = { count: 50, share: 0.3 };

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
 * { jellyfin (api.mjs), file (library.json, or null), log, onChange({ added, removed }) }.
 * Returns { refresh(), get(id), all(), folders(), loaded(), details(ids), lastOk() }.
 */
export function libraryIndex({ jellyfin, file = null, log, onChange = async () => {}, now = () => Date.now() }) {
  let items = new Map();
  let folders = [];
  let known = false;
  let lastOk = 0;
  let running = null;
  try {
    if (file) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      items = new Map(saved.items.map((r) => [r.id, r]));
      known = true;
    }
  } catch {
    // None yet: the first read builds it and tells nothing
  }

  function save() {
    if (!file) return;
    try {
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ savedAt: new Date(now()).toISOString(), items: [...items.values()] }));
      renameSync(tmp, file);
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
    return next;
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
      const added = [...next.values()].filter((r) => !items.has(r.id));
      const removed = [...items.values()].filter((r) => !next.has(r.id));
      const before = items;
      items = next;
      if (!added.length && !removed.length) return { added, removed };
      save();
      const mass = (n) => n > MASS.count && n > before.size * MASS.share;
      if (mass(added.length) || mass(removed.length)) {
        log(`library: ${added.length} items appeared and ${removed.length} vanished at once: taken as they are, nothing told or removed (Jellyfin rescanning a library, or its disk?)`);
        return { added: [], removed: [] };
      }
      const change = { added, removed };
      // Not waited for: a deletion waits out its settle time and reads the index again meanwhile
      onChange(change);
      return change;
    })().finally(() => (running = null));
    return running;
  }

  return {
    refresh,
    get: (id) => items.get(id),
    all: () => [...items.values()],
    folders: () => folders,
    loaded: () => known,
    lastOk: () => lastOk,
    /** Overviews and runtimes (not kept in the index): id → Jellyfin's item. */
    async details(ids) {
      if (!ids.length) return new Map();
      const list = (await jellyfin.get(`/Items?Ids=${ids.join(',')}&Fields=Overview,ProviderIds&EnableImages=false&EnableUserData=false`))?.Items ?? [];
      return new Map(list.map((i) => [i.Id, i]));
    },
  };
}
