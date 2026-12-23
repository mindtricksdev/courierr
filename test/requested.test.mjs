// What someone asked for: a movie told once; a show once when what's released of the season is there, then each new
// episode with when it was released, on the phones and for WhatsApp; Seerr's own "available" isn't told on top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, jf } from './fakes.mjs';
import { released } from '../src/text.mjs';

const ANA = { id: 2, email: 'ana@example.com', displayName: 'Ana' };
const HOUR = 3600000;
/** Where to watch it: the last line of a WhatsApp text. */
const at = (id) => `\nhttps://watch.example/web/#/details?id=${id}`;
const day = (t) => new Date(t).toISOString().slice(0, 10);
const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201, tmdb: 800201 });
const ep = (n, released, s = 1) => ({ ...jf.episode(`e${s}-${n}`, copper, s, n, `Part ${n}`), ...(released ? { PremiereDate: `${released}T00:00:00Z` } : {}) });

/** Ana's request of seasons, and Sonarr's episodes: { n: { has, at (its release) } } per season; both change as a test goes. */
async function world({ created = Date.now() - 2 * HOUR, seasons = [1], items = [], clock = { at: Date.now() }, dataDir, requested = true } = {}) {
  const w = { clock, sonarr: Object.fromEntries(seasons.map((s) => [s, {}])), down: false };
  const request = { id: 7, status: 2, type: 'tv', createdAt: new Date(created).toISOString(), updatedAt: new Date(created).toISOString(), media: { mediaType: 'tv', tmdbId: 800201, tvdbId: 900201, status: 3 }, requestedBy: ANA };
  w.t = await setup({
    now: () => clock.at,
    dataDir,
    jellyfin: { items: [...items] },
    seerr: (method, path) => {
      const p = path.split('?')[0];
      if (p === '/api/v1/request' || p === '/api/v1/issue') return [200, { results: [] }];
      if (p === '/api/v1/request/7') return [200, request];
      // (as Seerr's: the requests of a show don't say the requester's email)
      if (p === '/api/v1/tv/800201') return [200, { name: 'Copper Lane', mediaInfo: { requests: requested ? [{ ...request, requestedBy: { id: 2 }, seasons: seasons.map((seasonNumber) => ({ seasonNumber })) }] : [] } }];
    },
    sonarr: (method, path) => {
      if (w.down) return [500, {}];
      if (path.startsWith('/api/v3/series?tvdbId=900201')) return [200, [{ id: 5 }]];
      if (path.startsWith('/api/v3/episode?seriesId=5')) return [200, Object.entries(w.sonarr).flatMap(([s, list]) => Object.entries(list).map(([n, e]) => ({ seasonNumber: Number(s), episodeNumber: Number(n), monitored: true, hasFile: !!e.has, episodeFileId: e.has ? (e.file ?? Number(s) * 100 + Number(n)) : 0, airDate: day(e.at), airDateUtc: new Date(e.at).toISOString() })))];
    },
  });
  w.come = async (...list) => {
    w.t.jellyfin.items.push(...list);
    await w.t.rescan();
    await w.t.app.idle();
  };
  w.available = () => w.t.app.seerr.handle({ notification_type: 'MEDIA_AVAILABLE', subject: 'Copper Lane (2026)', image: '', media: { media_type: 'tv', tmdbId: '800201', tvdbId: '900201' }, request: { request_id: '7', requestedBy_email: 'ana@example.com', requestedBy_username: 'Ana' } });
  w.told = () => w.t.notes().map((n) => [n.title, n.message, n.whatsapp_message]);
  return w;
}

test('a show still airing: once when what is released is there, then each new episode with its date; nothing more on the last one', async () => {
  const w = await world();
  const { clock } = w;
  const next = clock.at + 48 * HOUR;
  w.sonarr[1] = { 1: { has: true, at: clock.at - 300 * HOUR }, 2: { at: clock.at - 100 * HOUR }, 3: { at: next } };
  try {
    await w.come(copper, jf.season('s1', copper, 1), ep(1));
    assert.deepEqual(w.told(), [], 'the second is out and not here yet');
    w.sonarr[1][2].has = true;
    await w.come(ep(2));
    assert.deepEqual(w.told(), [['Copper Lane season 1 is now available', 'Requested by Ana. It took 2 hours. 2 episodes so far.', `Copper Lane season 1 is ready to watch (2 episodes so far)${at('s1')}`]]);
    assert.equal(w.t.notes()[0].whatsapp_to, 'ana@example.com');
    // Two hours before its release time, as it often is
    clock.at = next - 2 * HOUR;
    w.sonarr[1][3].has = true;
    await w.come({ ...ep(3, day(next)), Overview: 'Bees.' });
    const line = `S1E3 "Part 3" is ready to watch. Will be released in 2 hours.`;
    assert.deepEqual(w.told().slice(1), [['New episode of Copper Lane', `${line}\nBees.`, `New episode of Copper Lane: ${line}${at('e1-3')}`]]);
    assert.equal(w.t.notes()[1].whatsapp_to, 'ana@example.com');
    await w.available();
    assert.equal(w.told().length, 2, "Seerr's event says nothing new");
    assert.ok(w.t.events().some((e) => e.topic === 'arr/event/seerr/available'), 'still an event');
    // A better copy of the same episode
    w.t.jellyfin.items.splice(w.t.jellyfin.items.findIndex((i) => i.Id === 'e1-3'), 1);
    await w.come({ ...ep(3, day(next)), Id: 'e1-3b' });
    assert.equal(w.told().filter(([title]) => /episode/.test(title)).length, 1, 'no news');
  } finally {
    await w.t.stop();
  }
});

