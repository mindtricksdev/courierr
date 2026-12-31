// Jellyfin over its socket and REST API (fake): playback started / resumed / stopped / finished from the activity log,
// what was missed while the socket was down read after it reconnects (once), new items told as available or leaving
// soon (a show once), failed logins and subtitles, and a key changed in Seerr followed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, jf, until } from './fakes.mjs';
import { deviceName, onDevice } from '../src/device.mjs';
import { plainId } from '../src/library/item.mjs';
import { guid, webhookPayload } from '../src/library/payload.mjs';
import { fromPayload } from '../src/items.mjs';

const TICKS = 1e7;
const meridian = jf.series('s-meridian', 'Far Meridian', 2004, { tvdb: 900301 });
const pilot = { ...jf.episode('ep1', meridian, 1, 1, 'Pilot'), RunTimeTicks: 50 * 60 * TICKS };
const ITEMS = [
  meridian,
  jf.season('s-meridian-1', meridian, 1),
  pilot,
  jf.movie('m-ember', 'Ember Tide', 2021, 700101, { imdb: 'tt0700101' }),
];
const playing = {
  Type: 'VideoPlayback',
  Name: 'alex is playing Far Meridian - S01E01 - Pilot on TV',
  ItemId: 'ep1',
  UserId: 'u1',
};
const stopped = {
  Type: 'VideoPlaybackStopped',
  Name: 'alex has finished playing Far Meridian - S01E01 - Pilot on TV',
  ItemId: 'ep1',
  UserId: 'u1',
};
const playback = (t) =>
  t
    .events()
    .filter((e) => e.topic.includes('playback_'))
    .map((e) => e.payload.text);

test('playback over the socket: started, stopped at 21:00, resumed, finished; a repeated start is one start', async () => {
  let clock = Date.now();
  const t = await setup({ jellyfin: { items: ITEMS }, now: () => clock });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    assert.match(t.logs.join('\n'), /jellyfin: socket connected/);
    t.jellyfin.sessions = [
      {
        UserId: 'u1',
        DeviceName: 'TV',
        Client: 'Android TV',
        NowPlayingItem: { Id: 'ep1' },
        PlayState: { PositionTicks: 0 },
      },
    ];
    // Jellyfin counts a play as it starts
    t.jellyfin.userData.ep1 = { PlayCount: 1, PlaybackPositionTicks: 0, Played: false };
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 1);
    t.jellyfin.log([playing]);
    await until(() => t.logs.some((l) => /again: the same start/.test(l)));
    // Stopped at 21 minutes: Jellyfin keeps the resume point
    clock += 21 * 60000;
    t.jellyfin.userData.ep1 = { PlayCount: 1, PlaybackPositionTicks: 21 * 60 * TICKS, Played: false };
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === 2);
    clock += 2 * 3600000;
    t.jellyfin.log([playing]);
    await until(() => playback(t).length === 3);
    // Watched to the end: played, the resume point cleared
    clock += 30 * 60000;
    t.jellyfin.userData.ep1 = { PlayCount: 2, PlaybackPositionTicks: 0, Played: true };
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === 4);
    await t.app.idle();
    assert.deepEqual(playback(t), [
      'alex started Far Meridian S01E01 - Pilot on a TV',
      'alex stopped Far Meridian S01E01 - Pilot at 21:00',
      'alex resumed Far Meridian S01E01 - Pilot on a TV',
      'alex finished Far Meridian S01E01 - Pilot',
    ]);
    const ev = t.events().map((e) => e.payload);
    assert.deepEqual(ev[0].item, {
      id: 'ep1',
      title: 'Far Meridian S01E01 - Pilot',
      name: 'Pilot',
      type: 'Episode',
      series: 'Far Meridian',
      season: 1,
      episode: 1,
    });
    assert.deepEqual([ev[1].position, ev[1].runtime, ev[1].percent], ['21:00', '50:00', undefined], 'no percentages');
    assert.equal(ev[0].image, 'https://watch.example/Items/s-meridian/Images/Primary?maxHeight=480');
    assert.deepEqual(
      t.notes().map((n) => n.message),
      ['"Pilot" on a TV.', '"Pilot" on a TV.', '"Pilot" on a TV.'],
    );
    assert.deepEqual(
      t.notes().map((n) => n.title),
      ['alex is watching Far Meridian S01E01', 'alex resumed Far Meridian S01E01', 'alex finished Far Meridian S01E01'],
    );
    assert.deepEqual(
      [...new Set(t.notes().map((n) => `${n.tag}|${n.importance}|${n.channel}`))],
      ['jellyfin_playback alex|low|Media playback'],
    );
  } finally {
    await t.stop();
  }
});

