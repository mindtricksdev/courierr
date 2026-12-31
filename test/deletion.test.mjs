// Something gone from Jellyfin's library: a Leaving Soon copy is never a deletion, Radarr/Sonarr (after a rescan) still
// having a file is never a deletion, when it can't be told nothing is removed, an upgrade is not a deletion, a real
// deletion removes it everywhere, and after Janitorr removed it the Seerr entry goes so it can be requested again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CAP } from '../src/deletion.mjs';
import { removedByJanitorr } from '../src/janitorr.mjs';
import { record } from '../src/library/item.mjs';
import { setup, jf, command, missing, until } from './fakes.mjs';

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

/**
 * Radarr with one movie: after the rescan (`again`: what it says then, null: 404), its history (the file was missing
 * from the disk) and what it's downloading, its log.
 */
const radarrWith =
  (
    movie,
    {
      again = { ...movie, hasFile: false },
      history = [missing()],
      queue = [],
      log = [],
      rescan = 'completed',
      result,
      roots = ROOTS,
    } = {},
  ) =>
  (method, path, body) => {
    if (path === '/api/v3/command' || path === '/api/v3/command/42')
      return command(method, path, body, { status: rescan, result });
    if (method === 'GET' && path === `/api/v3/movie?tmdbId=${movie.tmdbId}`) return [200, [movie]];
    if (method === 'GET' && path.startsWith('/api/v3/movie?tmdbId=')) return [200, []];
    if (method === 'GET' && path === `/api/v3/movie/${movie.id}`) return again ? [200, again] : [404, {}];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, roots];
    if (method === 'GET' && path === `/api/v3/history/movie?movieId=${movie.id}`) return [200, [...history]];
    if (method === 'GET' && path === `/api/v3/queue/details?movieId=${movie.id}`) return [200, queue];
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
    commandMs: opts.commandMs,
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

