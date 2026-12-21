// The jobs that make the apps agree: tracks follow Bazarr's languages, Jellyfin's subtitle preference follows Bazarr,
// downloads don't pile up. The rules are tested on ffprobe's and the download client's JSON; the trimmer runs on real files
// with a fake ffmpeg/ffprobe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, linkSync, statSync, readFileSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseStreams, verifyRemux, dropped, trimmer } from '../src/tracks.mjs';
import { languages } from '../src/languages.mjs';
import { jellyfinCode, preferenceChanges, subtitlePreference } from '../src/subtitles.mjs';
import { decide, reportNote, BIG } from '../src/downloads.mjs';
import { keyFromConfig } from '../src/bazarr.mjs';

const LIST = [
  { name: 'Romanian', code2: 'ro', code3: 'ron' },
  { name: 'English', code2: 'en', code3: 'eng' },
  { name: 'Korean', code2: 'ko', code3: 'kor' },
  { name: 'French', code2: 'fr', code3: 'fra' },
  { name: 'Russian', code2: 'ru', code3: 'rus' },
  { name: 'Arabic', code2: 'ar', code3: 'ara' },
];
const { code, byName } = languages(LIST);
const RO_EN = ['ron', 'eng'];

// ffprobe's streams, as it prints them (only what the rules read)
const video = (index, more = {}) => ({ index, codec_type: 'video', codec_name: 'h264', profile: 'High', width: 1920, height: 1080, pix_fmt: 'yuv420p', avg_frame_rate: '24000/1001', ...more });
const audio = (index, language, more = {}) => ({ index, codec_type: 'audio', codec_name: 'eac3', channels: 6, tags: language === undefined ? {} : { language }, ...more });
const sub = (index, language, more = {}) => ({ index, codec_type: 'subtitle', codec_name: 'subrip', tags: language === undefined ? {} : { language, ...(more.title ? { title: more.title } : {}) }, disposition: { forced: more.forced ? 1 : 0, hearing_impaired: more.sdh ? 1 : 0 } });
const probe = (streams, duration = '5400.0') => ({ streams, format: { duration } });

test('tracks: a Blu-ray remux keeps the original audio and the profile’s subtitles (forced and SDH too), drops the rest', () => {
  const p = probe([video(0), audio(1, 'eng', { codec_name: 'truehd', channels: 8 }), audio(2, 'eng'), sub(3, 'eng', { forced: true }), sub(4, 'eng'), sub(5, 'eng', { sdh: true }), sub(6, 'ara'), sub(7, 'chi'), sub(8, 'rum'), sub(9, 'rus')]);
  const { keep, drop } = chooseStreams(p, { wanted: RO_EN, original: byName('English'), code });
  assert.deepEqual(keep, [0, 1, 2, 3, 4, 5, 8]);
  assert.deepEqual(drop.map((d) => d.language), ['ara', 'zho', 'rus']);
  assert.equal(dropped(drop), '3 subtitles (ara, zho, rus)');
});

test('tracks: a Korean film keeps Korean (original) and English audio, drops the Russian dub; a French film keeps its fre-tagged audio', () => {
  const p = probe([video(0), audio(1, 'kor'), audio(2, 'eng'), audio(3, 'rus'), sub(4, 'eng'), sub(5, 'kor')]);
  const { keep, drop } = chooseStreams(p, { wanted: RO_EN, original: byName('Korean'), code });
  assert.deepEqual(keep, [0, 1, 2, 4]);
  assert.deepEqual(drop.map((d) => `${d.type}:${d.language}`), ['audio:rus', 'subtitle:kor']);
  assert.equal(dropped(drop), '1 audio (rus), 1 subtitle (kor)');
  const fr = probe([video(0), audio(1, 'fre'), audio(2, 'ger')]);
  assert.deepEqual(chooseStreams(fr, { wanted: RO_EN, original: byName('French'), code }).keep, [0, 1]);
});