test('watched again: finished only when it was played to the end this time', async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  const minutesAgo = (n) => new Date(Date.now() - n * 60000).toISOString();
  const before = { PlaybackPositionTicks: 0, Played: true, LastPlayedDate: minutesAgo(60) };
  const play = async (after) => {
    const told = playback(t).length;
    // Jellyfin 12 leaves what's already played as it is when it starts
    t.jellyfin.userData.ep1 = before;
    t.jellyfin.log([{ ...playing, Date: minutesAgo(30) }]);
    t.jellyfin.userData.ep1 = after;
    t.jellyfin.log([stopped]);
    await until(() => playback(t).length === told + 1);
    return playback(t).at(-1);
  };
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    assert.equal(await play(before), 'alex stopped Far Meridian S01E01 - Pilot', 'only its first minutes');
    const later = { ...before, LastPlayedDate: minutesAgo(1) };
    assert.equal(await play(later), 'alex finished Far Meridian S01E01 - Pilot');
    const resumable = { ...later, PlaybackPositionTicks: 21 * 60 * TICKS };
    assert.equal(await play(resumable), 'alex stopped Far Meridian S01E01 - Pilot at 21:00');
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
    assert.deepEqual(playback(t), [
      'alex started Far Meridian S01E01 - Pilot on a TV',
      'alex stopped Far Meridian S01E01 - Pilot at 10:00',
      'alex started Far Meridian S01E01 - Pilot on a TV',
    ]);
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
    assert.deepEqual(playback(t), ['alex started Far Meridian S01E01 - Pilot on a TV']);
    assert.match(t.logs.join('\n'), /jellyfin: socket closed .* reconnecting/);
  } finally {
    await t.stop();
  }
});

test("Jellyfin's log starts over (a new install, an older backup): followed from there, not silent until it catches up", async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.log([{ Type: 'SessionStarted', Name: 'alex is online', Id: 48210 }]);
    await until(() => t.app.activity.lastId() === 48210);
    t.jellyfin.activity.length = 0;
    t.jellyfin.log([{ ...playing, Id: 1 }]);
    await until(() => t.app.activity.lastId() === 1);
    assert.match(t.logs.join('\n'), /Jellyfin's log starts over \(entry 1, 48210 was handled\)/);
    t.jellyfin.log([{ ...playing, Id: 2 }]);
    await until(() => playback(t).length > 0);
    assert.equal(playback(t).at(-1), 'alex started Far Meridian S01E01 - Pilot on a TV');
    // An empty answer says nothing
    t.jellyfin.activity.length = 0;
    await t.app.activity.catchUp();
    assert.equal(t.app.activity.lastId(), 2);
  } finally {
    await t.stop();
  }
});

