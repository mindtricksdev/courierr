// Seerr's events, as its webhook sends them (the poller, seerr-poll.mjs, makes exactly those payloads): a request
// auto-approved, available (with how long it took, and WhatsApp to whoever asked), failed, an issue reported. Each also
// sets the arr status sensor and is told as it is (arr/event/seerr/<requested|available|failed|issue>).
import {
  took,
  fulfilled,
  reminder,
  homeRelease,
  firstRelease,
  titleCase,
  person,
  requestTag,
  withLink,
} from './text.mjs';

/** The events it handles, and their names on MQTT. */
const EVENTS = {
  MEDIA_AUTO_APPROVED: 'requested',
  MEDIA_AVAILABLE: 'available',
  MEDIA_FAILED: 'failed',
  ISSUE_CREATED: 'issue',
};
const PROBLEMS = { VIDEO: 'a video problem', AUDIO: 'an audio problem', SUBTITLES: 'a subtitle problem' };

/** The available message for a short channel (WhatsApp): one line, the title (text.mjs's reminder() can follow). */
export const shortAvailable = (title) => `"${title}" is ready to watch`;

/**
 * The fields Courierr reads, from either payload shape: Seerr's default (media.tmdbId) or a custom one (media.tmdb_id).
 */
export function seerrEvent(p) {
  const { media = {}, request = {}, issue = {} } = Object.fromEntries(Object.entries(p).filter(([, v]) => v != null));
  const text = (v) => String(v ?? '');
  return {
    type: text(p.notification_type),
    subject: text(p.subject),
    message: text(p.message),
    image: text(p.image),
    mediaType: text(media.media_type),
    tmdb: text(media.tmdb_id ?? media.tmdbId),
    tvdb: text(media.tvdb_id ?? media.tvdbId),
    requestId: text(request.request_id),
    email: text(request.requested_by_email ?? request.requestedBy_email),
    username: text(request.requested_by_username ?? request.requestedBy_username),
    issueType: text(issue.issue_type),
    reporter: text(issue.reportedBy_username ?? issue.reported_by_username),
  };
}

/**
 * { seerr, radarr, sonarr (api.mjs), requested (requested.mjs: tells what was asked for itself, as it arrives), notify,
 *   event, setStatus, changed, log, publicUrl() (Seerr's public address: the "View" link), library, jellyfinUrl()
 *   (where to watch it, in the WhatsApp text), now } → { handle(payload, { test }) }.
 */
