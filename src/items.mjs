// Jellyfin's library events, as its Webhook plugin sends them (NotificationType ItemAdded / ItemDeleted, its default
// data object: ItemId, ItemType, Name, Year, SeriesName, SeriesId, SeasonNumber, EpisodeNumber, Overview, RunTimeTicks,
// Provider_tmdb / _imdb / _tvdb, ...). Today library.mjs makes them by comparing the library every 30 s; a push source
// (the plugin's webhook, if it ever earns its place) would call the same handle(payload).
//
// The plugin sends one payload per item (a new show: the show, each season, each episode), so they're gathered for a
// moment (BATCH_MS) and handled together: a new show is told once, a show's deletion is checked once.
// Each payload is matched to Courierr's library index (its path says whether it's a Leaving Soon copy, its show's
// numbers); an item the index never had is described from the payload alone. The same item handed over twice within
// an hour is handled once.
import { plainId } from './library/item.mjs';

export const BATCH_MS = 2000;
const DEDUP_MS = 3600000;

/** An index record from the plugin's payload alone (an item Courierr's index never had). */
export function fromPayload(p) {
  const isSet = (v) => v !== undefined && v !== null && v !== '';
  const n = (v) => (isSet(v) ? Number(v) : undefined);
  const s = (v) => (isSet(v) ? String(v) : undefined);
  return {
    id: plainId(String(p.ItemId)),
    type: p.ItemType,
    name: p.Name ?? '',
    year: n(p.Year),
    tmdb: s(p.Provider_tmdb),
    imdb: s(p.Provider_imdb),
    tvdb: s(p.Provider_tvdb),
    seriesId: p.SeriesId ? plainId(String(p.SeriesId)) : undefined,
    series: s(p.SeriesName),
    season: n(p.SeasonNumber),
    episode: p.ItemType === 'Episode' ? n(p.EpisodeNumber) : undefined,
    runtimeTicks: n(p.RunTimeTicks) || undefined,
    leaving: false,
  };
}

/**
 * { library (library.mjs: get, gone, refresh), announce(records) (added.mjs), deletions ({ handle(records) }:
 *   deletion.mjs), log, batchMs, now }. Returns { handle(payload) → a promise settled once its batch is handled }.
 */
export function libraryEvents({ library, announce, deletions, log, batchMs = BATCH_MS, now = () => Date.now() }) {
  let batch = null;
  // What was handed over lately (type and id → when): the same item sent twice is told once
  const seen = new Map();

  /** The payloads as index records, each item once; `lookup(id)`: what the index knows of it. */
  async function records(payloads, lookup) {
    const out = new Map();
    for (const p of payloads) {
      const id = plainId(String(p.ItemId));
      const known = await lookup(id);
      // Jellyfin's overview, release date and runtime ride with the payload (the index doesn't keep them)
      out.set(id, {
        ...(known ?? fromPayload(p)),
        overview: p.Overview || undefined,
        released: p.PremiereDate || undefined,
        runtimeTicks: (known?.runtimeTicks ?? Number(p.RunTimeTicks)) || undefined,
      });
    }
    return [...out.values()];
  }

  /** A push source can be ahead of the index: read again once. */
  async function inLibrary(id) {
    if (!library.get(id)) await library.refresh().catch(() => {});
    return library.get(id);
  }

  async function run({ added, deleted }) {
    const jobs = [];
    if (deleted.length)
      jobs.push(records(deleted, (id) => library.gone(id) ?? library.get(id)).then((r) => deletions.handle(r)));
    if (added.length) jobs.push(records(added, inLibrary).then((r) => announce(r)));
    await Promise.all(jobs);
  }

  function handle(payload) {
    const type = payload?.NotificationType;
    if (type !== 'ItemAdded' && type !== 'ItemDeleted') {
      log(`jellyfin: ${type ?? 'a payload without NotificationType'}: nothing to tell`);
      return Promise.resolve();
    }
    const id = plainId(String(payload.ItemId));
    for (const [k, at] of seen) if (now() - at > DEDUP_MS) seen.delete(k);
    if (seen.has(`${type} ${id}`)) return Promise.resolve();
    seen.set(`${type} ${id}`, now());
    // Added after it went (or gone after it came): told again
    seen.delete(`${type === 'ItemAdded' ? 'ItemDeleted' : 'ItemAdded'} ${id}`);
    if (!batch) {
      const b = { added: [], deleted: [] };
      b.done = new Promise((resolve) => {
        setTimeout(() => {
          if (batch === b) batch = null;
          resolve(run(b));
        }, batchMs);
      });
      batch = b;
    }
    (type === 'ItemAdded' ? batch.added : batch.deleted).push(payload);
    return batch.done;
  }

  return { handle };
}
