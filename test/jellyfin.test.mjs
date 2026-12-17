// Jellyfin over its socket and REST API (fake): playback started / resumed / stopped / finished from the activity log,
// what was missed while the socket was down read after it reconnects (once), new items told as available or leaving
// soon (a show once), failed logins and subtitles, and a key changed in Seerr followed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, jf, until } from './fakes.mjs';

const TICKS = 1e7;
const lost = jf.series('s-meridian', 'Far Meridian', 2004, { tvdb: 73739 });
const pilot = { ...jf.episode('ep1', lost, 1, 1, 'Pilot'), RunTimeTicks: 50 * 60 * TICKS };
const ITEMS = [lost, jf.season('s-meridian-1', lost, 1), pilot, jf.movie('m-tide', 'Ember Tide', 2021, 700101, { imdb: 'tt0700101' })];
const playing = { Type: 'VideoPlayback', Name: 'dan is playing Far Meridian - S01E01 - Pilot on TV', ItemId: 'ep1', UserId: 'u1' };
const stopped = { Type: 'VideoPlaybackStopped', Name: 'dan has finished playing Far Meridian - S01E01 - Pilot on TV', ItemId: 'ep1', UserId: 'u1' };
const playback = (t) => t.events().filter((e) => e.topic.includes('playback_')).map((e) => e.payload.text);

test('playback over the socket: started, stopped at 21:00, resumed, finished; a repeated start is one start', async () => {
  let clock = Date.now();
  const t = await setup({ jellyfin: { items: ITEMS }, now: () => clock });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    assert.match(t.logs.join('\n'), /jellyfin: socket connected/);
    t.jellyfin.sessions = [{ UserId: 'u1', DeviceName: 'TV', Client: 'Android TV', NowPlayingItem: { Id: 'ep1' }, PlayState: { PositionTicks: 0 } }];
    t.jellyfin.userData.ep1 = { PlayCount: 0, PlaybackPositionTicks: 0, Played: false };
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 1);
    t.jellyfin.log([playing]);
    await until(() => t.logs.some((l) => /again: the same start/.test(l)));
    // Stopped at 21 minutes: Jellyfin keeps the resume point
    clock += 21 * 60000;
    t.jellyfin.userData.ep1 = { PlayCount: 0, PlaybackPositionTicks: 21 * 60 * TICKS, Played: false };
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === 2);
    clock += 2 * 3600000;
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 3);
    // Watched to the end: its play count went up, the resume point cleared
    clock += 30 * 60000;
    t.jellyfin.userData.ep1 = { PlayCount: 1, PlaybackPositionTicks: 0, Played: true };
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === 4);
    await t.app.idle();
    assert.deepEqual(playback(t), ['dan started Far Meridian S01E01 - Pilot on TV', 'dan stopped Far Meridian S01E01 - Pilot at 21:00', 'dan resumed Far Meridian S01E01 - Pilot on TV', 'dan finished Far Meridian S01E01 - Pilot']);
    const ev = t.events().map((e) => e.payload);
    assert.deepEqual(ev[0].item, { id: 'ep1', title: 'Far Meridian S01E01 - Pilot', name: 'Pilot', type: 'Episode', series: 'Far Meridian', season: 1, episode: 1 });
    assert.deepEqual([ev[1].position, ev[1].runtime, ev[1].percent], ['21:00', '50:00', undefined], 'no percentages');
    assert.equal(ev[0].image, 'https://watch.example/Items/s-meridian/Images/Primary?maxHeight=480');
    assert.deepEqual(t.notes().map((n) => n.message), ['dan watching Far Meridian S01E01 - Pilot on TV using Android TV.', 'dan resumed Far Meridian S01E01 - Pilot on TV using Android TV.', 'dan finished Far Meridian S01E01 - Pilot on TV.']);
    assert.deepEqual([...new Set(t.notes().map((n) => `${n.tag}|${n.importance}|${n.title}`))], ['jellyfin_playback dan|low|Far Meridian S01E01']);
  } finally {
    await t.stop();
  }
});

