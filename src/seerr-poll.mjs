// Seerr, polled (every 60 s) instead of owning its single webhook slot. Each poll reads the requests changed lately
// (newest first), the requests still being processed, and the newest issues; it compares them with what it saw before
// (kept in /config/seerr.json) and, for what changed, makes exactly the payload Seerr's webhook would have sent
// (seerr/payload.mjs) and hands it to the same handler a webhook would use (seerr.mjs):
//   a new request, approved by itself or auto-approved   MEDIA_AUTO_APPROVED (approved by someone else: MEDIA_APPROVED)
//   a new request waiting for approval                   MEDIA_PENDING
//   pending → approved                                   MEDIA_APPROVED
//   → declined, → failed                                 MEDIA_DECLINED, MEDIA_FAILED
//   completed (what was asked for is all there)          MEDIA_AVAILABLE
//   a new issue                                          ISSUE_CREATED
// Each is told once: what was seen is saved after every event, so a restart picks up where it was (and tells what
// happened while it was stopped). The very first poll only notes what's there: no history is told.
//
// A quiet minute costs about five calls: the changed requests are paged only back to the newest change already seen
// (a cursor on updatedAt; Seerr marks a request completed when its media becomes available, so that shows there), the
// processing ones, the new issues (paged back to the last one seen). A followed request in neither list is asked on its
// own right away when it just left the processing list, else a couple per poll in turn (a request deleted in Seerr, a
// change only its media shows). seerr.json keeps a bounded window: a request done with (available, declined, failed)
// for 30 days after its last change, any other for 180, at most 1000.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { payloads, REQUEST } from './seerr/payload.mjs';

const AVAILABLE = 5;
/** A request created this long before the last poll is still "new" (clocks, a slow poll). */
const SLACK = 5 * 60000;
/** Followed requests in neither list asked per poll, in turn. */
const SWEEP = 2;
/** How long seerr.json keeps a request after its last change: done with it, still open; and at most this many. */
const DONE_KEPT = 30 * 86400000;
const OPEN_KEPT = 180 * 86400000;
const MAX_KEPT = 1000;
/** Pages of 20 read at most in one poll. */
const PAGES = 5;
const PER_PAGE = 20;

/** What a new request is, by its status (approved: by itself, or by someone). */
const NEW = {
  [REQUEST.PENDING]: 'MEDIA_PENDING',
  [REQUEST.DECLINED]: 'MEDIA_DECLINED',
  [REQUEST.FAILED]: 'MEDIA_FAILED',
};
/** What a request's new status is. */
const CHANGED = {
  [REQUEST.APPROVED]: 'MEDIA_APPROVED',
  [REQUEST.DECLINED]: 'MEDIA_DECLINED',
  [REQUEST.FAILED]: 'MEDIA_FAILED',
};

/**
 * Whether what this very request asked for is there. Seerr completes it then. Its media's status is the whole show's
 * (available with its old seasons, while the one just asked for isn't) and has one for 4K apart: it only says enough
 * for an approved movie, of the same kind.
 */
function isAvailable({ status, type, is4k, media }) {
  if (status === REQUEST.COMPLETED) return true;
  if (status !== REQUEST.APPROVED || (type ?? media?.mediaType) !== 'movie') return false;
  return media?.[is4k ? 'status4k' : 'status'] === AVAILABLE;
}
/** Nothing more comes of it. (Available, but still only approved: Seerr completes it soon, or it was told too early.) */
const isDone = ({ available, status }) =>
  (available && status !== REQUEST.APPROVED) || [REQUEST.DECLINED, REQUEST.FAILED].includes(status);
const changedAt = (r) => Date.parse(r.updatedAt ?? r.createdAt) || 0;
const byIdAscending = (a, b) => a.id - b.id;

/**
 * Whether someone else approved it, later. (An admin requesting for someone is auto-approved: modifiedBy is the admin,
 * but the approval is the creation itself.)
 */
