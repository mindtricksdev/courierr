// Seerr: the poller makes Seerr's own webhook payloads, tells each event once (also across a restart), tells nothing
// from before its first poll; the handler words them as today (timing, WhatsApp to the requester, the status sensor).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, jf } from './fakes.mjs';
import { truncate } from '../src/seerr/payload.mjs';

const ANA = { id: 2, email: 'ana@example.com', displayName: 'ana' };
const ADMIN = { id: 1, email: 'admin@example.com', displayName: 'admin' };
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

/** A fake Seerr with requests and issues that tests change between polls. */
function seerrState() {
  const s = {
    requests: [
      {
        id: 1,
        status: 5,
        type: 'movie',
        createdAt: ago(60 * 24 * 30),
        updatedAt: ago(60 * 24 * 20),
        media: { mediaType: 'movie', tmdbId: 11, status: 5, status4k: 1 },
        requestedBy: ANA,
        modifiedBy: ADMIN,
      },
    ],
    issues: [],
    // When its first user was made
    born: '2025-01-01T10:00:00.000Z',
    // What it knows of the seasons of any show
    seasons: undefined,
    movies: {
      700101: { title: 'Ember Tide', releaseDate: '2021-09-15', overview: 'Sand.', posterPath: '/ember-tide.jpg' },
      11: { title: 'Older Hills', releaseDate: '1999-01-01', overview: '', posterPath: null },
    },
    tv: { 800201: { name: 'Copper Lane', firstAirDate: '2026-01-01', overview: 'Bees.', posterPath: '/copper.jpg' } },
  };
  s.route = (method, path) => {
    if (method !== 'GET') return undefined;
    const u = new URL(path, 'http://x');
    const p = u.pathname;
    if (p === '/api/v1/request' && u.searchParams.get('filter') === 'processing')
      return [200, { results: s.requests.filter((r) => r.status === 2 && r.media.status <= 3) }];
    if (p === '/api/v1/request') {
      const skip = Number(u.searchParams.get('skip'));
      const take = Number(u.searchParams.get('take'));
      return [
        200,
        {
          results: [...s.requests]
            .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
            .slice(skip, skip + take),
        },
      ];
    }
    let m;
    if ((m = /^\/api\/v1\/request\/(\d+)$/.exec(p))) {
      const r = s.requests.find((x) => x.id === Number(m[1]));
      return r ? [200, r] : [404, {}];
    }
    if (p === '/api/v1/issue')
      return [
        200,
        {
          results: [...s.issues]
            .reverse()
            .slice(
              Number(u.searchParams.get('skip')),
              Number(u.searchParams.get('skip')) + Number(u.searchParams.get('take')),
            ),
        },
      ];
    if ((m = /^\/api\/v1\/issue\/(\d+)$/.exec(p))) return [200, s.issues.find((i) => i.id === Number(m[1]))];
    if ((m = /^\/api\/v1\/(movie|tv)\/(\d+)$/.exec(p))) {
      const d = (m[1] === 'movie' ? s.movies : s.tv)[m[2]];
      if (!d) return [404, {}];
      return [
        200,
        {
          ...d,
          mediaInfo: {
            requests: s.requests
              .filter((r) => String(r.media.tmdbId) === m[2])
              .map((r) => ({ id: r.id, createdAt: r.createdAt, requestedBy: r.requestedBy })),
            seasons: s.seasons,
          },
        },
      ];
    }
    if (p === '/api/v1/request/count') return [200, { total: s.requests.length, processing: 0 }];
    if (p === '/api/v1/auth/me') return [200, { id: 1, createdAt: s.born }];
  };
  return s;
}

const seerrEvents = (t) =>
  t
    .events()
    .filter((e) => e.topic.startsWith('arr/event/seerr/'))
    .map((e) => `${e.topic.slice(16)} ${e.payload.subject}`);

