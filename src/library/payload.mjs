// A change in the library as Jellyfin's Webhook plugin would have sent it: its data object, as "Send All Properties"
// posts it (DataObjectHelpers.GetBaseDataObject and AddBaseItemData, field for field, without the media streams).

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** Jellyfin's id as a .NET Guid prints it (the plugin's ItemId): 8-4-4-4-12. Other ids as they are. */
export const guid = (id) =>
  typeof id === 'string' && /^[0-9a-f]{32}$/i.test(id)
    ? `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`.toLowerCase()
    : id;

/** A date as .NET's DateTime.Now serializes it: local time with its offset. */
function localStamp(t) {
  const offset = -new Date(t).getTimezoneOffset();
  const local = new Date(t + offset * 60000).toISOString().slice(0, -1);
  const sign = offset >= 0 ? '+' : '-';
  return `${local}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

function runTime(ticks) {
  const seconds = Math.floor(ticks / 1e7);
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

/** A number as the plugin sends it, in three widths: SeasonNumber: 2, SeasonNumber00: '02', SeasonNumber000: '002'. */
const numbers = (name, n) => (n == null ? {} : { [name]: n, [`${name}00`]: pad(n), [`${name}000`]: pad(n, 3) });

/** What every item has. */
function itemFields(rec, item) {
  const ticks = rec.runtimeTicks ?? item.RunTimeTicks ?? 0;
  return {
    Name: rec.name,
    Overview: item.Overview ?? '',
    Tagline: item.Taglines?.[0] ?? '',
    ItemId: guid(rec.id),
    ItemType: rec.type,
    RunTimeTicks: ticks,
    RunTime: runTime(ticks),
    Year: rec.year ?? undefined,
    PremiereDate: item.PremiereDate ? String(item.PremiereDate).slice(0, 10) : undefined,
    Genres: item.Genres?.length ? item.Genres.join(', ') : undefined,
  };
}

/** Its ids elsewhere: Provider_tmdb, Provider_imdb, … */
const providerFields = (ids) =>
  Object.fromEntries(
    Object.entries(ids)
      .filter(([, id]) => id)
      .map(([name, id]) => [`Provider_${name.toLowerCase()}`, String(id)]),
  );

/** What a season or an episode has besides: its show's name, id and year, and its numbers. */
function partFields(rec, item, show) {
  const isEpisode = rec.type === 'Episode';
  return {
    SeriesName: rec.series || undefined,
    SeriesId: rec.seriesId ? guid(rec.seriesId) : undefined,
    SeasonId: isEpisode && item.SeasonId ? guid(item.SeasonId) : undefined,
    ...(show?.year == null ? {} : { Year: show.year }),
    ...numbers('SeasonNumber', rec.season),
    ...(isEpisode ? numbers('EpisodeNumber', rec.episode) : {}),
  };
}

/**
 * The plugin's payload for an item. type: ItemAdded | ItemDeleted; `rec`: its record (item.mjs); `item`: Jellyfin's own
 * item when read (overview, genres, tagline, premiere date); `show`: the show's record; `server`: /System/Info.
 */
export function webhookPayload(
  type,
  rec,
  { item = {}, show = null, server = {}, serverUrl = '', now = Date.now() } = {},
) {
  const isPart = rec.type === 'Season' || rec.type === 'Episode';
  const fields = {
    ServerId: server.Id,
    ServerName: server.ServerName,
    ServerVersion: server.Version,
    ServerUrl: serverUrl || undefined,
    NotificationType: type,
    Timestamp: localStamp(now),
    UtcTimestamp: new Date(now).toISOString(),
    ...itemFields(rec, item),
    ...(isPart ? partFields(rec, item, show) : {}),
    ...providerFields(item.ProviderIds ?? { Tmdb: rec.tmdb, Imdb: rec.imdb, Tvdb: rec.tvdb }),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