test('a play read more than 10 minutes late (Courierr stopped meanwhile) is followed, not told', async () => {
  const t = await setup({ jellyfin: { items: ITEMS } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.log([{ ...playing, Date: new Date(Date.now() - 3600000).toISOString() }]);
    await until(() => t.logs.some((l) => /1 hour ago: too late to tell/.test(l)));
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
    t.jellyfin.log([
      {
        Type: 'AuthenticationFailed',
        Name: 'Failed login attempt from mallory',
        ShortOverview: 'IP address: 10.0.0.9',
      },
      {
        Type: 'SubtitleDownloadFailure',
        Name: 'Subtitles failed to download from OpenSubtitles for Ember Tide',
        ItemId: 'm-ember',
      },
    ]);
    await until(() => t.notes().length === 2);
    const [auth, subs] = t.notes();
    assert.equal(auth.title, 'Failed Jellyfin sign-in as mallory');
    assert.equal(auth.message, "Wrong password from 10.0.0.9. If it wasn't mallory, check who has access.");
    assert.deepEqual([auth.persistent, auth.importance, auth.logbook.name], [true, 'high', 'Jellyfin Security']);
    assert.equal(subs.title, "Subtitles for Ember Tide couldn't be downloaded");
    assert.equal(subs.message, "OpenSubtitles didn't have them, or didn't answer.");
  } finally {
    await t.stop();
  }
});

test("a failed login says who, in the server's language too", async () => {
  const t = await setup({ jellyfin: { items: [], users: { u1: 'sam', u2: 'Ana Pop', u3: 'pop' } } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    for (const [Name, ShortOverview, user] of [
      ['Failed login attempt from Ana Pop', 'IP address: 203.0.113.7', 'Ana Pop'],
      ['Failed login attempt from Not A User', 'IP address: 203.0.113.7', 'Not A User'],
      ['Fehlgeschlagener Anmeldeversuch von ana pop', 'IP-Adresse: 203.0.113.7', 'Ana Pop'],
      ['Échec de connexion depuis pop', 'Adresse IP : 203.0.113.7', 'pop'],
      ['Încercare de conectare eșuată pentru admin', 'Adresa IP: 203.0.113.7', 'admin'],
      ['sam kullanıcısının giriş denemesi başarısız oldu', 'IP adresi: 203.0.113.7', 'sam'],
    ]) {
      const told = t.notes().length;
      t.jellyfin.log([{ Type: 'AuthenticationFailed', Name, ShortOverview }]);
      await until(() => t.notes().length > told);
      const { title, message } = t.notes().at(-1);
      assert.equal(title, `Failed Jellyfin sign-in as ${user}`);
      assert.equal(message, `Wrong password from 203.0.113.7. If it wasn't ${user}, check who has access.`);
    }
  } finally {
    await t.stop();
  }
});

// ---- added

test('a new movie → added (overview, IMDB link, poster); a Leaving Soon copy → its event', async () => {
  const t = await setup({ jellyfin: { items: [meridian] } });
  try {
    t.jellyfin.items.push({
      ...jf.movie('m-ember', 'Ember Tide', 2021, 700101, { imdb: 'tt0700101' }),
      RunTimeTicks: (2 * 3600 + 35 * 60) * TICKS,
      Overview: 'Sand.',
    });
    t.jellyfin.items.push(
      jf.movie('ls-spring', 'Second Spring', 2013, 700202, {
        path: '/data/leaving_soon/movies/media/Second Spring (2013)/Second Spring (2013).mkv',
      }),
    );
    await t.rescan();
    const [ember, ...more] = t.notes();
    assert.equal(ember.title, 'Ember Tide (2021) was added to Jellyfin');
    assert.equal(ember.message, 'Sand.');
    assert.deepEqual(ember.actions, [
      { action: 'URI', title: 'View on IMDB', uri: 'https://www.imdb.com/title/tt0700101' },
    ]);
    assert.equal(ember.image, 'https://watch.example/Items/m-ember/Images/Primary?maxHeight=480');
    assert.deepEqual(more, [], 'its message waits for the others (leaving.mjs)');
    assert.deepEqual(
      t.events().map((e) => e.topic),
      ['arr/event/jellyfin/item_added', 'arr/event/jellyfin/leaving_soon'],
    );
  } finally {
    await t.stop();
  }
});

test('a new show is told once (not each season and episode); a new episode alone is told; a show in Leaving Soon is an event per season', async () => {
  const t = await setup({ jellyfin: { items: [] } });
  try {
    const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201 });
    t.jellyfin.items.push(
      copper,
      jf.season('s-copper-1', copper, 1),
      jf.episode('e1', copper, 1, 1, 'One'),
      jf.episode('e2', copper, 1, 2, 'Two'),
    );
    await t.rescan();
    t.jellyfin.items.push(jf.episode('e3', copper, 1, 3, 'Three'));
    await t.rescan();
    const ls = jf.series('ls-meridian', 'Far Meridian', 2004, {
      tvdb: 900301,
      path: '/data/leaving_soon/tv/media/Far Meridian (2004)',
    });
    t.jellyfin.items.push(
      ls,
      jf.season('ls-meridian-1', ls, 1),
      jf.season('ls-meridian-2', ls, 2),
      jf.episode('ls-e1', ls, 1, 1, 'Pilot', {
        path: '/data/leaving_soon/tv/media/Far Meridian (2004)/Season 01/x.mkv',
      }),
    );
    await t.rescan();
    assert.deepEqual(
      t.notes().map((n) => n.title),
      ['Copper Lane (2026) was added to Jellyfin', 'New episode of Copper Lane'],
    );
    assert.equal(t.events().filter((e) => e.topic.endsWith('/leaving_soon')).length, 2);
    assert.equal(t.notes()[1].message, 'S1E3 "Three" is ready to watch.');
  } finally {
    await t.stop();
  }
});