test('the poller: the first poll tells nothing from before; then each event once (requested, available, failed, issue)', async () => {
  const s = seerrState();
  const t = await setup({ seerr: s.route });
  try {
    assert.deepEqual(seerrEvents(t), [], 'nothing from before');
    assert.match(t.logs.join('\n'), /seerr: polling every minute from now on/);
    // Ana asks for Ember Tide: auto-approved
    s.requests.push({
      id: 2,
      status: 2,
      type: 'movie',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'movie', tmdbId: 700101, status: 3, status4k: 1 },
      requestedBy: ANA,
      modifiedBy: null,
    });
    await t.app.poller.poll();
    await t.app.poller.poll();
    await t.app.idle();
    assert.deepEqual(seerrEvents(t), ['requested Ember Tide (2021)']);
    // An admin asking for Ana: auto-approved too (modifiedBy is the admin, but at creation)
    s.requests.push({
      id: 4,
      status: 2,
      type: 'movie',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'movie', tmdbId: 11, status: 3 },
      requestedBy: ANA,
      modifiedBy: ADMIN,
    });
    await t.app.poller.poll();
    await t.app.idle();
    assert.deepEqual(seerrEvents(t), ['requested Ember Tide (2021)', 'requested Older Hills (1999)']);
    s.requests.pop();
    // Radarr got it, Seerr noticed: the request's media is available (the request itself not touched)
    s.requests[1].media.status = 5;
    await t.app.poller.poll();
    await t.app.poller.poll();
    await t.app.idle();
    assert.deepEqual(seerrEvents(t), [
      'requested Ember Tide (2021)',
      'requested Older Hills (1999)',
      'available Ember Tide (2021)',
    ]);
    const available = t.notes().find((n) => n.title === 'Ember Tide (2021) is now available');
    assert.equal(available.whatsapp_to, 'ana@example.com');
    assert.deepEqual(available.actions, [{ action: 'URI', title: 'View', uri: 'https://seerr.example/movie/700101' }]);
    // A show requested and failed; an issue reported
    s.requests.push({
      id: 3,
      status: 2,
      type: 'tv',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'tv', tmdbId: 800201, tvdbId: 900201, status: 3 },
      requestedBy: ANA,
      modifiedBy: ANA,
    });
    await t.app.poller.poll();
    s.requests[2] = { ...s.requests[2], status: 4, updatedAt: ago(-1) };
    s.issues.push({
      id: 9,
      issueType: 1,
      status: 1,
      media: { mediaType: 'movie', tmdbId: 700101, status: 5 },
      createdBy: ANA,
      comments: [{ message: 'No sound in the last scene' }],
    });
    await t.app.poller.poll();
    await t.app.poller.poll();
    await t.app.idle();
    assert.deepEqual(seerrEvents(t), [
      'requested Ember Tide (2021)',
      'requested Older Hills (1999)',
      'available Ember Tide (2021)',
      'requested Copper Lane (2026)',
      'failed Copper Lane (2026)',
      'issue Ember Tide (2021)',
    ]);
    assert.deepEqual(
      [t.notes().at(-1).title, t.notes().at(-1).message],
      ['ana reported a video problem with Ember Tide (2021)', '"No sound in the last scene"'],
    );
    assert.equal(t.notes().at(-2).title, 'The request for Copper Lane (2026) failed');
    assert.equal(t.notes().at(-2).message, "Sonarr didn't take it. Request it again, or check Sonarr.");
  } finally {
    await t.stop();
  }
});

test('available is what that request asked for: not the seasons there before, nor the copy in the other quality', async () => {
  const s = seerrState();
  const t = await setup({ seerr: s.route });
  const show = { mediaType: 'tv', tmdbId: 800201, tvdbId: 900201, status: 5, status4k: 1 };
  const ask = (id, more) =>
    s.requests.push({
      id,
      status: 2,
      createdAt: ago(0),
      updatedAt: ago(0),
      requestedBy: ANA,
      modifiedBy: null,
      ...more,
    });
  const told = async () => {
    await t.app.poller.poll();
    await t.app.idle();
    return seerrEvents(t).filter((e) => e.startsWith('available'));
  };
  try {
    // A new season of a show that's there in full: Seerr has the whole show as available
    ask(2, { type: 'tv', seasons: [{ seasonNumber: 4, status: 2 }], media: show });
    // A movie that's there in 1080p, asked for in 4K
    ask(3, { type: 'movie', is4k: true, media: { mediaType: 'movie', tmdbId: 700101, status: 5, status4k: 3 } });
    // One that waits for an approval
    ask(4, { type: 'movie', status: 1, media: { mediaType: 'movie', tmdbId: 11, status: 5, status4k: 1 } });
    assert.deepEqual(await told(), []);
    assert.deepEqual(await told(), []);
    // The season arrives: Seerr completes its request
    Object.assign(s.requests[1], { status: 5, updatedAt: ago(-1) });
    assert.deepEqual(await told(), ['available Copper Lane (2026)']);
    // The 4K copy arrives
    s.requests[2].media.status4k = 5;
    assert.deepEqual(await told(), ['available Copper Lane (2026)', 'available Ember Tide (2021)']);
    assert.equal((await told()).length, 2, 'once');
  } finally {
    await t.stop();
  }
});

