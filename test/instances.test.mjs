// Every Radarr and Sonarr instance Seerr knows (here: the default one and a 4K one): deletions, the cap across them and
// across a restart, the track trimmer, the download cleanup, the page's status; one instance down never stops the
// others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, linkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CAP, deletions } from '../src/deletion.mjs';
import { fromSettings } from '../src/services.mjs';
import { trimmer } from '../src/tracks.mjs';
import { downloadCleanup } from '../src/downloads.mjs';
import { setup, jf, command, missing } from './fakes.mjs';

const ROOTS = [
  { path: '/data/movies', accessible: true },
  { path: '/data/movies-4k', accessible: true },
];
const HARBOR = {
  id: 7,
  title: 'The Quiet Harbor',
  year: 2021,
  tmdbId: 1001,
  imdbId: 'tt0000001',
  path: '/data/movies/The Quiet Harbor (2021)',
  sizeOnDisk: 2 * 2 ** 30,
  hasFile: true,
};
const HARBOR_4K = { ...HARBOR, id: 3, path: '/data/movies-4k/The Quiet Harbor (2021)', sizeOnDisk: 8 * 2 ** 30 };

/**
 * One Radarr instance with movies (`stillHas`: the ids that keep their file after the rescan; `history`: that they went
 * from the disk); its DELETEs in `deleted`.
 */
function radarrOf(movies, { stillHas = [], history = [missing()], down = false } = {}) {
  const deleted = [];
  const route = (method, path, body) => {
    if (down) return [503, {}];
    if (path === '/api/v3/command' || path === '/api/v3/command/42') return command(method, path, body);
    const byTmdb = /tmdbId=(\d+)/.exec(path);
    if (method === 'GET' && byTmdb) return [200, movies.filter((m) => String(m.tmdbId) === byTmdb[1])];
    const byId = /^\/api\/v3\/movie\/(\d+)/.exec(path);
    if (method === 'GET' && byId)
      return [200, { ...movies.find((m) => String(m.id) === byId[1]), hasFile: stillHas.includes(Number(byId[1])) }];
    if (method === 'DELETE' && byId) return (deleted.push(Number(byId[1])), [200, {}]);
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/history/movie')) return [200, [...history]];
    if (method === 'GET' && path.startsWith('/api/v3/queue/details')) return [200, []];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: [] }];
  };
  return Object.assign(route, { deleted });
}
const seerrFor = (tmdb) => {
  const route = (method, path) => {
    if (method === 'GET' && path === `/api/v1/movie/${tmdb}`)
      return [200, { id: tmdb, mediaInfo: { id: 55, requests: [] } }];
    if (method === 'DELETE' && path === '/api/v1/media/55') return (route.cleared.push(path), [204]);
  };
  return Object.assign(route, { cleared: [] });
};
const ITEM = jf.movie('m-harbor', 'The Quiet Harbor', 2021, 1001);
const OTHER = [jf.movie('m-other', 'Northbound Lights', 2019, 5)];

test("Seerr's servers → every instance, the default non-4K one first, named as in Seerr only when there's more than one", () => {
  const s = fromSettings({
    radarr: [
      { id: 4, name: 'Radarr 4K', hostname: 'radarr4k', port: 7879, apiKey: 'x', is4k: true, isDefault: true },
      { id: 2, name: 'Radarr', hostname: 'radarr', port: 7878, apiKey: 'r', is4k: false, isDefault: true },
    ],
    sonarr: [{ id: 0, name: 'Main', hostname: 'sonarr', port: 8989, apiKey: 's', isDefault: true }],
    jellyfin: null,
  });
  assert.deepEqual(
    s.radarrs.map((r) => [r.name, r.base, r.is4k, r.ref]),
    [
      ['Radarr', 'http://radarr:7878', false, '2'],
      ['Radarr 4K', 'http://radarr4k:7879', true, '4'],
    ],
  );
  assert.equal(s.radarr.base, 'http://radarr:7878', 'the default one alone, as before');
  assert.deepEqual(
    s.sonarrs.map((r) => r.name),
    ['Sonarr'],
    'one instance: just "Sonarr"',
  );
});

test('deleted in Jellyfin, gone from both instances → removed from Radarr and Radarr 4K, its Seerr entry cleared', async () => {
  const radarr = radarrOf([HARBOR]);
  const radarr4k = radarrOf([HARBOR_4K]);
  const seerr = seerrFor(1001);
  const t = await setup({ radarr, radarr4k, seerr, jellyfin: { items: [...OTHER, ITEM] }, sleep: async () => {} });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual([radarr.deleted, radarr4k.deleted], [[7], [3]]);
    assert.equal(t.radarr4k.changes()[0].key, 'radarr4k-key', "the 4K instance's own key");
    assert.equal(seerr.cleared.length, 1);
    assert.equal(t.notes()[0].message, 'Removed from Radarr and Radarr 4K, 10 GB freed. You can request it again.');
  } finally {
    await t.stop();
  }
});