test('an episode a plugin lists as missing is not new; it is once its file arrives', async () => {
  const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201 });
  const first = [copper, jf.season('s-copper-1', copper, 1), jf.episode('e1', copper, 1, 1, 'One')];
  const missing = (id, s, e) => ({ ...jf.episode(id, copper, s, e, 'Later'), Path: undefined });
  const t = await setup({ jellyfin: { items: [...first] } });
  try {
    t.jellyfin.items.push(missing('x2', 1, 2), jf.season('s-copper-2', copper, 2), missing('x3', 2, 1));
    await t.rescan();
    assert.deepEqual([t.notes(), t.events()], [[], []]);
    // The file of the second one: a new item, the placeholder goes
    t.jellyfin.items = [...first, jf.episode('e2', copper, 1, 2, 'Two')];
    await t.rescan();
    assert.deepEqual(
      t.notes().map((n) => n.title),
      ['New episode of Copper Lane'],
    );
    assert.equal(t.events().length, 1, 'nothing about what was missing');
  } finally {
    await t.stop();
  }
});

test('a better copy of an episode or a movie that was there is not told again; one gone for long, or new in another library, is', async () => {
  let clock = Date.now();
  const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201 });
  const three = (id) => jf.episode(id, copper, 1, 3, 'Three', { path: `/media/episodes/Copper Lane/${id}.mkv` });
  const tide = (id, more = {}) =>
    jf.movie(id, 'Ember Tide', 2021, 700101, { path: `/media/movies/Ember Tide (2021)/${id}.mkv`, ...more });
  const t = await setup({
    jellyfin: {
      items: [
        copper,
        jf.season('s-copper-1', copper, 1),
        jf.episode('e1', copper, 1, 1, 'One'),
        three('e3-720p'),
        tide('m-720p'),
      ],
    },
    now: () => clock,
  });
  t.jellyfin.folders = [
    ...t.jellyfin.folders,
    { Name: 'Movies 4K', ItemId: 'lib-4k', CollectionType: 'movies', Locations: ['/media/movies-4k'] },
  ];
  const told = () => t.notes().map((n) => n.title);
  const change = async (gone, ...added) => {
    t.jellyfin.items = t.jellyfin.items.filter((i) => !gone.includes(i.Id));
    t.jellyfin.items.push(...added);
    await t.rescan();
  };
  try {
    // The old one goes with the new one, after it, or just before it
    await change(['e3-720p', 'm-720p'], three('e3-1080p'), tide('m-1080p'));
    await change([], three('e3-2160p'));
    await change(['e3-1080p', 'e3-2160p']);
    clock += 5 * 60000;
    await change([], three('e3-proper'));
    assert.deepEqual(
      told().filter((x) => !/deleted/.test(x)),
      [],
    );
    assert.equal(t.logs.filter((l) => /another copy of one that was there already: not told/.test(l)).length, 4);
    assert.equal(t.events().filter((e) => e.topic.endsWith('/item_added')).length, 4);
    // A new episode with it is told, and so is this one once it was gone for hours
    await change(['e3-proper'], three('e3-again'), jf.episode('e4', copper, 1, 4, 'Four'));
    assert.deepEqual(
      t
        .notes()
        .filter((n) => /^New/.test(n.title))
        .map((n) => n.message),
      ['S1E4 "Four" is ready to watch.'],
    );
    await change(['e3-again']);
    clock += 3 * 3600000;
    await change([], three('e3-later'));
    assert.equal(t.notes().filter((n) => /^New/.test(n.title)).length, 2);
    // Jellyfin's placeholder for a missing episode is no copy of it
    const five = (id, more = {}) => ({ ...jf.episode(id, copper, 1, 5, 'Five'), ...more });
    await change([], five('e5-missing', { Path: undefined }));
    const news = t.notes().length;
    await change(['e5-missing'], five('e5'));
    assert.equal(
      t
        .notes()
        .slice(news)
        .filter((n) => /^New/.test(n.title)).length,
      1,
    );
    // A Leaving Soon copy, or one in another library, is no reason to leave the movie out
    const spring = (id, folder) =>
      jf.movie(id, 'Second Spring', 2013, 700202, { path: `${folder}/Second Spring (2013)/${id}.mkv` });
    const added = () => told().filter((x) => x === 'Second Spring (2013) was added to Jellyfin').length;
    await change([], spring('ls-spring', '/data/leaving_soon/movies/media'));
    assert.equal(added(), 0);
    await change([], spring('m-spring', '/media/movies'));
    assert.equal(added(), 1);
    await change([], spring('m-spring-4k', '/media/movies-4k'));
    assert.equal(added(), 2);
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
      assert.deepEqual(
        t.notes().map((n) => n.title),
        ['New (2026) was added to Jellyfin'],
      );
    } finally {
      await t.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the library's changes are the Webhook plugin's payloads: its field names, an episode's show and numbers, Guid ids", () => {
  const id = '0123456789abcdef0123456789abcdef';
  const show = {
    id: 'fedcba9876543210fedcba9876543210',
    type: 'Series',
    name: 'Harbor Lights',
    year: 2019,
    tvdb: '1234',
  };
  const ep = {
    id,
    type: 'Episode',
    name: 'The Tide',
    year: 2021,
    seriesId: show.id,
    series: 'Harbor Lights',
    season: 2,
    episode: 3,
    runtimeTicks: 45 * 60 * TICKS,
  };
  const p = webhookPayload('ItemAdded', ep, {
    item: {
      Overview: 'Boats.',
      Genres: ['Drama', 'Mystery'],
      SeasonId: 'aaaaaaaabbbbccccddddeeeeeeeeeeee',
      ProviderIds: { Tvdb: '99', Imdb: 'tt0000001' },
    },
    show,
    server: { Id: 'srv', ServerName: 'home', Version: '10.11.0' },
    serverUrl: 'https://watch.example',
    now: Date.parse('2026-12-17T10:00:00Z'),
  });
  assert.equal(p.NotificationType, 'ItemAdded');
  assert.equal(p.ItemId, '01234567-89ab-cdef-0123-456789abcdef');
  assert.deepEqual(
    [p.ItemType, p.Name, p.Year, p.SeriesName, p.SeriesId, p.SeasonId],
    [
      'Episode',
      'The Tide',
      2019,
      'Harbor Lights',
      'fedcba98-7654-3210-fedc-ba9876543210',
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ],
  );
  assert.deepEqual(
    [p.SeasonNumber, p.SeasonNumber00, p.SeasonNumber000, p.EpisodeNumber, p.EpisodeNumber00],
    [2, '02', '002', 3, '03'],
  );
  assert.deepEqual(
    [p.RunTimeTicks, p.RunTime, p.Overview, p.Genres, p.Provider_tvdb, p.Provider_imdb],
    [45 * 60 * TICKS, '00:45:00', 'Boats.', 'Drama, Mystery', '99', 'tt0000001'],
  );
  assert.deepEqual(
    [p.ServerId, p.ServerName, p.ServerVersion, p.ServerUrl, p.UtcTimestamp],
    ['srv', 'home', '10.11.0', 'https://watch.example', '2026-12-17T10:00:00.000Z'],
  );
  assert.match(p.Timestamp, /^2026-12-17T\d\d:00:00\.000[+-]\d\d:\d\d$/);
  assert.equal(plainId(guid(id)), id);
  // A payload alone (an item the index never had) still describes it
  assert.deepEqual(fromPayload(p), {
    id,
    type: 'Episode',
    name: 'The Tide',
    year: 2019,
    tmdb: undefined,
    imdb: 'tt0000001',
    tvdb: '99',
    seriesId: show.id,
    series: 'Harbor Lights',
    season: 2,
    episode: 3,
    runtimeTicks: 45 * 60 * TICKS,
    leaving: false,
  });
});

