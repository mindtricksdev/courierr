// Jellyfin's library, as an index Courierr keeps: every movie, show, season and episode (id → name, type, year,
// provider ids, path, library, show and season numbers), so an item that's gone can still be described and looked up in
// Radarr or Sonarr. Jellyfin's socket doesn't tell an API key about library changes (it sends LibraryChanged only to
// users' sessions), so the index is read again every 30 s (one Items call, about 50 ms for 600 items) and compared.
// It's kept in /config/library.json, so what changed while Courierr was stopped is told when it starts again; the very
// first read (or a start without the file) tells nothing.
//
// What changed becomes exactly what Jellyfin's Webhook plugin would have sent (library/payload.mjs), one payload per
// item, handed to the same handler a webhook would feed (items.mjs). Like the plugin, an added movie or show is held
// until Jellyfin has its provider ids (its metadata is fetched after the item appears), at most 10 reads (5 minutes),
// then sent as it is; its seasons and episodes wait with it, so a new show still arrives as one batch.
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
import { saveJson, trimSlash } from './files.mjs';
import { hasIds, isLeavingSoon, matchKeys, record, withFiles } from './library/item.mjs';
import { webhookPayload } from './library/payload.mjs';

const TYPES = 'Movie,Series,Season,Episode';
/** Shows first, so their seasons and episodes can take their library. */
const ORDER = { Series: 0, Movie: 1, Season: 2, Episode: 3 };
const ONLY = 'EnableImages=false&EnableUserData=false';

/**
 * More than this many items appearing or vanishing at once isn't the library changing but Jellyfin (or its disk) having
 * trouble, or a library added: taken in silently, nothing told, nothing removed.
 */
const MASS = { count: 50, share: 0.3 };
/** The Webhook plugin's patience for an added item without provider ids (it retries every 30 s, 10 times). */
const WAIT_READS = 10;
/** An item stays marked Leaving Soon this long after its copy went. */
const SOON_KEPT = 3 * 86400000;
/** What went is remembered this long, to describe its deletion. */
const GONE_KEPT = 86400000;
/** A file replaced by another: the old item goes this long at most before the new one is told. */
const REPLACED = 3600000;
/** Sizes are read for this many items per call. */
const SIZE_BATCH = 100;

const orderOf = (item) => ORDER[item.Type] ?? 9;

/** Whether two records are the same movie or episode (its number in its show): two files of it. */
function isSameWork(a, b) {
  if (a.type !== b.type) return false;
  if (a.type === 'Movie') return !!a.tmdb && a.tmdb === b.tmdb;
  if (a.type !== 'Episode' || a.season == null || a.episode == null) return false;
  return a.seriesId === b.seriesId && a.season === b.season && a.episode === b.episode;
}

/**
 * { jellyfin (api.mjs), file (library.json, or null), log, onItem(payload) (each change, as the Webhook plugin's
 *   payload: items.mjs handles it), onRemoved(records) (what went, before library.json forgets it: deletion.mjs keeps
 *   it, so a stop in between loses nothing), serverUrl() (the plugin's ServerUrl: Jellyfin's public address), now }.
 * Returns { refresh(), get(id), gone(id), another(record, but), all(), folders(), loaded(), details(ids), lastOk(),
 * waiting() }.
 */