test('tracks: untagged audio always stays; untagged subtitles only when no subtitle is in a profile language', () => {
  const withWanted = probe([video(0), audio(1), audio(2, 'und'), sub(3, 'und'), sub(4), sub(5, 'ron')]);
  assert.deepEqual(chooseStreams(withWanted, { wanted: RO_EN, original: 'eng', code }).keep, [0, 1, 2, 5]);
  const without = probe([video(0), audio(1, 'eng'), sub(2, 'und'), sub(3), sub(4, 'ara')]);
  assert.deepEqual(chooseStreams(without, { wanted: RO_EN, original: 'eng', code }).keep, [0, 1, 2, 3]);
});

test('tracks: never a file without audio; an unknown original language keeps all audio; the rest (cover, fonts, data) always stays', () => {
  const onlyDub = probe([video(0), audio(1, 'rus'), audio(2, 'ara')]);
  assert.deepEqual(chooseStreams(onlyDub, { wanted: RO_EN, original: 'fra', code }).keep, [0, 1, 2]);
  const unknown = probe([video(0), audio(1, 'rus'), audio(2, 'eng'), sub(3, 'rus')]);
  assert.deepEqual(chooseStreams(unknown, { wanted: RO_EN, original: byName('Unknown'), code }).keep, [0, 1, 2]);
  const extras = probe([video(0), audio(1, 'eng'), sub(2, 'ara'), { index: 3, codec_type: 'attachment', codec_name: 'ttf' }, video(4, { codec_name: 'mjpeg', disposition: { attached_pic: 1 } }), { index: 5, codec_type: 'data', codec_name: 'bin_data' }]);
  assert.deepEqual(chooseStreams(extras, { wanted: RO_EN, original: 'eng', code }).keep, [0, 1, 3, 4, 5]);
});

test('tracks: the copy is checked: duration, exactly the streams kept, the video untouched (Dolby Vision included)', () => {
  const before = probe([video(0, { side_data_list: [{ side_data_type: 'DOVI configuration record' }] }), audio(1, 'eng'), audio(2, 'rus'), sub(3, 'rum')], '5400.02');
  const keep = [0, 1, 3];
  const good = probe([video(0, { side_data_list: [{ side_data_type: 'DOVI configuration record' }] }), audio(1, 'eng'), sub(2, 'ron')], '5400.5');
  assert.equal(verifyRemux(before, good, keep, { code }), null);
  assert.match(verifyRemux(before, { ...good, format: { duration: '5300' } }, keep, { code }), /duration/);
  assert.match(verifyRemux(before, probe([good.streams[0], good.streams[1]], '5400'), keep, { code }), /2 streams instead of 3/);
  assert.match(verifyRemux(before, probe([video(0, { pix_fmt: 'yuv420p10le', side_data_list: [{ side_data_type: 'DOVI configuration record' }] }), good.streams[1], good.streams[2]], '5400'), keep, { code }), /pix_fmt/);
  assert.match(verifyRemux(before, probe([video(0), good.streams[1], good.streams[2]], '5400'), keep, { code }), /side data/);
  assert.match(verifyRemux(before, probe([good.streams[0], audio(1, 'eng', { channels: 2 }), good.streams[2]], '5400'), keep, { code }), /channels/);
});