test('a new movie without provider ids waits for its metadata (as the plugin does), then is told; after 10 reads it is told as it is', async () => {
  const t = await setup({ jellyfin: { items: [meridian] } });
  try {
    const bare = { ...jf.movie('m-quiet', 'Quiet Valley', 2025, 1), ProviderIds: {} };
    t.jellyfin.items.push(bare);
    await t.rescan();
    assert.deepEqual(t.notes(), []);
    assert.deepEqual(t.app.library.waiting(), ['m-quiet']);
    bare.ProviderIds = { Tmdb: '555' };
    await t.rescan();
    assert.deepEqual(
      t.notes().map((n) => n.title),
      ['Quiet Valley (2025) was added to Jellyfin'],
    );
    assert.equal(t.events()[0].payload.item.tmdb, '555');
    // Never any ids: told after 10 reads
    t.jellyfin.items.push({ ...jf.movie('m-none', 'Nameless', 2025, 1), ProviderIds: {} });
    for (let i = 0; i < 9; i++) await t.rescan();
    assert.equal(t.notes().length, 1);
    await t.rescan();
    assert.deepEqual(
      t.notes().map((n) => n.title),
      ['Quiet Valley (2025) was added to Jellyfin', 'Nameless (2025) was added to Jellyfin'],
    );
  } finally {
    await t.stop();
  }
});