test('a start more than 6 hours after the stop is a new start', async () => {
  let clock = Date.now();
  const t = await setup({ jellyfin: { items: ITEMS }, now: () => clock });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.userData.ep1 = { PlayCount: 0, PlaybackPositionTicks: 10 * 60 * TICKS, Played: false };
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 1);
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === 2);
    clock += 7 * 3600000;
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 3);
    assert.deepEqual(playback(t), ['dan started Far Meridian S01E01 - Pilot on TV', 'dan stopped Far Meridian S01E01 - Pilot at 10:00', 'dan started Far Meridian S01E01 - Pilot on TV']);
  } finally {
    await t.stop();
  }
});

test('the socket drops: what the log got meanwhile is read over REST after it reconnects, and told once', async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.kick();
    // Missed by the socket (it was down)
    t.jellyfin.log([playing], { quiet: true });
    await until(() => playback(t).length === 1);
    await until(() => t.jellyfin.connectedSockets() === 1);
    await t.app.activity.catchUp();
    await t.app.idle();
    assert.deepEqual(playback(t), ['dan started Far Meridian S01E01 - Pilot on TV']);
    assert.match(t.logs.join('\n'), /jellyfin: socket closed .* reconnecting/);
  } finally {
    await t.stop();
  }
});

test('a play read more than 10 minutes late (Courierr stopped meanwhile) is followed, not told', async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.log([{ ...playing, Date: new Date(Date.now() - 3600000).toISOString() }]);
    await until(() => t.logs.some((l) => /60 min ago: too late to tell/.test(l)));
    assert.deepEqual(playback(t), []);
    assert.deepEqual(t.notes(), []);
  } finally {
    await t.stop();
  }
});

test('the first start tells nothing from the activity log before it', async () => {
  const t = await setup({ jellyfin: { items: ITEMS }, start: false });
  try {
    t.jellyfin.log([playing], { quiet: true });
    await t.app.start();
    await until(() => t.jellyfin.connectedSockets() === 1);
    await t.app.activity.catchUp();
    await t.app.idle();
    assert.deepEqual(playback(t), []);
  } finally {
    await t.stop();
  }
});

test('failed login, subtitles that failed: their messages', async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.log([{ Type: 'AuthenticationFailed', Name: 'Failed login try from mallory', ShortOverview: 'IP address: 10.0.0.9' }, { Type: 'SubtitleDownloadFailure', Name: 'Subtitles failed to download from OpenSubtitles for Ember Tide', ItemId: 'm-tide' }]);
    await until(() => t.notes().length === 2);
    const [auth, subs] = t.notes();
    assert.equal(auth.title, '🚨 Jellyfin Authentication Failure');
    assert.equal(auth.message, 'Failed login attempt for user: mallory\nFrom: 10.0.0.9\n\nPlease check for unauthorized access attempts.');
    assert.deepEqual([auth.persistent, auth.importance, auth.logbook.name], [true, 'high', 'Jellyfin Security']);
    assert.equal(subs.title, '⚠️ Subtitle Download Failed');
    assert.equal(subs.message, 'Failed to download subtitles for:\nEmber Tide\n\nProvider: OpenSubtitles');
  } finally {
    await t.stop();
  }
});

// ---- added