test('the 4K instance still has its file → removed from Radarr only, kept in Radarr 4K, the Seerr entry stays', async () => {
  const radarr = radarrOf([HARBOR]);
  const radarr4k = radarrOf([HARBOR_4K], { stillHas: [3] });
  const seerr = seerrFor(1001);
  const t = await setup({ radarr, radarr4k, seerr, jellyfin: { items: [...OTHER, ITEM] }, sleep: async () => {} });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual([radarr.deleted, radarr4k.deleted], [[7], []]);
    assert.deepEqual(seerr.cleared, []);
    assert.equal(
      t.notes()[0].message,
      'Removed from Radarr, 2 GB freed. Radarr 4K still has its file, so it stays there.',
    );
    assert.match(
      t.logs.join('\n'),
      /The Quiet Harbor \(2021\) deleted in Jellyfin: removed from Radarr \(2 GB\), kept in Radarr 4K \(Radarr 4K still has its file \(after a rescan\)\), its request stays \(Radarr 4K still has it\)/,
    );
  } finally {
    await t.stop();
  }
});

test('the 4K instance still waits for its own copy → removed from Radarr only, the Seerr entry stays', async () => {
  const radarr = radarrOf([HARBOR]);
  const radarr4k = radarrOf([{ ...HARBOR_4K, hasFile: false, sizeOnDisk: 0 }], { history: [] });
  const seerr = seerrFor(1001);
  const t = await setup({ radarr, radarr4k, seerr, jellyfin: { items: [...OTHER, ITEM] }, sleep: async () => {} });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual([radarr.deleted, radarr4k.deleted, seerr.cleared], [[7], [], []]);
    assert.equal(
      t.notes()[0].message,
      'Removed from Radarr, 2 GB freed. Radarr 4K had no file of it, so it stays there.',
    );
  } finally {
    await t.stop();
  }
});

test("one instance down → can't tell: nothing removed anywhere, a red message", async () => {
  const radarr = radarrOf([HARBOR]);
  const t = await setup({
    radarr,
    radarr4k: radarrOf([], { down: true }),
    seerr: seerrFor(1001),
    jellyfin: { items: [...OTHER, ITEM] },
    sleep: async () => {},
  });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual(radarr.deleted, []);
    assert.equal(
      t.notes()[0].message,
      "Nothing was removed: Courierr couldn't check Radarr (Radarr 4K GET /api/v3/movie: 503).",
    );
  } finally {
    await t.stop();
  }
});

