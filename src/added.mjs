// What's new in Jellyfin's library (items.mjs hands it over, from the Webhook plugin's ItemAdded payloads): "X was added to Jellyfin" ("New episode of X"), or "X is leaving soon"
// for a copy in Janitorr's Leaving Soon libraries. Told once per thing: a new show once (not each season and episode
// with it), a new season of a show once, a new episode alone each; a show arriving in Leaving Soon once per season
// (Janitorr lists seasons).
import { itemTitle, watching, poster, eventItem, duration } from './text.mjs';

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
 * { library, notify, event, log, requested (requested.mjs: tells what someone asked for itself), publicUrl(), changed() } →
 * announce(added records, { test }).
 */
export function announcer({ library, notify, event, log, requested = null, publicUrl = () => '', changed = () => {} }) {
  return async function announce(added, { test = false } = {}) {
    const list = heads(added);
    if (!list.length) return [];
    const out = [];
    const theirs = (!test && (await requested?.arrived(added).catch((error) => void log(`requested: ${error.message}: told as any other`)))) || new Set();
    for (const it of list) {
      const show = it.seriesId ? library.get(it.seriesId) : null;
      // The overview and runtime came with the payload (Jellyfin's own, read when the item was told)
      const full = { ...it, year: it.year ?? show?.year, overview: it.overview ?? '' };
      log(`jellyfin: ${it.type} "${watching(it)}" added${it.leaving ? ' (a Leaving Soon copy)' : ''}`);
      event('jellyfin', it.leaving ? 'leaving_soon' : 'item_added', { item: eventItem(it, { ids: true }) }, { test });
      if (!theirs.has(it.id)) out.push(await notify(it.leaving ? leavingSoon(full) : available(full, show, publicUrl(), it.type === 'Episode' && it.seriesId ? await requested?.releasedText([it]) : ''), { test }));
    }
    if (!test && list.some((r) => !r.leaving)) changed();
    return out;
  };
}

function leavingSoon(it) {
  const show = it.series || it.name;
  const title = it.type === 'Movie' ? `${it.name} is leaving soon` : `${show}${it.season != null ? ` season ${it.season}` : ''} is leaving soon`;
  return {
    title,
    message: `Deleted in about ${duration(14 * 86400)} unless someone watches it. To keep it, tag it janitorr_keep in ${it.type === 'Movie' ? 'Radarr' : 'Sonarr'}.`,
    // One message per movie or show season (a later one replaces it instead of piling up)
    icon: 'mdi:clock-alert-outline',
    color: '#FF9800',
    tag: `jellyfin_leaving ${itemTitle(it)} ${it.season ?? ''}`,
    group: 'jellyfin_leaving',
    channel: 'Media library',
  };
}

/** when: when an episode was released, in words. */
function available(it, show, publicUrl, when) {
  const year = it.year ? ` (${it.year})` : '';
  const overview = String(it.overview ?? '').trim();
  let title;
  let message;
  if (it.type === 'Episode') {
    title = `New episode of ${it.series}`;
    const numbered = it.season != null && it.episode != null ? `Season ${it.season}, episode ${it.episode}` : 'An episode';
    message = [`${numbered}${it.name ? `, "${it.name}"` : ''}, is ready to watch.${when ? ` ${when}` : ''}`, overview].filter(Boolean).join('\n');
  } else {
    title = `${it.type === 'Season' ? `${it.series} ${it.name.toLowerCase().startsWith('season') ? it.name.toLowerCase() : it.name}` : `${it.name}${year}`} was added to Jellyfin`;
    message = overview || 'Ready to watch.';
  }
  const note = { title, message, icon: 'mdi:plus-circle', color: '#2196F3', tag: 'jellyfin_added', group: 'jellyfin', channel: 'Media library', image: poster(it, publicUrl) };
  const imdb = it.imdb ?? (it.type !== 'Movie' ? show?.imdb : undefined);
  if (imdb) note.actions = [{ action: 'URI', title: 'View on IMDB', uri: `https://www.imdb.com/title/${imdb}` }];
  return note;
}
