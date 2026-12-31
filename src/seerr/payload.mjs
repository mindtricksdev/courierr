// What Seerr's webhook would send for a request or an issue: its default JSON template, made from its API.

export const REQUEST = { PENDING: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 };
const MEDIA = {
  1: 'UNKNOWN',
  2: 'PENDING',
  3: 'PROCESSING',
  4: 'PARTIALLY_AVAILABLE',
  5: 'AVAILABLE',
  6: 'BLOCKLISTED',
  7: 'DELETED',
};
const ISSUE_TYPE = { 1: 'VIDEO', 2: 'AUDIO', 3: 'SUBTITLES', 4: 'OTHER' };
const ISSUE_STATUS = { 1: 'OPEN', 2: 'RESOLVED' };
const POSTER = 'https://image.tmdb.org/t/p/w600_and_h900_bestv2';
/** What has no title yet, in a title: where it begins one, and inside it. */
const NAMELESS = { MEDIA_PENDING: 'A', MEDIA_AUTO_APPROVED: 'A', MEDIA_APPROVED: 'A', MEDIA_AVAILABLE: 'A' };
/** Each kind of notification's `event`, for a Movie or a Series. */
const EVENT = {
  MEDIA_PENDING: (kind) => `New ${kind} Request`,
  MEDIA_AUTO_APPROVED: (kind) => `${kind} Request Automatically Approved`,
  MEDIA_APPROVED: (kind) => `${kind} Request Approved`,
  MEDIA_AVAILABLE: (kind) => `${kind} Request Now Available`,
  MEDIA_DECLINED: (kind) => `${kind} Request Declined`,
  MEDIA_FAILED: (kind) => `${kind} Request Failed`,
};

const capitalized = (word) => word.charAt(0) + word.slice(1).toLowerCase();

/** Seerr's truncation of an overview: 500 characters, cut at a space, with an ellipsis. */
export function truncate(text, length = 500) {
  const s = String(text ?? '');
  if (s.length <= length) return s;
  const cut = s.slice(0, length - 1);
  const at = cut.search(/\s\S*$/);
  return `${at > 0 ? cut.slice(0, at) : cut}…`;
}

const mediaFields = (media, type) => ({
  media_type: type,
  tmdbId: String(media.tmdbId ?? ''),
  tvdbId: String(media.tvdbId ?? ''),
  status: MEDIA[media.status] ?? 'UNKNOWN',
  status4k: MEDIA[media.status4k] ?? 'UNKNOWN',
});

/**
 * { seerr (../api.mjs), titleOf(media type, TMDB id) (Jellyfin's, or '') } → { request(type, a request), issue(an
 * issue) }: each resolves to the webhook's payload, `untitled` when nobody knows its title now (Seerr reads it from
 * TMDB).
 */
export function payloads({ seerr, titleOf = () => '' }) {
  // Titles don't change: each is asked once
  const known = new Map();

  /** about()'s, with the library's title when Seerr can't tell; `type`: the notification's. */
  async function named(type, mediaType, tmdbId) {
    const it = await about(mediaType, tmdbId);
    if (it.subject) return it;
    const title = titleOf(mediaType, tmdbId);
    if (title) return { ...it, subject: title };
    const subject = `${NAMELESS[type] ?? 'a'} ${mediaType === 'tv' ? 'show' : 'movie'}`;
    return { ...it, subject, untitled: true };
  }

  /** The subject, message and image of a movie or show, as Seerr's notifications word them. */
  async function about(mediaType, tmdbId) {
    const isShow = mediaType === 'tv';
    const path = `${isShow ? 'tv' : 'movie'}/${tmdbId}`;
    if (known.has(path)) return known.get(path);
    const m = await seerr.get(`/api/v1/${path}`).catch(() => null);
    if (!m) return { subject: '', message: '', image: '' };
    const [name, date] = isShow ? [m.name, m.firstAirDate] : [m.title, m.releaseDate];
    known.set(path, {
      subject: `${name ?? ''}${date ? ` (${date.slice(0, 4)})` : ''}`,
      message: truncate(m.overview ?? ''),
      image: m.posterPath ? `${POSTER}${m.posterPath}` : '',
    });
    return known.get(path);
  }

  return {
    async request(type, r) {
      const media = r.media ?? {};
      const mediaType = media.mediaType ?? r.type;
      const by = r.requestedBy;
      return {
        notification_type: type,
        event: EVENT[type](mediaType === 'tv' ? 'Series' : 'Movie'),
        ...(await named(type, mediaType, media.tmdbId)),
        media: mediaFields(media, mediaType),
        request: {
          request_id: String(r.id),
          requestedBy_email: by?.email ?? '',
          requestedBy_username: by?.displayName ?? by?.username ?? '',
          requestedBy_avatar: by?.avatar ?? '',
        },
        issue: null,
        comment: null,
        extra: [],
      };
    },

    async issue(issue) {
      const media = issue.media ?? {};
      const by = issue.createdBy;
      const type = ISSUE_TYPE[issue.issueType] ?? 'OTHER';
      const { subject, image, untitled } = await named('ISSUE_CREATED', media.mediaType, media.tmdbId);
      return {
        notification_type: 'ISSUE_CREATED',
        event: `New ${capitalized(type)} Issue Reported`,
        subject,
        message: issue.comments?.[0]?.message ?? '',
        image,
        ...(untitled && { untitled }),
        media: mediaFields(media, media.mediaType ?? ''),
        request: null,
        issue: {
          issue_id: String(issue.id),
          issue_type: type,
          issue_status: ISSUE_STATUS[issue.status] ?? 'OPEN',
          reportedBy_email: by?.email ?? '',
          reportedBy_username: by?.displayName ?? '',
          reportedBy_avatar: by?.avatar ?? '',
        },
        comment: null,
        extra: [],
      };
    },
  };
}