test("a push source: the plugin's own payloads (Guid ids, one per item) go through the same handler, a show told once", async () => {
  const t = await setup({ jellyfin: { items: [meridian] } });
  try {
    const show = jf.series('0000000000000000000000000000000a', 'Paper Moon Bay', 2026, { tvdb: 4242 });
    const season = jf.season('0000000000000000000000000000000b', show, 1);
    t.jellyfin.items.push(show, season);
    const payload = (it) => ({
      NotificationType: 'ItemAdded',
      ItemId: guid(it.Id),
      ItemType: it.Type,
      Name: it.Name,
      Year: 2026,
      Overview: 'Tides.',
      ...(it.SeriesId
        ? { SeriesName: it.SeriesName, SeriesId: guid(it.SeriesId), SeasonNumber: 1 }
        : { Provider_tvdb: '4242' }),
    });
    await Promise.all([
      t.app.items.handle(payload(show)),
      t.app.items.handle(payload(season)),
      t.app.items.handle({ NotificationType: 'PlaybackStart' }),
    ]);
    await t.app.idle();
    assert.deepEqual(
      t.notes().map((n) => [n.title, n.message]),
      [['Paper Moon Bay (2026) was added to Jellyfin', 'Tides.']],
    );
    assert.ok(t.logs.some((l) => /PlaybackStart: nothing to tell/.test(l)));
  } finally {
    await t.stop();
  }
});

test("Radarr's key changed in Seerr: refused once, Seerr's settings read again, the call goes through", async () => {
  let key = 'radarr-key';
  const t = await setup({
    radarr: (method, path, body, headers) =>
      headers['x-api-key'] !== key ? [401, {}] : path === '/api/v3/system/status' ? [200, { version: '6' }] : undefined,
  });
  try {
    key = 'new-key';
    t.seerr.settings['/api/v1/settings/radarr'][0].apiKey = 'new-key';
    assert.deepEqual(await t.app.services.radarr.get('/api/v3/system/status'), { version: '6' });
    assert.ok(!t.logs.join('\n').includes('new-key'), 'a key is never logged');
  } finally {
    await t.stop();
  }
});

