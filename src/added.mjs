// What's new in Jellyfin's library (items.mjs hands it over, from the Webhook plugin's ItemAdded payloads): "X was
// added to Jellyfin" ("New episode of X"). A copy in Janitorr's Leaving Soon libraries is only an event here (its
// message: leaving.mjs). Told once per thing: a new show once (not each season and episode with it), a new season of a
// show once, a new episode alone each; a show arriving in Leaving Soon once per season (Janitorr lists seasons). A
// better copy of a movie or an episode that was there already is only an event too.
import { watching, poster, eventItem, numbered } from './text.mjs';

/** The items worth a message among those added (the rest came with them). */
export function heads(added) {
  const ids = new Set(added.map((r) => r.id));
  const seasons = new Set(added.filter((r) => r.type === 'Season').map((r) => `${r.seriesId}|${r.season}`));
  const seriesWithSeasons = new Set(added.filter((r) => r.type === 'Season').map((r) => r.seriesId));
  return added.filter((r) => {
    if (r.type === 'Movie') return true;
    if (r.leaving) {
      // Leaving Soon: per season; the show alone when none of its seasons came; episodes never alone
      if (r.type === 'Series') return !seriesWithSeasons.has(r.id);
      return r.type === 'Season';
    }
    if (r.type === 'Series') return true;
    if (r.type === 'Season') return !ids.has(r.seriesId);
    if (r.type === 'Episode') return !ids.has(r.seriesId) && !seasons.has(`${r.seriesId}|${r.season}`);
    return false;
  });
}

/**
 * { library, notify, event, log, requested (requested.mjs: tells what someone asked for itself), publicUrl(),
 * changed() } → announce(added records, { test }), which resolves to what notify() gave for each one told.
 */
export function announcer({ library, notify, event, log, requested = null, publicUrl = () => '', changed = () => {} }) {
  /** The ids of those requested.mjs tells itself; none when it can't say. */
  async function toldThere(added) {
    try {
      return (await requested?.arrived(added)) ?? new Set();
    } catch (error) {
      log(`requested: ${error.message}: told as any other`);
      return new Set();
    }
  }

  return async function announce(added, { test = false } = {}) {
    const list = heads(added);
    if (!list.length) return [];
    const out = [];
    const ids = new Set(added.map((r) => r.id));
    const theirs = test ? new Set() : await toldThere(added);
    for (const it of list) {
      const what = `jellyfin: ${it.type} "${watching(it)}"`;
      log(`${what} added${it.leaving ? ' (a Leaving Soon copy)' : ''}`);
      event('jellyfin', it.leaving ? 'leaving_soon' : 'item_added', { item: eventItem(it, { ids: true }) }, { test });
      if (theirs.has(it.id) || it.leaving) continue;
      if (!test && library.another(it, ids)) {
        log(`${what}: another copy of one that was there already: not told`);
        continue;
      }
      const show = it.seriesId ? library.get(it.seriesId) : null;
      const when = it.type === 'Episode' && it.seriesId ? await requested?.releasedText([it]) : '';
      out.push(await notify(addedNote(it, { show, when, publicUrl: publicUrl() }), { test }));
    }
    if (!test && list.some((r) => !r.leaving)) changed();
    return out;
  };
}

/** "New episode of X", "X was added to Jellyfin". when: when an episode was released, in words. */
function addedNote(it, { show, when, publicUrl }) {
  const imdb = it.imdb ?? (it.type === 'Movie' ? undefined : show?.imdb);
  const overview = String(it.overview ?? '').trim();
  const ready = it.type === 'Episode' ? `${episodeName(it)} is ready to watch.${when ? ` ${when}` : ''}` : '';
  return {
    title: it.type === 'Episode' ? `New episode of ${it.series}` : `${nameOf(it, show)} was added to Jellyfin`,
    message: [ready, overview].filter(Boolean).join('\n') || 'Ready to watch.',
    icon: 'mdi:plus-circle',
    color: '#2196F3',
    tag: 'jellyfin_added',
    group: 'jellyfin',
    channel: 'Media library',
    image: poster(it, publicUrl),
    ...(imdb ? { actions: [{ action: 'URI', title: 'View on IMDB', uri: `https://www.imdb.com/title/${imdb}` }] } : {}),
  };
}

/** 'S1E8 "Its name"', with what's known of it. */
function episodeName(it) {
  const number = it.season != null && it.episode != null && numbered(it);
  return [number, it.name && `"${it.name}"`].filter(Boolean).join(' ') || 'An episode';
}

/** "Harbor Lights season 2", "Harbor Lights Specials"; a movie or a show with its year. */
function nameOf(it, show) {
  if (it.type === 'Season') {
    const name = it.name.toLowerCase();
    return `${it.series} ${name.startsWith('season') ? name : it.name}`;
  }
  const year = it.year ?? show?.year;
  return `${it.name}${year ? ` (${year})` : ''}`;
}
