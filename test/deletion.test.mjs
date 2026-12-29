// Something gone from Jellyfin's library: a Leaving Soon copy is never a deletion, Radarr/Sonarr (after a rescan) still
// having a file is never a deletion, when it can't be told nothing is removed, an upgrade is not a deletion, a real
// deletion removes it everywhere, and after Janitorr removed it the Seerr entry goes so it can be requested again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CAP } from '../src/deletion.mjs';
import { removedByJanitorr } from '../src/janitorr.mjs';
import { setup, jf, command, until } from './fakes.mjs';

// What Courierr asked beyond the sensors' own reads (counts, queues)
const asked = (app) =>
  app.calls.filter((c) => !['/api/v3/movie', '/api/v3/series', '/api/v3/queue?pageSize=1'].includes(c.path));
const look = (n) => ({ icon: n.icon, color: n.color, tag: n.tag, group: n.group });
const COMET = {
  id: 7,
  title: 'Glass Comet',
  year: 2024,
  tmdbId: 1001,
  path: '/data/movies/Glass Comet (2024)',
  sizeOnDisk: 2147483648,
  hasFile: true,
};
const ROOTS = [
  { path: '/data/movies', accessible: true },
  { path: '/data/episodes', accessible: true },
];

/** Radarr with one movie: after the rescan (`again`: what it says then, null: 404), its history, its log. */
const radarrWith =
  (movie, { again = { ...movie, hasFile: false }, history = [], log = [], rescan = 'completed', roots = ROOTS } = {}) =>
  (method, path, body) => {
    if (path === '/api/v3/command' || path === '/api/v3/command/42')
      return command(method, path, body, { status: rescan });
    if (method === 'GET' && path === `/api/v3/movie?tmdbId=${movie.tmdbId}`) return [200, [movie]];
    if (method === 'GET' && path.startsWith('/api/v3/movie?tmdbId=')) return [200, []];
    if (method === 'GET' && path === `/api/v3/movie/${movie.id}`) return again ? [200, again] : [404, {}];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, roots];
    if (method === 'GET' && path === `/api/v3/history/movie?movieId=${movie.id}`) return [200, history];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: log }];
    if (method === 'DELETE' && path.startsWith(`/api/v3/movie/${movie.id}?`)) return [200, {}];
  };
const seerrWith = (kind, tmdb, mediaInfo) => (method, path) => {
  if (method === 'GET' && path === `/api/v1/${kind}/${tmdb}`) return [200, { id: tmdb, mediaInfo }];
  if (method === 'DELETE' && path === `/api/v1/media/${mediaInfo?.id}`) return [204];
};

const OTHER = [jf.movie('m-other', 'Other', 2001, 5)];
const REAL = jf.movie('m-comet', 'Glass Comet', 2024, 1001);
const COPY = jf.movie('ls-comet', 'Glass Comet', 2024, 1001, {
  path: '/data/leaving_soon/movies/media/Glass Comet (2024)/Glass Comet (2024).mkv',
});

/** Courierr with Glass Comet in Jellyfin (and its Leaving Soon copy); `gone`: the ids Jellyfin then drops. */
async function withComet(gone, opts = {}) {
  const t = await setup({
    radarr: radarrWith(COMET, opts.radarr),
    seerr: seerrWith('movie', 1001, {
      id: 55,
      requests: [{ id: 3, requestedBy: { email: 'ana@example.com', displayName: 'Ana' } }],
    }),
    jellyfin: { items: [...OTHER, REAL, COPY] },
    features: opts.features,
  });
  t.jellyfin.items = t.jellyfin.items.filter((i) => !gone.includes(i.Id));
  if (opts.then) opts.then(t);
  await t.rescan();
  return t;
}

test('Glass Comet: its Leaving Soon copy removed → nothing removed, no message', async () => {
  const t = await withComet(['ls-comet']);
  try {
    assert.deepEqual(asked(t.radarr), [], 'Radarr not even asked');
    assert.deepEqual(t.seerr.changes(), []);
    assert.deepEqual(t.notes(), []);
    assert.equal(t.events()[0].payload.outcome, 'copy');
    assert.match(t.logs.join('\n'), /a Leaving Soon copy went: not a deletion/);
  } finally {
    await t.stop();
  }
});

test('Radarr still has its file after the rescan (only a copy went) → nothing removed', async () => {
  const t = await withComet(['m-comet'], { radarr: { again: COMET } });
  try {
    assert.ok(
      t.radarr.calls.some((c) => c.path === '/api/v3/command' && c.body.name === 'RescanMovie' && c.body.movieId === 7),
      'rescanned that one movie',
    );
    assert.deepEqual(t.radarr.changes(), []);
    assert.deepEqual(t.seerr.changes(), []);
    assert.deepEqual(t.notes(), []);
    assert.match(t.logs.join('\n'), /Radarr still has its file \(after a rescan\): only a copy went, nothing removed/);
  } finally {
    await t.stop();
  }
});