export function seerrEvents({
  seerr,
  radarr = null,
  sonarr = null,
  requested = null,
  notify,
  event = () => {},
  setStatus = () => {},
  changed = () => {},
  log,
  publicUrl = () => '',
  library = null,
  jellyfinUrl = () => '',
  now = () => Date.now(),
}) {
  /** The movie or show in Jellyfin. */
  function inLibrary(ev) {
    if (!ev.tmdb) return null;
    const type = ev.mediaType === 'tv' ? 'Series' : 'Movie';
    return library?.all().find((r) => r.type === type && !r.leaving && String(r.tmdb) === ev.tmdb);
  }

  /** Its page in Seerr, or ''. */
  function mediaUrl(ev) {
    const id = ev.tmdb || ev.tvdb;
    return publicUrl() && id ? `${publicUrl()}/${ev.mediaType}/${id}` : '';
  }

  /**
   * How each event is told: { title, message, icon, color, tag, … (the notification), facts? (more for its event) }.
   */
  const NOTES = {
    MEDIA_AUTO_APPROVED: async (ev) => ({
      title: `${ev.subject} was requested`,
      message: `Requested by ${person(ev.username) || 'someone'}, approved automatically.`,
      icon: 'mdi:download-circle',
      color: '#4CAF50',
      tag: requestTag(ev.mediaType, ev.tmdb || ev.subject),
      logbook: logbook(`${titleCase(ev.mediaType)} '${ev.subject}' requested by ${person(ev.username)}`),
      facts: { requester: ev.email || ev.username },
    }),

    async MEDIA_AVAILABLE(ev) {
      const { requester, seconds, story, again } = await fulfilment(ev);
      // Home Assistant sends it on WhatsApp when it has a number for the requester (the numbers stay there)
      const whatsapp = requester && {
        whatsapp_to: requester,
        whatsapp_message: withLink(shortAvailable(ev.subject) + again, inLibrary(ev), jellyfinUrl()),
      };
      return {
        title: `${ev.subject} is now available`,
        message: story || 'Ready to watch.',
        icon: 'mdi:check-circle',
        color: '#2196F3',
        tag: requestTag(ev.mediaType, ev.tmdb || ev.subject),
        priority: 'high',
        ...whatsapp,
        logbook: logbook(`${titleCase(ev.mediaType)} '${ev.subject}' is now available. ${story}`.trim()),
        facts: { requester, took_seconds: seconds || undefined, took: took(seconds) },
      };
    },

    MEDIA_FAILED: async (ev) => {
      const arr = ev.mediaType === 'tv' ? 'Sonarr' : 'Radarr';
      return {
        title: `The request for ${ev.subject} failed`,
        message: `${arr} didn't take it. Request it again, or check ${arr}.`,
        icon: 'mdi:alert-circle',
        color: '#F44336',
        tag: requestTag(ev.mediaType, ev.tmdb || ev.subject),
        priority: 'high',
      };
    },

    ISSUE_CREATED: async (ev) => {
      const comment = ev.message.trim();
      const who = person(ev.reporter) || 'Someone';
      return {
        title: `${who} reported ${PROBLEMS[ev.issueType] ?? 'a problem'} with ${ev.subject}`,
        message: comment ? `"${comment}"` : 'No details given.',
        icon: 'mdi:alert-octagon',
        color: '#FF9800',
        tag: `jellyseerr_issue ${ev.tmdb || ev.subject}`,
      };
    },
  };

  const logbook = (message) => ({ name: 'Seerr', message, entity_id: 'sensor.arr_status' });

  async function handle(payload, { test = false } = {}) {
    const ev = seerrEvent(payload);
    const what = `seerr ${ev.type} "${ev.subject}"${test ? ' (test)' : ''}`;
    if (!Object.hasOwn(EVENTS, ev.type)) {
      log(`${what}: nothing to tell`);
      return null;
    }
    // What was asked for is told as it comes (requested.mjs): nothing more to say about it then
    const isTold = ev.type === 'MEDIA_AVAILABLE' && !test && !!(await requested?.finished(ev.requestId));
    const { facts, ...told } = await NOTES[ev.type](ev);
    const url = mediaUrl(ev);
    log(what);
    event(
      'seerr',
      EVENTS[ev.type],
      {
        subject: ev.subject,
        media_type: ev.mediaType,
        tmdb: ev.tmdb,
        tvdb: ev.tvdb,
        message: ev.message,
        image: ev.image,
        url,
        ...facts,
      },
      { test },
    );
    if (!test) {
      setStatus(told.title);
      changed();
    }
    if (isTold) return null;
    const note = {
      ...told,
      group: 'jellyseerr',
      channel: 'Media requests',
      image: ev.image,
      ...(url ? { actions: [{ action: 'URI', title: 'View', uri: url }] } : {}),
    };
    return notify(note, { test });
  }

  // ---- when it arrived, and who asked

  /** When Radarr imported a movie's file, and its home release. */
  async function movieArrival(ev, created) {
    const [movie] = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(ev.tmdb)}`)) ?? [];
    const added = movie?.movieFile?.dateAdded;
    return { at: added ? Date.parse(added) : null, release: homeRelease(movie, created) };
  }

  /** When Sonarr imported a show's newest episode file since the request, and the seasons' first release. */
  async function showArrival(ev, created, seasons) {
    const [series] = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(ev.tvdb)}`)) ?? [];
    if (!series) return { at: null, release: null };
    const files = (await sonarr.get(`/api/v3/episodefile?seriesId=${series.id}`)) ?? [];
    const added = files.map((f) => Date.parse(f.dateAdded)).filter((t) => t >= created);
    const episodes = (await sonarr.get(`/api/v3/episode?seriesId=${series.id}`).catch(() => [])) ?? [];
    const first = firstRelease(episodes.filter((e) => seasons.includes(e.seasonNumber)));
    // (told with the season's last episode: how long after its first says nothing)
    return { at: added.length ? Math.max(...added) : null, release: first && { ...first, part: true } };
  }

  /**
   * { at: when it really arrived (Radarr's or Sonarr's import of its file; the newest episode file, for a show), or
   *   null, release: when it, or the first of the seasons asked for, came out (text.mjs's fulfilled()) }.
   */
  async function arrival(ev, created, seasons) {
    try {
      if (ev.mediaType === 'movie' && radarr && ev.tmdb) return await movieArrival(ev, created);
      if (ev.mediaType === 'tv' && sonarr && ev.tvdb) return await showArrival(ev, created, seasons);
    } catch (error) {
      log(`seerr: couldn't ask when "${ev.subject}" arrived (${error.message}): counted until now`);
    }
    return { at: null, release: null };
  }

  /** The request an event is about: its own, else the first of its movie or show; null when Seerr doesn't say. */
  async function requestOf(ev) {
    if (!ev.tmdb || !['movie', 'tv'].includes(ev.mediaType)) return null;
    try {
      const media = await seerr.get(`/api/v1/${ev.mediaType}/${encodeURIComponent(ev.tmdb)}`);
      const requests = media?.mediaInfo?.requests ?? [];
      return requests.find((r) => String(r.id) === ev.requestId) ?? requests[0] ?? null;
    } catch (error) {
      log(`seerr: couldn't read the request of "${ev.subject}" (${error.message}): timing unknown`);
      return null;
    }
  }

  /**
   * Who asked for it, and how long it took: from the request to its import. story: both in words; again: for the
   * requester, when they asked before its release (text.mjs's reminder()).
   */
  async function fulfilment(ev) {
    const request = await requestOf(ev);
    const by = request?.requestedBy;
    const requester = by?.email || ev.email || ev.username;
    // How the message names them: their Seerr display name (the email only when that's all there is: person())
    const name = by?.displayName || by?.username || ev.username || requester;
    const created = request?.createdAt ? Date.parse(request.createdAt) : NaN;
    if (Number.isNaN(created)) return { requester, seconds: 0, story: fulfilled({ name }), again: '' };
    const seasons = (request.seasons ?? []).map((s) => s.seasonNumber);
    const { at, release } = await arrival(ev, created, seasons);
    const end = at ?? now();
    const seconds = end > created ? Math.trunc((end - created) / 1000) : 0;
    const times = { created, arrived: created + seconds * 1000, release };
    return { requester, seconds, story: fulfilled({ name, ...times }), again: reminder({ ...times, now: now() }) };
  }

  return { handle };
}