/** A fake Bazarr, Radarr, Sonarr, Jellyfin; a fake ffmpeg/ffprobe that "remuxes" by writing a smaller file. */
function trimSetup({ streams, torrents = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-tracks-'));
  const movieDir = join(dir, 'movies', 'Stone Orchard (2003)');
  const path = join(movieDir, 'Stone Orchard (2003).mkv');
  mkdirSync(movieDir, { recursive: true });
  writeFileSync(path, Buffer.alloc(4000));
  chmodSync(path, 0o640);
  const calls = [];
  const app = (name, routes) => ({
    get: async (p) => (calls.push(`${name} GET ${p}`), routes(p)),
    post: async (p, body) => (calls.push(`${name} POST ${p} ${JSON.stringify(body ?? {})}`), null),
  });
  const radarr = app('radarr', (p) => (p.startsWith('/api/v3/movie') ? [{ id: 7, title: 'Stone Orchard', year: 2003, originalLanguage: { name: 'Korean' }, movieFile: { path, size: 4000 } }] : []));
  const sonarr = app('sonarr', () => []);
  const jellyfin = app('jellyfin', () => null);
  const bazarr = {
    profiles: async () => [{ profileId: 1, name: 'Default RO EN', items: [{ language: 'ro' }, { language: 'en' }] }],
    languages: async () => LIST,
    assigned: async () => ({ series: new Map(), movies: new Map([[7, 1]]) }),
  };
  const client = () => ({ torrents: async () => torrents });
  const ran = [];
  const before = probe(streams);
  const run = async (cmd, args) => {
    const all = [cmd, ...args];
    const tool = all.find((a) => a === 'ffmpeg' || a === 'ffprobe');
    ran.push(tool);
    const target = all[all.length - 1];
    if (tool === 'ffprobe') {
      if (target === path && !ran.includes('ffmpeg')) return { status: 0, stdout: JSON.stringify(before), stderr: '' };
      const kept = all.length && JSON.parse(readFileSync(`${target}.keep`, 'utf8'));
      return { status: 0, stdout: JSON.stringify(probe(kept.map((i, n) => ({ ...before.streams.find((s) => s.index === i), index: n })))), stderr: '' };
    }
    const keep = [];
    for (let i = 0; i < args.length; i++) if (args[i] === '-map') keep.push(Number(args[i + 1].split(':')[1]));
    writeFileSync(target, Buffer.alloc(2500));
    writeFileSync(`${target}.keep`, JSON.stringify(keep));
    // The copy's "probe" follows it when it's renamed
    writeFileSync(`${path}.keep`, JSON.stringify(keep));
    return { status: 0, stdout: '', stderr: '' };
  };
  const library = { all: () => [{ id: 'abc', type: 'Movie', path: '/media/movies/Stone Orchard (2003)/Stone Orchard (2003).mkv' }], get: () => null };
  const notes = [];
  const t = trimmer({ radarr, sonarr, jellyfin, bazarr, client, library, notify: async (n) => notes.push(n), log: () => {}, file: join(dir, 'tracks.json'), run, pauseMs: 0, sleep: async () => {} });
  return { dir, path, t, calls, ran, notes, file: { kind: 'movie', id: 7, title: 'Stone Orchard (2003)', path, original: 'Korean' } };
}

test('tracks: a file is remuxed, checked and swapped in (mode kept); Radarr rescans, Jellyfin refreshes; then it is remembered', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus'), sub(3, 'eng'), sub(4, 'tha')] });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'trimmed');
  const st = statSync(s.path);
  assert.equal(st.size, 2500);
  assert.equal(st.mode & 0o777, 0o640);
  assert.ok(!existsSync(join(s.dir, 'movies', 'Stone Orchard (2003)', '.Stone Orchard (2003).mkv.courierr.partial~')));
  assert.ok(s.calls.includes('radarr POST /api/v3/command {"name":"RescanMovie","movieIds":[7]}'));
  assert.ok(s.calls.some((c) => c.startsWith('jellyfin POST /Items/abc/Refresh?MetadataRefreshMode=Default')));
  assert.equal(s.t.status().trimmed, 1);
  assert.equal(s.t.status().freed, 1500);
  const probes = s.ran.length;
  assert.equal(await s.t.handle(s.file), 'done');
  assert.equal(s.ran.length, probes, 'not probed again');
  rmSync(s.dir, { recursive: true, force: true });
});