test('a whole season file by file, or two of them: one message', async () => {
  const w = await world({ seasons: [1, 2] });
  const past = w.clock.at - 900 * HOUR;
  for (const s of [1, 2]) w.sonarr[s] = { 1: { has: true, at: past, file: s }, 2: { has: true, at: past, file: s }, 3: { has: true, at: past } };
  try {
    // (episodes 1 and 2 in one file: one item)
    await w.come(copper, ep(1));
    await w.come(ep(1, null, 2), ep(3, null, 2), { ...ep(3), Id: 'late' });
    assert.deepEqual(w.told(), [['Copper Lane seasons 1 and 2 are now available', 'Requested by Ana. It took 2 hours.', `Copper Lane seasons 1 and 2 are ready to watch${at('s-copper')}`]]);
  } finally {
    await w.t.stop();
  }
});

test('an episode that never comes: told with what is there after a while, or once Seerr says it is all there; Sonarr down waits', async () => {
  const w = await world();
  const past = w.clock.at - 900 * HOUR;
  w.sonarr[1] = { 1: { has: true, at: past }, 2: { at: past } };
  try {
    await w.come(copper, ep(1));
    await w.t.app.requested.check();
    assert.deepEqual(w.told(), []);
    w.down = true;
    w.clock.at += 5 * HOUR;
    await w.t.app.requested.check();
    assert.deepEqual(w.told(), []);
    w.down = false;
    w.clock.at += 2 * HOUR;
    await w.t.app.requested.check();
    await w.t.app.requested.check();
    assert.deepEqual(w.told().map(([, , said]) => said), [`Copper Lane season 1 is ready to watch (1 of 2 episodes)${at('s-copper')}`], 'no season of its own in Jellyfin: the show');
  } finally {
    await w.t.stop();
  }
  const v = await world();
  v.sonarr[1] = { 1: { has: true, at: past }, 2: { at: past } };
  try {
    await v.come(copper, ep(1));
    await v.available();
    assert.deepEqual(v.told().map(([, , said]) => said), [`Copper Lane season 1 is ready to watch${at('s-copper')}`]);
  } finally {
    await v.t.stop();
  }
});