test(`the cap counts every instance's removals together, and survives a restart`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  // 3 movies in both instances: 6 removals, past the cap of 5
  const movies = Array.from({ length: 3 }, (_, i) => ({
    id: 100 + i,
    title: `Paper Lantern ${i}`,
    year: 2020,
    tmdbId: 5000 + i,
    path: `/data/movies/Paper Lantern ${i} (2020)`,
    sizeOnDisk: 1e9,
  }));
  const radarr = radarrOf(movies);
  const radarr4k = radarrOf(movies.map((m) => ({ ...m, id: m.id + 50 })));
  const items = movies.map((m, i) => jf.movie(`m${i}`, m.title, 2020, m.tmdbId));
  try {
    const t = await setup({
      radarr,
      radarr4k,
      seerr: () => [404, {}],
      jellyfin: { items: [...OTHER, ...items] },
      sleep: async () => {},
      dataDir: dir,
    });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.equal(
        radarr.deleted.length + radarr4k.deleted.length,
        4,
        'two movies from both instances; the third would pass the cap',
      );
      assert.equal(radarr.deleted.length, radarr4k.deleted.length, 'never one instance without the other');
      assert.equal(t.app.deletions.heldList().length, 1);
    } finally {
      await t.stop({ keep: true });
    }
    assert.equal(
      JSON.parse(readFileSync(join(dir, 'deletions.json'), 'utf8')).removals.length,
      4,
      'the removals of the last hour are kept',
    );

    // A restart: one more movie gone needs 2 removals, 4 already counted → held, not removed
    const more = {
      id: 200,
      title: 'Salt Road',
      year: 2018,
      tmdbId: 6000,
      path: '/data/movies/Salt Road (2018)',
      sizeOnDisk: 1e9,
    };
    const r2 = radarrOf([more]);
    const r2k = radarrOf([{ ...more, id: 201 }]);
    const t2 = await setup({
      radarr: r2,
      radarr4k: r2k,
      seerr: () => [404, {}],
      jellyfin: { items: [...OTHER, jf.movie('m-salt', 'Salt Road', 2018, 6000)] },
      sleep: async () => {},
      dataDir: dir,
    });
    try {
      t2.jellyfin.items = [...OTHER];
      await t2.rescan();
      assert.deepEqual([r2.deleted, r2k.deleted], [[], []], 'the count went on after the restart');
      assert.equal(t2.app.deletions.heldList().length, 2, 'held, with the one held before');
    } finally {
      await t2.stop({ keep: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the count kept in the file: only the last hour, a bad value ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  const file = join(dir, 'deletions.json');
  const t0 = 1_800_000_000_000;
  try {
    writeFileSync(file, JSON.stringify({ removals: [t0 - 2 * 3600000, t0 - 600000, t0 - 60000, 'x'] }));
    const d = deletions({
      radarrs: () => [],
      sonarrs: () => [],
      seerr: null,
      library: null,
      notify: async () => {},
      event: () => {},
      log: () => {},
      now: () => t0,
      file,
    });
    d.dismiss();
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).removals, [t0 - 600000, t0 - 60000]);
    assert.ok(CAP > 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fake instance (get/post), named. */
const instance = (name, routes) => {
  const posts = [];
  return {
    name,
    posts,
    get: async (path) => {
      const r = routes(path);
      if (r instanceof Error) throw r;
      return r;
    },
    post: async (path, body) => posts.push(body),
  };
};

test('tracks: every instance’s files; the original language from the instance that has it, Bazarr’s profile by IMDb id for the 4K one, its rescan there; one instance down skips only its files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    for (const d of ['hd', 'uhd']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'hd', 'a.mkv'), 'x');
    writeFileSync(join(dir, 'uhd', 'a.mkv'), 'xx');
    const movie = (id, folder, lang) => ({
      id,
      title: 'The Quiet Harbor',
      year: 2021,
      imdbId: 'tt0000001',
      tmdbId: 1001,
      originalLanguage: { name: lang },
      movieFile: { path: join(dir, folder, 'a.mkv'), size: 1 },
    });
    const hd = instance('Radarr', (p) => (p === '/api/v3/movie' ? [movie(7, 'hd', 'English')] : []));
    const uhd = instance('Radarr 4K', (p) => (p === '/api/v3/movie' ? [movie(3, 'uhd', 'Korean')] : []));
    const sonarr = instance('Sonarr', () => new Error("Sonarr doesn't answer"));
    const probes = [];
    const run = async (cmd, args) => {
      const file = args.at(-1);
      if (args.includes('-show_streams')) {
        probes.push(file);
        return {
          status: 0,
          stdout: JSON.stringify({
            format: { duration: '10' },
            streams: [
              { index: 0, codec_type: 'video', codec_name: 'h264' },
              { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'kor' } },
              { index: 2, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'rus' } },
            ],
          }),
        };
      }
      return { status: 1, stderr: 'not here' };
    };
    const LIST = [
      { name: 'English', code2: 'en', code3: 'eng' },
      { name: 'Korean', code2: 'ko', code3: 'kor' },
      { name: 'Russian', code2: 'ru', code3: 'rus' },
    ];
    // Bazarr follows the default Radarr: movie 7 has profile 1; the 4K one's id 3 is another movie in Bazarr (profile
    // 2)
    const bazarr = {
      profiles: async () => [
        { profileId: 1, items: [{ language: 'en' }] },
        { profileId: 2, items: [] },
      ],
      languages: async () => LIST,
      assigned: async () => ({
        series: [],
        movies: [
          { id: 7, ref: 'tt0000001', profile: 1 },
          { id: 3, ref: 'tt0000002', profile: 2 },
        ],
      }),
    };
    const logs = [];
    const t = trimmer({
      radarrs: () => [hd, uhd],
      sonarrs: () => [sonarr],
      jellyfin: { get: async () => [], post: async () => {} },
      bazarr,
      notify: async () => {},
      log: (l) => logs.push(l),
      file: join(dir, 'tracks.json'),
      run,
      pauseMs: 0,
      sleep: async () => {},
    });
    await t.pass();
    assert.deepEqual(
      probes.sort(),
      [join(dir, 'hd', 'a.mkv'), join(dir, 'uhd', 'a.mkv')].sort(),
      'both instances’ files, the 4K one with the profile found by IMDb id',
    );
    const plan4k = await t.plan({
      kind: 'movie',
      id: 3,
      imdb: 'tt0000001',
      primary: false,
      path: join(dir, 'uhd', 'a.mkv'),
      original: 'Korean',
    });
    assert.deepEqual(
      [plan4k.wanted, plan4k.original, plan4k.keep],
      [['eng'], 'kor', [0, 1]],
      'Korean original kept, the Russian dub goes',
    );
    assert.match(t.status().problem, /Sonarr couldn't be read/);
    assert.match(logs.join('\n'), /languages: Sonarr couldn't be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('downloads: a torrent in either instance’s folder is the arrs’, imported into either library; the instance named; one instance down → nothing told, the imported still removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    for (const d of ['dl/radarr', 'dl/radarr4k', 'dl/manual', 'movies', 'movies4k'])
      mkdirSync(join(dir, d), { recursive: true });
    const put = (rel, link) => (
      writeFileSync(join(dir, rel), 'video'),
      link && linkSync(join(dir, rel), join(dir, link))
    );
    put('dl/radarr/Harbor.1080p.mkv', 'movies/harbor.mkv');
    put('dl/radarr4k/Harbor.2160p.mkv', 'movies4k/harbor.mkv');
    put('dl/radarr4k/Lantern.2160p.mkv');
    put('dl/manual/Home.Video.mkv');
    const old = Date.now() - 3 * 86400000;
    const torrent = (id, folder, name) => ({
      id,
      name,
      folder: join(dir, folder),
      files: [{ name }],
      complete: true,
      active: false,
      done: old,
      size: 5,
    });
    const torrents = [
      torrent('a', 'dl/radarr', 'Harbor.1080p.mkv'),
      torrent('b', 'dl/radarr4k', 'Harbor.2160p.mkv'),
      torrent('c', 'dl/radarr4k', 'Lantern.2160p.mkv'),
      torrent('d', 'dl/manual', 'Home.Video.mkv'),
    ];
    const removed = [];
    const dc = {
      type: 'transmission',
      name: 'Transmission',
      torrents: async () => torrents,
      remove: async (id) => removed.push(id),
      categoryFolder: async () => '',
    };
    const arr = (name, dl, lib, { down = false } = {}) =>
      instance(name, (p) => {
        if (down) return new Error(`${name} doesn't answer`);
        if (p === '/api/v3/downloadclient')
          return [
            {
              implementation: 'Transmission',
              enable: true,
              fields: [{ name: 'movieDirectory', value: join(dir, dl) }],
            },
          ];
        if (p === '/api/v3/movie')
          return [{ id: 1, title: 'The Quiet Harbor', movieFile: { path: join(dir, lib, 'harbor.mkv'), size: 5 } }];
        return [];
      });
    const notes = [];
    let list = [arr('Radarr', 'dl/radarr', 'movies'), arr('Radarr 4K', 'dl/radarr4k', 'movies4k')];
    const d = downloadCleanup({
      client: () => dc,
      radarrs: () => list,
      sonarrs: () => [],
      notify: async (n) => notes.push(n),
      log: () => {},
    });
    await d.run();
    assert.deepEqual(removed.sort(), ['a', 'b'], 'imported into either library');
    const seen = Object.fromEntries(d.decisions().torrents.map((x) => [x.name, x]));
    assert.equal(seen['Lantern.2160p.mkv'].instance, 'Radarr 4K');
    assert.equal(seen['Lantern.2160p.mkv'].action, 'report');
    assert.equal(seen['Home.Video.mkv'].outside, true, 'in no instance’s folder: added by hand');
    assert.equal(notes.length, 1);
    assert.match(notes[0].message, /• Home\.Video\.mkv \(.*\): added by hand/);
    assert.match(notes[0].message, /• Lantern\.2160p\.mkv \(.*\): not in the library/);

    // The 4K instance down: the 1080p import still removed, nothing told
    removed.length = 0;
    notes.length = 0;
    torrents.push(torrent('e', 'dl/radarr', 'Harbor.1080p.mkv'));
    torrents.splice(0, 2);
    list = [arr('Radarr', 'dl/radarr', 'movies'), arr('Radarr 4K', 'dl/radarr4k', 'movies4k', { down: true })];
    const d2 = downloadCleanup({
      client: () => dc,
      radarrs: () => list,
      sonarrs: () => [],
      notify: async (n) => notes.push(n),
      log: () => {},
    });
    await d2.run();
    assert.deepEqual(removed, ['e']);
    assert.deepEqual(notes, []);
    assert.match(d2.status().problem, /Radarr 4K couldn't be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('System → Status: each instance its own row; one down shows only that one failing', async () => {
  const t = await setup({
    port: 0,
    radarr: (m, p) => (p === '/api/v3/system/status' ? [200, { version: '6.0' }] : undefined),
    radarr4k: () => [503, {}],
  });
  try {
    const r = await fetch(`http://127.0.0.1:${t.app.page.port()}/api/v1/status`, {
      headers: { 'X-Api-Key': t.store.apiKey() },
    });
    const list = (await r.json()).connections;
    assert.deepEqual(
      list.filter((c) => /^Radarr/.test(c.name)).map((c) => [c.name, c.ok, c.fromSeerr]),
      [
        ['Radarr', true, true],
        ['Radarr 4K', false, true],
      ],
    );
    assert.deepEqual(
      list.filter((c) => /^Sonarr/.test(c.name)).map((c) => c.name),
      ['Sonarr'],
      'one Sonarr: just "Sonarr"',
    );
  } finally {
    await t.stop();
  }
});

test('downloads: one not imported because the library has it as good or better is removed, once that copy is seen on the disk; any other is told with the reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    for (const d of ['dl/sonarr', 'dl/radarr', 'shows', 'movies']) mkdirSync(join(dir, d), { recursive: true });
    const put = (rel) => (writeFileSync(join(dir, rel), 'video'), join(dir, rel));
    const files = { sonarr: {}, radarr: {} };
    const torrents = [];
    /** A download of some videos, and what the arr says of each: { series | movie, episodes, rejections }. */
    const got = (id, arr, name, items, more = {}) => {
      const kept = items.map((item, n) => ({
        ...item,
        path: put(`dl/${arr}/${name}.${n + 1}.mkv`),
        rejections: (item.no ?? []).map((reason) => ({ reason, type: 'permanent' })),
      }));
      files[arr][id.toUpperCase()] = kept;
      torrents.push({
        id,
        name,
        folder: join(dir, 'dl', arr),
        files: kept.map((_, n) => ({ name: `${name}.${n + 1}.mkv` })),
        complete: true,
        active: false,
        done: Date.now() - 3 * 86400000,
        size: 5e9,
        ...more,
      });
    };
    const LOWER = 'Not an upgrade for existing episode file(s). Existing quality: WEBDL-1080p. New Quality WEBDL-720p.';
    const lights = (n, no, file = n) => ({
      series: { title: 'Harbor Lights' },
      seasonNumber: 2,
      episodes: n ? [{ episodeNumber: n, episodeFileId: file }] : [],
      no,
    });
    const film = (id, title, no) => ({ movie: { id, title, year: 2024 }, no });
    got('aa', 'sonarr', 'Lights.S02.720p', [
      lights(1, [LOWER]),
      lights(2, [
        LOWER,
        'Not a Custom Format upgrade for existing episode file(s). New: [] (0) do not improve on Existing: [] (0)',
      ]),
    ]);
    got('ab', 'sonarr', 'Lights.S02.seeding', [lights(1, [LOWER])], { active: true });
    got('ac', 'sonarr', 'Lights.S02E03.gone', [lights(3, [LOWER])]);
    got('ad', 'sonarr', 'Lights.S02.mixed', [
      lights(1, [LOWER]),
      lights(4, ['Episode has a TBA title and recently aired'], 0),
    ]);
    got('ae', 'sonarr', 'Lights.S02.odd', [lights(0, ['Unable to parse file']), lights(0, ['Unable to parse file'])]);
    got('ba', 'radarr', 'Orchard.720p', [
      film(1, 'The Glass Orchard', [
        'Not an upgrade for existing movie file. Existing quality: Bluray-1080p. New Quality WEBDL-720p.',
      ]),
    ]);
    got('bb', 'radarr', 'Whatever.720p', [{ no: ['Unknown Movie'] }]);
    const library = { 1: put('shows/1.mkv'), 2: put('shows/2.mkv'), 3: join(dir, 'shows/3.mkv') };
    const orchard = put('movies/orchard.mkv');
    let broken = false;
    const asks = [];
    const arr = (name, key, field) =>
      instance(name, (path) => {
        const u = new URL(path, 'http://x');
        if (u.pathname === '/api/v3/downloadclient')
          return [
            {
              implementation: 'Transmission',
              enable: true,
              fields: [{ name: `${field}Directory`, value: join(dir, 'dl', key) }],
            },
          ];
        if (u.pathname === '/api/v3/manualimport')
          return (
            asks.push(u.searchParams.get('downloadId')),
            broken
              ? new Error(`${name} GET /api/v3/manualimport: 500`)
              : (files[key][u.searchParams.get('downloadId')] ?? [])
          );
        if (u.pathname === '/api/v3/history')
          return {
            records: files[key][u.searchParams.get('downloadId')]
              ? [{ eventType: 'grabbed', episodeId: 1, data: { releaseSource: 'Rss' } }]
              : [],
          };
        if (u.pathname === '/api/v3/episodefile')
          return u.searchParams.getAll('episodeFileIds').map((id) => ({ id: Number(id), path: library[id] }));
        if (u.pathname === '/api/v3/moviefile')
          return u.searchParams.get('movieId') === '1' ? [{ id: 9, path: orchard }] : [];
        return [];
      });
    const run = (list) => {
      const out = { removed: [], notes: [], journal: [], logs: [] };
      const dc = {
        type: 'transmission',
        name: 'Transmission',
        torrents: async () => list,
        remove: async (id) => out.removed.push(id),
        categoryFolder: async () => '',
      };
      out.job = downloadCleanup({
        client: () => dc,
        radarrs: () => [arr('Radarr', 'radarr', 'movie')],
        sonarrs: () => [arr('Sonarr', 'sonarr', 'tv')],
        notify: async (n) => out.notes.push(n),
        log: (l) => out.logs.push(l),
        journal: { add: (e) => out.journal.push(e.text) },
      });
      return out;
    };
    const all = run(torrents);
    await all.job.run();
    assert.deepEqual(all.removed, ['aa', 'ba']);
    assert.deepEqual(all.journal.slice(0, 2), [
      "Harbor Lights season 2: a download that wasn't needed removed from Transmission, the library has it in the same or better quality (4.7 GB)",
      "The Glass Orchard (2024): a download that wasn't needed removed from Transmission, the library has it in the same or better quality (4.7 GB)",
    ]);
    assert.equal(all.notes.length, 1);
    assert.equal(all.notes[0].title, '4 downloads were never imported');
    assert.deepEqual(all.notes[0].message.split('\n'), [
      "• Harbor Lights S2E3 (4.7 GB): Sonarr says the library has it as good or better, but that copy isn't on the disk",
      '• Harbor Lights season 2 (4.7 GB): Sonarr says: "Episode has a TBA title and recently aired"',
      "• Harbor Lights season 2 (4.7 GB): Sonarr couldn't match its files to episodes",
      "• Whatever.720p (4.7 GB): Radarr couldn't tell which movie it is",
      'Import them in Radarr or Sonarr, or remove them from Transmission.',
    ]);
    const seen = Object.fromEntries(all.job.decisions().torrents.map((x) => [x.name, `${x.action}: ${x.why}`]));
    assert.equal(seen['Lights.S02.seeding'], 'keep: the library has it in the same or better quality, still seeding');
    assert.equal(seen['Lights.S02.odd'], "report: Sonarr couldn't match its files to episodes.");

    // Not asked again every round, but always right before a removal: it stops seeding, and the better copy is gone by
    // then
    const seeding = torrents.find((t) => t.id === 'ab');
    const later = run([seeding]);
    asks.length = 0;
    await later.job.run();
    await later.job.run();
    assert.equal(asks.length, 1);
    seeding.active = false;
    files.sonarr.AB[0].rejections = [];
    await later.job.run();
    assert.equal(asks.length, 2);
    assert.deepEqual(later.removed, []);
    assert.deepEqual(
      later.notes.map((n) => [n.title, n.message]),
      [
        [
          'Harbor Lights S2E1 was never imported',
          'Not in the library, finished 3 days ago. Import it in Sonarr, or remove it from Transmission.',
        ],
      ],
    );

    // One alone, in full; the arr failing to say why: asked once more, then told without; never removed
    const odd = run(torrents.filter((t) => t.id === 'ae'));
    await odd.job.run();
    assert.deepEqual(
      odd.notes.map((n) => [n.title, n.message]),
      [
        [
          'Harbor Lights season 2 was never imported',
          "Sonarr couldn't match its files to episodes. Import it by hand in Sonarr, or remove it from Transmission.",
        ],
      ],
    );
    broken = true;
    const failing = run(torrents.filter((t) => t.id === 'aa'));
    await failing.job.run();
    assert.deepEqual(failing.notes, []);
    await failing.job.run();
    assert.deepEqual(
      [failing.removed, failing.notes.map((n) => [n.title, n.message])],
      [
        [],
        [
          [
            'Lights.S02.720p was never imported',
            "Sonarr didn't say why. Import it by hand in Sonarr, or remove it from Transmission.",
          ],
        ],
      ],
    );

    // Two torrents with the same file: neither goes
    broken = false;
    const twin = { ...torrents[0], id: 'af' };
    files.sonarr.AF = files.sonarr.AA;
    const shared = run([torrents[0], twin]);
    await shared.job.run();
    assert.deepEqual([shared.removed, shared.notes], [[], []]);
    assert.match(shared.job.decisions().torrents[0].why, /another torrent shares its files/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('downloads: one the library has as good or better stays, and is told, at any doubt that all of it is there', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    const put = (rel) => (
      mkdirSync(join(dir, rel, '..'), { recursive: true }),
      writeFileSync(join(dir, rel), 'video'),
      join(dir, rel)
    );
    const LOWER = 'Not an upgrade for existing episode file(s). Existing quality: WEBDL-1080p. New Quality WEBDL-720p.';
    const LOWER_MOVIE =
      'Not an upgrade for existing movie file. Existing quality: Bluray-1080p. New Quality WEBDL-720p.';
    const GB = 1e9;
    const ep = (n, no = [LOWER], file = n) => ({
      series: { id: 5, title: 'Harbor Lights' },
      seasonNumber: 1,
      episodes: [].concat(n).map((e, k) => ({ episodeNumber: e, episodeFileId: [].concat(file)[k] })),
      no,
    });
    const film = (no = [LOWER_MOVIE], id = 1, title = 'Ember Tide') => ({ movie: { id, title, year: 2019 }, no });
    /**
     * One download, 3 days old: files { name: [size, what the arr says of it (none: it leaves it out)] }. arrs: [{
     * name, source (how it grabbed it; null: it didn't), says (instead of the files' own; an Error: its answer),
     * brought (the episodes its history says it imported), down }]. linked: the files in the library already.
     */
    const run = async (files, { arrs = [{}], linked = [], active = false, meanwhile = null } = {}) => {
      const out = { removed: [], notes: [] };
      const kind = Object.values(files).some(([, i]) => i?.movie) ? 'movie' : 'tv';
      const folder = join(dir, 'dl');
      const torrent = {
        id: 'aa',
        name: 'Some.Release',
        folder,
        files: Object.entries(files).map(([name, [size]]) => ({ name, size })),
        complete: true,
        active,
        done: Date.now() - 3 * 86400000,
        size: 5 * GB,
      };
      const items = Object.entries(files)
        .filter(([, [, i]]) => i)
        .map(([name, [, i]]) => ({ ...i, path: join(folder, name), rejections: i.no.map((reason) => ({ reason })) }));
      const shelf = {};
      rmSync(join(dir, 'shows'), { recursive: true, force: true });
      for (const name of Object.keys(files)) {
        put(join('dl', name));
        if (!linked.includes(name)) continue;
        const id = files[name][1].episodes[0].episodeFileId;
        mkdirSync(join(dir, 'shows'), { recursive: true });
        linkSync(join(folder, name), (shelf[id] = join(dir, `shows/${id}.mkv`)));
      }
      const list = arrs.map(
        ({ name = kind === 'movie' ? 'Radarr' : 'Sonarr', source = 'Rss', down = false, says = items, brought = [] }) =>
          instance(name, (path) => {
            const u = new URL(path, 'http://x');
            if (down) return new Error(`${name} doesn't answer`);
            if (u.pathname === '/api/v3/downloadclient')
              return [
                { implementation: 'Transmission', enable: true, fields: [{ name: `${kind}Directory`, value: folder }] },
              ];
            if (u.pathname === '/api/v3/manualimport') return says;
            if (u.pathname === '/api/v3/history')
              return {
                records: [
                  ...(source
                    ? [1, 2].map((e) => ({ eventType: 'grabbed', episodeId: e, data: { releaseSource: source } }))
                    : []),
                  ...brought.map((e) => ({ eventType: 'downloadFolderImported', episodeId: e, data: {} })),
                ],
              };
            if (u.pathname === '/api/v3/series') return [{ id: 5 }];
            if (u.pathname === '/api/v3/episodefile' && u.searchParams.has('seriesId'))
              return Object.entries(shelf).map(([id, path]) => ({ id: Number(id), path }));
            if (u.pathname === '/api/v3/episodefile')
              return u.searchParams
                .getAll('episodeFileIds')
                .map((id) => ({ id: Number(id), path: shelf[id] ?? put(`shows/${id}.mkv`) }));
            if (u.pathname === '/api/v3/moviefile')
              return [{ id: 9, path: put(`movies/${u.searchParams.get('movieId')}.mkv`) }];
            return [];
          }),
      );
      let asked = 0;
      const torrents = async () => (asked++ && meanwhile ? meanwhile(torrent) : [torrent]);
      const dc = {
        type: 'transmission',
        name: 'Transmission',
        torrents,
        remove: async (id) => out.removed.push(id),
        categoryFolder: async () => '',
      };
      const job = downloadCleanup({
        client: () => dc,
        radarrs: () => (kind === 'movie' ? list : []),
        sonarrs: () => (kind === 'tv' ? list : []),
        notify: async (n) => out.notes.push(`${n.title}. ${n.message}`),
        log: () => {},
      });
      await job.run();
      const [{ action, why }] = job.decisions().torrents;
      return out.removed.length
        ? 'removed'
        : (out.notes[0]?.replace(/ (Import it |Not in the library, f).*$/, '') ?? `${action}: ${why}`);
    };
    const check = async (expected, files, more) => assert.equal(await run(files, more), expected);

    // Everything accounted for: goes, with a sample and the like
    const one = { 'Lights.S01/Lights.S01E01.mkv': [GB, ep(1)] };
    const E1 = Object.keys(one)[0];
    await check('removed', {
      ...one,
      'Lights.S01/Lights.S01E02.mkv': [GB, ep(2)],
      'Lights.S01/Sample/sample.mkv': [3e7, ep(1, ['Sample'])],
      'Lights.S01/info.nfo': [1e4],
    });
    // Two episodes in a file, one file in the library too
    await check('removed', { 'Lights.S01E01E02.mkv': [GB, ep([1, 2], [LOWER], [7, 7])] });
    // Imported at first, then replaced by a better one while it was seeding. Only imported (a copy, not a link, or the
    // library's replaced by a worse one since): stays, and that's no news
    const WAS = 'Episode file already imported at 12/20/2026 10:00:00';
    await check('removed', { [E1]: [GB, ep(1, [WAS, LOWER])] });
    await check('removed', { [E1]: [GB, ep(1, [WAS, LOWER])] }, { arrs: [{ source: 'InteractiveSearch' }] });
    const before = 'keep: imported before, no longer linked to the library';
    await check(before, { [E1]: [GB, ep(1, [WAS])] });
    await check(before, { [E1]: [GB, ep(1, [WAS])], 'Lights.S01/Lights.S01E02.mkv': [GB, ep(2, [WAS, LOWER])] });
    // Sonarr restarted since: it has forgotten the files, but not that it imported them all. Not all: told
    await check(before, one, { arrs: [{ says: [], brought: [1, 2] }] });
    await check(before, one, { arrs: [{ says: new Error('Sonarr GET /api/v3/manualimport: 500'), brought: [1, 2] }] });
    await check('Some.Release was never imported.', one, { arrs: [{ says: [], brought: [1] }] });

    // Several movies that Radarr takes for the one it was grabbed for; two files for an episode
    await check('Ember Tide (2019) was never imported. Radarr took several of its files for the same movie.', {
      'Tide/One.mkv': [GB, film()],
      'Tide/Two.mkv': [GB, film()],
      'Tide/Three.mkv': [GB, film()],
    });
    await check('Harbor Lights S1E1 was never imported. Sonarr took several of its files for the same episode.', {
      'Lights/a.mkv': [GB, ep(1)],
      'Lights/b.mkv': [GB, ep(1)],
    });
    // Two episodes in a file: Sonarr stops at the first it has better
    await check(
      'Harbor Lights season 1 was never imported. Sonarr compared only one of the episodes in a file that has several.',
      { 'Lights.S01E01E02.mkv': [GB, ep([1, 2], [LOWER], [7, 8])] },
    );
    await check(
      'Harbor Lights season 1 was never imported. Sonarr compared only one of the episodes in a file that has several.',
      { 'Lights.S01E01E02.mkv': [GB, ep([1, 2], [LOWER], [7, 0])] },
    );
    // A file Sonarr has nothing to say about: a video, or anything big, in one file or in parts
    const partly = "Harbor Lights S1E1 was never imported. Sonarr didn't look at all of its files.";
    const loose = "Harbor Lights S1E1 was never imported. Some of its files aren't in the library.";
    for (const name of [
      'Lights.S01E02.The.Interview.mkv',
      'Lights.S01E02.Trailer.Harbor.mkv',
      'Lights.1x02.Extras.mkv',
      '05 - The Interview.mkv',
      'The.Sample.mkv',
      'Lights.S01E02.mpg',
      'Lights.disc2.iso',
    ])
      await check(partly, { ...one, [`Lights.S01/${name}`]: [GB] });
    for (const name of ['Lights.S01E02.bin', 'Extras/Lights.S00E01.mkv'])
      await check(loose, { ...one, [`Lights.S01/${name}`]: [GB] });
    await check(loose.replace('S1E1', 'season 1'), {
      ...one,
      'Lights.S01/Lights.S01E02.bin': [4e7, ep(2, ['Invalid season or episode'])],
    });
    await check('removed', {
      'Lights.S01/Lights.S01E01.mkv': [9 * GB, ep(1)],
      'Lights.S01/Sample/lights-sample.mkv': [8e7],
    });
    await check(loose, { ...one, 'Lights.S01/e2.rar': [4e7], 'Lights.S01/e2.r00': [4e7] });
    // A show with such a word in its name, a small season packed with a big one: imported or not
    const park = {
      'Park/Trailer.Harbor.S08/Trailer.Harbor.S08E01.mkv': [GB, ep(1)],
      'Park/Trailer.Harbor.S01/Trailer.Harbor.S01E01.avi': [
        1.7e8,
        { ...ep(1, ['Invalid season or episode']), seasonNumber: 8 },
      ],
    };
    await check(
      "Harbor Lights seasons 1 and 8 were never imported. Sonarr couldn't match its files to episodes.",
      park,
    );
    await check(
      "Harbor Lights seasons 1 and 8 were only partly imported. Only part of it is in the library. Sonarr couldn't match its files to episodes.",
      park,
      { linked: [Object.keys(park)[0]] },
    );
    for (const name of ['Trailer.Harbor.The.Movie.2006.mkv', 'Trailer.Harbor.S01.DVDRip/101 - Night Boat.avi'])
      await check(
        'Some.Release was only partly imported. Only part of it is in the library, finished 3 days ago.',
        { 'Park/Trailer.Harbor.S01E01.mkv': [GB, ep(1)], [`Park/${name}`]: [4 * GB, null] },
        { linked: ['Park/Trailer.Harbor.S01E01.mkv'] },
      );
    // Imported with its extras: goes as ever, however big they are; an episode that isn't there is no extra
    await check(
      'removed',
      { ...one, 'Lights.S01/Featurettes/Making of.mkv': [2 * GB], 'Lights.S01/Lights.S01E01.sample.mkv': [3e7] },
      { linked: [E1] },
    );
    await check(
      'Some.Release was only partly imported. Only part of it is in the library, finished 3 days ago.',
      { ...one, 'Lights.S01/Lights.S01E02.The.Interview.mkv': [GB] },
      { linked: [E1], arrs: [{ says: [] }] },
    );
    // Better but for its name
    await check(
      'Ember Tide (2019) was never imported. Radarr says: "Not a Custom Format upgrade for existing movie file(s)".',
      {
        'Tide.mkv': [
          GB,
          film([
            'Not a Custom Format upgrade for existing movie file(s). AfterRename: [] (0) do not improve on Existing: [] (0) even though BeforeRename: [x] (5) did.',
          ]),
        ],
      },
    );
    await check(
      'Harbor Lights S1E1 was never imported. Sonarr says: "Episode 1x01 was not found in the grabbed release: Mr. Lights".',
      { [E1]: [GB, ep(1, ['Episode 1x01 was not found in the grabbed release: Mr. Lights'])] },
    );
    // Picked by hand in Radarr or Sonarr (and nothing of it was used), or added by hand to their folder
    await check(
      'Harbor Lights S1E1 was never imported. It was picked by hand, but the library already has it as good or better.',
      one,
      { arrs: [{ source: 'InteractiveSearch' }] },
    );
    await check(
      'Harbor Lights S1E1 was never imported. It was added by hand, but the library already has it as good or better.',
      one,
      { arrs: [{ source: null }] },
    );
    await check(
      'removed',
      { ...one, 'Lights.S01/Lights.S01E02.mkv': [GB, ep(2)] },
      { linked: [E1], arrs: [{ source: 'InteractiveSearch' }] },
    );
    await check(
      'Harbor Lights season 1 was never imported. It was picked by hand, but the library already has it as good or better.',
      { ...one, 'Lights.S01/Lights.S01E02.mpg': [GB, ep(2)] },
      { arrs: [{ source: 'InteractiveSearch' }] },
    );
    // Two Sonarrs with the same folder: the one that downloaded it is asked; with one of them down, nothing goes or is
    // told
    await check(
      'Harbor Lights S1E1 was never imported. It was picked by hand, but the library already has it as good or better.',
      one,
      {
        arrs: [
          { name: 'Sonarr', source: null },
          { name: 'Sonarr 4K', source: 'InteractiveSearch' },
        ],
      },
    );
    await check('removed', one, { arrs: [{ name: 'Sonarr', source: null }, { name: 'Sonarr 4K' }] });
    assert.match(
      await run(one, { arrs: [{ name: 'Sonarr' }, { name: 'Sonarr 4K', down: true }] }),
      /^keep: the library has it in the same or better quality, but Sonarr 4K couldn't be read/,
    );
    // Both downloaded it: both have to agree
    assert.match(
      await run(one, { arrs: [{ name: 'Sonarr' }, { name: 'Sonarr 4K', says: [] }] }),
      /^Some\.Release was never imported\./,
    );
    // Started again, or a cross-seed added, while Sonarr was looking
    const changed =
      'keep: the library has it in the same or better quality, but it changed just now: looked at again next time';
    await check(changed, one, { meanwhile: (t) => [{ ...t, active: true }] });
    await check(changed, one, { meanwhile: (t) => [t, { ...t, id: 'bb' }] });
    await check('keep: imported, but it changed just now: looked at again next time', one, {
      linked: [E1],
      meanwhile: (t) => [t, { ...t, id: 'bb' }],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