test("Jellyfin's socket: silent for twice its keepalive timeout, it's dropped and made again (a half-open connection never closes)", async () => {
  const { jellyfinSocket } = await import('../src/socket.mjs');
  const made = [];
  class FakeSocket {
    constructor() {
      this.readyState = 1;
      this.sent = [];
      made.push(this);
      setTimeout(
        () => (this.onopen(), this.onmessage({ data: JSON.stringify({ MessageType: 'ForceKeepAlive', Data: 0.05 }) })),
        5,
      );
    }
    send(m) {
      this.sent.push(m);
    }
    close() {
      this.closed = true;
    }
  }
  const logs = [];
  const s = jellyfinSocket({
    target: () => ({ base: 'http://j', key: 'k' }),
    log: (l) => logs.push(l),
    WebSocketImpl: FakeSocket,
    backoff: [0.01],
    keepAliveFloor: 0.01,
  });
  s.start();
  await until(() => made.length >= 2, 3000);
  s.close();
  assert.ok(made[0].closed, 'the silent one closed');
  assert.ok(logs.some((l) => /socket silent for/.test(l)));
});

test('a user who signs in with an email is named by its first part, a device without its plus signs', async () => {
  const t = await setup({ jellyfin: { items: ITEMS, users: { u1: 'alex@example.com' } } });
  try {
    await until(() => t.jellyfin.connectedSockets() === 1);
    t.jellyfin.sessions = [
      {
        UserId: 'u1',
        DeviceName: 'Pixel+7',
        Client: 'Findroid',
        NowPlayingItem: { Id: 'm-ember' },
        PlayState: { PositionTicks: 0 },
      },
    ];
    t.jellyfin.log([{ ...playing, ItemId: 'm-ember' }]);
    await until(() => t.notes().length === 1);
    const [note] = t.notes();
    assert.deepEqual(
      [note.title, note.message, note.tag],
      ['alex is watching Ember Tide', 'On Pixel 7.', 'jellyfin_playback alex@example.com'],
    );
    const [event] = t.events().map((e) => e.payload);
    assert.deepEqual(
      [event.text, event.user],
      ['alex started Ember Tide on Pixel 7', 'alex@example.com'],
      'the event keeps the whole name',
    );
  } finally {
    await t.stop();
  }
});

test('a device is named by hand, by its brand, or as it says', () => {
  const app = 'Jellyfin for Android TV';
  const names = {
    '55PUS6501/12': 'Philips TV',
    '65OLED806/12': 'Philips TV',
    OLED55C1: 'LG TV',
    '55UM7100PLB': 'LG TV',
    UE55TU7000: 'Samsung TV',
    'BRAVIA 4K UR2': 'Sony TV',
    'KD-55X85J': 'Sony TV',
    AFTMM: 'Fire TV',
    '65C805': 'TV',
    'Living Room TV': 'Living Room TV',
    'Sony BRAVIA 2015': 'Sony BRAVIA 2015',
    'SHIELD Android TV': 'SHIELD Android TV',
    Chromecast: 'Chromecast',
    'LG Smart TV': 'LG Smart TV',
  };
  for (const [said, name] of Object.entries(names)) assert.equal(deviceName(said, app), name);
  assert.equal(deviceName('SM-G991B', 'Jellyfin for Android'), 'SM-G991B', "a phone's code isn't a TV's");
  assert.equal(deviceName('Pixel+7', 'Findroid'), 'Pixel 7');
  assert.equal(deviceName('55PUS6501/12', app, true), '55PUS6501/12', 'named by hand: as it is');
  assert.deepEqual([onDevice('TV'), onDevice('Philips TV'), onDevice('')], ['on a TV', 'on Philips TV', '']);
});