export function libraryIndex({
  jellyfin,
  file = null,
  log,
  onItem = () => {},
  onRemoved = () => {},
  serverUrl = () => '',
  now = () => Date.now(),
}) {
  let items = new Map();
  let folders = [];
  let isKnown = false;
  let lastOk = 0;
  let running = null;
  // The index changed beyond what's added and removed (a size read, a Leaving Soon mark set or dropped): to be kept
  let isDirty = false;
  // Added, not told yet: id → reads waited for its (or its show's) provider ids
  let waiting = new Map();
  // Removed lately: id → its record, and when (`at`)
  const removedLately = new Map();
  // Jellyfin's name, id and version, once read
  let server = null;
  try {
    if (file) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      items = new Map(saved.items.map((r) => [r.id, r]));
      waiting = new Map(saved.waiting ?? []);
      isKnown = true;
    }
  } catch {
    // None yet: the first read builds it and tells nothing
  }

  function save() {
    isDirty = false;
    if (!file) return;
    try {
      saveJson(file, { savedAt: new Date(now()).toISOString(), items: [...items.values()], waiting: [...waiting] });
    } catch (error) {
      log(`library: couldn't keep the index (${error.message})`);
    }
  }

  // ---- reading Jellyfin

  /** Jellyfin's items for a query; undefined when it doesn't answer with a list. */
  const ask = async (query) => (await jellyfin.get(`/Items?${query}&${ONLY}`))?.Items;

  /** Jellyfin's libraries and items now: a new index. Throws when Jellyfin can't be read. */
  async function read() {
    folders = ((await jellyfin.get('/Library/VirtualFolders')) ?? []).map((f) => ({
      id: f.ItemId,
      name: f.Name,
      type: f.CollectionType,
      locations: (f.Locations ?? []).map(trimSlash),
      leaving: isLeavingSoon(f),
    }));
    const list = await ask(`Recursive=true&IncludeItemTypes=${TYPES}&Fields=ProviderIds,Path,ParentId`);
    if (!Array.isArray(list)) throw new Error("Jellyfin's item list isn't a list");
    const next = new Map();
    for (const item of list.toSorted((a, b) => orderOf(a) - orderOf(b)))
      next.set(item.Id, record(item, folders, item.SeriesId ? next.get(item.SeriesId) : null));
    markLeaving(next);
    await addSizes(next);
    return next;
  }

  /** Every real item with a Leaving Soon copy now: `soon` = now; one whose copy went lately keeps its mark. */
  function markLeaving(next) {
    const t = now();
    const all = [...next.values()];
    const copies = new Set(all.filter((r) => r.leaving).flatMap((r) => matchKeys(r, next)));
    for (const r of all) {
      if (r.leaving) continue;
      const before = items.get(r.id)?.soon;
      if (matchKeys(r, next).some((key) => copies.has(key))) r.soon = t;
      else if (before && t - before < SOON_KEPT) r.soon = before;
      if (!r.soon !== !before) isDirty = true;
    }
  }

  /**
   * Movies' and episodes' sizes: kept from the last read for the same file, read from Jellyfin for the rest (0: it
   * doesn't say); seasons and shows: the sum of their episodes'. A failed read leaves them for the next one.
   */
  async function addSizes(next) {
    const files = [...next.values()].filter((r) => !r.leaving && (r.type === 'Movie' || r.type === 'Episode'));
    const missing = [];
    for (const r of files) {
      const before = items.get(r.id);
      if (before?.size !== undefined && before.path === r.path) r.size = before.size;
      else missing.push(r);
    }
    try {
      for (let i = 0; i < missing.length; i += SIZE_BATCH) await readSizes(missing.slice(i, i + SIZE_BATCH));
    } catch (error) {
      const what = `${missing.length} item size${missing.length > 1 ? 's' : ''}`;
      log(`library: couldn't read ${what} (${error.message}): next time`);
    }
    sumSizes(next);
  }

  async function readSizes(records) {
    const list = (await ask(`Ids=${records.map((r) => r.id).join(',')}&Fields=MediaSources`)) ?? [];
    const byId = new Map(list.map((item) => [item.Id, item]));
    for (const r of records) {
      const item = byId.get(r.id);
      if (!item) continue;
      r.size = (item.MediaSources ?? []).reduce((sum, source) => sum + (Number(source.Size) || 0), 0);
      isDirty = true;
    }
  }

  function sumSizes(next) {
    const sums = new Map();
    const add = (key, bytes) => sums.set(key, (sums.get(key) ?? 0) + bytes);
    const seasonKey = (seriesId, season) => `${seriesId}:${season}`;
    for (const r of next.values()) {
      if (r.type !== 'Episode' || r.leaving || !r.size) continue;
      add(r.seriesId, r.size);
      add(seasonKey(r.seriesId, r.season), r.size);
    }
    for (const r of next.values()) {
      const sum = r.type === 'Season' ? sums.get(seasonKey(r.seriesId, r.season)) : sums.get(r.id);
      if (sum && (r.type === 'Series' || r.type === 'Season')) r.size = sum;
    }
  }

  /** The items with their overview, genres and runtime (not kept in the index): id → Jellyfin's item. */
  async function details(ids) {
    if (!ids.length) return new Map();
    const list = await ask(`Ids=${ids.join(',')}&Fields=Overview,ProviderIds,Genres,Taglines,PremiereDate`);
    return new Map((list ?? []).map((item) => [item.Id, item]));
  }

  // ---- telling what changed

  /**
   * The changes as the Webhook plugin's payloads, handed on one by one (added: with Jellyfin's overview and genres).
   */
  async function emit(added, removed) {
    let more = new Map();
    try {
      more = await details(added.map((r) => r.id));
    } catch (error) {
      log(`library: couldn't read the new items' overviews (${error.message})`);
    }
    server ??= await jellyfin.get('/System/Info').catch(() => null);
    const base = { server: server ?? {}, serverUrl: serverUrl(), now: now() };
    for (const r of removed) {
      const show = removedLately.get(r.seriesId) ?? items.get(r.seriesId);
      onItem(webhookPayload('ItemDeleted', r, { ...base, show }));
    }
    for (const r of added)
      onItem(webhookPayload('ItemAdded', r, { ...base, item: more.get(r.id), show: items.get(r.seriesId) }));
  }

  /** The waiting items whose movie or show has its provider ids now (or that waited long enough): to be told. */
  function takeReady() {
    const ready = [];
    for (const [id, reads] of waiting) {
      const r = items.get(id);
      if (!r) {
        // Gone before it was told
        waiting.delete(id);
        continue;
      }
      const isWhole = r.type === 'Movie' || r.type === 'Series';
      const has = hasIds(isWhole ? r : (items.get(r.seriesId) ?? r));
      if (!has && reads + 1 < WAIT_READS) {
        waiting.set(id, reads + 1);
        continue;
      }
      if (!has)
        log(`library: ${r.type} "${r.name}" still has no provider ids after ${WAIT_READS} reads: told as it is`);
      ready.push(r);
      waiting.delete(id);
    }
    return ready;
  }

  function sayHeld(held) {
    if (!held.length) return;
    const [what, their] = held.length > 1 ? ['new items', 'their'] : ['new item', 'its'];
    log(`library: ${held.length} ${what} waiting for ${their} metadata (provider ids) before being told`);
  }

  /** The first read: what's there, nothing told. */
  function begin(next) {
    items = next;
    isKnown = true;
    save();
    const names = folders.map((f) => `${f.name}${f.leaving ? ' [leaving soon]' : ''}`);
    log(`library: ${items.size} items indexed (${names.join(', ')})`);
  }

  async function readAndTell() {
    const next = await read();
    lastOk = now();
    if (!isKnown) {
      begin(next);
      return { added: [], removed: [] };
    }
    const fresh = [...next.values()].filter((r) => !items.has(r.id));
    const removed = [...items.values()].filter((r) => !next.has(r.id));
    const sizeBefore = items.size;
    const hadWaiting = waiting.size > 0;
    items = next;
    for (const [id, r] of removedLately) if (now() - r.at > GONE_KEPT) removedLately.delete(id);
    for (const r of removed) removedLately.set(r.id, { ...r, at: now() });

    const isMass = (n) => n > MASS.count && n > sizeBefore * MASS.share;
    if (isMass(fresh.length) || isMass(removed.length)) {
      save();
      const what = `${fresh.length} items appeared and ${removed.length} vanished at once`;
      const why = 'Jellyfin rescanning a library, or its disk?';
      log(`library: ${what}: taken as they are, nothing told or removed (${why})`);
      return { added: [], removed: [] };
    }

    for (const r of withFiles(fresh)) waiting.set(r.id, 0);
    const added = takeReady();
    sayHeld(fresh.filter((r) => waiting.has(r.id)));
    // What went is kept elsewhere first (deletion.mjs), then forgotten here
    const gone = withFiles(removed);
    if (gone.length) onRemoved(gone.map((r) => removedLately.get(r.id)));
    if (fresh.length || removed.length || hadWaiting || isDirty) save();
    // Handed on, not handled here: a deletion waits out its settle time and reads the index again meanwhile
    if (added.length || gone.length) await emit(added, gone).catch((error) => log(`library: ${error.message}`));
    return { added, removed: gone };
  }

  return {
    /** Reads it again and tells what changed. Resolves to { added, removed } (empty the first time). */
    refresh() {
      running ??= readAndTell().finally(() => {
        running = null;
      });
      return running;
    },
    get: (id) => items.get(id),
    /** An item removed in the last day, as the index had it. */
    gone: (id) => removedLately.get(id),
    /**
     * Whether a movie or episode is another copy of one its library has, or had until just now (a file replaced by a
     * better one is a new item, and the old one goes just before or after). Not of a missing episode's placeholder,
     * which has no file. `but`: ids that don't count (added with it).
     */
    another(rec, but = new Set()) {
      if (rec.leaving) return false;
      const isCopy = (r) =>
        r.id !== rec.id && !but.has(r.id) && !!r.path && r.library === rec.library && isSameWork(rec, r);
      const justGone = [...removedLately.values()].filter((r) => now() - r.at < REPLACED);
      return [...items.values(), ...justGone].some(isCopy);
    },
    waiting: () => [...waiting.keys()],
    all: () => [...items.values()],
    folders: () => folders,
    loaded: () => isKnown,
    lastOk: () => lastOk,
    details,
  };
}
