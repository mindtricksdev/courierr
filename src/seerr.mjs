// Seerr's events, as its webhook sends them (the poller, seerr-poll.mjs, makes exactly those payloads): a request auto-approved, available (with how long it took, and WhatsApp to whoever
// asked), failed, an issue reported. Each also sets the arr status sensor and is told as it is
// (arr/event/seerr/<requested|available|failed|issue>).
import { took, fulfilled, reminder, homeRelease, firstRelease, titleCase, person, withLink } from './text.mjs';

const HANDLED = ['MEDIA_AUTO_APPROVED', 'MEDIA_AVAILABLE', 'MEDIA_FAILED', 'ISSUE_CREATED'];
const EVENT_NAMES = { MEDIA_AUTO_APPROVED: 'requested', MEDIA_AVAILABLE: 'available', MEDIA_FAILED: 'failed', ISSUE_CREATED: 'issue' };

/** The available message for a short channel (WhatsApp): one line, the title (text.mjs's reminder() can follow). */
export const shortAvailable = (title) => `"${title}" is ready to watch`;

/** The fields Courierr reads, from either payload shape: Seerr's default (media.tmdbId) or a custom one (media.tmdb_id). */
export function seerrEvent(p) {
  const media = p.media ?? {};
  const request = p.request ?? {};
  const s = (v) => (v === undefined || v === null ? '' : String(v));
  return {
    type: s(p.notification_type),
    subject: s(p.subject),
    message: s(p.message),
    image: s(p.image),
    mediaType: s(media.media_type),
    tmdb: s(media.tmdb_id ?? media.tmdbId),
    tvdb: s(media.tvdb_id ?? media.tvdbId),
    requestId: s(request.request_id),
    email: s(request.requested_by_email ?? request.requestedBy_email),
    username: s(request.requested_by_username ?? request.requestedBy_username),
    issueType: s(p.issue?.issue_type),
    reporter: s(p.issue?.reportedBy_username ?? p.issue?.reported_by_username),
  };
}

/**
 * { seerr, radarr, sonarr (api.mjs), requested (requested.mjs: tells what was asked for itself, as it arrives), notify, event, setStatus, changed, log, publicUrl() (Seerr's public address: the
 *   "View" link), library, jellyfinUrl() (where to watch it, in the WhatsApp text), now }.
 */