test("a season told as available too early (before 3.13: the show's others were there) is told when it's there", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const s = seerrState();
  const media = { mediaType: 'tv', tmdbId: 800201, tvdbId: 900201, status: 5, status4k: 1 };
  const more = { type: 'tv', requestedBy: ANA, modifiedBy: null, createdAt: ago(600), updatedAt: ago(600) };
  s.requests.push({ id: 2, status: 2, media, seasons: [{ seasonNumber: 4, status: 2 }], ...more });
  s.requests.push({ id: 3, status: 5, media, seasons: [{ seasonNumber: 1, status: 5 }], ...more });
  // Newer ones, a page of them: it's in no list that's read
  for (let id = 100; id < 120; id++)
    s.requests.push({ id, status: 5, media, seasons: [], ...more, updatedAt: ago(10) });
  // As 3.12 kept them: the first told while it was only approved, the second once it was there
  const kept = (status) => ({ status, available: true, at: Date.now() - 60000 });
  const requests = { 2: kept(2), 3: kept(5) };
  const at = Date.now() - 60000;
  writeFileSync(join(dir, 'seerr.json'), JSON.stringify({ since: at, cursor: at, issue: 0, requests }));
  let clock = Date.now();
  const t = await setup({ seerr: s.route, dataDir: dir, now: () => clock });
  const told = async () => {
    await t.app.poller.poll();
    await t.app.idle();
    return seerrEvents(t);
  };
  try {
    assert.deepEqual(await told(), []);
    // However long it takes
    clock += 40 * 86400000;
    assert.deepEqual(await told(), []);
    Object.assign(
      s.requests.find((r) => r.id === 2),
      { status: 5, updatedAt: new Date(clock).toISOString() },
    );
    assert.deepEqual(await told(), ['available Copper Lane (2026)']);
    assert.equal((await told()).length, 1, 'once');
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a request completed because what it asked for was deleted is not "available"', async () => {
  const s = seerrState();
  const t = await setup({ seerr: s.route });
  const ask = (id, more) =>
    s.requests.push({
      id,
      status: 2,
      createdAt: ago(0),
      updatedAt: ago(0),
      requestedBy: ANA,
      modifiedBy: null,
      ...more,
    });
  const told = async () => {
    await t.app.poller.poll();
    await t.app.idle();
    return seerrEvents(t).filter((e) => e.startsWith('available'));
  };
  const show = { mediaType: 'tv', tmdbId: 800201, tvdbId: 900201, status: 4, status4k: 1 };
  try {
    ask(2, { type: 'movie', media: { mediaType: 'movie', tmdbId: 700101, status: 3 } });
    ask(3, { type: 'tv', seasons: [{ seasonNumber: 1 }], media: show });
    ask(4, { type: 'tv', seasons: [{ seasonNumber: 2 }], media: show });
    assert.deepEqual(await told(), []);
    // Seerr's nightly look: the movie and season 1 went; the show stays, with season 2
    s.seasons = [
      { seasonNumber: 1, status: 7, status4k: 1 },
      { seasonNumber: 2, status: 5, status4k: 7 },
    ];
    s.requests[1].media.status = 7;
    for (const r of s.requests.slice(1)) Object.assign(r, { status: 5, updatedAt: ago(-1) });
    assert.deepEqual(await told(), ['available Copper Lane (2026)']);
    assert.match(t.logs.join('\n'), /request 2 is completed, but what it asked for was deleted/);
    assert.match(t.logs.join('\n'), /request 3 is completed, but what it asked for was deleted/);
    assert.equal((await told()).length, 1, 'looked at once');
  } finally {
    await t.stop();
  }
});

