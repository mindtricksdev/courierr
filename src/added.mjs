// What's new in Jellyfin's library (library.mjs tells it): "X is now available on Jellyfin", or "X is leaving soon"
// for a copy in Janitorr's Leaving Soon libraries. Told once per thing: a new show once (not each season and episode
// with it), a new season of a show once, a new episode alone each; a show arriving in Leaving Soon once per season
// (Janitorr lists seasons).
import { itemTitle, watching, poster, runtime, eventItem, pad } from './text.mjs';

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

/** { library, notify, event, log, publicUrl(), changed() } → announce(added, { test }). */
export function announcer({ library, notify, event, log, publicUrl = () => '', changed = () => {} }) {
  return async function announce(added, { test = false } = {}) {
    const list = heads(added);
    if (!list.length) return [];
    let details = new Map();
    try {
      details = await library.details(list.filter((r) => !r.leaving).map((r) => r.id));
    } catch (error) {
      log(`library: couldn't read the new items' overviews (${error.message})`);
    }
    const out = [];
    for (const it of list) {
      const show = it.seriesId ? library.get(it.seriesId) : null;
      const full = { ...it, year: it.year ?? show?.year, overview: details.get(it.id)?.Overview ?? '', runtimeTicks: details.get(it.id)?.RunTimeTicks ?? it.runtimeTicks };
      log(`jellyfin: ${it.type} "${watching(it)}" added${it.leaving ? ' (a Leaving Soon copy)' : ''}`);
      event('jellyfin', it.leaving ? 'leaving_soon' : 'item_added', { item: eventItem(it, { ids: true }) }, { test });
      out.push(await notify(it.leaving ? leavingSoon(full) : available(full, show, publicUrl()), { test }));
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
    message: `Janitorr deletes it in about 14 days unless someone watches it. To keep it, tag it janitorr_keep in ${it.type === 'Movie' ? 'Radarr' : 'Sonarr'}.`,
    // One message per movie or show season (a later one replaces it instead of piling up)
    icon: 'mdi:clock-alert-outline',
    color: '#FF9800',
    tag: `jellyfin_leaving ${itemTitle(it)} ${it.season ?? ''}`,
    group: 'jellyfin_leaving',
  };
}

function available(it, show, publicUrl) {
  const year = it.year ? ` (${it.year})` : '';
  const rt = runtime(it.runtimeTicks);
  let lines;
  if (it.type === 'Movie') lines = [`Movie ${it.name}${year}`, rt && `Runtime ${rt}`, it.overview];
  else if (it.type === 'Season') lines = [`Series ${it.series}${year}`, it.name, it.overview];
  else if (it.type === 'Series') lines = [`Series ${it.name}${year}`, it.overview];
  else lines = [`Series ${it.series}${year}`, `Episode S${pad(it.season ?? 0)}E${pad(it.episode ?? 0)} - ${it.name}`, rt && `Runtime ${rt}`, it.overview];
  const note = { title: `${itemTitle(it)} is now available on Jellyfin`, message: lines.filter(Boolean).join('\n'), icon: 'mdi:plus-circle', color: '#2196F3', tag: 'jellyfin_added', group: 'jellyfin', image: poster(it, publicUrl) };
  const imdb = it.imdb ?? (it.type !== 'Movie' ? show?.imdb : undefined);
  if (imdb) note.actions = [{ action: 'URI', title: 'View on IMDB', uri: `https://www.imdb.com/title/${imdb}` }];
  return note;
}