test('tracks: a file still seeding (hardlinked, or a file the download client has) is left for later, not even probed', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')] });
  const link = join(s.dir, 'torrent.mkv');
  linkSync(s.path, link);
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'seeding');
  assert.deepEqual(s.ran, []);
  rmSync(link);
  // No hardlink, but the client's torrent is that very file (it was added where it lies): still seeding
  const s2 = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')] });
  const t2 = trimmer({ radarr: {}, sonarr: {}, jellyfin: {}, bazarr: { profiles: async () => [{ profileId: 1, items: [{ language: 'ro' }] }], languages: async () => LIST, assigned: async () => ({ series: new Map(), movies: new Map([[7, 1]]) }) }, client: () => ({ torrents: async () => [{ folder: join(s2.dir, 'movies', 'Stone Orchard (2003)'), files: [{ name: 'Stone Orchard (2003).mkv' }] }] }), notify: async () => {}, log: () => {}, run: async () => assert.fail('probed') });
  await t2.refresh();
  assert.equal(await t2.handle(s2.file), 'seeding');
  // Once the torrent is gone, it's trimmed
  await s2.t.refresh();
  assert.equal(await s2.t.handle(s2.file), 'trimmed');
  for (const x of [s, s2]) rmSync(x.dir, { recursive: true, force: true });
});

test('tracks: no profile in Bazarr → nothing done; nothing to drop → remembered without a remux', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), sub(2, 'eng')] });
  await s.t.refresh();
  assert.equal(await s.t.handle({ ...s.file, id: 99 }), 'no profile');
  assert.equal(await s.t.handle(s.file), 'kept');
  assert.deepEqual(s.ran, ['ffprobe']);
  assert.equal(await s.t.handle(s.file), 'done');
  rmSync(s.dir, { recursive: true, force: true });
});

test('tracks: the first pass ends with one message: files trimmed and the space freed, in human numbers', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')] });
  await s.t.pass();
  assert.equal(s.notes.length, 1);
  assert.equal(s.notes[0].title, 'Trimmed 1 file, under 1 MB freed');
  assert.match(s.notes[0].message, /looked at all 1 files/);
  await s.t.pass();
  assert.equal(s.notes.length, 1, 'once');
  rmSync(s.dir, { recursive: true, force: true });
});

test("subtitles: Bazarr's first language in Jellyfin's own code (spa, not the B form); set for everyone once, then only for new users; everyone kept on Smart", async () => {
  const cultures = [{ TwoLetterISOLanguageName: 'es', ThreeLetterISOLanguageName: 'spa', ThreeLetterISOLanguageNames: ['spa'] }, { TwoLetterISOLanguageName: 'ro', ThreeLetterISOLanguageName: 'ron', ThreeLetterISOLanguageNames: ['ron', 'rum'] }];
  assert.equal(jellyfinCode(cultures, 'es'), 'spa');
  assert.equal(jellyfinCode(cultures, 'ro'), 'ron');
  assert.equal(jellyfinCode(cultures, 'xx'), null);
  const users = [
    { Id: 'a', Name: 'ana', Configuration: { SubtitleLanguagePreference: 'eng', SubtitleMode: 'Always', AudioLanguagePreference: 'eng' } },
    { Id: 'b', Name: 'sam', Configuration: { SubtitleLanguagePreference: '', SubtitleMode: 'Default' } },
    { Id: 'c', Name: 'kid', Configuration: { SubtitleLanguagePreference: 'spa', SubtitleMode: 'Smart' } },
  ];
  const first = preferenceChanges(users, 'spa', null);
  assert.deepEqual(first.map((c) => [c.id, c.config.SubtitleLanguagePreference, c.config.SubtitleMode, c.config.AudioLanguagePreference]), [['a', 'spa', 'Smart', 'eng'], ['b', 'spa', 'Smart', undefined]]);
  const done = { lang: 'spa', users: ['a', 'b', 'c'] };
  // ana picked English herself afterwards: her language stays; someone set Default again: Smart; a new user: both
  const later = [{ Id: 'a', Name: 'ana', Configuration: { SubtitleLanguagePreference: 'eng', SubtitleMode: 'Smart' } }, { Id: 'b', Name: 'sam', Configuration: { SubtitleLanguagePreference: 'spa', SubtitleMode: 'Default' } }, users[2], { Id: 'd', Name: 'new', Configuration: { SubtitleLanguagePreference: '', SubtitleMode: '' } }];
  assert.deepEqual(preferenceChanges(later, 'spa', done).map((c) => [c.id, c.config.SubtitleLanguagePreference, c.config.SubtitleMode]), [['b', 'spa', 'Smart'], ['d', 'spa', 'Smart']]);
  // The profile's language changed: everyone again
  assert.deepEqual(preferenceChanges(later, 'eng', done).map((c) => c.id), ['b', 'c', 'd']);

  const posts = [];
  const jellyfin = { get: async (p) => (p === '/Users' ? users : cultures), post: async (p, body) => posts.push([p, body.SubtitleLanguagePreference, body.SubtitleMode]) };
  const bazarr = { defaultProfile: async () => 1, profiles: async () => [{ profileId: 1, name: 'Default ES EN', items: [{ language: 'es' }, { language: 'en' }] }] };
  const dir = mkdtempSync(join(tmpdir(), 'courierr-subs-'));
  const job = subtitlePreference({ jellyfin, bazarr, log: () => {}, file: join(dir, 'subtitles.json') });
  await job.run();
  assert.deepEqual(posts, [['/Users/Configuration?userId=a', 'spa', 'Smart'], ['/Users/Configuration?userId=b', 'spa', 'Smart']]);
  users[0].Configuration = { ...users[0].Configuration, SubtitleLanguagePreference: 'spa', SubtitleMode: 'Smart' };
  users[1].Configuration = { ...users[1].Configuration, SubtitleLanguagePreference: 'spa', SubtitleMode: 'Smart' };
  await subtitlePreference({ jellyfin, bazarr, log: () => {}, file: join(dir, 'subtitles.json') }).run();
  assert.equal(posts.length, 2, 'remembered across restarts');
  rmSync(dir, { recursive: true, force: true });
});