test("Seerr can't read a title for a moment (TMDB): told with it at a next poll, with Jellyfin's, or without after 10 minutes", async () => {
  const s = seerrState();
  let clock = Date.now();
  const iso = () => new Date(clock).toISOString();
  const t = await setup({ seerr: s.route, now: () => clock });
  const ask = (id, tmdbId, more) => {
    const media = { mediaType: 'movie', tmdbId, status: 3 };
    s.requests.push({
      id,
      status: 2,
      type: 'movie',
      createdAt: iso(),
      updatedAt: iso(),
      requestedBy: ANA,
      media,
      ...more,
    });
  };
  const poll = async () => {
    await t.app.poller.poll();
    await t.app.idle();
    return seerrEvents(t);
  };
  try {
    ask(2, 700102);
    s.issues.push({
      id: 1,
      issueType: 2,
      status: 1,
      createdAt: iso(),
      media: { mediaType: 'tv', tmdbId: 800203 },
      createdBy: ANA,
    });
    assert.deepEqual(await poll(), []);
    clock += 6 * 60000;
    s.movies[700102] = { title: 'Glass Comet', releaseDate: '2024-01-01' };
    assert.deepEqual(
      await poll(),
      ['requested Glass Comet (2024)'],
      'however long ago the last poll that told all was',
    );
    clock += 5 * 60000;
    assert.deepEqual((await poll()).slice(1), ['issue a show']);
    // In Jellyfin already
    t.jellyfin.items.push(jf.movie('m-sky', 'Northbound Sky', 2020, 700103));
    await t.rescan();
    ask(3, 700103);
    assert.deepEqual((await poll()).slice(2), ['requested Northbound Sky (2020)']);
    // Nowhere, for 10 minutes
    ask(4, 700104);
    for (let i = 0; i < 9; i++) {
      assert.equal((await poll()).length, 3);
      clock += 60000;
    }
    clock += 2 * 60000;
    assert.deepEqual((await poll()).slice(3), ['requested A movie']);
    assert.equal(t.logs.filter((l) => /title isn't known: asked again/.test(l)).length, 3, 'said once for each');
    assert.equal((await poll()).length, 4);
  } finally {
    await t.stop();
  }
});

test('another Seerr (a new install, its numbers from 1 again): its requests are followed from then on, nothing told from before', async () => {
  const s = seerrState();
  const dir = mkdtempSync(join(tmpdir(), 'courierr-seerr-'));
  const followed = () => JSON.parse(readFileSync(join(dir, 'requested.json'), 'utf8')).told;
  const poll = async () => {
    await t.app.poller.poll();
    await t.app.idle();
    return seerrEvents(t);
  };
  const movie = (id, status, minutes) => ({
    id,
    status,
    type: 'movie',
    createdAt: ago(minutes),
    updatedAt: ago(minutes),
    requestedBy: ANA,
    modifiedBy: null,
    media: { mediaType: 'movie', tmdbId: 700101, status: status === 5 ? 5 : 3 },
  });
  s.requests.push({ ...movie(2, 2, 500), media: { mediaType: 'movie', tmdbId: 11, status: 3 } });
  s.issues.push({ id: 40, issueType: 2, status: 1, createdAt: ago(900), media: { mediaType: 'movie', tmdbId: 11 } });
  const old = { 1: { request: 1, title: 'Ember Tide (2021)', told: null, last: Date.now() } };
  writeFileSync(join(dir, 'requested.json'), JSON.stringify({ since: Date.now() - 9e6, told: old }));
  const t = await setup({ seerr: s.route, dataDir: dir });
  try {
    assert.deepEqual(await poll(), []);
    assert.deepEqual(Object.keys(followed()), ['1']);
    s.born = '2026-06-01T10:00:00.000Z';
    s.requests = [movie(1, 5, 900), movie(2, 5, 800)];
    s.issues = [];
    assert.deepEqual(await poll(), [], "its request 2 isn't the one that waited");
    await t.app.requested.check();
    assert.deepEqual(followed(), {}, 'what waits for its messages was of the old one');
    s.requests.push({ ...movie(3, 2, 0), media: { mediaType: 'movie', tmdbId: 11, status: 3 } });
    s.issues.push({ id: 1, issueType: 2, status: 1, createdAt: ago(0), media: { mediaType: 'movie', tmdbId: 11 } });
    assert.deepEqual(await poll(), ['requested Older Hills (1999)', 'issue Older Hills (1999)']);
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the poller's payloads are Seerr's own webhook payloads (its default template)", async () => {
  const s = seerrState();
  const t = await setup({ seerr: s.route });
  try {
    const seen = [];
    const handle = t.app.seerr.handle;
    t.app.seerr.handle = (p) => (seen.push(p), handle(p));
    const r = {
      id: 2,
      status: 2,
      type: 'movie',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'movie', tmdbId: 700101, tvdbId: null, status: 3, status4k: 1 },
      requestedBy: ANA,
      modifiedBy: null,
    };
    const payload = await t.app.poller.payloadFor('MEDIA_AUTO_APPROVED', r);
    assert.deepEqual(payload, {
      notification_type: 'MEDIA_AUTO_APPROVED',
      event: 'Movie Request Automatically Approved',
      subject: 'Ember Tide (2021)',
      message: 'Sand.',
      image: 'https://image.tmdb.org/t/p/w600_and_h900_bestv2/ember-tide.jpg',
      media: { media_type: 'movie', tmdbId: '700101', tvdbId: '', status: 'PROCESSING', status4k: 'UNKNOWN' },
      request: {
        request_id: '2',
        requestedBy_email: 'ana@example.com',
        requestedBy_username: 'ana',
        requestedBy_avatar: '',
      },
      issue: null,
      comment: null,
      extra: [],
    });
    assert.equal(truncate('word '.repeat(200)).length <= 500, true);
    assert.ok(truncate('word '.repeat(200)).endsWith('word…'));
  } finally {
    await t.stop();
  }
});

test('an event is written down before its message goes: a crash in between never tells it twice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-seerr-'));
  const s = seerrState();
  const t = await setup({ seerr: s.route, dataDir: dir });
  try {
    await t.app.poller.poll();
    const written = [];
    const { publish } = t.mqtt;
    t.mqtt.publish = (topic, ...rest) => {
      if (topic.startsWith('arr/event/seerr/'))
        written.push(Object.keys(JSON.parse(readFileSync(join(dir, 'seerr.json'), 'utf8')).requests));
      return publish.call(t.mqtt, topic, ...rest);
    };
    const media = { mediaType: 'movie', tmdbId: 700101, status: 3 };
    const asked = { createdAt: ago(0), updatedAt: ago(0), requestedBy: ANA, modifiedBy: null };
    s.requests.push({ id: 90, status: 2, type: 'movie', media, ...asked });
    await t.app.poller.poll();
    await t.app.idle();
    assert.equal(written.length, 1);
    assert.ok(written[0].includes('90'));
  } finally {
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the poller survives a restart: nothing told twice, and what happened while it was stopped is told', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-seerr-'));
  const s = seerrState();
  try {
    let t = await setup({ seerr: s.route, dataDir: dir });
    s.requests.push({
      id: 2,
      status: 2,
      type: 'movie',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'movie', tmdbId: 700101, status: 3 },
      requestedBy: ANA,
      modifiedBy: null,
    });
    await t.app.poller.poll();
    await t.app.idle();
    assert.deepEqual(seerrEvents(t), ['requested Ember Tide (2021)']);
    await t.stop();
    // While stopped: Ember Tide became available, Copper Lane was requested (and approved by an admin: not "auto")
    s.requests[1].media.status = 5;
    s.requests[1].status = 5;
    s.requests[1].updatedAt = ago(0);
    s.requests.push({
      id: 3,
      status: 1,
      type: 'tv',
      createdAt: ago(0),
      updatedAt: ago(0),
      media: { mediaType: 'tv', tmdbId: 800201, status: 2 },
      requestedBy: ANA,
      modifiedBy: null,
    });
    t = await setup({ seerr: s.route, dataDir: dir });
    try {
      await t.app.poller.poll();
      await t.app.idle();
      assert.deepEqual(
        seerrEvents(t),
        ['available Ember Tide (2021)'],
        'Ember Tide not requested again; Copper Lane pending is nothing to tell',
      );
      s.requests[2] = { ...s.requests[2], status: 2, modifiedBy: ADMIN, updatedAt: ago(-1) };
      await t.app.poller.poll();
      await t.app.idle();
      assert.deepEqual(
        seerrEvents(t),
        ['available Ember Tide (2021)'],
        'approved by an admin: MEDIA_APPROVED, which is not told (as with the webhook)',
      );
      assert.match(t.logs.join('\n'), /seerr MEDIA_APPROVED "Copper Lane \(2026\)": nothing to tell/);
    } finally {
      await t.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 30 shows partly available (approved, in neither list once they're old), Ember Tide processing (older than all of
 * them).
 */
function manyRequests(s) {
  for (let id = 10; id < 40; id++)
    s.requests.push({
      id,
      status: 2,
      type: 'tv',
      createdAt: ago(60 * 24 * 10),
      updatedAt: ago(60 * 24 * 10 - id),
      media: { mediaType: 'tv', tmdbId: 800201, status: 4 },
      requestedBy: ANA,
      modifiedBy: null,
    });
  s.requests.push({
    id: 2,
    status: 2,
    type: 'movie',
    createdAt: ago(60 * 24 * 20),
    updatedAt: ago(60 * 24 * 20),
    media: { mediaType: 'movie', tmdbId: 700101, status: 3 },
    requestedBy: ANA,
    modifiedBy: null,
  });
}
const seerrCalls = (t, from) =>
  t.seerr.calls.slice(from).filter((c) => c.path.startsWith('/api/v1/request') || c.path.startsWith('/api/v1/issue'));

test('a quiet minute costs a few calls (not one per followed request); one leaving the processing list is asked at once', async () => {
  const s = seerrState();
  manyRequests(s);
  const t = await setup({ seerr: s.route });
  try {
    await t.app.poller.poll();
    let from = t.seerr.calls.length;
    await t.app.poller.poll();
    const quiet = seerrCalls(t, from);
    assert.ok(quiet.length <= 6, `a quiet poll: ${quiet.length} calls (${quiet.map((c) => c.path).join(', ')})`);
    // In turn, a couple per poll: each followed request is asked again now and then (deleted in Seerr: forgotten)
    s.requests = s.requests.filter((r) => r.id !== 10);
    for (let i = 0; i < 16; i++) await t.app.poller.poll();
    assert.ok(!t.app.poller.state().requests[10], 'deleted in Seerr: forgotten');
    // Ember Tide's media available, the request itself untouched (and far down the modified list): asked at once
    s.requests.find((r) => r.id === 2).media.status = 5;
    from = t.seerr.calls.length;
    await t.app.poller.poll();
    await t.app.idle();
    assert.ok(seerrCalls(t, from).some((c) => c.path === '/api/v1/request/2'));
    assert.deepEqual(seerrEvents(t), ['available Ember Tide (2021)']);
  } finally {
    await t.stop();
  }
});

test('more than 20 new issues between two polls: all told (paged back to the last one seen)', async () => {
  const s = seerrState();
  const t = await setup({ seerr: s.route });
  try {
    for (let id = 1; id <= 25; id++)
      s.issues.push({
        id,
        issueType: 4,
        status: 1,
        media: { mediaType: 'movie', tmdbId: 700101, status: 5 },
        createdBy: ANA,
        comments: [{ message: `Problem ${id}` }],
      });
    await t.app.poller.poll();
    await t.app.idle();
    assert.equal(seerrEvents(t).length, 25);
    assert.equal(t.app.poller.state().issue, 25);
  } finally {
    await t.stop();
  }
});

test('seerr.json keeps a bounded window: done with for 30 days, open for 180, from-before entries counted from now', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-seerr-'));
  const s = seerrState();
  const day = 86400000;
  const requests = {
    1: { status: 5, available: true, at: Date.now() - 31 * day },
    50: { status: 4, available: false, at: Date.now() - 40 * day },
    51: { status: 2, available: false, at: Date.now() - 100 * day, processing: false, asked: Date.now() },
    52: { status: 2, available: false, at: Date.now() - 181 * day, processing: false, asked: Date.now() },
    53: { status: 5, available: true },
  };
  // 51: still in Seerr (asked in turn: nothing changed, its window not renewed)
  s.requests.push({
    id: 51,
    status: 2,
    type: 'tv',
    createdAt: ago(60 * 24 * 200),
    updatedAt: ago(60 * 24 * 100),
    media: { mediaType: 'tv', tmdbId: 800201, status: 4 },
    requestedBy: ANA,
    modifiedBy: null,
  });
  const file = join(dir, 'seerr.json');
  writeFileSync(file, JSON.stringify({ since: Date.now(), cursor: Date.now(), requests, issue: 0 }));
  try {
    let t = await setup({ seerr: s.route, dataDir: dir });
    try {
      const kept = JSON.parse(readFileSync(file, 'utf8')).requests;
      for (const id of ['1', '50', '52']) assert.ok(!kept[id], `${id} dropped`);
      for (const id of ['51', '53']) assert.ok(kept[id], `${id} kept`);
    } finally {
      await t.stop({ keep: true });
    }
    // At most 1000: the oldest go first
    const many = {};
    for (let id = 1000; id < 2100; id++)
      many[id] = { status: 3, available: false, at: Date.now() - (id - 1000) * 60000 };
    writeFileSync(file, JSON.stringify({ since: Date.now(), cursor: Date.now(), requests: many, issue: 0 }));
    t = await setup({ seerr: s.route, dataDir: dir });
    try {
      const kept = JSON.parse(readFileSync(file, 'utf8')).requests;
      assert.equal(Object.keys(kept).length, 1000);
      assert.ok(kept['1000'] && kept['1990'] && !kept['2000'] && !kept['2099'], 'the oldest went');
    } finally {
      await t.stop({ keep: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the handler (the same for a webhook)

const event = (type, extra = {}) => ({
  notification_type: type,
  subject: 'Ember Tide (2021)',
  message: 'Sand.',
  image: 'https://image.tmdb.org/ember-tide.jpg',
  media: { media_type: 'movie', tmdbId: '700101', tvdbId: '', status: 'AVAILABLE' },
  request: { request_id: '12', requestedBy_email: 'ana@example.com', requestedBy_username: 'ana' },
  ...extra,
});

test('MEDIA_AVAILABLE → how long it took (request → Radarr import), who asked, WhatsApp to them, the status sensor', async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000 - 5000).toISOString();
  const t = await setup({
    jellyfin: { items: [jf.movie('m1', 'Ember Tide', 2021, 700101)] },
    seerr: (method, path) =>
      method === 'GET' && path === '/api/v1/movie/700101'
        ? [
            200,
            {
              mediaInfo: {
                requests: [
                  { id: 11, createdAt: '2020-01-01T00:00:00Z', requestedBy: { email: 'other@example.com' } },
                  { id: 12, createdAt: twoHoursAgo, requestedBy: { email: 'ana@example.com', displayName: 'Ana' } },
                ],
              },
            },
          ]
        : undefined,
    radarr: (method, path) =>
      path.startsWith('/api/v3/movie?tmdbId=700101')
        ? [200, [{ movieFile: { dateAdded: new Date(Date.parse(twoHoursAgo) + 85 * 60000).toISOString() } }]]
        : undefined,
  });
  try {
    await t.app.seerr.handle(event('MEDIA_AVAILABLE'));
    const [note] = t.notes();
    assert.equal(note.title, 'Ember Tide (2021) is now available');
    assert.equal(note.message, 'Requested by Ana. It took 1 hour 25 minutes.');
    assert.deepEqual(
      [note.whatsapp_to, note.whatsapp_message],
      ['ana@example.com', '"Ember Tide (2021)" is ready to watch\nhttps://watch.example/web/#/details?id=m1'],
    );
    assert.deepEqual(
      [note.icon, note.color, note.tag, note.group, note.image],
      [
        'mdi:check-circle',
        '#2196F3',
        'jellyseerr_available 700101',
        'jellyseerr',
        'https://image.tmdb.org/ember-tide.jpg',
      ],
    );
    assert.deepEqual(note.logbook, {
      name: 'Seerr',
      message: "Movie 'Ember Tide (2021)' is now available. Requested by Ana. It took 1 hour 25 minutes.",
      entity_id: 'sensor.arr_status',
    });
    // On arr/notify exactly a notify action's data: Home Assistant passes it on as it is
    assert.deepEqual(t.calls()[0], {
      title: 'Ember Tide (2021) is now available',
      message: 'Requested by Ana. It took 1 hour 25 minutes.',
      data: {
        tag: 'jellyseerr_available 700101',
        group: 'jellyseerr',
        channel: 'Media requests',
        color: '#2196F3',
        notification_icon: 'mdi:check-circle',
        image: 'https://image.tmdb.org/ember-tide.jpg',
        actions: [{ action: 'URI', title: 'View', uri: 'https://seerr.example/movie/700101' }],
        whatsapp_to: 'ana@example.com',
        whatsapp_message: '"Ember Tide (2021)" is ready to watch\nhttps://watch.example/web/#/details?id=m1',
        logbook: {
          name: 'Seerr',
          message: "Movie 'Ember Tide (2021)' is now available. Requested by Ana. It took 1 hour 25 minutes.",
          entity_id: 'sensor.arr_status',
        },
      },
    });
    assert.deepEqual(
      t.mqtt.published.filter((m) => m.topic === 'arr/state/status').map((m) => [m.payload, m.retain]),
      [[note.title, true]],
    );
    const ev = t.events().find((e) => e.topic === 'arr/event/seerr/available');
    assert.deepEqual(
      [ev.payload.requester, ev.payload.took, ev.payload.took_seconds],
      ['ana@example.com', '1 hour 25 minutes', 5100],
    );
  } finally {
    await t.stop();
  }
});

test('MEDIA_AVAILABLE, asked for before its release: from the release; a show only says how long before', async () => {
  const at = (days, hours = 0) => new Date(Date.now() + (days * 24 + hours) * 3600000).toISOString();
  const requests = [
    { id: 12, createdAt: at(-70), requestedBy: { displayName: 'Ana' }, seasons: [{ seasonNumber: 2 }] },
  ];
  let episodes = true;
  const t = await setup({
    seerr: (method, path) =>
      /^\/api\/v1\/(movie\/700101|tv\/800201)$/.test(path) ? [200, { mediaInfo: { requests } }] : undefined,
    radarr: (method, path) =>
      path.startsWith('/api/v3/movie?tmdbId=700101')
        ? [200, [{ digitalRelease: at(-10), physicalRelease: at(20), movieFile: { dateAdded: at(-8) } }]]
        : undefined,
    sonarr: (method, path) => {
      if (path.startsWith('/api/v3/series?tvdbId=900201')) return [200, [{ id: 5 }]];
      if (path.startsWith('/api/v3/episodefile')) return [200, [{ dateAdded: at(0, -1) }]];
      if (path.startsWith('/api/v3/episode?'))
        return episodes
          ? [
              200,
              [
                { seasonNumber: 1, airDateUtc: at(-400) },
                { seasonNumber: 2, airDateUtc: at(-49) },
                { seasonNumber: 2, airDateUtc: at(0, -3) },
              ],
            ]
          : [500, {}];
    },
  });
  const show = () =>
    t.app.seerr.handle(
      event('MEDIA_AVAILABLE', {
        subject: 'Copper Lane (2026)',
        media: { media_type: 'tv', tmdbId: '800201', tvdbId: '900201' },
      }),
    );
  try {
    await t.app.seerr.handle(event('MEDIA_AVAILABLE'));
    await show();
    episodes = false;
    await show();
    assert.deepEqual(
      t.notes().map((n) => n.message),
      [
        'Requested by Ana 2 months before its home release. Ready 2 days after it came out.',
        'Requested by Ana 3 weeks before release.',
        'Requested by Ana. It took 2 months.',
      ],
    );
    assert.deepEqual(
      t.notes().map((n) => n.whatsapp_message),
      [
        '"Ember Tide (2021)" is ready to watch. Its home release was 10 days ago. You requested it 2 months ago.',
        '"Copper Lane (2026)" is ready to watch. You requested it 2 months ago, before it was released.',
        '"Copper Lane (2026)" is ready to watch',
      ],
    );
    assert.equal(
      t.notes()[1].logbook.message,
      "Tv 'Copper Lane (2026)' is now available. Requested by Ana 3 weeks before release.",
    );
    assert.equal(
      t.events().find((e) => e.topic === 'arr/event/seerr/available').payload.took,
      '2 months',
      "the event's: from the request, as ever",
    );
  } finally {
    await t.stop();
  }
});

test("approved, failed, issue: titles, icons, colours, tags; anything else isn't told; a custom payload (tmdb_id) reads the same", async () => {
  const t = await setup({});
  try {
    for (const type of ['MEDIA_AUTO_APPROVED', 'MEDIA_FAILED', 'ISSUE_CREATED', 'MEDIA_PENDING'])
      await t.app.seerr.handle(event(type));
    await t.app.seerr.handle({
      notification_type: 'MEDIA_AUTO_APPROVED',
      subject: 'X',
      media: { media_type: 'tv', tmdb_id: '5' },
      request: { requested_by_username: 'bob' },
    });
    const [approved, failed, issue, custom, more] = t.notes();
    assert.equal(approved.title, 'Ember Tide (2021) was requested');
    assert.equal(approved.message, 'Requested by ana, approved automatically.');
    assert.deepEqual(
      [approved.icon, approved.color, approved.tag],
      ['mdi:download-circle', '#4CAF50', 'jellyseerr_approved 700101'],
    );
    assert.equal(failed.title, 'The request for Ember Tide (2021) failed');
    assert.deepEqual(
      [failed.icon, failed.color, failed.tag],
      ['mdi:alert-circle', '#F44336', 'jellyseerr_failed 700101'],
    );
    assert.deepEqual([issue.title, issue.message], ['Someone reported a problem with Ember Tide (2021)', '"Sand."']);
    assert.equal(custom.message, 'Requested by bob, approved automatically.');
    assert.deepEqual([issue.icon, issue.color, issue.tag], ['mdi:alert-octagon', '#FF9800', 'jellyseerr_issue 700101']);
    assert.equal(custom.actions[0].uri, 'https://seerr.example/tv/5');
    assert.equal(more, undefined);
    assert.equal(approved.whatsapp_to, undefined, 'only "available" goes to WhatsApp');
  } finally {
    await t.stop();
  }
});
