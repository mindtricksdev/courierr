// Seerr, polled (every SEERR_POLL_SECONDS, 60 by default) instead of owning its single webhook slot. Each poll reads
// the requests changed lately (newest first), the requests still being processed, and the newest issues; it compares them
// with what it saw before (kept in CONFIG_DIR/seerr.json) and, for what changed, makes exactly the payload Seerr's webhook
// would have sent (its default JSON template) and hands it to the same handler a webhook would use (seerr.mjs):
//   a new request, approved by itself or auto-approved   MEDIA_AUTO_APPROVED (approved by someone else: MEDIA_APPROVED)
//   a new request waiting for approval                   MEDIA_PENDING
//   pending → approved                                   MEDIA_APPROVED
//   → declined, → failed                                 MEDIA_DECLINED, MEDIA_FAILED
//   its media available (or the request completed)       MEDIA_AVAILABLE
//   a new issue                                          ISSUE_CREATED
// Each is told once: what was seen is saved after every event, so a restart picks up where it was (and tells what
// happened while it was stopped). The very first poll only notes what's there: no history is told.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export const REQUEST = { PENDING: 1, APPROVED: 2, DECLINED: 3, FAILED: 4, COMPLETED: 5 };
export const MEDIA = { 1: 'UNKNOWN', 2: 'PENDING', 3: 'PROCESSING', 4: 'PARTIALLY_AVAILABLE', 5: 'AVAILABLE', 6: 'BLOCKLISTED', 7: 'DELETED' };
const ISSUE_TYPE = { 1: 'VIDEO', 2: 'AUDIO', 3: 'SUBTITLES', 4: 'OTHER' };
const ISSUE_STATUS = { 1: 'OPEN', 2: 'RESOLVED' };
const POSTER = 'https://image.tmdb.org/t/p/w600_and_h900_bestv2';
// A request created this long before the last poll is still "new" (clocks, a slow poll)
const SLACK = 5 * 60000;

/** Seerr's truncation of an overview: 500 characters, cut at a space, with an ellipsis. */
export function truncate(text, length = 500) {
  const s = String(text ?? '');
  if (s.length <= length) return s;
  const cut = s.slice(0, length - 1);
  const at = cut.search(/\s\S*$/);
  return `${at > 0 ? cut.slice(0, at) : cut}…`;
}

const isAvailable = (r) => r.status === REQUEST.COMPLETED || r.media?.status === 5;