test('a new movie → available (runtime, overview, IMDB link, poster); a Leaving Soon copy → leaving soon', async () => {
  const t = await setup({ jellyfin: { items: [lost] } });
  try {
    t.jellyfin.items.push({ ...jf.movie('m-tide', 'Ember Tide', 2021, 700101, { imdb: 'tt0700101' }), RunTimeTicks: (2 * 3600 + 35 * 60) * TICKS, Overview: 'Sand.' });
    t.jellyfin.items.push(jf.movie('ls-at', 'Second Spring', 2013, 700404, { path: '/data/leaving_soon/movies/media/Second Spring (2013)/Second Spring (2013).mkv' }));
    await t.rescan();
    const [tide, about] = t.notes();
    assert.equal(tide.title, 'Ember Tide is now available on Jellyfin');
    assert.equal(tide.message, 'Movie Ember Tide (2021)\nRuntime 02:35:00\nSand.');
    assert.deepEqual(tide.actions, [{ action: 'URI', title: 'View on IMDB', uri: 'https://www.imdb.com/title/tt0700101' }]);
    assert.equal(tide.image, 'https://watch.example/Items/m-tide/Images/Primary?maxHeight=480');
    assert.equal(about.title, 'Second Spring is leaving soon');
    assert.equal(about.message, 'Janitorr deletes it in about 14 days unless someone watches it. To keep it, tag it janitorr_keep in Radarr.');
    assert.deepEqual([about.tag, about.group], ['jellyfin_leaving Second Spring ', 'jellyfin_leaving']);
    assert.deepEqual(t.events().map((e) => e.topic), ['arr/event/jellyfin/item_added', 'arr/event/jellyfin/leaving_soon']);
  } finally {
    await t.stop();
  }
});

test('a new show is told once (not each season and episode); a new episode alone is told; a show in Leaving Soon once per season', async () => {
  const t = await setup({ jellyfin: { items: [] } });
  try {
    const honey = jf.series('s-honey', 'Copper Lane', 2026, { tvdb: 700202 });
    t.jellyfin.items.push(honey, jf.season('s-honey-1', honey, 1), jf.episode('e1', honey, 1, 1, 'One'), jf.episode('e2', honey, 1, 2, 'Two'));
    await t.rescan();
    t.jellyfin.items.push(jf.episode('e3', honey, 1, 3, 'Three'));
    await t.rescan();
    const ls = jf.series('ls-meridian', 'Far Meridian', 2004, { path: '/data/leaving_soon/tv/media/Far Meridian (2004)' });
    t.jellyfin.items.push(ls, jf.season('ls-meridian-1', ls, 1), jf.season('ls-meridian-2', ls, 2), jf.episode('ls-e1', ls, 1, 1, 'Pilot', { path: '/data/leaving_soon/tv/media/Far Meridian (2004)/Season 01/x.mkv' }));
    await t.rescan();
    assert.deepEqual(t.notes().map((n) => n.title), ['Copper Lane is now available on Jellyfin', 'Copper Lane is now available on Jellyfin', 'Far Meridian season 1 is leaving soon', 'Far Meridian season 2 is leaving soon']);
    assert.equal(t.notes()[1].message, 'Series Copper Lane (2026)\nEpisode S01E03 - Three');
  } finally {
    await t.stop();
  }
});

test('what was added while Courierr was stopped is told when it starts (the index is kept); the very first start tells nothing', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'courierr-lib-'));
  try {
    let t = await setup({ jellyfin: { items: [...ITEMS] }, dataDir: dir });
    assert.deepEqual(t.notes(), []);
    await t.stop();
    t = await setup({ jellyfin: { items: [...ITEMS, jf.movie('m-new', 'New', 2026, 1)] }, dataDir: dir });
    try {
      await t.app.idle();
      assert.deepEqual(t.notes().map((n) => n.title), ['New is now available on Jellyfin']);
    } finally {
      await t.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Radarr's key changed in Seerr: refused once, Seerr's settings read again, the call goes through", async () => {
  let key = 'radarr-key';
  const t = await setup({ radarr: (method, path, body, headers) => (headers['x-api-key'] !== key ? [401, {}] : path === '/api/v3/system/status' ? [200, { version: '6' }] : undefined) });
  try {
    key = 'new-key';
    t.seerr.settings['/api/v1/settings/radarr'][0].apiKey = 'new-key';
    assert.deepEqual(await t.app.services.radarr.get('/api/v3/system/status'), { version: '6' });
    assert.ok(!t.logs.join('\n').includes('new-key'), 'a key is never logged');
  } finally {
    await t.stop();
  }
});