function isApprovedByOther({ modifiedBy, requestedBy, createdAt, updatedAt }) {
  if (!modifiedBy || !requestedBy || modifiedBy.id === requestedBy.id) return false;
  return Date.parse(updatedAt) - Date.parse(createdAt) > 60000;
}

/**
 * { seerr (api.mjs), handle(payload), log, file (seerr.json, or null), now }.
 * Returns { poll(), lastOk(), state(), payloadFor(type, request) (check.mjs) }.
 */
export function seerrPoller({ seerr, handle, log, file = null, now = () => Date.now() }) {
  const payload = payloads({ seerr });
  // seerr.json, null before the first poll: { since (the last poll), cursor (the newest change seen), issue (the last
  // one told), requests: id → { status, available, processing, at (its last change seen), asked (on its own, when) } }
  let state = null;
  try {
    if (file) state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet: the first poll notes what's there
  }
  // From before the window was kept (no `at`): counted from now
  for (const seen of Object.values(state?.requests ?? {})) seen.at ??= now();
  let lastOk = 0;
  let running = null;

  function save() {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`seerr: couldn't keep what was seen (${error.message})`);
    }
  }

  // ---- what it reads

  /** All of a list ('request' or 'issue'), newest first, back to one that's old enough (`isPast`) or its end. */
  async function newest(list, sort, isPast) {
    const found = [];
    for (let page = 0; page < PAGES; page++) {
      const query = `take=${PER_PAGE}&skip=${page * PER_PAGE}&sort=${sort}&filter=all`;
      const answer = await seerr.get(`/api/v1/${list}?${query}`);
      const results = answer?.results ?? [];
      found.push(...results);
      if (results.length < PER_PAGE || results.some(isPast)) break;
    }
    return found;
  }

  /**
   * The requests to look at: changed since the cursor (the newest change seen, paged back to it) and still being
   * processed; by id, and the processing ones' ids.
   */
  async function readRequests(cursor) {
    const changed = await newest('request', 'modified', (r) => changedAt(r) < cursor);
    const open = (await seerr.get('/api/v1/request?take=100&skip=0&filter=processing'))?.results ?? [];
    return { byId: new Map([...changed, ...open].map((r) => [r.id, r])), processing: new Set(open.map((r) => r.id)) };
  }

  /**
   * What it followed that's in neither list, asked on its own and added to `byId`: when it just left the processing
   * list (available, failed?), else a few per poll in turn (deleted in Seerr, or only its media changed).
   */
  async function readOthers(byId) {
    const others = Object.entries(state.requests).filter(([id, seen]) => !byId.has(Number(id)) && !isDone(seen));
    const left = others.filter(([, seen]) => seen.processing);
    const inTurn = others
      .filter(([, seen]) => !seen.processing)
      .sort(([, a], [, b]) => (a.asked ?? 0) - (b.asked ?? 0))
      .slice(0, SWEEP);
    for (const [id, seen] of [...left, ...inTurn]) {
      seen.asked = now();
      try {
        byId.set(Number(id), await seerr.get(`/api/v1/request/${id}`));
      } catch (error) {
        if (error.status !== 404) throw error;
        delete state.requests[id];
        save();
      }
    }
  }

  // ---- what it tells

  /** Hands it on. Saved first (`note()`: what was seen): a crash mid-way never tells it twice. */
  async function tell(message, note) {
    note();
    save();
    try {
      await handle(message);
    } catch (error) {
      log(`seerr ${message.notification_type}: failed: ${error.message}`);
    }
  }

  function noteRequest(id, seen) {
    state.requests[id] = { ...state.requests[id], ...seen, at: now() };
  }

  /** A request since the last poll; one only noticed now (an old request changed) is noted, not told. */
  async function tellNew(r, since) {
    if (Date.parse(r.createdAt) < since) {
      noteRequest(r.id, { status: r.status, available: isAvailable(r) });
      save();
      return;
    }
    const type = NEW[r.status] ?? (isApprovedByOther(r) ? 'MEDIA_APPROVED' : 'MEDIA_AUTO_APPROVED');
    await tell(await payload.request(type, r), () => noteRequest(r.id, { status: r.status, available: false }));
  }

  async function tellChanged(r, before) {
    const type = CHANGED[r.status];
    const note = () => noteRequest(r.id, { status: r.status });
    // Approved is only news for one that waited for it
    const isNews = type && (type !== 'MEDIA_APPROVED' || before === REQUEST.PENDING);
    if (isNews) {
      await tell(await payload.request(type, r), note);
      return;
    }
    note();
    save();
  }

  /**
   * A season's request seen available while it was only approved: before 3.13 the show's older seasons were taken for
   * it. Followed again, and told when it's really there.
   */
  function forgetEarly(r) {
    const seen = state.requests[r.id];
    const isShow = (r.type ?? r.media?.mediaType) === 'tv';
    if (isShow && seen?.available && seen.status === REQUEST.APPROVED) noteRequest(r.id, { available: false });
  }

  async function tellRequest(r, since) {
    forgetEarly(r);
    const seen = state.requests[r.id];
    if (!seen) await tellNew(r, since);
    else if (seen.status !== r.status) await tellChanged(r, seen.status);
    if (isAvailable(r) && !state.requests[r.id].available)
      await tell(await payload.request('MEDIA_AVAILABLE', r), () =>
        noteRequest(r.id, { available: true, status: r.status }),
      );
  }

  /** An issue, with its first comment (the list doesn't have it). */
  async function tellIssue(listed) {
    const issue = await seerr.get(`/api/v1/issue/${listed.id}`).catch(() => listed);
    await tell(await payload.issue(issue), () => {
      state.issue = Math.max(state.issue, listed.id);
    });
  }

  // ---- a poll

  /** The very first one: what's there is noted, nothing told. */
  function begin({ byId, processing, issues, cursor }) {
    const note = (r) => ({ status: r.status, available: isAvailable(r), at: now(), processing: processing.has(r.id) });
    state = {
      since: now(),
      cursor,
      requests: Object.fromEntries([...byId.values()].map((r) => [r.id, note(r)])),
      issue: Math.max(0, ...issues.map((i) => i.id)),
    };
    save();
    const noted = `${byId.size} recent or open requests noted, nothing told from before`;
    log(`seerr: polling every minute from now on (${noted})`);
  }

  /** Keeps seerr.json's window: a request done with for 30 days after its last change, any other 180, at most 1000. */
  function prune() {
    const t = now();
    for (const [id, seen] of Object.entries(state.requests))
      if (t - seen.at > (isDone(seen) ? DONE_KEPT : OPEN_KEPT)) delete state.requests[id];
    const newestFirst = Object.keys(state.requests).sort((a, b) => state.requests[b].at - state.requests[a].at);
    for (const id of newestFirst.slice(MAX_KEPT)) delete state.requests[id];
  }

  async function once() {
    const isFirst = !state;
    const since = (state?.since ?? now()) - SLACK;
    const { byId, processing } = await readRequests((state?.cursor ?? state?.since ?? now()) - SLACK);
    if (!isFirst) await readOthers(byId);
    const lastIssue = state?.issue ?? Infinity;
    const issues = await newest('issue', 'added', (i) => i.id <= lastIssue);
    const cursor = Math.max(state?.cursor ?? 0, ...[...byId.values()].map(changedAt));
    if (isFirst) {
      begin({ byId, processing, issues, cursor });
      return;
    }

    for (const r of [...byId.values()].sort(byIdAscending)) await tellRequest(r, since);
    for (const issue of issues.filter((i) => i.id > lastIssue).sort(byIdAscending)) await tellIssue(issue);

    // Which followed ones are processing now (one leaving that list is asked on its own next time)
    for (const [id, seen] of Object.entries(state.requests)) seen.processing = processing.has(Number(id));
    state.since = now();
    state.cursor = cursor;
    prune();
    save();
  }

  return {
    poll() {
      running ??= once()
        .then(() => {
          lastOk = now();
        })
        .finally(() => {
          running = null;
        });
      return running;
    },
    lastOk: () => lastOk,
    state: () => state,
    payloadFor: payload.request,
  };
}