/** { seerr (api.mjs), handle(payload), log, file, now }. Returns { poll(), lastOk(), state() }. */
export function seerrPoller({ seerr, handle, log, file = null, now = () => Date.now() }) {
  let state = null;
  try {
    if (file) state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet: the first poll notes what's there
  }
  let lastOk = 0;
  let running = null;
  const titles = new Map();

  function save() {
    if (!file) return;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(state));
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      log(`seerr: couldn't keep what was seen (${error.message})`);
    }
  }

  /** subject, message, image of a movie or show, as Seerr's notifications word them (cached). */
  async function about(mediaType, tmdbId) {
    const key = `${mediaType}/${tmdbId}`;
    if (!titles.has(key)) {
      const m = await seerr.get(`/api/v1/${mediaType === 'tv' ? 'tv' : 'movie'}/${tmdbId}`).catch(() => null);
      const name = mediaType === 'tv' ? m?.name : m?.title;
      const date = mediaType === 'tv' ? m?.firstAirDate : m?.releaseDate;
      if (!m) return { subject: '', message: '', image: '' };
      titles.set(key, { subject: `${name ?? ''}${date ? ` (${date.slice(0, 4)})` : ''}`, message: truncate(m.overview ?? ''), image: m.posterPath ? `${POSTER}${m.posterPath}` : '' });
    }
    return titles.get(key);
  }

  const kind = (mediaType) => (mediaType === 'tv' ? 'Series' : 'Movie');
  const EVENT = { MEDIA_PENDING: (k) => `New ${k} Request`, MEDIA_AUTO_APPROVED: (k) => `${k} Request Automatically Approved`, MEDIA_APPROVED: (k) => `${k} Request Approved`, MEDIA_AVAILABLE: (k) => `${k} Request Now Available`, MEDIA_DECLINED: (k) => `${k} Request Declined`, MEDIA_FAILED: (k) => `${k} Request Failed` };

  /** The payload Seerr's webhook sends for a request (its default template). */
  async function requestPayload(type, r) {
    const media = r.media ?? {};
    const a = await about(media.mediaType ?? r.type, media.tmdbId);
    return {
      notification_type: type,
      event: EVENT[type](kind(media.mediaType ?? r.type)),
      subject: a.subject,
      message: a.message,
      image: a.image,
      media: { media_type: media.mediaType ?? r.type, tmdbId: String(media.tmdbId ?? ''), tvdbId: String(media.tvdbId ?? ''), status: MEDIA[media.status] ?? 'UNKNOWN', status4k: MEDIA[media.status4k] ?? 'UNKNOWN' },
      request: { request_id: String(r.id), requestedBy_email: r.requestedBy?.email ?? '', requestedBy_username: r.requestedBy?.displayName ?? r.requestedBy?.username ?? '', requestedBy_avatar: r.requestedBy?.avatar ?? '' },
      issue: null,
      comment: null,
      extra: [],
    };
  }

  async function issuePayload(issue) {
    const media = issue.media ?? {};
    const a = await about(media.mediaType, media.tmdbId);
    return {
      notification_type: 'ISSUE_CREATED',
      event: `New ${titleWord(ISSUE_TYPE[issue.issueType] ?? 'OTHER')} Issue Reported`,
      subject: a.subject,
      message: issue.comments?.[0]?.message ?? '',
      image: a.image,
      media: { media_type: media.mediaType ?? '', tmdbId: String(media.tmdbId ?? ''), tvdbId: String(media.tvdbId ?? ''), status: MEDIA[media.status] ?? 'UNKNOWN', status4k: MEDIA[media.status4k] ?? 'UNKNOWN' },
      request: null,
      issue: { issue_id: String(issue.id), issue_type: ISSUE_TYPE[issue.issueType] ?? 'OTHER', issue_status: ISSUE_STATUS[issue.status] ?? 'OPEN', reportedBy_email: issue.createdBy?.email ?? '', reportedBy_username: issue.createdBy?.displayName ?? '', reportedBy_avatar: issue.createdBy?.avatar ?? '' },
      comment: null,
      extra: [],
    };
  }

  async function tell(payload, update) {
    // Saved first: a crash mid-way never tells it twice
    update();
    save();
    try {
      await handle(payload);
    } catch (error) {
      log(`seerr ${payload.notification_type}: failed: ${error.message}`);
    }
  }

  /** The requests to look at: changed lately (paged back to the last poll) and still being processed; by id. */
  async function requests(since) {
    const byId = new Map();
    for (let page = 0; page < 5; page++) {
      const { results = [] } = (await seerr.get(`/api/v1/request?take=20&skip=${page * 20}&sort=modified&filter=all`)) ?? {};
      for (const r of results) byId.set(r.id, r);
      if (results.length < 20 || results.some((r) => Date.parse(r.updatedAt ?? r.createdAt) < since)) break;
    }
    const { results: open = [] } = (await seerr.get('/api/v1/request?take=100&skip=0&filter=processing')) ?? {};
    for (const r of open) byId.set(r.id, r);
    return byId;
  }

  async function once() {
    const first = !state;
    const since = (state?.since ?? now()) - SLACK;
    const byId = await requests(since);
    // What it followed that's in neither list any more (it became available, failed, was deleted): asked one by one
    if (state) {
      for (const [id, seen] of Object.entries(state.requests)) {
        if (byId.has(Number(id)) || seen.available || [REQUEST.DECLINED, REQUEST.FAILED].includes(seen.status)) continue;
        try {
          byId.set(Number(id), await seerr.get(`/api/v1/request/${id}`));
        } catch (error) {
          if (error.status === 404) {
            delete state.requests[id];
            save();
          } else throw error;
        }
      }
    }
    const issues = (await seerr.get('/api/v1/issue?take=20&skip=0&sort=added&filter=all'))?.results ?? [];

    if (first) {
      state = { since: now(), requests: {}, issue: issues.reduce((m, i) => Math.max(m, i.id), 0) };
      for (const r of byId.values()) state.requests[r.id] = { status: r.status, available: isAvailable(r) };
      save();
      log(`seerr: polling every minute from now on (${byId.size} recent or open requests noted, nothing told from before)`);
      return;
    }

    for (const r of [...byId.values()].sort((a, b) => a.id - b.id)) {
      const seen = state.requests[r.id];
      const set = (patch) => () => (state.requests[r.id] = { ...(state.requests[r.id] ?? {}), ...patch });
      if (!seen) {
        // Requested since the last poll; one only noticed now (an old request changed) is noted, not told
        if (Date.parse(r.createdAt) < since) {
          set({ status: r.status, available: isAvailable(r) })();
          save();
          continue;
        }
        // Approved by someone else, later (an admin requesting for someone is auto-approved: modifiedBy is the admin,
        // but the approval is the creation itself)
        const byOther = r.modifiedBy && r.requestedBy && r.modifiedBy.id !== r.requestedBy.id && Date.parse(r.updatedAt) - Date.parse(r.createdAt) > 60000;
        const type = { [REQUEST.PENDING]: 'MEDIA_PENDING', [REQUEST.DECLINED]: 'MEDIA_DECLINED', [REQUEST.FAILED]: 'MEDIA_FAILED' }[r.status] ?? (byOther ? 'MEDIA_APPROVED' : 'MEDIA_AUTO_APPROVED');
        await tell(await requestPayload(type, r), set({ status: r.status, available: false }));
      } else if (seen.status !== r.status) {
        const type = { [REQUEST.APPROVED]: 'MEDIA_APPROVED', [REQUEST.DECLINED]: 'MEDIA_DECLINED', [REQUEST.FAILED]: 'MEDIA_FAILED' }[r.status];
        if (type && !(type === 'MEDIA_APPROVED' && seen.status !== REQUEST.PENDING)) await tell(await requestPayload(type, r), set({ status: r.status }));
        else set({ status: r.status })(), save();
      }
      if (isAvailable(r) && !state.requests[r.id].available) await tell(await requestPayload('MEDIA_AVAILABLE', r), set({ available: true, status: r.status }));
    }

    for (const i of issues.filter((x) => x.id > state.issue).sort((a, b) => a.id - b.id)) {
      const full = await seerr.get(`/api/v1/issue/${i.id}`).catch(() => i);
      await tell(await issuePayload(full), () => (state.issue = Math.max(state.issue, i.id)));
    }
    state.since = now();
    save();
  }

  return {
    poll() {
      if (running) return running;
      running = once()
        .then(() => (lastOk = now()))
        .finally(() => (running = null));
      return running;
    },
    lastOk: () => lastOk,
    state: () => state,
    /** The payload it would make for a request (check.mjs). */
    payloadFor: requestPayload,
  };
}

const titleWord = (s) => s.charAt(0) + s.slice(1).toLowerCase();