export function seerrEvents({ seerr, radarr = null, sonarr = null, requested = null, notify, event = () => {}, setStatus = () => {}, changed = () => {}, log, publicUrl = () => '', library = null, jellyfinUrl = () => '', now = () => Date.now() }) {
  /** The movie or show in Jellyfin. */
  const inLibrary = (ev) => (ev.tmdb ? library?.all().find((r) => r.type === (ev.mediaType === 'tv' ? 'Series' : 'Movie') && !r.leaving && String(r.tmdb) === ev.tmdb) : null);

  async function handle(payload, { test = false } = {}) {
    const ev = seerrEvent(payload);
    const what = `seerr ${ev.type} "${ev.subject}"${test ? ' (test)' : ''}`;
    if (!HANDLED.includes(ev.type)) {
      log(`${what}: nothing to tell`);
      return null;
    }
    const base = publicUrl();
    const mediaUrl = base && (ev.tmdb || ev.tvdb) ? `${base}/${ev.mediaType}/${ev.tmdb || ev.tvdb}` : '';
    const look = (icon, color, tag) => ({ icon, color, tag, group: 'jellyseerr', channel: 'Media requests', image: ev.image, ...(mediaUrl ? { actions: [{ action: 'URI', title: 'View', uri: mediaUrl }] } : {}) });
    const logbook = (message) => ({ name: 'Seerr', message, entity_id: 'sensor.arr_status' });
    const facts = { subject: ev.subject, media_type: ev.mediaType, tmdb: ev.tmdb, tvdb: ev.tvdb, message: ev.message, image: ev.image, url: mediaUrl };
    const arr = ev.mediaType === 'tv' ? 'Sonarr' : 'Radarr';
    let note;
    // Told as it came: nothing more to say about it
    let said = false;
    if (ev.type === 'MEDIA_AUTO_APPROVED') {
      note = {
        title: `${ev.subject} was requested`,
        message: `Requested by ${person(ev.username) || 'someone'}, approved automatically.`,
        ...look('mdi:download-circle', '#4CAF50', 'jellyseerr_approved'),
        logbook: logbook(`${titleCase(ev.mediaType)} '${ev.subject}' requested by ${person(ev.username)}`),
      };
      facts.requester = ev.email || ev.username;
    } else if (ev.type === 'MEDIA_AVAILABLE') {
      said = !test && !!(await requested?.finished(ev.requestId));
      const { requester, name, seconds, story, again } = await fulfilment(ev);
      const timing = took(seconds);
      note = {
        title: `${ev.subject} is now available`,
        message: story || 'Ready to watch.',
        ...look('mdi:check-circle', '#2196F3', 'jellyseerr_available'),
        // Home Assistant sends it on WhatsApp when it has a number for the requester (the numbers stay there)
        ...(requester ? { whatsapp_to: requester, whatsapp_message: withLink(shortAvailable(ev.subject) + again, inLibrary(ev), jellyfinUrl()) } : {}),
        logbook: logbook(`${titleCase(ev.mediaType)} '${ev.subject}' is now available. ${story}`.trim()),
      };
      Object.assign(facts, { requester, took_seconds: seconds || undefined, took: timing });
    } else if (ev.type === 'MEDIA_FAILED') {
      note = {
        title: `The request for ${ev.subject} failed`,
        message: `${arr} didn't take it. Request it again, or check ${arr}.`,
        ...look('mdi:alert-circle', '#F44336', 'jellyseerr_failed'),
      };
    } else {
      const what = { VIDEO: 'a video problem', AUDIO: 'an audio problem', SUBTITLES: 'a subtitle problem' }[ev.issueType] ?? 'a problem';
      const said = ev.message.trim();
      note = {
        title: `${person(ev.reporter) || 'Someone'} reported ${what} with ${ev.subject}`,
        message: said ? `"${said}"` : 'No details given.',
        ...look('mdi:alert-octagon', '#FF9800', 'jellyseerr_issue'),
      };
    }
    log(what);
    event('seerr', EVENT_NAMES[ev.type], facts, { test });
    if (!test) {
      setStatus(note.title);
      changed();
    }
    return said ? null : notify(note, { test });
  }

  /**
   * { at: when it really arrived (Radarr's or Sonarr's import of its file; the newest episode file, for a show), or null,
   *   release: when it, or the first of the seasons asked for, came out (text.mjs's fulfilled()) }.
   */
  async function arrived(ev, since, seasons) {
    try {
      if (ev.mediaType === 'movie' && radarr && ev.tmdb) {
        const [movie] = (await radarr.get(`/api/v3/movie?tmdbId=${encodeURIComponent(ev.tmdb)}`)) ?? [];
        return { at: movie?.movieFile?.dateAdded ? Date.parse(movie.movieFile.dateAdded) : null, release: homeRelease(movie, since) };
      }
      if (ev.mediaType === 'tv' && sonarr && ev.tvdb) {
        const [series] = (await sonarr.get(`/api/v3/series?tvdbId=${encodeURIComponent(ev.tvdb)}`)) ?? [];
        if (!series) return { at: null, release: null };
        const added = ((await sonarr.get(`/api/v3/episodefile?seriesId=${series.id}`)) ?? []).map((f) => Date.parse(f.dateAdded)).filter((t) => t >= since);
        const all = (await sonarr.get(`/api/v3/episode?seriesId=${series.id}`).catch(() => [])) ?? [];
        const first = firstRelease(all.filter((e) => seasons.includes(e.seasonNumber)));
        // (told with the season's last episode: how long after its first says nothing)
        return { at: added.length ? Math.max(...added) : null, release: first && { ...first, part: true } };
      }
    } catch (error) {
      log(`seerr: couldn't ask when "${ev.subject}" arrived (${error.message}): counted until now`);
    }
    return { at: null, release: null };
  }

  /**
   * Who asked for it, and how long it took: from the request (the event's own, else the first) to its import. story: both
   * in words; again: for the requester, when they asked before its release (text.mjs's reminder()).
   */
  async function fulfilment(ev) {
    let requests = [];
    if (ev.tmdb && (ev.mediaType === 'movie' || ev.mediaType === 'tv')) {
      try {
        requests = (await seerr.get(`/api/v1/${ev.mediaType}/${encodeURIComponent(ev.tmdb)}`))?.mediaInfo?.requests ?? [];
      } catch (error) {
        log(`seerr: couldn't read the request of "${ev.subject}" (${error.message}): timing unknown`);
      }
    }
    const request = requests.find((r) => String(r.id) === ev.requestId) ?? requests[0] ?? null;
    const requester = request?.requestedBy?.email || ev.email || ev.username;
    // How the message names them: their Seerr display name (the email only when that's all there is, said by its first part: person())
    const name = request?.requestedBy?.displayName || request?.requestedBy?.username || ev.username || requester;
    const created = request?.createdAt ? Date.parse(request.createdAt) : NaN;
    if (Number.isNaN(created)) return { requester, name, seconds: 0, story: fulfilled({ name }), again: '' };
    const { at, release } = await arrived(ev, created, (request.seasons ?? []).map((x) => x.seasonNumber));
    const end = at ?? now();
    const seconds = end > created ? Math.trunc((end - created) / 1000) : 0;
    const times = { created, arrived: created + seconds * 1000, release };
    return { requester, name, seconds, story: fulfilled({ name, ...times }), again: reminder({ ...times, now: now() }) };
  }

  return { handle };
}
