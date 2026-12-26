// Every Radarr and Sonarr instance Seerr knows (here: the default one and a 4K one): deletions, the cap across them and
// across a restart, the track trimmer, the download cleanup, the page's status; one instance down never stops the others.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, linkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CAP, deletions } from '../src/deletion.mjs';
import { fromSettings } from '../src/services.mjs';
import { trimmer } from '../src/tracks.mjs';
import { downloadCleanup } from '../src/downloads.mjs';
import { setup, jf, command } from './fakes.mjs';

const ROOTS = [{ path: '/data/movies', accessible: true }, { path: '/data/movies-4k', accessible: true }];
const HARBOR = { id: 7, title: 'The Quiet Harbor', year: 2021, tmdbId: 1001, imdbId: 'tt0000001', path: '/data/movies/The Quiet Harbor (2021)', sizeOnDisk: 2 * 2 ** 30, hasFile: true };
const HARBOR_4K = { ...HARBOR, id: 3, path: '/data/movies-4k/The Quiet Harbor (2021)', sizeOnDisk: 8 * 2 ** 30 };

/** One Radarr instance with movies (`stillHas`: the ids that keep their file after the rescan); its DELETEs in `deleted`. */
function radarrOf(movies, { stillHas = [], down = false } = {}) {
  const deleted = [];
  const route = (method, path, body) => {
    if (down) return [503, {}];
    if (path === '/api/v3/command' || path === '/api/v3/command/42') return command(method, path, body);
    const byTmdb = /tmdbId=(\d+)/.exec(path);
    if (method === 'GET' && byTmdb) return [200, movies.filter((m) => String(m.tmdbId) === byTmdb[1])];
    const byId = /^\/api\/v3\/movie\/(\d+)/.exec(path);
    if (method === 'GET' && byId) return [200, { ...movies.find((m) => String(m.id) === byId[1]), hasFile: stillHas.includes(Number(byId[1])) }];
    if (method === 'DELETE' && byId) return deleted.push(Number(byId[1])), [200, {}];
    if (method === 'GET' && path === '/api/v3/rootfolder') return [200, ROOTS];
    if (method === 'GET' && path.startsWith('/api/v3/history/movie')) return [200, []];
    if (method === 'GET' && path.startsWith('/api/v3/log?')) return [200, { records: [] }];
  };
  return Object.assign(route, { deleted });
}
const seerrFor = (tmdb) => {
  const route = (method, path) => {
    if (method === 'GET' && path === `/api/v1/movie/${tmdb}`) return [200, { id: tmdb, mediaInfo: { id: 55, requests: [] } }];
    if (method === 'DELETE' && path === '/api/v1/media/55') return route.cleared.push(path), [204];
  };
  return Object.assign(route, { cleared: [] });
};
const ITEM = jf.movie('m-harbor', 'The Quiet Harbor', 2021, 1001);
const OTHER = [jf.movie('m-other', 'Northbound Lights', 2019, 5)];

test("Seerr's servers → every instance, the default non-4K one first, named as in Seerr only when there's more than one", () => {
  const s = fromSettings({
    radarr: [{ id: 4, name: 'Radarr 4K', hostname: 'radarr4k', port: 7879, apiKey: 'x', is4k: true, isDefault: true }, { id: 2, name: 'Radarr', hostname: 'radarr', port: 7878, apiKey: 'r', is4k: false, isDefault: true }],
    sonarr: [{ id: 0, name: 'Main', hostname: 'sonarr', port: 8989, apiKey: 's', isDefault: true }],
    jellyfin: null,
  });
  assert.deepEqual(s.radarrs.map((r) => [r.name, r.base, r.is4k, r.ref]), [['Radarr', 'http://radarr:7878', false, '2'], ['Radarr 4K', 'http://radarr4k:7879', true, '4']]);
  assert.equal(s.radarr.base, 'http://radarr:7878', 'the default one alone, as before');
  assert.deepEqual(s.sonarrs.map((r) => r.name), ['Sonarr'], 'one instance: just "Sonarr"');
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
    assert.equal(t.notes()[0].message, 'Removed from Radarr, 2 GB freed. Radarr 4K still has its file, so it stays there.');
    assert.match(t.logs.join('\n'), /The Quiet Harbor \(2021\) deleted in Jellyfin: removed from Radarr \(2 GB\), kept in Radarr 4K \(Radarr 4K still has its file \(after a rescan\)\), its request stays \(Radarr 4K still has it\)/);
  } finally {
    await t.stop();
  }
});