test('a real deletion: removed from Radarr with its files, its Seerr entry deleted, a readable message', async () => {
  const t = await withComet(['m-comet']);
  try {
    const del = t.radarr.changes();
    assert.deepEqual(
      del.map((c) => `${c.method} ${c.path}`),
      ['DELETE /api/v3/movie/7?deleteFiles=true&addImportExclusion=false'],
    );
    assert.equal(del[0].key, 'radarr-key', "Radarr's key from Seerr's settings");
    assert.deepEqual(
      t.seerr.changes().map((c) => `${c.method} ${c.path}`),
      ['DELETE /api/v1/media/55'],
      'can be requested again',
    );
    const [note] = t.notes();
    assert.equal(note.title, 'Glass Comet was deleted');
    assert.equal(note.message, 'Removed from Radarr, 2 GB freed. Ana can request it again.');
    assert.match(
      t.logs.join('\n'),
      /Glass Comet \(2024\) deleted in Jellyfin: removed from Radarr \(2 GB\), can be requested again/,
    );
    assert.deepEqual(look(note), {
      icon: 'mdi:delete-circle',
      group: 'jellyfin',
      color: '#4CAF50',
      tag: 'jellyfin_deleted#Glass Comet',
    });
    const [ev] = t.events();
    assert.equal(ev.topic, 'arr/event/jellyfin/item_deleted');
    assert.deepEqual(
      [ev.payload.outcome, ev.payload.item.title, ev.payload.item.tmdb],
      ['removed', 'Glass Comet', '1001'],
    );
  } finally {
    await t.stop();
  }
});