test('a season followed since before: only its new episodes; several at once in one message; known again after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-req-'));
  const clock = { at: Date.now() };
  const old = { created: clock.at - 900 * HOUR, dataDir: dir, clock };
  const [a, b] = [day(clock.at - 24 * HOUR), day(clock.at)];
  let w = await world({ ...old, items: [copper, ep(1), ep(2)] });
  try {
    await w.come(ep(3, a), ep(4, b));
    assert.deepEqual(w.told().map(([title, , said]) => [title, said]), [['2 new episodes of Copper Lane', `2 new episodes of Copper Lane: S1E3 and S1E4 are ready to watch. Released 1 day ago and today.${at('s-copper')}`]]);
    const items = [...w.t.jellyfin.items];
    await w.t.stop();
    w = await world({ ...old, items });
    await w.available();
    assert.deepEqual(w.told(), [], 'told before the restart');
  } finally {
    await w.t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('when it was released, always from now', () => {
  const now = Date.parse('2026-12-23T07:00:00Z');
  const said = (...list) => released(list.map(([at, date]) => ({ at: Date.parse(at), date })), now);
  assert.equal(said(['2026-12-23T05:00:00Z', '2026-12-23']), 'Released 2 hours ago.');
  assert.equal(said(['2026-12-23T06:20:00Z', '2026-12-23']), 'Released 40 minutes ago.');
  assert.equal(said(['2026-12-23T09:10:00Z', '2026-12-23']), 'Will be released in 2 hours.');
  assert.equal(said(['2026-12-21T05:00:00Z', '2026-12-21']), 'Released 2 days ago.');
  assert.equal(said(['2026-10-23T05:00:00Z', '2026-10-23']), 'Released 2 months ago.');
  assert.equal(said(['2026-12-26T05:00:00Z', '2026-12-26']), 'Will be released in 3 days.');
  assert.deepEqual(['2026-12-23', '2026-12-21', '2026-12-25', undefined].map((d) => said([undefined, d])), ['Released today.', 'Released 2 days ago.', 'Will be released in 2 days.', ''], 'only its day known');
  assert.equal(said(['2026-12-23T05:00:00Z'], ['2026-12-18T05:00:00Z'], ['2026-12-23T05:00:00Z']), 'Released 5 days ago and 2 hours ago.');
});

test('a requested movie: one message, with who asked, its overview and both links; a better copy or Seerr later says nothing', async () => {
  const request = { id: 9, status: 2, type: 'movie', createdAt: new Date(Date.now() - 2 * HOUR).toISOString(), updatedAt: new Date().toISOString(), requestedBy: ANA };
  let up = true;
  const t = await setup({
    seerr: (method, path) => {
      const p = path.split('?')[0];
      if (p === '/api/v1/request' || p === '/api/v1/issue') return [200, { results: [] }];
      if (!up) return [500, {}];
      if (p === '/api/v1/request/9') return [200, request];
      if (p === '/api/v1/movie/700101' || p === '/api/v1/movie/700102') return [200, { mediaInfo: { requests: [{ ...request, requestedBy: { id: 2 } }] } }];
      if (p.startsWith('/api/v1/movie/')) return [200, {}];
    },
  });
  const ember = { ...jf.movie('m1', 'Ember Tide', 2021, 700101, { imdb: 'tt0700101' }), Overview: 'Sand.' };
  const come = async (...items) => {
    t.jellyfin.items.push(...items);
    await t.rescan();
    await t.app.idle();
  };
  try {
    await come(ember, jf.movie('m2', 'Quiet Valley', 2025, 700303));
    const [note, other] = t.notes();
    assert.deepEqual([note.title, note.message, note.whatsapp_to, note.whatsapp_message], ['Ember Tide (2021) is now available', 'Requested by Ana. It took 2 hours.\nSand.', 'ana@example.com', `"Ember Tide (2021)" is ready to watch${at('m1')}`]);
    assert.deepEqual(note.actions.map((a) => a.title), ['View', 'View on IMDB']);
    assert.equal(other.title, 'Quiet Valley (2025) was added to Jellyfin', 'nobody asked for it');
    await t.app.seerr.handle({ notification_type: 'MEDIA_AVAILABLE', subject: 'Ember Tide (2021)', media: { media_type: 'movie', tmdbId: '700101' }, request: { request_id: '9' } });
    t.jellyfin.items.splice(0, 1);
    await come({ ...ember, Id: 'm1b' });
    assert.equal(t.notes().filter((n) => /^Ember Tide .*(available|added)/.test(n.title)).length, 1);
    // Seerr doesn't answer: told as any other, never lost
    up = false;
    await come(jf.movie('m3', 'Paper Moon Bay', 2026, 700102));
    assert.equal(t.notes().at(-1).title, 'Paper Moon Bay (2026) was added to Jellyfin');
  } finally {
    await t.stop();
  }
});

test('nobody asked for it, or Seerr does not answer: told as before, with the release date, no WhatsApp', async () => {
  const w = await world({ requested: false, items: [copper, ep(1)] });
  try {
    await w.come(ep(2, day(Date.now() - 72 * HOUR)));
    assert.deepEqual(w.told(), [['New episode of Copper Lane', 'S1E2 "Part 2" is ready to watch. Released 3 days ago.', undefined]]);
    w.t.seerr.route = () => [500, {}];
    await w.come(ep(3));
    assert.equal(w.told().length, 2);
  } finally {
    await w.t.stop();
  }
});

test("Seerr's event before the episodes are noticed here: told by it, not again when they are", async () => {
  const w = await world();
  w.sonarr[1] = { 1: { has: true, at: w.clock.at - 900 * HOUR } };
  try {
    await w.available();
    await w.come(copper, ep(1));
    assert.deepEqual(w.told().map(([title]) => title), ['Copper Lane (2026) is now available']);
  } finally {
    await w.t.stop();
  }
  const v = await world({ created: Date.now() - 900 * HOUR, items: [copper, ep(1)] });
  try {
    await v.available();
    await v.come(ep(2));
    assert.equal(v.told().length, 1, 'one followed since before too');
  } finally {
    await v.t.stop();
  }
});