test("one instance down → can't tell: nothing removed anywhere, a red message", async () => {
  const radarr = radarrOf([HARBOR]);
  const t = await setup({ radarr, radarr4k: radarrOf([], { down: true }), seerr: seerrFor(1001), jellyfin: { items: [...OTHER, ITEM] }, sleep: async () => {} });
  try {
    t.jellyfin.items = [...OTHER];
    await t.rescan();
    assert.deepEqual(radarr.deleted, []);
    assert.equal(t.notes()[0].message, "Nothing was removed: Courierr couldn't check Radarr (Radarr 4K GET /api/v3/movie: 503).");
  } finally {
    await t.stop();
  }
});

test(`the cap counts every instance's removals together, and survives a restart`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  // 3 movies in both instances: 6 removals, past the cap of 5
  const movies = Array.from({ length: 3 }, (_, i) => ({ id: 100 + i, title: `Paper Lantern ${i}`, year: 2020, tmdbId: 5000 + i, path: `/data/movies/Paper Lantern ${i} (2020)`, sizeOnDisk: 1e9 }));
  const radarr = radarrOf(movies);
  const radarr4k = radarrOf(movies.map((m) => ({ ...m, id: m.id + 50 })));
  const items = movies.map((m, i) => jf.movie(`m${i}`, m.title, 2020, m.tmdbId));
  try {
    const t = await setup({ radarr, radarr4k, seerr: () => [404, {}], jellyfin: { items: [...OTHER, ...items] }, sleep: async () => {}, dataDir: dir });
    try {
      t.jellyfin.items = [...OTHER];
      await t.rescan();
      assert.equal(radarr.deleted.length + radarr4k.deleted.length, 4, 'two movies from both instances; the third would pass the cap');
      assert.equal(radarr.deleted.length, radarr4k.deleted.length, 'never one instance without the other');
      assert.equal(t.app.deletions.heldList().length, 1);
    } finally {
      await t.stop({ keep: true });
    }
    assert.equal(JSON.parse(readFileSync(join(dir, 'deletions.json'), 'utf8')).removals.length, 4, 'the removals of the last hour are kept');

    // A restart: one more movie gone needs 2 removals, 4 already counted → held, not removed
    const more = { id: 200, title: 'Salt Road', year: 2018, tmdbId: 6000, path: '/data/movies/Salt Road (2018)', sizeOnDisk: 1e9 };
    const r2 = radarrOf([more]);
    const r2k = radarrOf([{ ...more, id: 201 }]);
    const t2 = await setup({ radarr: r2, radarr4k: r2k, seerr: () => [404, {}], jellyfin: { items: [...OTHER, jf.movie('m-salt', 'Salt Road', 2018, 6000)] }, sleep: async () => {}, dataDir: dir });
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
    const d = deletions({ radarrs: () => [], sonarrs: () => [], seerr: null, library: null, notify: async () => {}, event: () => {}, log: () => {}, now: () => t0, file });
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
  return { name, posts, get: async (path) => { const r = routes(path); if (r instanceof Error) throw r; return r; }, post: async (path, body) => posts.push(body) };
};

test('tracks: every instance’s files; the original language from the instance that has it, Bazarr’s profile by IMDb id for the 4K one, its rescan there; one instance down skips only its files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    for (const d of ['hd', 'uhd']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'hd', 'a.mkv'), 'x');
    writeFileSync(join(dir, 'uhd', 'a.mkv'), 'xx');
    const movie = (id, folder, lang) => ({ id, title: 'The Quiet Harbor', year: 2021, imdbId: 'tt0000001', tmdbId: 1001, originalLanguage: { name: lang }, movieFile: { path: join(dir, folder, 'a.mkv'), size: 1 } });
    const hd = instance('Radarr', (p) => (p === '/api/v3/movie' ? [movie(7, 'hd', 'English')] : []));
    const uhd = instance('Radarr 4K', (p) => (p === '/api/v3/movie' ? [movie(3, 'uhd', 'Korean')] : []));
    const sonarr = instance('Sonarr', () => new Error('Sonarr doesn\'t answer'));
    const probes = [];
    const run = async (cmd, args) => {
      const file = args.at(-1);
      if (args.includes('-show_streams')) {
        probes.push(file);
        return { status: 0, stdout: JSON.stringify({ format: { duration: '10' }, streams: [{ index: 0, codec_type: 'video', codec_name: 'h264' }, { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'kor' } }, { index: 2, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'rus' } }] }) };
      }
      return { status: 1, stderr: 'not here' };
    };
    const LIST = [{ name: 'English', code2: 'en', code3: 'eng' }, { name: 'Korean', code2: 'ko', code3: 'kor' }, { name: 'Russian', code2: 'ru', code3: 'rus' }];
    // Bazarr follows the default Radarr: movie 7 has profile 1; the 4K one's id 3 is another movie in Bazarr (profile 2)
    const bazarr = { profiles: async () => [{ profileId: 1, items: [{ language: 'en' }] }, { profileId: 2, items: [] }], languages: async () => LIST, assigned: async () => ({ series: new Map(), movies: new Map([[7, 1], [3, 2]]), byTvdb: new Map(), byImdb: new Map([['tt0000001', 1]]) }) };
    const logs = [];
    const t = trimmer({ radarrs: () => [hd, uhd], sonarrs: () => [sonarr], jellyfin: { get: async () => [], post: async () => {} }, bazarr, notify: async () => {}, log: (l) => logs.push(l), file: join(dir, 'tracks.json'), run, pauseMs: 0, sleep: async () => {} });
    await t.pass();
    assert.deepEqual(probes.sort(), [join(dir, 'hd', 'a.mkv'), join(dir, 'uhd', 'a.mkv')].sort(), 'both instances’ files, the 4K one with the profile found by IMDb id');
    const plan4k = await t.plan({ kind: 'movie', id: 3, imdb: 'tt0000001', primary: false, path: join(dir, 'uhd', 'a.mkv'), original: 'Korean' });
    assert.deepEqual([plan4k.wanted, plan4k.original, plan4k.keep], [['eng'], 'kor', [0, 1]], 'Korean original kept, the Russian dub goes');
    assert.match(t.status().problem, /Sonarr couldn't be read/);
    assert.match(logs.join('\n'), /languages: Sonarr couldn't be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('downloads: a torrent in either instance’s folder is the arrs’, imported into either library; the instance named; one instance down → nothing told, the imported still removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-'));
  try {
    for (const d of ['dl/radarr', 'dl/radarr4k', 'dl/manual', 'movies', 'movies4k']) mkdirSync(join(dir, d), { recursive: true });
    const put = (rel, link) => (writeFileSync(join(dir, rel), 'video'), link && linkSync(join(dir, rel), join(dir, link)));
    put('dl/radarr/Harbor.1080p.mkv', 'movies/harbor.mkv');
    put('dl/radarr4k/Harbor.2160p.mkv', 'movies4k/harbor.mkv');
    put('dl/radarr4k/Lantern.2160p.mkv');
    put('dl/manual/Home.Video.mkv');
    const old = Date.now() - 3 * 86400000;
    const torrent = (id, folder, name) => ({ id, name, folder: join(dir, folder), files: [{ name }], complete: true, active: false, done: old, size: 5 });
    const torrents = [torrent('a', 'dl/radarr', 'Harbor.1080p.mkv'), torrent('b', 'dl/radarr4k', 'Harbor.2160p.mkv'), torrent('c', 'dl/radarr4k', 'Lantern.2160p.mkv'), torrent('d', 'dl/manual', 'Home.Video.mkv')];
    const removed = [];
    const dc = { type: 'transmission', name: 'Transmission', torrents: async () => torrents, remove: async (id) => removed.push(id), categoryFolder: async () => '' };
    const arr = (name, dl, lib, { down = false } = {}) => instance(name, (p) => {
      if (down) return new Error(`${name} doesn't answer`);
      if (p === '/api/v3/downloadclient') return [{ implementation: 'Transmission', enable: true, fields: [{ name: 'movieDirectory', value: join(dir, dl) }] }];
      if (p === '/api/v3/movie') return [{ id: 1, title: 'The Quiet Harbor', movieFile: { path: join(dir, lib, 'harbor.mkv'), size: 5 } }];
      return [];
    });
    const notes = [];
    let list = [arr('Radarr', 'dl/radarr', 'movies'), arr('Radarr 4K', 'dl/radarr4k', 'movies4k')];
    const d = downloadCleanup({ client: () => dc, radarrs: () => list, sonarrs: () => [], notify: async (n) => notes.push(n), log: () => {} });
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
    const d2 = downloadCleanup({ client: () => dc, radarrs: () => list, sonarrs: () => [], notify: async (n) => notes.push(n), log: () => {} });
    await d2.run();
    assert.deepEqual(removed, ['e']);
    assert.deepEqual(notes, []);
    assert.match(d2.status().problem, /Radarr 4K couldn't be read/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('System → Status: each instance its own row; one down shows only that one failing', async () => {
  const t = await setup({ port: 0, radarr: (m, p) => (p === '/api/v3/system/status' ? [200, { version: '6.0' }] : undefined), radarr4k: () => [503, {}] });
  try {
    const r = await fetch(`http://127.0.0.1:${t.app.page.port()}/api/v1/status`, { headers: { 'X-Api-Key': t.store.apiKey() } });
    const list = (await r.json()).connections;
    assert.deepEqual(list.filter((c) => /^Radarr/.test(c.name)).map((c) => [c.name, c.ok, c.fromSeerr]), [['Radarr', true, true], ['Radarr 4K', false, true]]);
    assert.deepEqual(list.filter((c) => /^Sonarr/.test(c.name)).map((c) => c.name), ['Sonarr'], 'one Sonarr: just "Sonarr"');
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
      const kept = items.map((item, n) => ({ ...item, path: put(`dl/${arr}/${name}.${n + 1}.mkv`), rejections: (item.no ?? []).map((reason) => ({ reason, type: 'permanent' })) }));
      files[arr][id.toUpperCase()] = kept;
      torrents.push({ id, name, folder: join(dir, 'dl', arr), files: kept.map((_, n) => ({ name: `${name}.${n + 1}.mkv` })), complete: true, active: false, done: Date.now() - 3 * 86400000, size: 5e9, ...more });
    };
    const LOWER = 'Not an upgrade for existing episode file(s). Existing quality: WEBDL-1080p. New Quality WEBDL-720p.';
    const lights = (n, no, file = n) => ({ series: { title: 'Harbor Lights' }, seasonNumber: 2, episodes: n ? [{ episodeNumber: n, episodeFileId: file }] : [], no });
    const film = (id, title, no) => ({ movie: { id, title, year: 2024 }, no });
    got('aa', 'sonarr', 'Lights.S02.720p', [lights(1, [LOWER]), lights(2, [LOWER, 'Not a Custom Format upgrade for existing episode file(s). New: [] (0) do not improve on Existing: [] (0)'])]);
    got('ab', 'sonarr', 'Lights.S02.seeding', [lights(1, [LOWER])], { active: true });
    got('ac', 'sonarr', 'Lights.S02E03.gone', [lights(3, [LOWER])]);
    got('ad', 'sonarr', 'Lights.S02.mixed', [lights(1, [LOWER]), lights(4, ['Episode has a TBA title and recently aired'], 0)]);
    got('ae', 'sonarr', 'Lights.S02.odd', [lights(0, ['Unable to parse file']), lights(0, ['Unable to parse file'])]);
    got('ba', 'radarr', 'Orchard.720p', [film(1, 'The Glass Orchard', ['Not an upgrade for existing movie file. Existing quality: Bluray-1080p. New Quality WEBDL-720p.'])]);
    got('bb', 'radarr', 'Whatever.720p', [{ no: ['Unknown Movie'] }]);
    const library = { 1: put('shows/1.mkv'), 2: put('shows/2.mkv'), 3: join(dir, 'shows/3.mkv') };
    const orchard = put('movies/orchard.mkv');
    let broken = false;
    const asks = [];
    const arr = (name, key, field) => instance(name, (path) => {
      const u = new URL(path, 'http://x');
      if (u.pathname === '/api/v3/downloadclient') return [{ implementation: 'Transmission', enable: true, fields: [{ name: `${field}Directory`, value: join(dir, 'dl', key) }] }];
      if (u.pathname === '/api/v3/manualimport') return asks.push(u.searchParams.get('downloadId')), broken ? new Error(`${name} GET /api/v3/manualimport: 500`) : files[key][u.searchParams.get('downloadId')] ?? [];
      if (u.pathname === '/api/v3/episodefile') return u.searchParams.getAll('episodeFileIds').map((id) => ({ id: Number(id), path: library[id] }));
      if (u.pathname === '/api/v3/moviefile') return u.searchParams.get('movieId') === '1' ? [{ id: 9, path: orchard }] : [];
      return [];
    });
    const run = (list) => {
      const out = { removed: [], notes: [], journal: [], logs: [] };
      const dc = { type: 'transmission', name: 'Transmission', torrents: async () => list, remove: async (id) => out.removed.push(id), categoryFolder: async () => '' };
      out.job = downloadCleanup({ client: () => dc, radarrs: () => [arr('Radarr', 'radarr', 'movie')], sonarrs: () => [arr('Sonarr', 'sonarr', 'tv')], notify: async (n) => out.notes.push(n), log: (l) => out.logs.push(l), journal: { add: (e) => out.journal.push(e.text) } });
      return out;
    };
    const all = run(torrents);
    await all.job.run();
    assert.deepEqual(all.removed, ['aa', 'ba']);
    assert.deepEqual(all.journal.slice(0, 2), ["Harbor Lights season 2: a download that wasn't needed removed from Transmission, the library has it in the same or better quality (4.7 GB)", "The Glass Orchard (2024): a download that wasn't needed removed from Transmission, the library has it in the same or better quality (4.7 GB)"]);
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

    // Not asked again every round, but always right before a removal: it stops seeding, and the better copy is gone by then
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
    assert.deepEqual(later.notes.map((n) => [n.title, n.message]), [['Harbor Lights S2E1 was never imported', 'Not in the library, finished 3 days ago. Import it in Sonarr, or remove it from Transmission.']]);

    // One alone, in full; the arr failing to say why: asked once more, then told without; never removed
    const odd = run(torrents.filter((t) => t.id === 'ae'));
    await odd.job.run();
    assert.deepEqual(odd.notes.map((n) => [n.title, n.message]), [['Harbor Lights season 2 was never imported', "Sonarr couldn't match its files to episodes. Import it by hand in Sonarr, or remove it from Transmission."]]);
    broken = true;
    const failing = run(torrents.filter((t) => t.id === 'aa'));
    await failing.job.run();
    assert.deepEqual(failing.notes, []);
    await failing.job.run();
    assert.deepEqual([failing.removed, failing.notes.map((n) => n.title)], [[], ['Lights.S02.720p was never imported']]);

    // Two torrents with the same file: neither goes
    broken = false;
    const twin = { ...torrents[0], id: 'af' };
    files.sonarr.AF = files.sonarr.AA;
    const shared = run([torrents[0], twin]);
    await shared.job.run();
    assert.deepEqual([shared.removed, shared.notes], [[], []]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