test("can't tell (the rescan fails, Radarr doesn't answer, its root folder unreachable) → nothing removed, a red message", async () => {
  const cases = [
    [{ rescan: 'failed' }, /Radarr's rescan failed/],
    [{ roots: [{ path: '/data/movies', accessible: false }] }, /Radarr can't reach its folder \/data\/movies/],
  ];
  for (const [radarr, why] of cases) {
    const t = await withComet(['m-comet'], { radarr });
    try {
      assert.deepEqual(t.radarr.changes(), []);
      assert.deepEqual(t.seerr.changes(), []);
      const [note] = t.notes();
      assert.match(note.message, /^Nothing was removed: Courierr couldn't check Radarr \(.*\)\.$/);
      assert.match(note.message, why);
      assert.equal(note.color, '#F44336');
      assert.equal(t.events()[0].payload.outcome, 'cant_tell');
    } finally {
      await t.stop();
    }
  }
  const t = await setup({
    radarr: () => [500, {}],
    seerr: seerrWith('movie', 1001, { id: 55 }),
    jellyfin: { items: [...OTHER, REAL] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(t.seerr.changes(), []);
    assert.match(
      t.notes()[0].message,
      /^Nothing was removed: Courierr couldn't check Radarr \(Radarr GET \/api\/v3\/movie: 500\)/,
    );
  } finally {
    await t.stop();
  }
});

test('an upgrade: imported a moment ago (its history), or Jellyfin has it again as a new item → nothing removed', async () => {
  const history = [{ eventType: 'downloadFolderImported', date: new Date(Date.now() - 3 * 60000).toISOString() }];
  let t = await withComet(['m-comet'], { radarr: { history } });
  try {
    assert.deepEqual(t.radarr.changes(), []);
    assert.deepEqual(t.notes(), []);
    assert.match(t.logs.join('\n'), /Radarr imported it 3 minutes ago: not a deletion/);
    assert.equal(t.events()[0].payload.outcome, 'not_deleted');
  } finally {
    await t.stop();
  }
  // The old item dropped and the new file's item there (same TMDB id) by the time it's checked
  t = await withComet(['m-comet'], {
    then: (x) =>
      x.jellyfin.items.push(
        jf.movie('m-comet-2', 'Glass Comet', 2024, 1001, {
          path: '/media/movies/Glass Comet (2024)/Glass Comet (2024) Bluray-1080p.mkv',
        }),
      ),
  });
  try {
    assert.deepEqual(t.radarr.changes(), []);
    assert.deepEqual(
      t.notes().filter((n) => /deleted/.test(n.title)),
      [],
    );
  } finally {
    await t.stop();
  }
  // An upgrade an hour ago is history: the deletion stands
  t = await withComet(['m-comet'], {
    radarr: {
      history: [
        {
          eventType: 'movieFileDeleted',
          data: { reason: 'Upgrade' },
          date: new Date(Date.now() - 3600000).toISOString(),
        },
      ],
    },
  });
  try {
    assert.equal(t.radarr.changes().length, 1);
  } finally {
    await t.stop();
  }
});

test('re-requesting after Janitorr: not in Radarr any more, its log says it removed it lately → the Seerr entry goes', async () => {
  const notInRadarr = (log) => (method, path) => {
    if (method === 'GET' && path.startsWith('/api/v3/movie?tmdbId=')) return [200, []];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: log }];
  };
  for (const message of [
    'Deleted movie [Glass Comet (2024)][tt0700303, 1001]',
    'Recycling Bin has not been configured, deleting permanently. /data/movies/Glass Comet (2024)',
  ]) {
    const t = await setup({
      radarr: notInRadarr([{ time: new Date(Date.now() - 3 * 3600000).toISOString(), message }]),
      seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
      jellyfin: { items: [...OTHER, REAL] },
    });
    try {
      t.jellyfin.items = OTHER;
      await t.rescan();
      assert.deepEqual(
        t.seerr.changes().map((c) => c.path),
        ['/api/v1/media/55'],
        message,
      );
      assert.equal(t.notes()[0].message, 'You can request it again.', 'not in Radarr: only what matters');
    } finally {
      await t.stop();
    }
  }
  // Removed two days ago, or something else: not this one's doing → Seerr left alone
  const t = await setup({
    radarr: notInRadarr([
      { time: new Date(Date.now() - 3600000).toISOString(), message: 'Deleted movie [Other (2020)][tt1, 77]' },
    ]),
    seerr: seerrWith('movie', 1001, { id: 55 }),
    jellyfin: { items: [...OTHER, REAL] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(t.seerr.changes(), []);
    assert.equal(t.notes()[0].message, 'Nothing else to clean up.');
    assert.match(
      t.logs.join('\n'),
      /deleted in Jellyfin: not in Radarr, its request stays \(not in Radarr, and its log doesn't say it was removed lately\)/,
    );
  } finally {
    await t.stop();
  }
});

// ---- who removed it, and the space freed

const GB = 1073741824;
const notInRadarr =
  (log = []) =>
  (method, path) => {
    if (method === 'GET' && path.startsWith('/api/v3/movie?tmdbId=')) return [200, []];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: log }];
  };
const radarrLog = () => [
  { time: new Date(Date.now() - 60000).toISOString(), message: 'Deleted movie [Glass Comet (2024)][tt0700303, 1001]' },
];
const SIZED = jf.movie('m-comet', 'Glass Comet', 2024, 1001, { size: 4.2 * GB });
const ANA = { id: 55, requests: [{ id: 3, requestedBy: { displayName: 'Ana' } }] };

test('Janitorr removed it (it was in Leaving Soon; Radarr no longer has it) → "Janitorr removed Glass Comet", the size from the index', async () => {
  const t = await setup({
    radarr: notInRadarr(radarrLog()),
    seerr: seerrWith('movie', 1001, ANA),
    jellyfin: { items: [...OTHER, SIZED, COPY] },
  });
  try {
    assert.equal(t.app.library.get('m-comet').size, 4.2 * GB, "the index keeps Jellyfin's size");
    assert.ok(t.app.library.get('m-comet').soon, 'marked Leaving Soon');
    t.jellyfin.items = OTHER;
    await t.rescan();
    const [note] = t.notes();
    assert.equal(note.title, 'Janitorr removed Glass Comet');
    assert.equal(note.message, 'Nobody watched it lately. 4.2 GB freed. Ana can request it again.');
    assert.equal(note.color, '#4CAF50');
    const [ev] = t.events().filter((e) => e.payload.item.id === 'm-comet');
    assert.deepEqual([ev.payload.outcome, ev.payload.by, ev.payload.freed], ['removed', 'janitorr', 4.2 * GB]);
    assert.deepEqual(t.radarr.changes(), []);
  } finally {
    await t.stop();
  }
});

test('Janitorr rebuilt Leaving Soon (its copy went first), then removed it → still "Janitorr removed"', async () => {
  const t = await setup({
    radarr: notInRadarr(radarrLog()),
    seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
    jellyfin: { items: [...OTHER, SIZED, COPY] },
  });
  try {
    t.jellyfin.items = [...OTHER, SIZED];
    await t.rescan();
    assert.ok(t.app.library.get('m-comet').soon, 'the mark outlives the copy');
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.equal(
      t.notes().find((n) => n.title === 'Janitorr removed Glass Comet').message,
      'Nobody watched it lately. 4.2 GB freed. You can request it again.',
    );
  } finally {
    await t.stop();
  }
});

test('sizes and Leaving Soon marks are kept in library.json, also for an index from before (nothing else changed)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'library.json');
  const saved = () => JSON.parse(readFileSync(file, 'utf8')).items.find((r) => r.id === 'm-comet');
  try {
    const t = await setup({ radarr: notInRadarr(), jellyfin: { items: [...OTHER, SIZED, COPY] }, dataDir: dir });
    await t.stop({ keep: true });
    assert.equal(saved().size, 4.2 * GB);
    assert.ok(saved().soon);
    // An index written by 2.1 (no sizes, no marks): the next read fills them in and keeps them
    const old = JSON.parse(readFileSync(file, 'utf8'));
    for (const r of old.items) (delete r.size, delete r.soon);
    writeFileSync(file, JSON.stringify(old));
    const t2 = await setup({ radarr: notInRadarr(), jellyfin: { items: [...OTHER, SIZED, COPY] }, dataDir: dir });
    await t2.rescan();
    await t2.stop({ keep: true });
    assert.equal(saved().size, 4.2 * GB);
    assert.ok(saved().soon);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('removed in Radarr by hand (never in Leaving Soon) → "Already removed from Radarr", the size from the index', async () => {
  const t = await setup({
    radarr: notInRadarr(radarrLog()),
    seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
    jellyfin: { items: [...OTHER, SIZED] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    const [note] = t.notes();
    assert.equal(note.message, '4.2 GB freed. You can request it again.');
    assert.equal(t.events()[0].payload.by, 'radarr');
  } finally {
    await t.stop();
  }
});

test("Radarr still knew its size → Radarr's, not the index's", async () => {
  // Radarr has it at first, then (removed by hand meanwhile) doesn't: its sizeOnDisk (2 GB) wins over Jellyfin's 4.2 GB
  const t = await setup({
    radarr: radarrWith(COMET, { again: null }),
    seerr: seerrWith('movie', 1001, ANA),
    jellyfin: { items: [...OTHER, SIZED] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.equal(t.notes()[0].message, '2 GB freed. Ana can request it again.');
  } finally {
    await t.stop();
  }
  // Removed by Courierr itself: Radarr's size too
  const t2 = await setup({
    radarr: radarrWith(COMET),
    seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
    jellyfin: { items: [...OTHER, SIZED] },
  });
  try {
    t2.jellyfin.items = OTHER;
    await t2.rescan();
    assert.equal(t2.notes()[0].message, 'Removed from Radarr, 2 GB freed. You can request it again.');
  } finally {
    await t2.stop();
  }
});

test('the cleanup off (the default) → nothing asked, nothing removed, the event says so', async () => {
  const t = await withComet(['m-comet'], { features: { cleanupOnDelete: false } });
  try {
    assert.deepEqual(asked(t.radarr), []);
    assert.deepEqual(t.notes(), []);
    assert.equal(t.events()[0].payload.outcome, 'cleanup_off');
  } finally {
    await t.stop();
  }
});

test('the dry run: the whole check, nothing removed, the message says what would be', async () => {
  const t = await withComet(['m-comet'], { features: { cleanupDryRun: true } });
  try {
    assert.deepEqual(t.radarr.changes(), []);
    assert.deepEqual(t.seerr.changes(), []);
    assert.equal(t.notes()[0].message, 'Dry run: would be removed from Radarr, and its request cleared.');
  } finally {
    await t.stop();
  }
});

// ---- shows

const SHOW = {
  id: 4,
  title: 'Copper Lane',
  year: 2026,
  tvdbId: 900201,
  tmdbId: 800201,
  path: '/data/episodes/Copper Lane (2026)',
  statistics: { sizeOnDisk: 1073741824, episodeFileCount: 2 },
  seasons: [{ seasonNumber: 1, monitored: true, statistics: { sizeOnDisk: 1073741824 } }],
};
const EPISODES = [
  { id: 101, seasonNumber: 1, episodeNumber: 1, hasFile: false },
  { id: 102, seasonNumber: 1, episodeNumber: 2, hasFile: false },
];
const sonarrWith =
  (
    series,
    {
      again = { ...series, statistics: { ...series.statistics, episodeFileCount: 0 } },
      episodes = EPISODES,
      history = [],
    } = {},
  ) =>
  (method, path, body) => {
    if (path === '/api/v3/command' || path === '/api/v3/command/42') return command(method, path, body);
    if (method === 'GET' && path === `/api/v3/series?tvdbId=${series.tvdbId}`) return [200, [series]];
    if (method === 'GET' && path === `/api/v3/series/${series.id}`) return [200, structuredClone(again)];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path === `/api/v3/episode?seriesId=${series.id}`) return [200, episodes];
    if (method === 'GET' && path.startsWith(`/api/v3/history/series?seriesId=${series.id}`)) return [200, history];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: [] }];
    if (method === 'DELETE' && path.startsWith(`/api/v3/series/${series.id}?`)) return [200, {}];
    if (method === 'PUT') return [200, body ?? {}];
  };
const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201, tmdb: 800201 });
const COPPER = [
  copper,
  jf.season('s-copper-1', copper, 1),
  jf.episode('e-copper-1', copper, 1, 1, 'One'),
  jf.episode('e-copper-2', copper, 1, 2, 'Two'),
];

test('a show deleted in Jellyfin (show, season, episodes at once) → removed from Sonarr and Seerr once, one message', async () => {
  const t = await setup({
    sonarr: sonarrWith(SHOW),
    seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
    jellyfin: { items: [...OTHER, ...COPPER] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(
      t.sonarr.changes().map((c) => `${c.method} ${c.path}`),
      ['DELETE /api/v3/series/4?deleteFiles=true&addImportListExclusion=false'],
    );
    assert.deepEqual(
      t.seerr.changes().map((c) => `${c.method} ${c.path}`),
      ['DELETE /api/v1/media/66'],
    );
    const notes = t.notes();
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Copper Lane was deleted');
    assert.equal(notes[0].message, 'Removed from Sonarr, 1 GB freed. You can request it again.');
  } finally {
    await t.stop();
  }
});

test('a show whose episode files Sonarr still has after the rescan (a copy went) → nothing changed', async () => {
  const t = await setup({
    sonarr: sonarrWith(SHOW, { again: SHOW }),
    seerr: seerrWith('tv', 800201, { id: 66 }),
    jellyfin: { items: [...OTHER, ...COPPER] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(t.sonarr.changes(), []);
    assert.deepEqual(t.seerr.changes(), []);
    assert.deepEqual(t.notes(), []);
    assert.match(t.logs.join('\n'), /Sonarr still has 2 episode files \(after a rescan\)/);
  } finally {
    await t.stop();
  }
});

test('a season deleted (the show stays) → unmonitored in Sonarr so it is not downloaded again', async () => {
  const t = await setup({ sonarr: sonarrWith(SHOW), jellyfin: { items: [...OTHER, ...COPPER] } });
  try {
    t.jellyfin.items = [...OTHER, copper];
    await t.rescan();
    const changes = t.sonarr.changes();
    assert.equal(changes.find((c) => c.path === '/api/v3/series/4').body.seasons[0].monitored, false);
    assert.deepEqual(changes.find((c) => c.path === '/api/v3/episode/monitor').body, {
      episodeIds: [101, 102],
      monitored: false,
    });
    assert.ok(!changes.some((c) => c.method === 'DELETE'), 'the show itself stays');
    const [note] = t.notes();
    assert.equal(note.title, 'Copper Lane season 1 was deleted');
    assert.equal(note.message, "Sonarr won't download it again, 1 GB freed.");
  } finally {
    await t.stop();
  }
});

test('two Sonarr instances: a season unmonitored in the one that lost it, left in the one that still has its files; a whole show removed from both', async () => {
  const withFiles = EPISODES.map((e) => ({ ...e, hasFile: true }));
  let t = await setup({
    sonarr: sonarrWith(SHOW),
    sonarr4k: sonarrWith({ ...SHOW, path: '/data/episodes-4k/Copper Lane (2026)' }, { episodes: withFiles }),
    jellyfin: { items: [...OTHER, ...COPPER] },
  });
  try {
    t.jellyfin.items = [...OTHER, copper];
    await t.rescan();
    assert.ok(t.sonarr.changes().some((c) => c.path === '/api/v3/episode/monitor'));
    assert.deepEqual(t.sonarr4k.changes(), []);
    assert.equal(
      t.notes()[0].message,
      "Sonarr won't download it again, 1 GB freed. Sonarr 4K still has their files, so they stay there.",
    );
  } finally {
    await t.stop();
  }
  t = await setup({
    sonarr: sonarrWith(SHOW),
    sonarr4k: sonarrWith(SHOW),
    seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
    jellyfin: { items: [...OTHER, ...COPPER] },
    sleep: async () => {},
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(
      [t.sonarr, t.sonarr4k].map((a) => a.changes().map((c) => c.method)),
      [['DELETE'], ['DELETE']],
    );
    assert.equal(t.notes()[0].message, 'Removed from Sonarr and Sonarr 4K, 2 GB freed. You can request it again.');
  } finally {
    await t.stop();
  }
});

test('an episode whose file Sonarr still has, or imported a moment ago → not unmonitored', async () => {
  const withFile = EPISODES.map((e) => (e.id === 101 ? { ...e, hasFile: true } : e));
  let t = await setup({ sonarr: sonarrWith(SHOW, { episodes: withFile }), jellyfin: { items: [...OTHER, ...COPPER] } });
  try {
    t.jellyfin.items = t.jellyfin.items.filter((i) => i.Id !== 'e-copper-1');
    await t.rescan();
    assert.deepEqual(t.sonarr.changes(), []);
    assert.match(t.logs.join('\n'), /Sonarr still has their files: only copies went/);
  } finally {
    await t.stop();
  }
  const history = [
    {
      eventType: 'downloadFolderImported',
      date: new Date(Date.now() - 60000).toISOString(),
      episode: { seasonNumber: 1, episodeNumber: 2 },
    },
  ];
  t = await setup({ sonarr: sonarrWith(SHOW, { history }), jellyfin: { items: [...OTHER, ...COPPER] } });
  try {
    t.jellyfin.items = t.jellyfin.items.filter((i) => i.Id !== 'e-copper-2');
    await t.rescan();
    assert.deepEqual(t.sonarr.changes(), []);
    assert.match(t.logs.join('\n'), /S01E02: Sonarr imported it 1 minute ago: not a deletion/);
  } finally {
    await t.stop();
  }
});

test('a season Janitorr removed (in Leaving Soon; Sonarr lost its size) → "Janitorr removed Copper Lane season 1", its episodes\' sizes from the index', async () => {
  const sized = [
    copper,
    jf.season('s-copper-1', copper, 1),
    jf.episode('e-copper-1', copper, 1, 1, 'One', { size: 6 * GB }),
    jf.episode('e-copper-2', copper, 1, 2, 'Two', { size: 6 * GB }),
  ];
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const copy = [
    ls,
    jf.season('ls-copper-1', ls, 1),
    jf.episode('ls-e1', ls, 1, 1, 'One', { path: '/data/leaving_soon/tv/media/Copper Lane (2026)/Season 01/One.mkv' }),
  ];
  const lost = { ...SHOW, seasons: [{ seasonNumber: 1, monitored: true, statistics: { sizeOnDisk: 0 } }] };
  const t = await setup({ sonarr: sonarrWith(lost), jellyfin: { items: [...OTHER, ...sized, ...copy] } });
  try {
    assert.equal(t.app.library.get('s-copper-1').size, 12 * GB, 'a season: the sum of its episodes');
    assert.ok(t.app.library.get('s-copper-1').soon);
    t.jellyfin.items = [...OTHER, copper];
    await t.rescan();
    const [note] = t.notes();
    assert.equal(note.title, 'Janitorr removed Copper Lane season 1');
    assert.equal(note.message, "Nobody watched it lately. Sonarr won't download it again, 12 GB freed.");
    assert.equal(t.events().find((e) => e.payload.item.id === 's-copper').payload.by, 'janitorr');
  } finally {
    await t.stop();
  }
  // The same season deleted by hand: no Janitorr, the index's size all the same
  const t2 = await setup({ sonarr: sonarrWith(lost), jellyfin: { items: [...OTHER, ...sized] } });
  try {
    t2.jellyfin.items = [...OTHER, copper];
    await t2.rescan();
    assert.equal(t2.notes()[0].title, 'Copper Lane season 1 was deleted');
    assert.equal(t2.notes()[0].message, "Sonarr won't download it again, 12 GB freed.");
  } finally {
    await t2.stop();
  }
});

/** Sonarr without the show any more; its log: `lines` (Copper Lane's folder deleted, by default). */
const goneFromSonarr =
  (lines = ['Deleting folder /data/episodes/Copper Lane (2026)']) =>
  (method, path) => {
    if (method === 'GET' && path.startsWith('/api/v3/series?tvdbId=')) return [200, []];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/log?'))
      return [200, { records: lines.map((message) => ({ time: new Date().toISOString(), message })) }];
  };

test('a whole show Janitorr removed (each of its seasons in Leaving Soon; not in Sonarr any more) → "Janitorr removed Copper Lane" with its size', async () => {
  const sized = [
    copper,
    jf.season('s-copper-1', copper, 1),
    jf.episode('e-copper-1', copper, 1, 1, 'One', { size: GB }),
    jf.episode('e-copper-2', copper, 1, 2, 'Two', { size: GB }),
  ];
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const t = await setup({
    sonarr: goneFromSonarr(),
    seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
    jellyfin: { items: [...OTHER, ...sized, ls, jf.season('ls-copper-1', ls, 1)] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.equal(t.notes()[0].title, 'Janitorr removed Copper Lane');
    assert.equal(t.notes()[0].message, 'Nobody watched it lately. 2 GB freed. You can request it again.');
  } finally {
    await t.stop();
  }
});

test("Janitorr only for that very item: one season in Leaving Soon, the whole show deleted by hand → not Janitorr's", async () => {
  const two = [
    copper,
    jf.season('s-copper-1', copper, 1),
    jf.episode('e-copper-1', copper, 1, 1, 'One', { size: GB }),
    jf.season('s-copper-2', copper, 2),
    jf.episode('e-copper-21', copper, 2, 1, 'Next', { size: GB }),
  ];
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const t = await setup({
    sonarr: goneFromSonarr(),
    seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
    jellyfin: { items: [...OTHER, ...two, ls, jf.season('ls-copper-2', ls, 2)] },
  });
  try {
    assert.ok(
      t.app.library.get('s-copper').soon &&
        t.app.library.get('s-copper-2').soon &&
        !t.app.library.get('s-copper-1').soon,
      'the show and season 2 marked, season 1 not',
    );
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.equal(t.notes()[0].title, 'Copper Lane was deleted');
    assert.equal(t.notes()[0].message, '2 GB freed. You can request it again.');
    assert.equal(t.events().find((e) => e.payload.item.id === 's-copper').payload.by, 'sonarr');
  } finally {
    await t.stop();
  }
  // A season deleted by hand while only one of its episodes is in Leaving Soon → not Janitorr's either
  const lsEp = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const t2 = await setup({
    sonarr: sonarrWith(SHOW),
    jellyfin: { items: [...OTHER, ...COPPER, lsEp, jf.episode('ls-e1', lsEp, 1, 1, 'One')] },
  });
  try {
    assert.ok(t2.app.library.get('e-copper-1').soon && !t2.app.library.get('s-copper-1').soon);
    t2.jellyfin.items = [...OTHER, copper, lsEp, jf.episode('ls-e1', lsEp, 1, 1, 'One')];
    await t2.rescan();
    assert.equal(t2.notes()[0].title, 'Copper Lane season 1 was deleted');
    assert.equal(t2.events().find((e) => e.payload.item.id === 's-copper').payload.by, undefined);
  } finally {
    await t2.stop();
  }
});

test('the folder in Sonarr\'s log is that very folder: "/data/episodes/Far Meridian" is not "/data/episodes/Far Meridian Girls (2010)"', async () => {
  const meridian = jf.series('s-meridian', 'Far Meridian', undefined, { tvdb: 900301, tmdb: 800301 });
  const seerr = seerrWith('tv', 800301, { id: 77, requests: [] });
  const t = await setup({
    sonarr: goneFromSonarr(['Deleting folder /data/episodes/Far Meridian Girls (2010)']),
    seerr,
    jellyfin: { items: [...OTHER, meridian] },
  });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(t.seerr.changes(), [], "Far Meridian's Seerr entry stays");
    assert.equal(t.notes()[0].message, 'Nothing else to clean up.');
  } finally {
    await t.stop();
  }
  for (const line of [
    'Deleting folder /data/episodes/Far Meridian',
    "Couldn't delete '/data/episodes/Far Meridian'",
    'Deleting /data/episodes/Far Meridian/Season 1/Far Meridian S01E01.mkv',
  ]) {
    const t2 = await setup({ sonarr: goneFromSonarr([line]), seerr, jellyfin: { items: [...OTHER, meridian] } });
    try {
      t2.jellyfin.items = OTHER;
      await t2.rescan();
      assert.deepEqual(
        t2.seerr.changes().map((c) => `${c.method} ${c.path}`),
        ['DELETE /api/v1/media/77'],
        line,
      );
    } finally {
      await t2.stop();
    }
  }
});

test("a show's Leaving Soon copy removed → nothing asked, nothing changed", async () => {
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const copy = [ls, jf.season('ls-copper-1', ls, 1), jf.episode('ls-e1', ls, 1, 1, 'One')];
  const t = await setup({ sonarr: sonarrWith(SHOW), jellyfin: { items: [...OTHER, ...COPPER, ...copy] } });
  try {
    t.jellyfin.items = [...OTHER, ...COPPER];
    await t.rescan();
    assert.deepEqual(asked(t.sonarr), []);
    assert.deepEqual(t.notes(), []);
    assert.equal(t.events()[0].payload.outcome, 'copy');
  } finally {
    await t.stop();
  }
});

test('more than 50 items vanishing at once (Jellyfin in trouble) → nothing told, nothing removed', async () => {
  const many = Array.from({ length: 60 }, (_, i) => jf.movie(`m${i}`, `M${i}`, 2000, 9000 + i));
  const t = await setup({ radarr: radarrWith(COMET), jellyfin: { items: [...OTHER, ...many] } });
  try {
    t.jellyfin.items = OTHER;
    await t.rescan();
    assert.deepEqual(t.radarr.changes(), []);
    assert.deepEqual(t.events(), []);
    assert.match(t.logs.join('\n'), /60 vanished at once/);
  } finally {
    await t.stop();
  }
});

test('a stop during the check: kept in /config, resumed at the next start with what is left of its settle time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'deletions.json');
  const pending = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).pending : []);
  const seerr = seerrWith('movie', 1001, { id: 55, requests: [] });
  try {
    // Glass Comet deleted in Jellyfin; Courierr stopped 10 s into its 30 s settle time (a sleep that never ends by
    // itself)
    const t = await setup({
      radarr: radarrWith(COMET),
      seerr,
      jellyfin: { items: [...OTHER, REAL] },
      dataDir: dir,
      cfg: { settleMs: 30000 },
      sleep: () => new Promise(() => {}),
    });
    t.jellyfin.items = t.jellyfin.items.filter((i) => i.Id !== 'm-comet');
    await t.app.library.refresh();
    await until(() => pending().length === 1);
    const stopping = Date.now();
    await t.stop({ keep: true });
    assert.ok(Date.now() - stopping < 2000, "the stop doesn't wait out the settle time");
    assert.deepEqual(t.radarr.changes(), [], 'nothing removed yet');
    assert.deepEqual(t.notes(), []);
    assert.match(
      t.logs.join('\n'),
      /the deletion check of "Glass Comet" stopped with Courierr: checked again at the next start/,
    );
    const [p] = pending();
    assert.deepEqual([p.kind, p.items.map((i) => i.id)], ['movie', ['m-comet']]);
    writeFileSync(file, JSON.stringify({ pending: [{ ...p, at: Date.now() - 20000 }] }));

    // The next start: the 10 s left are waited out, then the check goes on as usual
    const slept = [];
    const t2 = await setup({
      radarr: radarrWith(COMET),
      seerr,
      jellyfin: { items: [...OTHER] },
      dataDir: dir,
      cfg: { settleMs: 30000 },
      sleep: async (ms) => slept.push(ms),
    });
    try {
      await t2.app.idle();
      assert.ok(
        slept.some((ms) => ms > 9000 && ms <= 10000),
        `waited what was left (${slept})`,
      );
      assert.deepEqual(
        t2.radarr.changes().map((c) => c.method),
        ['DELETE'],
      );
      assert.deepEqual(
        t2.notes().map((n) => n.title),
        ['Glass Comet was deleted'],
      );
      assert.deepEqual(pending(), [], 'done: out of the file');
      assert.match(t2.logs.join('\n'), /1 deletion check cut short by a stop, resumed: "Glass Comet"/);
    } finally {
      await t2.stop({ keep: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stop right after the library saw it go (before its check began) → kept in /config first, checked at the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const crashed = mkdtempSync(join(tmpdir(), 'courierr-'));
  const seerr = seerrWith('movie', 1001, { id: 55, requests: [] });
  try {
    // The items are gathered for a moment before their check: Courierr goes in that moment (its files as they are then)
    const t = await setup({
      radarr: radarrWith(COMET),
      seerr,
      jellyfin: { items: [...OTHER, REAL] },
      dataDir: dir,
      itemBatchMs: 300,
    });
    t.jellyfin.items = OTHER;
    await t.app.library.refresh();
    for (const f of ['library.json', 'deletions.json']) writeFileSync(join(crashed, f), readFileSync(join(dir, f)));
    await t.stop({ keep: true });
    assert.ok(
      !JSON.parse(readFileSync(join(crashed, 'library.json'), 'utf8')).items.some((r) => r.id === 'm-comet'),
      'library.json forgot it',
    );
    assert.deepEqual(
      JSON.parse(readFileSync(join(crashed, 'deletions.json'), 'utf8')).queued.map((r) => r.id),
      ['m-comet'],
      'deletions.json had it first',
    );

    const t2 = await setup({ radarr: radarrWith(COMET), seerr, jellyfin: { items: [...OTHER] }, dataDir: crashed });
    try {
      await t2.app.idle();
      assert.deepEqual(
        t2.radarr.changes().map((c) => c.method),
        ['DELETE'],
      );
      assert.deepEqual(
        t2.notes().map((n) => n.title),
        ['Glass Comet was deleted'],
      );
      assert.match(t2.logs.join('\n'), /1 item gone just before a stop, checked now: "Glass Comet"/);
      const left = JSON.parse(readFileSync(join(crashed, 'deletions.json'), 'utf8'));
      assert.deepEqual(
        { ...left, removals: undefined },
        { pending: [], queued: [], held: [], removals: undefined },
        'done: out of the file',
      );
      assert.equal(left.removals.length, 1, 'the removal counted for the cap');
    } finally {
      await t2.stop({ keep: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(crashed, { recursive: true, force: true });
  }
});

test('a stop during the check without a state directory: dropped, nothing removed', async () => {
  const t = await setup({
    radarr: radarrWith(COMET),
    seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
    jellyfin: { items: [...OTHER, REAL] },
    cfg: { settleMs: 30000, dataDir: null },
    sleep: () => new Promise(() => {}),
  });
  t.jellyfin.items = t.jellyfin.items.filter((i) => i.Id !== 'm-comet');
  await t.app.library.refresh();
  await until(() => t.radarr.calls.some((c) => c.path.startsWith('/api/v3/movie?tmdbId=')));
  await t.stop();
  assert.deepEqual(t.radarr.changes(), []);
  assert.deepEqual(t.notes(), []);
  assert.match(
    t.logs.join('\n'),
    /the deletion check of "Glass Comet" stopped with Courierr: dropped, nothing removed/,
  );
});

test(`never many at once: past ${CAP} removals in an hour the rest is held, one message asks to confirm, a confirmed one is checked again and removed`, async () => {
  const movies = Array.from({ length: 7 }, (_, i) => ({
    id: 100 + i,
    title: `Film ${i}`,
    year: 2020,
    tmdbId: 5000 + i,
    path: `/data/movies/Film ${i} (2020)`,
    sizeOnDisk: 1e9,
    hasFile: true,
  }));
  const deleted = [];
  const radarr = (method, path, body) => {
    if (path === '/api/v3/command' || path === '/api/v3/command/42')
      return command(method, path, body, { status: 'completed' });
    const byTmdb = /tmdbId=(\d+)/.exec(path);
    if (method === 'GET' && byTmdb) return [200, movies.filter((m) => String(m.tmdbId) === byTmdb[1])];
    const byId = /^\/api\/v3\/movie\/(\d+)/.exec(path);
    if (method === 'GET' && byId) return [200, { ...movies.find((m) => String(m.id) === byId[1]), hasFile: false }];
    if (method === 'DELETE' && byId) return (deleted.push(Number(byId[1])), [200, {}]);
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/history/movie')) return [200, []];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: [] }];
  };
  const items = movies.map((m, i) => jf.movie(`m${i}`, m.title, 2020, m.tmdbId));
  const t = await setup({
    radarr,
    seerr: () => [404, {}],
    jellyfin: { items: [...OTHER, ...items] },
    sleep: async () => {},
  });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.equal(deleted.length, CAP, `only ${CAP} removed`);
    const held = t.app.deletions.heldList();
    assert.equal(held.length, 2);
    assert.deepEqual(
      t
        .notes()
        .filter((n) => n.tag === 'jellyfin_deleted_held')
        .map((n) => [n.title, n.message]),
      [
        [
          'Did you delete all of these?',
          `Courierr removed the first ${CAP} and is holding 2 more. Confirm or keep them in Activity.`,
        ],
      ],
      'one message, with how many',
    );
    await t.app.deletions.confirm([held[0].id]);
    assert.equal(deleted.length, CAP + 1, 'the confirmed one, past the cap');
    assert.equal(t.app.deletions.heldList().length, 1);
    t.app.deletions.dismiss();
    assert.equal(t.app.deletions.heldList().length, 0);
    assert.equal(deleted.length, CAP + 1, 'dismissed: nothing removed');
  } finally {
    await t.stop();
  }
});

test('a root folder Courierr sees empty (a disk not mounted) is "can\'t tell": nothing removed', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'courierr-root-'));
  const movie = { ...COMET, path: join(empty, 'Glass Comet (2024)') };
  const t = await setup({
    radarr: radarrWith(movie, { roots: [{ path: empty, accessible: true }] }),
    seerr: seerrWith('movie', 1001, { id: 55 }),
    jellyfin: { items: [...OTHER, REAL] },
  });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual(t.radarr.changes(), []);
    assert.match(t.notes()[0].message, /is empty \(a disk not mounted\?\)/);
  } finally {
    await t.stop();
    rmSync(empty, { recursive: true, force: true });
  }
});

// ---- what Janitorr's own log says (a show without season folders never gets a Leaving Soon copy)

const said = (text, at = Date.now() - 60000) =>
  `${new Date(at).toISOString()}  INFO 1 --- [   scheduling-1] c.g.s.j.s.sonarr.SonarrRestService       : ${text}`;
const COPPER_REMOVED = (season = 1, at) => [
  said(`Deleting /data/episodes/Copper Lane (2026) - episode 1 (1440) of season ${season}`, at),
  said(`Deleting /data/episodes/Copper Lane (2026) - episode 2 (1441) of season ${season}`, at),
  said(`Unmonitoring Copper Lane (2026) - season ${season}`, at),
];

test("Janitorr's log: movies and seasons it removed; not a dry run's, not one still seeding, not an old one", () => {
  const seen = removedByJanitorr(
    [
      said('Unmonitoring Glass Comet'),
      said('Bazarr is disabled, no movie subtitles'),
      said('Deleting movie (/data/movies/Glass Comet (2024)), id: 7, imdb: tt0700303'),
      said("Can't delete movie [still seeding - file exists] (/data/movies/Salt Marsh (2023)), id: 8, imdb: tt1"),
      said('Deleting movie (/data/movies/Dry Run (2020)), id: 9, imdb: tt2'),
      said('Deleting /data/episodes/Far Meridian (2010) - episode 1 (5) of season 2'),
      ...COPPER_REMOVED(),
      '\tat feign.FeignException.errorStatus(FeignException.java:230)',
      '',
    ].join('\n'),
  );
  assert.deepEqual([...seen.movies], ['Glass Comet (2024)']);
  assert.deepEqual(
    [...seen.seasons].map(([f, m]) => [f, [...m].map(([n, e]) => [n, [...e]])]),
    [['Copper Lane (2026)', [[1, [1, 2]]]]],
  );
  assert.equal(
    removedByJanitorr(COPPER_REMOVED(1, Date.now() - 3 * 86400000).join('\n'), Date.now() - 86400000).seasons.size,
    0,
  );
});

test("a show Janitorr removed with no Leaving Soon copy: its log tells; a season it didn't remove → not Janitorr's", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'janitorr-'));
  const file = join(dir, 'janitorr.log');
  const sized = [
    copper,
    jf.season('s-copper-1', copper, 1),
    jf.episode('e-copper-1', copper, 1, 1, 'One', { size: GB }),
    jf.episode('e-copper-2', copper, 1, 2, 'Two', { size: GB }),
  ];
  const removed = async (log, items, sonarr, left) => {
    writeFileSync(file, log.join('\n'));
    const t = await setup({
      sonarr,
      seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
      jellyfin: { items: [...OTHER, ...items] },
      cfg: { janitorrLogs: [join(dir, 'missing.log'), file] },
    });
    try {
      t.jellyfin.items = [...OTHER, ...left];
      await t.rescan();
      return t.notes().map((n) => [n.title, n.message]);
    } finally {
      await t.stop();
    }
  };
  try {
    assert.deepEqual(await removed(COPPER_REMOVED(), sized, goneFromSonarr(), []), [
      ['Janitorr removed Copper Lane', 'Nobody watched it lately. 2 GB freed. You can request it again.'],
    ]);
    assert.deepEqual(
      (await removed(COPPER_REMOVED(), sized, sonarrWith(SHOW), [copper]))[0][0],
      'Janitorr removed Copper Lane season 1',
    );
    assert.deepEqual((await removed(COPPER_REMOVED(2), sized, goneFromSonarr(), []))[0][0], 'Copper Lane was deleted');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