test("can't tell (the rescan fails or takes forever, Radarr doesn't answer, its root folder unreachable) → nothing removed, a red message", async () => {
  const cases = [
    [{ rescan: 'failed' }, /Radarr's rescan failed/],
    [{ result: 'unsuccessful' }, /Radarr's rescan failed/],
    [{ rescan: 'started' }, /Radarr's rescan didn't finish in 0 s/],
    [{ roots: [{ path: '/data/movies', accessible: false }] }, /Radarr can't reach its folder \/data\/movies/],
  ];
  for (const [radarr, why] of cases) {
    const t = await withComet(['m-comet'], { radarr, commandMs: 30 });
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
  const history = [
    missing(null, 5),
    { eventType: 'downloadFolderImported', date: new Date(Date.now() - 3 * 60000).toISOString() },
  ];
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
        missing(),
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

const event = (eventType, minutesAgo, more = {}) => ({
  eventType,
  date: new Date(Date.now() - minutesAgo * 60000).toISOString(),
  ...more,
});

test("a file deleted in Radarr itself, being replaced, or never there isn't a deletion in Jellyfin → nothing removed", async () => {
  const byHand = event('movieFileDeleted', 2, { data: { reason: 'Manual' } });
  for (const [radarr, why] of [
    [{ history: [byHand] }, 'Someone deleted its file in Radarr'],
    [{ history: [byHand, event('grabbed', 1)] }, 'Radarr is downloading it again'],
    [{ history: [missing(null, 5), event('grabbed', 1)] }, 'Radarr is downloading it again'],
    [{ queue: [{ movieId: 7, status: 'downloading' }] }, 'Radarr is downloading it again'],
    [{ history: [event('movieFileDeleted', 2, { data: { reason: 'ManualOverride' } })] }, 'Radarr replaced its file'],
    [{ history: [event('grabbed', 60)] }, 'Radarr had no file of it'],
    [{ history: [missing(null, 30 * 24 * 60)] }, 'Radarr had no file of it'],
  ]) {
    const t = await setup({
      radarr: radarrWith(COMET, radarr),
      seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
      jellyfin: { items: [...OTHER, REAL] },
    });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.deepEqual([t.radarr.changes(), t.seerr.changes(), t.notes()], [[], [], []], why);
      assert.equal(t.events()[0].payload.outcome, 'not_deleted');
      assert.match(t.events()[0].payload.detail, new RegExp(why));
    } finally {
      await t.stop();
    }
  }
});

test('leaving soon, and its file deleted in Radarr for a better one → nothing removed while Radarr still wants it', async () => {
  const unwanted = { ...COMET, hasFile: false, monitored: false };
  const lost = (reason) => ({ history: [event('movieFileDeleted', 15, { data: { reason } })] });
  const janitorrDir = mkdtempSync(join(tmpdir(), 'janitorr-'));
  writeFileSync(join(janitorrDir, 'janitorr.log'), said('Unmonitoring Salt Marsh'));
  for (const [radarr, removed, cfg] of [
    [lost('Manual'), 0],
    [lost('ManualOverride'), 0],
    [lost('Upgrade'), 0],
    [{ ...lost('Upgrade'), again: unwanted }, 0],
    [{ ...lost('Manual'), again: unwanted }, 1],
    // ... or unmonitored by Radarr itself ("Unmonitor Deleted Movies"): Janitorr's log is there, and says nothing
    [{ ...lost('Manual'), again: unwanted }, 0, { janitorrDir }],
    [lost('MissingFromDisk'), 1],
  ]) {
    const t = await setup({
      radarr: radarrWith(COMET, radarr),
      seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
      jellyfin: { items: [...OTHER, REAL, COPY] },
      cfg,
    });
    try {
      t.jellyfin.items = [...OTHER, COPY];
      await t.rescan();
      assert.equal(t.radarr.changes().length, removed, JSON.stringify([radarr, cfg]));
    } finally {
      await t.stop();
    }
  }
  rmSync(janitorrDir, { recursive: true });
});

test("Radarr's history or queue can't be read → can't tell, nothing removed", async () => {
  for (const broken of ['history', 'queue']) {
    const radarr = radarrWith(COMET);
    const t = await setup({
      radarr: (method, path, body) => (path.startsWith(`/api/v3/${broken}/`) ? [500, {}] : radarr(method, path, body)),
      seerr: seerrWith('movie', 1001, { id: 55, requests: [] }),
      jellyfin: { items: [...OTHER, REAL] },
    });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.deepEqual([t.radarr.changes(), t.seerr.changes()], [[], []]);
      assert.match(t.notes()[0].message, new RegExp(`Radarr's ${broken} can't be read`));
    } finally {
      await t.stop();
    }
  }
});

test('looked at again right before it goes: a new file, back in Jellyfin, its disk gone, the cleanup off or a dry run by then → stays', async () => {
  const films = Array.from({ length: 3 }, (_, i) => jf.movie(`f${i}`, `Film ${i}`, 2020, 5000 + i));
  for (const [happens, kept, notes = 2] of [
    [(t) => t.imported.add(2), /Radarr still has/],
    [(t) => t.jellyfin.items.push(jf.movie('f2-new', 'Film 2', 2020, 5002)), /Film 2 .*Jellyfin has it again/],
    [(t) => (t.roots[0].accessible = false), /Film 2 .*Radarr can't reach its folder/, 3],
    [
      (t) => t.store.save({ features: { cleanupOnDelete: false } }),
      /Film 2 \(2020\).*the cleanup is off: nothing else done/,
    ],
    [(t) => t.store.save({ features: { cleanupDryRun: true } }), /Film 2 .*A dry run was turned on before/],
  ]) {
    const roots = structuredClone(ROOTS);
    const deleted = [];
    const imported = new Set();
    let t = null;
    t = await setup({
      radarr: (method, path, body) => {
        const n = Number(/tmdbId=5(\d+)/.exec(path)?.[1] ?? /(?:movie\/|\?movieId=)(\d+)/.exec(path)?.[1]);
        const movie = {
          id: n,
          title: `Film ${n}`,
          year: 2020,
          tmdbId: 5000 + n,
          path: `/data/movies/Film ${n} (2020)`,
        };
        if (method === 'DELETE') {
          deleted.push(n);
          // While the next one waits for its turn
          if (deleted.length === 2) happens({ ...t, jellyfin: t.jellyfin, imported, roots });
        }
        const again = { ...movie, hasFile: imported.has(n) };
        return radarrWith({ ...movie, hasFile: true }, { again, roots })(method, path, body);
      },
      seerr: () => [404, {}],
      jellyfin: { items: [...OTHER, ...films] },
      // (each waits for its turn)
      sleep: () => new Promise((resolve) => setTimeout(resolve, 15)),
    });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.deepEqual(deleted, [0, 1]);
      assert.match(t.logs.join('\n'), kept);
      assert.equal(t.notes().length, notes, 'only those that went, or could not be checked');
    } finally {
      await t.stop();
    }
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
/** Sonarr with one show, as radarrWith(). It notices that a file is missing from the disk only when it rescans. */
const sonarrWith = (
  series,
  {
    again = { ...series, statistics: { ...series.statistics, episodeFileCount: 0 } },
    episodes = EPISODES,
    history = episodes.map((e) => missing(e.id)),
    queue = [],
    roots = ROOTS,
  } = {},
) => {
  let hasRescanned = false;
  const isKnown = (e) => hasRescanned || e.data?.reason !== 'MissingFromDisk';
  return (method, path, body) => {
    if (path === '/api/v3/command') hasRescanned = true;
    if (path === '/api/v3/command' || path === '/api/v3/command/42') return command(method, path, body);
    if (method === 'GET' && path === `/api/v3/series?tvdbId=${series.tvdbId}`) return [200, [series]];
    if (method === 'GET' && path === `/api/v3/series/${series.id}`) return [200, structuredClone(again)];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, roots];
    if (method === 'GET' && path === `/api/v3/episode?seriesId=${series.id}`) return [200, episodes];
    if (method === 'GET' && path === `/api/v3/history/series?seriesId=${series.id}`)
      return [200, history.filter(isKnown)];
    if (method === 'GET' && path === `/api/v3/queue/details?seriesId=${series.id}`) return [200, queue];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: [] }];
    if (method === 'DELETE' && path.startsWith(`/api/v3/series/${series.id}?`)) return [200, {}];
    if (method === 'PUT') return [200, body ?? {}];
  };
};
const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201, tmdb: 800201 });
const COPPER = [
  copper,
  jf.season('s-copper-1', copper, 1),
  jf.episode('e-copper-1', copper, 1, 1, 'One'),
  jf.episode('e-copper-2', copper, 1, 2, 'Two'),
];

/** Copper Lane's files deleted through Sonarr (Janitorr does that). */
const THROUGH_SONARR = [101, 102].map((episodeId) =>
  event('episodeFileDeleted', 2, { episodeId, data: { reason: 'Manual' } }),
);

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

/** What Sonarr is told to unmonitor, and what's said, after `gone` (ids) go from Jellyfin. */
async function afterPartsGo(items, gone, episodes, series = SHOW) {
  const t = await setup({ sonarr: sonarrWith(series, { episodes }), jellyfin: { items: [...OTHER, ...items] } });
  try {
    t.jellyfin.items = [...OTHER, ...items.filter((i) => !gone.includes(i.Id))];
    await t.rescan();
    const changes = t.sonarr.changes();
    const seasons = changes.find((c) => c.path === `/api/v3/series/${series.id}`)?.body.seasons ?? [];
    return {
      seasons: seasons.filter((s) => !s.monitored).map((s) => s.seasonNumber),
      episodes: changes.filter((c) => c.path === '/api/v3/episode/monitor').flatMap((c) => c.body.episodeIds),
      notes: t.notes().map((n) => `${n.title}: ${n.message}`),
    };
  } finally {
    await t.stop();
  }
}

test('a season still airing: only the episodes that went are unmonitored, the next ones still come', async () => {
  const past = '2026-01-05T20:00:00Z';
  const episodes = [
    { ...EPISODES[0], monitored: true, airDateUtc: past },
    { ...EPISODES[1], monitored: true, airDateUtc: '2099-01-08T20:00:00Z' },
    { id: 103, seasonNumber: 1, episodeNumber: 3, monitored: true, hasFile: false },
  ];
  // The season goes with the only episode it had
  const items = COPPER.slice(0, 3);
  assert.deepEqual(await afterPartsGo(items, ['s-copper-1', 'e-copper-1'], episodes), {
    seasons: [],
    episodes: [101],
    notes: ["Copper Lane S01E01 was deleted: Sonarr won't download it again. The next episodes will still come."],
  });
  // Nobody follows the show any more: nothing more is promised
  const unfollowed = await afterPartsGo(items, ['s-copper-1', 'e-copper-1'], episodes, { ...SHOW, monitored: false });
  assert.deepEqual(unfollowed.notes, ["Copper Lane S01E01 was deleted: Sonarr won't download it again."]);
  // All aired by now, one never downloaded: the whole season
  const aired = episodes.map((e) => ({ ...e, airDateUtc: past }));
  assert.deepEqual((await afterPartsGo(items, ['s-copper-1', 'e-copper-1'], aired)).seasons, [1]);
});

test('seasons and episodes deleted in Sonarr itself, being replaced, or never there: not a deletion in Jellyfin', async () => {
  const byHand = (episodeId, minutesAgo) =>
    event('episodeFileDeleted', minutesAgo, { episodeId, data: { reason: 'Manual' } });
  const gone = async (ids, sonarr) => {
    const t = await setup({ sonarr: sonarrWith(SHOW, sonarr), jellyfin: { items: [...OTHER, ...COPPER] } });
    try {
      t.jellyfin.items = t.jellyfin.items.filter((i) => !ids.includes(i.Id));
      await t.rescan();
      const [{ payload }] = t.events();
      const ofEpisodes = t.sonarr.changes().filter((c) => c.path === '/api/v3/episode/monitor');
      return {
        unmonitored: ofEpisodes.flatMap((c) => c.body.episodeIds),
        changes: t.sonarr.changes().length,
        notes: t.notes().length,
        outcome: payload.outcome,
        why: payload.detail,
      };
    } finally {
      await t.stop();
    }
  };
  const nothing = { unmonitored: [], changes: 0, notes: 0, outcome: 'not_deleted' };
  const season = ['s-copper-1', 'e-copper-1', 'e-copper-2'];
  assert.deepEqual(await gone(season, { history: [byHand(101, 2), byHand(102, 2)] }), {
    ...nothing,
    why: 'Someone deleted its file in Sonarr',
  });
  const grabbed = event('grabbed', 1, { episodeId: 102 });
  assert.deepEqual(await gone(season, { history: [missing(101, 5), missing(102, 5), grabbed] }), {
    ...nothing,
    why: 'Sonarr is downloading it again',
  });
  assert.deepEqual(await gone(season, { history: [] }), { ...nothing, why: 'Sonarr had no file of it' });
  // Another episode's download, or history, says nothing about this one
  const others = { history: [missing(101), byHand(102, 2)], queue: [{ seriesId: 4, episodeId: 102 }] };
  const first = await gone(['e-copper-1'], others);
  assert.deepEqual([first.unmonitored, first.outcome], [[101], 'unmonitored']);
  const second = await gone(['e-copper-1', 'e-copper-2'], others);
  assert.deepEqual([second.unmonitored, second.outcome], [[101], 'unmonitored'], 'only the one that was deleted');
});

test('a season leaving soon whose files went through Sonarr: Janitorr when Sonarr no longer wants them, else someone after better ones', async () => {
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const history = THROUGH_SONARR;
  // The season alone, then the whole show
  for (const left of [[copper], []])
    for (const monitored of [true, false]) {
      const episodes = EPISODES.map((e) => ({ ...e, monitored }));
      const t = await setup({
        sonarr: sonarrWith(SHOW, { history, episodes }),
        jellyfin: { items: [...OTHER, ...COPPER, ls, jf.season('ls-copper-1', ls, 1)] },
      });
      try {
        t.jellyfin.items = [...OTHER, ...left, ls, jf.season('ls-copper-1', ls, 1)];
        await t.rescan();
        assert.equal(t.sonarr.changes().length > 0, !monitored);
        const title = left.length ? 'Janitorr removed Copper Lane season 1' : 'Copper Lane was deleted';
        assert.deepEqual(
          t.notes().map((n) => n.title),
          monitored ? [] : [title],
        );
        if (monitored) assert.equal(t.events()[0].payload.detail, 'Someone deleted its file in Sonarr');
      } finally {
        await t.stop();
      }
    }
});

test("a whole show leaving soon, its files deleted in Sonarr, which unmonitors them itself: stays when Janitorr's log is there, silent", async () => {
  const janitorrDir = mkdtempSync(join(tmpdir(), 'janitorr-'));
  writeFileSync(join(janitorrDir, 'janitorr.log'), said('Unmonitoring Salt Marsh'));
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const copy = [ls, jf.season('ls-copper-1', ls, 1)];
  const episodes = EPISODES.map((e) => ({ ...e, monitored: false }));
  // With seasons of its own in Jellyfin, or without
  for (const items of [COPPER, COPPER.filter((i) => i.Type !== 'Season')]) {
    const t = await setup({
      sonarr: sonarrWith(SHOW, { history: THROUGH_SONARR, episodes }),
      jellyfin: { items: [...OTHER, ...items, ...copy] },
      cfg: { janitorrDir },
    });
    try {
      t.jellyfin.items = [...OTHER, ...copy];
      await t.rescan();
      assert.deepEqual([t.sonarr.changes(), t.notes()], [[], []]);
      assert.equal(t.events()[0].payload.detail, 'Someone deleted its file in Sonarr');
    } finally {
      await t.stop();
    }
  }
  rmSync(janitorrDir, { recursive: true });
});

test("a season leaving soon that someone deletes in Jellyfin → not Janitorr's", async () => {
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const copy = [ls, jf.season('ls-copper-1', ls, 1)];
  const t = await setup({ sonarr: sonarrWith(SHOW), jellyfin: { items: [...OTHER, ...COPPER, ...copy] } });
  try {
    t.jellyfin.items = [...OTHER, copper, ...copy];
    await t.rescan();
    assert.deepEqual(
      t.notes().map((n) => [n.title, n.message]),
      [['Copper Lane season 1 was deleted', "Sonarr won't download it again, 1 GB freed."]],
    );
  } finally {
    await t.stop();
  }
});

test('the season Janitorr removed was all a show had, its folder went too: Sonarr keeps the show while it gets others of it', async () => {
  const ls = jf.series('ls-copper', 'Copper Lane', 2026, {
    tvdb: 900201,
    path: '/data/leaving_soon/tv/media/Copper Lane (2026)',
  });
  const copy = [ls, jf.season('ls-copper-1', ls, 1)];
  const next = { id: 201, seasonNumber: 2, episodeNumber: 1, hasFile: false, airDateUtc: '2026-01-05T20:00:00Z' };
  const longAgo = event('episodeFileDeleted', 21 * 24 * 60, { episodeId: 101, data: { reason: 'Manual' } });
  for (const [monitored, queue, history, title, change] of [
    [true, [], THROUGH_SONARR, 'Janitorr removed Copper Lane season 1', 'PUT'],
    [false, [{ seriesId: 4, episodeId: 201 }], THROUGH_SONARR, 'Janitorr removed Copper Lane season 1', 'PUT'],
    [false, [], THROUGH_SONARR, 'Copper Lane was deleted', 'DELETE'],
    // Someone deleted the whole show in Jellyfin, before Janitorr's day came
    [true, [], [missing(101), missing(102)], 'Copper Lane was deleted', 'DELETE'],
    // ... and long ago, one of its files in Sonarr
    [true, [], [missing(101), missing(102), longAgo], 'Copper Lane was deleted', 'DELETE'],
  ]) {
    const sonarr = sonarrWith(SHOW, { episodes: [...EPISODES, { ...next, monitored }], queue, history });
    const t = await setup({ sonarr, jellyfin: { items: [...OTHER, ...COPPER, ...copy] } });
    try {
      t.jellyfin.items = [...OTHER, ...copy];
      await t.rescan();
      assert.deepEqual(
        t.notes().map((n) => n.title),
        [title],
      );
      assert.equal(t.sonarr.changes()[0].method, change);
    } finally {
      await t.stop();
    }
  }
});

test('a whole show deleted while an episode it never had is on its way → removed; while one that went is → stays', async () => {
  const next = { id: 103, seasonNumber: 1, episodeNumber: 3, hasFile: false, monitored: true };
  const history = [missing(101), missing(102)];
  for (const [episodeId, removed] of [
    [103, 1],
    [102, 0],
    [null, 0],
  ])
    for (const coming of [{ queue: [{ seriesId: 4, episodeId }] }, { grabbed: event('grabbed', -1, { episodeId }) }]) {
      const { queue = [], grabbed } = coming;
      const sonarr = { episodes: [...EPISODES, next], queue, history: [...history, ...(grabbed ? [grabbed] : [])] };
      const t = await setup({ sonarr: sonarrWith(SHOW, sonarr), jellyfin: { items: [...OTHER, ...COPPER] } });
      try {
        t.jellyfin.items = [...OTHER];
        await t.rescan();
        assert.equal(t.sonarr.changes().length, removed, `episode ${episodeId}, ${Object.keys(coming)}`);
        if (!removed) assert.equal(t.events()[0].payload.detail, 'Sonarr is downloading it again');
      } finally {
        await t.stop();
      }
    }
});

test('the cleanup turned off while a season is being checked → left as it is', async () => {
  let t = null;
  const sonarr = sonarrWith(SHOW);
  t = await setup({
    sonarr: (method, path, body) => {
      if (path === '/api/v3/command') t.store.save({ features: { cleanupOnDelete: false } });
      return sonarr(method, path, body);
    },
    jellyfin: { items: [...OTHER, ...COPPER] },
  });
  try {
    t.jellyfin.items = [...OTHER, copper];
    await t.rescan();
    assert.deepEqual([t.sonarr.changes(), t.notes()], [[], []]);
    assert.equal(t.events()[0].payload.outcome, 'cleanup_off');
  } finally {
    await t.stop();
  }
});

test('a show left with no episode, its empty folder gone too: Sonarr keeps it while it waits for the next ones', async () => {
  const empty = [copper];
  const next = { id: 103, seasonNumber: 2, episodeNumber: 1, hasFile: false, monitored: true };
  const aired = { ...next, airDateUtc: '2026-01-05T20:00:00Z' };
  const why = 'Sonarr is still getting other episodes of it';
  for (const [items, episodes, series, removed, { daysAgo = 0, queue, had = episodes, detail = why } = {}] of [
    [empty, [...EPISODES, next], SHOW, 0],
    [empty, [...EPISODES, { ...next, airDateUtc: '2099-01-08T20:00:00Z' }], SHOW, 0],
    [empty, [...EPISODES, aired], SHOW, 1],
    // Aired, and never found yet; or on its way
    [empty, [...EPISODES, aired], SHOW, 0, { had: EPISODES }],
    [empty, [...EPISODES, { ...aired, monitored: false }], SHOW, 1, { had: EPISODES }],
    [empty, [...EPISODES, { ...aired, monitored: false }], SHOW, 0, { had: EPISODES, queue: [{ episodeId: 103 }] }],
    [empty, [...EPISODES, { ...next, monitored: false }], SHOW, 1],
    [empty, [...EPISODES, next], { ...SHOW, monitored: false }, 1],
    // Its episodes went with it: the whole show was deleted
    [COPPER, [...EPISODES, next], SHOW, 1],
    // They went weeks ago, one by one
    [empty, EPISODES, SHOW, 1, { daysAgo: 30 }],
    // ... and yet Jellyfin had them until now: Sonarr's history isn't about this
    [COPPER, EPISODES, SHOW, 0, { daysAgo: 30, detail: 'Sonarr had no file of it' }],
  ]) {
    const history = had.map((e) => missing(e.id, daysAgo * 24 * 60));
    const sonarr = sonarrWith(series, { episodes, history, queue });
    const t = await setup({ sonarr, jellyfin: { items: [...OTHER, ...items] } });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.equal(t.sonarr.changes().length, removed);
      assert.equal(t.notes().length, removed);
      if (!removed) assert.equal(t.events()[0].payload.detail, detail);
    } finally {
      await t.stop();
    }
  }
});

test('a file with two episodes deleted → both unmonitored; its size counted once', async () => {
  const airDateUtc = '2026-01-05T20:00:00Z';
  const inFile = (name, last) => ({
    ...jf.episode('e-both', copper, 1, 1, 'One and Two', {
      size: 1073741824,
      path: `/media/episodes/Copper Lane (2026)/Season 02/${name}`,
    }),
    IndexNumberEnd: last,
  });
  const both = inFile('Copper Lane S01E01-E02.mkv', 2);
  const third = jf.episode('e-3', copper, 1, 3, 'Three');
  const episodes = [
    ...EPISODES.map((e) => ({ ...e, airDateUtc })),
    { id: 103, seasonNumber: 1, episodeNumber: 3, hasFile: true },
  ];
  const { seasons, episodes: ids, notes } = await afterPartsGo([copper, COPPER[1], both, third], ['e-both'], episodes);
  assert.deepEqual([seasons, ids], [[], [101, 102]]);
  assert.match(notes[0], /, 1 GB freed\.$/);
  // Its name misread as holding several: the one it starts with
  for (const misread of [
    inFile('Copper Lane S01E01-1080p.mkv', 1080),
    inFile('Copper Lane S01E01-2ch.mkv', 2),
    inFile('Copper Lane S01E01-02bit.mkv', 2),
    inFile('Copper Lane S01E01.mkv', 2),
    inFile('Copper Lane S01E01-2 Days Later.mkv', 2),
    inFile('Copper Lane S01E01-2ch.DD.2.0.mkv', 2),
  ])
    assert.deepEqual(
      (await afterPartsGo([copper, COPPER[1], misread, third], ['e-both'], episodes)).episodes,
      [101],
      misread.Path,
    );
  // Written the usual ways
  for (const name of ['S01E01E02', '1x01x02', 'S01E01-02', 's01e01-e02'])
    assert.deepEqual(
      (await afterPartsGo([copper, COPPER[1], inFile(`Copper Lane ${name}.mkv`, 2), third], ['e-both'], episodes))
        .episodes,
      [101, 102],
      name,
    );
  // The second isn't out yet, so it can't have been there; nor is the season over
  const toCome = [episodes[0], { ...episodes[1], monitored: true, airDateUtc: '2099-01-08T20:00:00Z' }];
  const cities = inFile('Copper Lane S01E01-02 Cities.mkv', 2);
  for (const gone of [['e-both'], ['e-both', 's-copper-1']]) {
    const after = await afterPartsGo([copper, COPPER[1], cities], gone, toCome);
    assert.deepEqual([after.seasons, after.episodes], [[], [101]]);
  }
});

test('missing episodes a plugin lists in Jellyfin (no file) come and go: not a deletion, nor what went "again"', async () => {
  const missing = (n) => ({ ...jf.episode(`missing-${n}`, copper, 1, n, `Part ${n}`), Path: undefined });
  const listed = [...COPPER, missing(3), missing(4)];
  const nothing = { seasons: [], episodes: [], notes: [] };
  assert.deepEqual(await afterPartsGo(listed, ['missing-3'], EPISODES), nothing);
  // A season of nothing else
  const next = { ...missing(1), Id: 'missing-2-1', ParentIndexNumber: 2 };
  const withNext = [...COPPER, jf.season('s-copper-2', copper, 2), next];
  assert.deepEqual(await afterPartsGo(withNext, ['s-copper-2', 'missing-2-1'], EPISODES), nothing);
  // Episode 2 deleted, and listed as missing at once
  const t = await setup({ sonarr: sonarrWith(SHOW), jellyfin: { items: [...OTHER, ...COPPER] } });
  try {
    t.jellyfin.items = [...OTHER, ...COPPER.slice(0, 3), missing(2)];
    await t.rescan();
    const told = t.sonarr.changes().find((c) => c.path === '/api/v3/episode/monitor');
    assert.deepEqual(told?.body.episodeIds, [102]);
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
  // Sonarr's history names an episode by its id only
  const history = [
    missing(102, 5),
    { eventType: 'downloadFolderImported', date: new Date(Date.now() - 60000).toISOString(), episodeId: 102 },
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
  const sonarr = sonarrWith(lost, { history: THROUGH_SONARR });
  const t = await setup({ sonarr, jellyfin: { items: [...OTHER, ...sized, ...copy] } });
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
  const path = '/media/episodes/Far Meridian';
  const meridian = jf.series('s-meridian', 'Far Meridian', undefined, { tvdb: 900301, tmdb: 800301, path });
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

test("not in Sonarr any more: its log names the show's own folder, whatever that's called → the Seerr entry goes", async () => {
  for (const folder of ['Copper Lane', 'Copper Lane (2026) {tvdb-900201}', 'Copper - Lane (2026)']) {
    const show = { ...copper, Path: `/media/episodes/${folder}` };
    const log = [{ time: new Date().toISOString(), message: `Deleting folder /data/episodes/${folder}` }];
    const t = await setup({
      sonarr: (method, path) => {
        if (path.startsWith('/api/v3/series?tvdbId=')) return [200, []];
        if (path === '/api/v3/rootfolder') return [200, ROOTS];
        if (path.startsWith('/api/v3/log?')) return [200, { records: log }];
      },
      seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
      jellyfin: { items: [...OTHER, show, jf.season('s-copper-1', show, 1)] },
    });
    try {
      t.jellyfin.items = OTHER;
      await t.rescan();
      assert.deepEqual(
        t.seerr.changes().map((c) => c.path),
        ['/api/v1/media/66'],
        folder,
      );
    } finally {
      await t.stop();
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

test('a stop while it is looked at again, right before it goes: checked at the next start, not told as failed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  let rescans = 0;
  const radarr = (method, path, body) => {
    if (method === 'POST' && path === '/api/v3/command') rescans += 1;
    // The second rescan doesn't end before the stop
    return radarrWith(COMET, { rescan: rescans === 2 ? 'started' : 'completed' })(method, path, body);
  };
  const seerr = seerrWith('movie', 1001, { id: 55, requests: [] });
  try {
    const t = await setup({ radarr, seerr, jellyfin: { items: [...OTHER, REAL] }, dataDir: dir });
    t.jellyfin.items = [...OTHER];
    await t.app.library.refresh();
    await until(() => rescans === 2);
    await t.stop({ keep: true });
    assert.deepEqual([t.radarr.changes(), t.notes()], [[], []]);

    const t2 = await setup({ radarr, seerr, jellyfin: { items: [...OTHER] }, dataDir: dir });
    try {
      await t2.app.idle();
      assert.deepEqual(
        [t2.radarr.changes().map((c) => c.method), t2.notes().map((n) => n.title)],
        [['DELETE'], ['Glass Comet was deleted']],
      );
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
        { pending: [], queued: [], held: [], removals: undefined, heldToldAt: 0 },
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

test('the whole server restarted: a check waits for an app still starting, 10 minutes at most', async () => {
  const folders = [{ name: 'Movies', locations: ['/media/movies'] }];
  const item = record(REAL, folders);
  const pending = [{ id: 'movie:m-comet', kind: 'movie', key: 'm-comet', items: [item], at: Date.now() - 60000 }];
  const cutShort = { 'deletions.json': { pending } };
  // Deleted just before the restart: the first read of the library sees it
  const unseen = { 'library.json': { items: [...OTHER.map((i) => record(i, folders)), item], waiting: [] } };
  const seerr = seerrWith('movie', 1001, { id: 55, requests: [] });
  const starting = () => [503, {}];
  /**
   * Courierr started with that check in hand; `slow` ('radarr' or 'seerr') answers after `tries` waits. `before`: what
   * was removed until then.
   */
  const startWith = async (slow, tries, { kept = cutShort, startingMs = 600000 } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
    for (const [file, content] of Object.entries(kept)) writeFileSync(join(dir, file), JSON.stringify(content));
    let waits = 0;
    let before = 0;
    const t = await setup({
      radarr: radarrWith(COMET),
      seerr,
      jellyfin: { items: OTHER },
      dataDir: dir,
      start: false,
      cfg: { startingMs },
      sleep: async (ms) => {
        if (ms !== 30000 || ++waits !== tries) return;
        before = t.radarr.changes().length + t.seerr.changes().length;
        t[slow].route = answers;
      },
    });
    const answers = t[slow].route;
    t[slow].route = (method, path, ...more) =>
      path.startsWith('/api/v1/settings') ? answers(method, path, ...more) : starting();
    try {
      await t.app.start();
      await t.app.idle();
      return {
        waits,
        before,
        removed: [...t.radarr.changes(), ...t.seerr.changes()].map((c) => `${c.method} ${c.path.split('?')[0]}`),
        notes: t.notes().map((n) => n.message),
      };
    } finally {
      await t.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const everywhere = ['DELETE /api/v3/movie/7', 'DELETE /api/v1/media/55'];
  const radarr = await startWith('radarr', 3);
  assert.deepEqual([radarr.waits, radarr.removed], [3, everywhere]);
  assert.deepEqual(radarr.notes, ['Removed from Radarr, 2 GB freed. You can request it again.'], 'one message');
  const late = await startWith('seerr', 2);
  assert.deepEqual([late.waits, late.removed], [2, everywhere]);
  assert.equal(late.before, 0, 'nothing goes from Radarr before Seerr answers: another stop would leave its entry');
  assert.deepEqual(late.notes, radarr.notes);
  const first = await startWith('radarr', 3, { kept: unseen });
  assert.deepEqual([first.waits, first.removed, first.notes], [3, everywhere, radarr.notes]);
  const settled = await startWith('radarr', 3, { startingMs: 0 });
  assert.deepEqual([settled.waits, settled.removed], [0, []], 'long after a start: told at once');
  const never = await startWith('radarr', Infinity);
  assert.deepEqual([never.waits, never.removed], [20, []]);
  assert.equal(never.notes.length, 1);
  assert.match(never.notes[0], /^Nothing was removed: Courierr couldn't check Radarr/);
});

test('back in Jellyfin before the check is over, in the same place (with the same id): nothing removed', async () => {
  for (const [item, more, all = [item]] of [
    [REAL, { radarr: radarrWith(COMET) }],
    [copper, { sonarr: sonarrWith({ ...SHOW, statistics: {} }) }],
    // A season, then an episode, of a show that stays
    [COPPER[1], { sonarr: sonarrWith(SHOW) }, COPPER],
    [COPPER[2], { sonarr: sonarrWith(SHOW) }, COPPER],
  ]) {
    const there = [...OTHER, ...all];
    const t = await setup({
      ...more,
      jellyfin: { items: there },
      cfg: { settleMs: 30000 },
      sleep: async () => (t.jellyfin.items = there),
    });
    try {
      t.jellyfin.items = there.filter((i) => i !== item);
      await t.rescan();
      await t.app.idle();
      assert.match(t.logs.join('\n'), /Jellyfin has (it|them) again/, item.Name);
      assert.deepEqual([...t.radarr.changes(), ...t.sonarr.changes(), ...t.seerr.changes()], [], item.Name);
    } finally {
      await t.stop();
    }
  }
});

test('held ones just after a start: told at once, also after a kill; a confirmed one stays so, and is answered at once', async () => {
  const folders = [{ name: 'Movies', locations: ['/media/movies'] }];
  const film = record(REAL, folders);
  const entry = { id: 'movie:m-comet', kind: 'movie', key: 'm-comet', items: [film], at: Date.now() - 60000 };
  const isAsked = (t) => t.notes().filter((n) => n.tag === 'jellyfin_deleted_held').length;
  const lately = Array.from({ length: CAP }, () => Date.now() - 60000);
  /** Courierr started with `saved` as its deletions.json; `fn(t, waits())` looks at it, then it's stopped. */
  const startWith = async (saved, more, fn) => {
    const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
    writeFileSync(join(dir, 'deletions.json'), JSON.stringify(saved));
    let waits = 0;
    const opts = {
      radarr: radarrWith(COMET),
      seerr: () => [404, {}],
      jellyfin: { items: OTHER },
      dataDir: dir,
      cfg: { startingMs: 600000 },
      sleep: async (ms) => void (waits += ms === 30000),
      ...more,
    };
    try {
      for (const run of [1, 2]) {
        const t = await setup(opts);
        try {
          await t.app.idle();
          await fn(t, { run, waits: () => waits });
        } finally {
          await t.stop({ keep: true });
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  // Killed before it could ask: asked now, once
  const held = [{ ...entry, heldAt: Date.now() - 60000 }];
  await startWith({ held, removals: lately, heldToldAt: 0 }, {}, async (t, { run }) => {
    assert.deepEqual([t.app.deletions.heldList().length, isAsked(t)], [1, run === 1 ? 1 : 0]);
  });
  // From before 3.13 (it isn't said whether it was asked): not asked again
  await startWith({ held, removals: lately }, {}, async (t) => assert.equal(isAsked(t), 0));
  // Confirmed, then a stop: removed past the cap, not asked again
  await startWith({ pending: [{ ...entry, confirmed: true }], removals: lately }, {}, async (t, { run }) => {
    const gone = t.radarr.changes().filter((c) => c.method === 'DELETE').length;
    assert.deepEqual([gone, t.app.deletions.heldList().length, isAsked(t)], [run === 1 ? 1 : 0, 0, 0]);
  });
  // Confirmed on the page while Radarr is still starting: the page isn't kept waiting
  await startWith({ held }, { radarr: () => [503, {}] }, async (t, { run, waits }) => {
    if (run === 2) return;
    await t.app.deletions.confirm();
    assert.equal(waits(), 0);
    assert.match(t.notes().at(-1).message, /^Nothing was removed: Courierr couldn't check Radarr/);
  });
});

test('one check waiting for an app still starting keeps none of the held ones from being told', async () => {
  const films = Array.from({ length: CAP + 2 }, (_, i) => jf.movie(`f${i}`, `Film ${i}`, 2020, 5000 + i));
  const asked = [];
  const t = await setup({
    radarr: (method, path, body) => {
      const n = Number(/tmdbId=5(\d+)/.exec(path)?.[1] ?? /(?:movie\/|\?movieId=)(\d+)/.exec(path)?.[1]);
      const movie = { id: n, title: `Film ${n}`, year: 2020, tmdbId: 5000 + n, path: `/data/movies/Film ${n} (2020)` };
      return radarrWith({ ...movie, hasFile: true })(method, path, body);
    },
    sonarr: () => [503, {}],
    seerr: () => [404, {}],
    jellyfin: { items: [...OTHER, ...films, copper] },
    cfg: { startingMs: 600000 },
    sleep: async (ms) => {
      if (ms !== 30000) return;
      // (time for the others to finish)
      await new Promise((resolve) => setTimeout(resolve, asked.length ? 0 : 100));
      asked.push(t.notes().filter((n) => n.tag === 'jellyfin_deleted_held').length);
    },
  });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    await t.app.idle();
    assert.deepEqual(asked, [0, ...Array(19).fill(1)]);
  } finally {
    await t.stop();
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
    if (method === 'GET' && path.startsWith('/api/v3/history/movie')) return [200, [missing()]];
    if (method === 'GET' && path.startsWith('/api/v3/queue/details')) return [200, []];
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
    const confirm = t.app.page.api['POST /api/v1/deletions/confirm'];
    const answer = await confirm({ body: { ids: [held[0].id] }, user: 'admin' });
    assert.equal(deleted.length, CAP + 1, 'the confirmed one, past the cap');
    assert.equal(answer.held.length, 1);
    assert.deepEqual(answer.said, [t.notes().at(-1).message], 'the page says what happened');
    assert.equal(t.app.deletions.heldList().length, 1);
    t.app.deletions.dismiss();
    assert.equal(t.app.deletions.heldList().length, 0);
    assert.equal(deleted.length, CAP + 1, 'dismissed: nothing removed');
  } finally {
    await t.stop();
  }
});

test('held ones left there: a later burst is asked about again, one within the hour is not', async () => {
  const films = Array.from({ length: 24 }, (_, i) => jf.movie(`f${i}`, `Film ${i}`, 2020, 5000 + i));
  let clock = Date.now();
  const t = await setup({
    radarr: (method, path, body) => {
      const n = Number(/tmdbId=5(\d+)/.exec(path)?.[1] ?? /(?:movie\/|\?movieId=)(\d+)/.exec(path)?.[1]);
      const movie = { id: n, title: `Film ${n}`, year: 2020, tmdbId: 5000 + n, path: `/data/movies/Film ${n} (2020)` };
      const history = [{ ...missing(), date: new Date(clock).toISOString() }];
      return radarrWith({ ...movie, hasFile: true }, { history })(method, path, body);
    },
    jellyfin: { items: [...OTHER, ...films] },
    sleep: async () => {},
    now: () => clock,
  });
  const asked = () => t.notes().filter((n) => n.tag === 'jellyfin_deleted_held').length;
  /** The first `n` films that are still there go. */
  const goes = async (n) => {
    films.splice(0, n);
    t.jellyfin.items = [...OTHER, ...films];
    await t.rescan();
    return [t.app.deletions.heldList().length, asked()];
  };
  try {
    assert.deepEqual(await goes(CAP + 2), [2, 1]);
    clock += 30 * 60000;
    assert.deepEqual(await goes(2), [4, 1], 'the same burst');
    clock += 21 * 86400000;
    assert.deepEqual(await goes(CAP + 1), [5, 2], 'weeks later, the old ones still there');
  } finally {
    await t.stop();
  }
});

test('a root folder Courierr sees empty (a disk not mounted) is "can\'t tell": nothing removed', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'courierr-root-'));
  const roots = [{ path: empty, accessible: true }];
  const movie = { ...COMET, path: join(empty, 'Glass Comet (2024)') };
  const show = { ...SHOW, path: join(empty, 'Copper Lane (2026)') };
  const t = await setup({
    radarr: radarrWith(movie, { roots }),
    sonarr: sonarrWith(show, { roots }),
    seerr: seerrWith('movie', 1001, { id: 55 }),
    jellyfin: { items: [...OTHER, REAL, ...COPPER] },
  });
  try {
    // A movie, and the only season of a show that stays
    t.jellyfin.items = [...OTHER, copper];
    await t.rescan();
    assert.deepEqual([...t.radarr.changes(), ...t.sonarr.changes()], []);
    assert.equal(t.notes().length, 2);
    for (const { message } of t.notes()) assert.match(message, /is empty \(a disk not mounted\?\)/);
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
  const sized = [
    copper,
    jf.season('s-copper-1', copper, 1),
    jf.episode('e-copper-1', copper, 1, 1, 'One', { size: GB }),
    jf.episode('e-copper-2', copper, 1, 2, 'Two', { size: GB }),
  ];
  const removed = async (log, items, sonarr, left, logs = 'logs') => {
    mkdirSync(join(dir, logs), { recursive: true });
    writeFileSync(join(dir, logs, 'janitorr.log'), log.join('\n'));
    const t = await setup({
      sonarr,
      seerr: seerrWith('tv', 800201, { id: 66, requests: [] }),
      jellyfin: { items: [...OTHER, ...items] },
      cfg: { janitorrDir: dir },
    });
    try {
      t.jellyfin.items = [...OTHER, ...left];
      await t.rescan();
      return t.notes().map((n) => [n.title, n.message]);
    } finally {
      await t.stop();
      rmSync(join(dir, logs, 'janitorr.log'));
    }
  };
  try {
    // Its logs folder alone mounted, or its whole folder, in either layout
    for (const logs of ['.', 'logs', 'data/logs'])
      assert.deepEqual(
        await removed(COPPER_REMOVED(), sized, goneFromSonarr(), [], logs),
        [['Janitorr removed Copper Lane', 'Nobody watched it lately. 2 GB freed. You can request it again.']],
        logs,
      );
    assert.deepEqual(
      (await removed(COPPER_REMOVED(), sized, sonarrWith(SHOW), [copper]))[0][0],
      'Janitorr removed Copper Lane season 1',
    );
    assert.deepEqual((await removed(COPPER_REMOVED(2), sized, goneFromSonarr(), []))[0][0], 'Copper Lane was deleted');
    // One of its two seasons, then someone deleted the show
    const two = [...sized, jf.season('s-copper-2', copper, 2), jf.episode('e-copper-21', copper, 2, 1, 'Next')];
    assert.deepEqual((await removed(COPPER_REMOVED(), two, goneFromSonarr(), []))[0][0], 'Copper Lane was deleted');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