test('downloads: removed only when stopped, complete, in an arr folder and every big video is in the library; never-imported ones told after 2 days', () => {
  const NOW = Date.parse('2026-12-21T12:00:00Z');
  const days = (n) => Math.floor((NOW - n * 86400000) / 1000);
  const inLib = { nlink: 2, dev: 1, ino: 10 };
  const linkedElsewhere = { nlink: 2, dev: 1, ino: 11 };
  const alone = { nlink: 1, dev: 1, ino: 12 };
  const files = { '/d/complete/sonarr/Show.S01/e1.mkv': inLib, '/d/complete/sonarr/Show.S01/e2.mkv': inLib, '/d/complete/sonarr/Show.S01/sample.mkv': alone, '/d/complete/sonarr/Other/e1.mkv': alone, '/d/complete/radarr/Film/film.mkv': linkedElsewhere, '/d/complete/Salt Road/i.mp4': alone, '/d/complete/radarr/Done/d.mkv': inLib };
  const stat = (p) => files[p] ?? null;
  const big = BIG + 1;
  const torrents = [
    { hashString: 'h1', name: 'Show.S01', status: 0, percentDone: 1, downloadDir: '/d/complete/sonarr', doneDate: days(30), files: [{ name: 'Show.S01/e1.mkv', length: big }, { name: 'Show.S01/e2.mkv', length: big }, { name: 'Show.S01/sample.mkv', length: 50e6 }] },
    { hashString: 'h2', name: 'Other', status: 0, percentDone: 1, downloadDir: '/d/complete/sonarr', doneDate: days(100), sizeWhenDone: 4.4e9, files: [{ name: 'Other/e1.mkv', length: big }] },
    { hashString: 'h3', name: 'Film', status: 0, percentDone: 1, downloadDir: '/d/complete/radarr', doneDate: days(5), sizeWhenDone: 2e9, files: [{ name: 'Film/film.mkv', length: big }] },
    { hashString: 'h4', name: 'Salt Road', status: 0, percentDone: 1, downloadDir: '/d/complete', doneDate: days(14), sizeWhenDone: 15e9, files: [{ name: 'Salt Road/i.mp4', length: big }] },
    { hashString: 'h5', name: 'Missing', status: 0, percentDone: 1, downloadDir: '/d/complete/sonarr', doneDate: days(118), sizeWhenDone: 16e9, files: [{ name: 'Missing/e1.mkv', length: big }] },
    { hashString: 'h6', name: 'Seeding', status: 6, percentDone: 1, downloadDir: '/d/complete/radarr', doneDate: days(1), files: [{ name: 'Done/d.mkv', length: big }] },
    { hashString: 'h7', name: 'Fresh', status: 0, percentDone: 1, downloadDir: '/d/complete/sonarr', doneDate: days(1), files: [{ name: 'Other/e1.mkv', length: big }] },
    { hashString: 'h8', name: 'Half', status: 4, percentDone: 0.5, downloadDir: '/d/complete/sonarr', doneDate: 0, addedDate: days(10), files: [{ name: 'Half/x.mkv', length: big }] },
    { hashString: 'h9', name: 'Music', status: 0, percentDone: 1, downloadDir: '/d/complete/sonarr', doneDate: days(10), files: [{ name: 'Music/a.flac', length: big }] },
    { hashString: 'h10', name: 'Done', status: 0, percentDone: 1, downloadDir: '/d/complete/radarr', doneDate: days(3), files: [{ name: 'Done/d.mkv', length: big }] },
  ];
  // As the download client gives them (downloadclient.mjs): written here in Transmission's own terms
  const generic = (t) => ({ id: t.hashString, name: t.name, active: t.status !== 0, complete: t.percentDone === 1, folder: t.downloadDir, files: t.files.map((f) => ({ name: f.name, size: f.length })), size: t.sizeWhenDone ?? 0, done: t.doneDate ? t.doneDate * 1000 : null, added: (t.addedDate ?? 0) * 1000 });
  const out = decide(torrents.map(generic), { folders: ['/d/complete/sonarr', '/d/complete/radarr'], stat, library: new Set(['1:10']), now: NOW });
  const by = Object.fromEntries(out.map((d) => [d.torrent.name, `${d.action}: ${d.why}`]));
  assert.deepEqual(by, {
    'Show.S01': 'remove: imported',
    Other: 'report: never imported',
    // Hardlinked, but not into the library: not imported
    Film: 'report: never imported',
    'Salt Road': 'report: never imported',
    Missing: 'report: files missing',
    Seeding: 'keep: imported, still seeding',
    Fresh: 'keep: not imported yet',
    Half: 'keep: not complete',
    Music: 'keep: no video',
    Done: 'remove: imported',
  });
  assert.equal(out.find((d) => d.torrent.name === 'Salt Road').outside, true);
  // Imported, but somewhere the arrs don't download to: never removed
  const manual = decide([generic({ ...torrents[0], downloadDir: '/d/complete', files: [{ name: 'sonarr/Show.S01/e1.mkv', length: big }] })], { folders: ['/d/complete/sonarr'], stat, library: new Set(['1:10']), now: NOW });
  assert.equal(manual[0].action, 'keep');

  const note = reportNote(out.filter((d) => d.action === 'report'), NOW, 'Transmission');
  assert.equal(note.title, '4 downloads were never imported');
  assert.match(note.message, /• Salt Road \(14 GB, finished 2 weeks ago, added by hand\)/);
  assert.match(note.message, /• Missing \(14\.9 GB, finished 4 months ago, its files are missing\)/);
  const one = reportNote(out.filter((d) => d.torrent.name === 'Other'), NOW, 'qBittorrent');
  assert.equal(one.title, 'A download was never imported');
  assert.match(one.message, /^Other \(4\.1 GB, finished 3 months ago\)\nIt is still in qBittorrent: .* or remove it in qBittorrent\.$/);
});

test("Bazarr's key is read from its config.yaml's auth section", () => {
  assert.equal(keyFromConfig('analytics:\n  enabled: false\nauth:\n  apikey: abc123\n  password: x\nsonarr:\n  apikey: nope\n'), 'abc123');
  assert.equal(keyFromConfig("sonarr:\n  apikey: nope\nauth:\n  type: null\n  apikey: 'q1'\n"), 'q1');
  assert.equal(keyFromConfig('auth:\n  apikey: \n'), null);
});
