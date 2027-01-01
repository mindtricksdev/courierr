// The jobs that make the apps agree: tracks follow Bazarr's languages, Jellyfin's subtitle preference follows Bazarr,
// downloads don't pile up. The rules are tested on ffprobe's and the download client's JSON; the trimmer runs on real
// files with a fake ffmpeg/ffprobe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  linkSync,
  chownSync,
  statSync,
  readFileSync,
  chmodSync,
  readdirSync,
  rmSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { trimmer } from '../src/tracks.mjs';
import { chooseStreams, externalLanguages, keptEndFrom, verifyRemux } from '../src/tracks/rules.mjs';
import { dropped } from '../src/tracks/words.mjs';
import { videoTools } from '../src/tracks/ffmpeg.mjs';
import { languageIntent } from '../src/tracks/intent.mjs';
import { languages } from '../src/languages.mjs';
import { jellyfinCode, preferenceChanges, subtitlePreference } from '../src/subtitles.mjs';
import { decide } from '../src/downloads/rules.mjs';
import { reportNote } from '../src/downloads/words.mjs';
import { bazarrKey } from '../src/keys.mjs';

const LIST = [
  { name: 'Spanish', code2: 'es', code3: 'spa' },
  { name: 'German', code2: 'de', code3: 'deu' },
  { name: 'Portuguese', code2: 'pt', code3: 'por' },
  { name: 'English', code2: 'en', code3: 'eng' },
  { name: 'Korean', code2: 'ko', code3: 'kor' },
  { name: 'French', code2: 'fr', code3: 'fra' },
  { name: 'Russian', code2: 'ru', code3: 'rus' },
  { name: 'Arabic', code2: 'ar', code3: 'ara' },
];
const { code, byName } = languages(LIST);
const ES_EN = ['spa', 'eng'];

// ffprobe's streams, as it prints them (only what the rules read)
const video = (index, more = {}) => ({
  index,
  codec_type: 'video',
  codec_name: 'h264',
  profile: 'High',
  width: 1920,
  height: 1080,
  pix_fmt: 'yuv420p',
  avg_frame_rate: '24000/1001',
  ...more,
});
const audio = (index, language, more = {}) => ({
  index,
  codec_type: 'audio',
  codec_name: 'eac3',
  channels: 6,
  tags: language === undefined ? {} : { language },
  ...more,
});
const sub = (index, language, more = {}) => ({
  index,
  codec_type: 'subtitle',
  codec_name: 'subrip',
  tags: language === undefined ? {} : { language, ...(more.title ? { title: more.title } : {}) },
  disposition: { forced: more.forced ? 1 : 0, hearing_impaired: more.sdh ? 1 : 0 },
});
const probe = (streams, duration = '5400.0') => ({ streams, format: { duration } });

test('tracks: a Blu-ray remux keeps the original audio and the profile’s subtitles (forced and SDH too), drops the rest', () => {
  const p = probe([
    video(0),
    audio(1, 'eng', { codec_name: 'truehd', channels: 8 }),
    audio(2, 'eng'),
    sub(3, 'eng', { forced: true }),
    sub(4, 'eng'),
    sub(5, 'eng', { sdh: true }),
    sub(6, 'ara'),
    sub(7, 'chi'),
    sub(8, 'spa'),
    sub(9, 'rus'),
  ]);
  const { keep, drop } = chooseStreams(p, { wanted: ES_EN, original: byName('English'), code });
  assert.deepEqual(keep, [0, 1, 2, 3, 4, 5, 8]);
  assert.deepEqual(
    drop.map((d) => d.language),
    ['ara', 'zho', 'rus'],
  );
  assert.equal(dropped(drop), '3 subtitles (ara, zho, rus)');
});

test('tracks: a Korean film keeps Korean (original) and English audio, drops the Russian dub; a French film keeps its fre-tagged audio', () => {
  const p = probe([video(0), audio(1, 'kor'), audio(2, 'eng'), audio(3, 'rus'), sub(4, 'eng'), sub(5, 'kor')]);
  const { keep, drop } = chooseStreams(p, { wanted: ES_EN, original: byName('Korean'), code });
  assert.deepEqual(keep, [0, 1, 2, 4]);
  assert.deepEqual(
    drop.map((d) => `${d.type}:${d.language}`),
    ['audio:rus', 'subtitle:kor'],
  );
  assert.equal(dropped(drop), '1 audio (rus), 1 subtitle (kor)');
  const fr = probe([video(0), audio(1, 'fre'), audio(2, 'ger')]);
  assert.deepEqual(chooseStreams(fr, { wanted: ES_EN, original: byName('French'), code }).keep, [0, 1]);
});

test('tracks: untagged audio always stays; untagged subtitles only when no subtitle is in a profile language', () => {
  const withWanted = probe([video(0), audio(1), audio(2, 'und'), sub(3, 'und'), sub(4), sub(5, 'spa')]);
  assert.deepEqual(chooseStreams(withWanted, { wanted: ES_EN, original: 'eng', code }).keep, [0, 1, 2, 5]);
  const without = probe([video(0), audio(1, 'eng'), sub(2, 'und'), sub(3), sub(4, 'ara')]);
  // Nothing in a profile language yet: every subtitle stays (until Bazarr brings one, in the file or next to it)
  assert.deepEqual(chooseStreams(without, { wanted: ES_EN, original: 'eng', code }).keep, [0, 1, 2, 3, 4]);
  assert.deepEqual(
    chooseStreams(without, { wanted: ES_EN, original: 'eng', code, externalWanted: true }).keep,
    [0, 1, 2, 3],
  );
});

test('tracks: never a file without audio; an unknown original language keeps all audio; the rest (cover, fonts, data) always stays', () => {
  const onlyDub = probe([video(0), audio(1, 'rus'), audio(2, 'ara')]);
  assert.deepEqual(chooseStreams(onlyDub, { wanted: ES_EN, original: 'fra', code }).keep, [0, 1, 2]);
  const unknown = probe([video(0), audio(1, 'rus'), audio(2, 'eng'), sub(3, 'rus'), sub(4, 'spa')]);
  assert.deepEqual(chooseStreams(unknown, { wanted: ES_EN, original: byName('Unknown'), code }).keep, [0, 1, 2, 4]);
  const extras = probe([
    video(0),
    audio(1, 'eng'),
    sub(2, 'ara'),
    sub(6, 'eng'),
    { index: 3, codec_type: 'attachment', codec_name: 'ttf' },
    video(4, { codec_name: 'mjpeg', disposition: { attached_pic: 1 } }),
    { index: 5, codec_type: 'data', codec_name: 'bin_data' },
  ]);
  assert.deepEqual(chooseStreams(extras, { wanted: ES_EN, original: 'eng', code }).keep, [0, 1, 6, 3, 4, 5]);
});

test('tracks: no track in the original language, whatever code it has → all audio stays; one language under several codes is one', () => {
  // Filipino (fil) is Radarr's and Bazarr's Tagalog (tgl)
  const list = languages([...LIST, { name: 'Tagalog', code2: 'tl', code3: 'tgl' }]);
  const film = probe([video(0), audio(1, 'fil'), audio(2, 'eng'), audio(3, 'rus')]);
  for (const name of ['Tagalog', 'Filipino'])
    assert.deepEqual(
      chooseStreams(film, { wanted: ES_EN, original: list.byName(name), code: list.code }).keep,
      [0, 1, 2],
    );
  assert.deepEqual(
    ['scr', 'mol', 'pes', 'iw', 'in', 'ea', 'spl'].map((c) => list.code(c)),
    ['hrv', 'ron', 'fas', 'heb', 'ind', 'spa', 'spa'],
  );
  // The original one tagged with a code nobody knows, next to a track in a profile language
  const odd = probe([video(0), audio(1, 'xqz'), audio(2, 'eng'), audio(3, 'rus')]);
  assert.deepEqual(chooseStreams(odd, { wanted: ES_EN, original: 'tgl', code: list.code }).drop, []);
});

test('tracks: Bazarr\'s subtitle files next to a video count ("<name>.es.srt", "<name>.es.forced.srt"), other videos\' don\'t', () => {
  const names = ['Film.mkv', 'Film.es.srt', 'Film.en.forced.ass', 'Film.nfo', 'Other.de.srt', 'Film.xx.srt'];
  assert.deepEqual([...externalLanguages('/m/Film.mkv', { code, list: () => names })].sort(), ['eng', 'spa']);
  // "hi" after a language is "hearing impaired", alone it's Hindi
  const hindi = languages([...LIST, { name: 'Hindi', code2: 'hi', code3: 'hin' }]);
  const heard = (name) => [...externalLanguages('/m/Film.mkv', { code: hindi.code, list: () => [name] })];
  assert.deepEqual([heard('Film.en.hi.srt'), heard('Film.hi.srt')], [['eng'], ['hin']]);
  assert.deepEqual(
    [
      ...externalLanguages('/m/Gone.mkv', {
        code,
        list: () => {
          throw new Error('no');
        },
      }),
    ],
    [],
  );
});

test('tracks: the copy is checked: duration, exactly the streams kept, the video untouched (Dolby Vision included)', () => {
  const before = probe(
    [
      video(0, { side_data_list: [{ side_data_type: 'DOVI configuration record' }] }),
      audio(1, 'eng'),
      audio(2, 'rus'),
      sub(3, 'ger'),
    ],
    '5400.02',
  );
  const keep = [0, 1, 3];
  const good = probe(
    [video(0, { side_data_list: [{ side_data_type: 'DOVI configuration record' }] }), audio(1, 'eng'), sub(2, 'deu')],
    '5400.5',
  );
  assert.equal(verifyRemux(before, good, keep, { code }), null);
  assert.match(verifyRemux(before, { ...good, format: { duration: '5300' } }, keep, { code }), /duration/);
  assert.match(
    verifyRemux(before, probe([good.streams[0], good.streams[1]], '5400'), keep, { code }),
    /it has 2 streams, not 3/,
  );
  assert.match(
    verifyRemux(
      before,
      probe(
        [
          video(0, { pix_fmt: 'yuv420p10le', side_data_list: [{ side_data_type: 'DOVI configuration record' }] }),
          good.streams[1],
          good.streams[2],
        ],
        '5400',
      ),
      keep,
      { code },
    ),
    /pix_fmt/,
  );
  assert.match(
    verifyRemux(before, probe([video(0), good.streams[1], good.streams[2]], '5400'), keep, { code }),
    /side data/,
  );
  assert.match(
    verifyRemux(before, probe([good.streams[0], audio(1, 'eng', { channels: 2 }), good.streams[2]], '5400'), keep, {
      code,
    }),
    /channels/,
  );
});

test("tracks: the copy keeps each track's flags as they were: ffmpeg marks none as default by itself", async () => {
  const flagged = (index, language, disposition) => ({ ...sub(index, language), disposition });
  const none = { default: 0, forced: 0 };
  const before = {
    ...probe([
      video(0, { disposition: { default: 1 } }),
      audio(1, 'eng'),
      flagged(2, 'rus', none),
      flagged(3, 'eng', none),
      flagged(4, 'spa', { default: 1, forced: 1, hearing_impaired: 0 }),
    ]),
    format: { duration: '5400', format_name: 'matroska,webm' },
  };
  const keep = [0, 1, 3, 4];
  let args;
  const tools = videoTools({ run: async (_, given) => ((args = given), { status: 0 }) });
  await tools.remux('in.mkv', 'out.mkv', { keep, format: 'matroska', probed: before });
  const given = args.flatMap((a, i) => (a.startsWith('-disposition') ? [`${a.split(':')[1]} ${args[i + 1]}`] : []));
  assert.deepEqual(given, ['0 default', '1 0', '2 0', '3 default+forced']);

  const copy = (english, spanish) => ({
    ...before,
    streams: [before.streams[0], before.streams[1], flagged(2, 'eng', english), flagged(3, 'spa', spanish)],
  });
  const both = { default: 1, forced: 1 };
  assert.equal(verifyRemux(before, copy(none, both), keep, { code }), null);
  assert.match(verifyRemux(before, copy({ default: 1 }, both), keep, { code }), /stream 2 is now marked default/);
  assert.match(verifyRemux(before, copy(none, { default: 1 }), keep, { code }), /stream 3 is no longer marked forced/);
  // An mp4 always has a default track of each kind
  const mp4 = { ...before, format: { duration: '5400', format_name: 'mov,mp4,m4a' } };
  assert.equal(verifyRemux(mp4, copy({ default: 1 }, both), keep, { code }), null);
});

test("tracks: an mp4's chapter track is neither copied (ffmpeg writes it again) nor compared; the chapters must be there", () => {
  const chapters = [{ id: 0, start_time: '0.0', end_time: '60.0' }];
  const text = (index) => ({ index, codec_type: 'data', codec_name: 'bin_data', codec_tag_string: 'text' });
  const before = { ...probe([video(0), audio(1, 'eng'), audio(2, 'rus'), text(3)]), chapters };
  const { keep, drop } = chooseStreams(before, { wanted: ES_EN, original: 'eng', code });
  assert.deepEqual([keep, drop.map((d) => d.index)], [[0, 1], [2]]);
  const copy = { ...probe([video(0), audio(1, 'eng'), text(2)]), chapters };
  assert.equal(verifyRemux(before, copy, keep, { code }), null);
  assert.match(
    verifyRemux(before, { ...copy, chapters: [], streams: copy.streams.slice(0, 2) }, keep, { code }),
    /chapters are gone/,
  );
  // Without chapters it's a track like any other
  assert.deepEqual(
    chooseStreams({ ...before, chapters: [] }, { wanted: ES_EN, original: 'eng', code }).keep,
    [0, 1, 3],
  );
});

test("tracks: a file's profile in Bazarr goes by its IMDb or TVDB id; by Radarr's own only when one of them has none", async () => {
  const profile = (id, language) => ({ profileId: id, items: [{ language }] });
  const intent = languageIntent({
    client: () => null,
    bazarr: {
      profiles: async () => [profile(1, 'es'), profile(2, 'en')],
      languages: async () => LIST,
      assigned: async () => ({
        series: [{ id: 4, ref: '900201', profile: 2 }],
        movies: [
          { id: 7, ref: 'tt0000099', profile: 2 },
          { id: 12, ref: 'tt0000001', profile: 1 },
          { id: 13, ref: '', profile: 1 },
          { id: 14, ref: 'tt0000014', profile: null },
        ],
      }),
    },
  });
  await intent.refresh();
  const wanted = (f) => intent.profileOf(f).wanted;
  assert.deepEqual(wanted({ kind: 'movie', id: 7, imdb: 'tt0000001' }), ['spa'], "Bazarr's 7 is another movie");
  assert.deepEqual(wanted({ kind: 'movie', id: 7, imdb: 'tt0000055' }), [], 'and none is this one');
  assert.deepEqual(wanted({ kind: 'movie', id: 7 }), ['eng']);
  assert.deepEqual(wanted({ kind: 'movie', id: 13, imdb: 'tt0000013' }), ['spa']);
  assert.deepEqual(wanted({ kind: 'movie', id: 13, imdb: 'tt0000013', primary: false }), [], "another instance's id");
  assert.deepEqual(wanted({ kind: 'movie', id: 14, imdb: 'tt0000014' }), []);
  assert.deepEqual(wanted({ kind: 'show', id: 9, tvdb: 900201 }), ['eng']);
});

/** A fake Bazarr, Radarr, Sonarr, Jellyfin; a fake ffmpeg/ffprobe that "remuxes" by writing a smaller file. */
function trimSetup({
  sessions = () => [],
  streams,
  torrents = [],
  ffmpeg = null,
  duration = '5400.0',
  copyDuration = duration,
  packets = undefined,
  formatName = undefined,
}) {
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
  const radarr = app('radarr', (p) =>
    p.startsWith('/api/v3/movie')
      ? [
          {
            id: 7,
            title: 'Stone Orchard',
            year: 2003,
            originalLanguage: { name: 'Korean' },
            movieFile: { path, size: 4000 },
          },
        ]
      : [],
  );
  const sonarr = app('sonarr', () => []);
  const jellyfin = app('jellyfin', (p) => (p === '/Sessions' ? sessions() : null));
  const bazarr = {
    profiles: async () => [{ profileId: 1, name: 'Default ES EN', items: [{ language: 'es' }, { language: 'en' }] }],
    languages: async () => LIST,
    assigned: async () => ({ series: [], movies: [{ id: 7, ref: '', profile: 1 }] }),
  };
  const client = () => ({ torrents: async () => torrents });
  const ran = [];
  const named = (p) => ({ ...p, format: { ...p.format, format_name: formatName } });
  const before = named(probe(streams, duration));
  const logs = [];
  const run = async (cmd, args) => {
    const all = [cmd, ...args];
    const tool = all.find((a) => a === 'ffmpeg' || a === 'ffprobe');
    ran.push(tool);
    const target = all[all.length - 1];
    if (tool === 'ffprobe') {
      // Where each track ends, read near the end (`packets`: ffprobe's JSON; null: it fails)
      if (all.includes('-read_intervals'))
        return packets === null
          ? { status: 1, stdout: '', stderr: 'Invalid data' }
          : { status: 0, stdout: JSON.stringify(packets ?? { packets: [] }), stderr: '' };
      if (target === path && !ran.includes('ffmpeg')) return { status: 0, stdout: JSON.stringify(before), stderr: '' };
      const kept = JSON.parse(readFileSync(`${target}.keep`, 'utf8'));
      const copied = kept.map(({ i, flags }, n) => ({
        ...before.streams.find((s) => s.index === i),
        index: n,
        disposition: Object.fromEntries(flags.split('+').map((flag) => [flag, 1])),
      }));
      return { status: 0, stdout: JSON.stringify(named(probe(copied, copyDuration))), stderr: '' };
    }
    if (ffmpeg) return ffmpeg(target);
    const keep = [];
    for (let i = 0; i < args.length; i++) if (args[i] === '-map') keep.push({ i: Number(args[i + 1].split(':')[1]) });
    keep.forEach((k, n) => (k.flags = args[args.indexOf(`-disposition:${n}`) + 1]));
    writeFileSync(target, Buffer.alloc(2500));
    writeFileSync(`${target}.keep`, JSON.stringify(keep));
    // The copy's "probe" follows it when it's renamed
    writeFileSync(`${path}.keep`, JSON.stringify(keep));
    return { status: 0, stdout: '', stderr: '' };
  };
  const library = {
    all: () => [{ id: 'abc', type: 'Movie', path: '/media/movies/Stone Orchard (2003)/Stone Orchard (2003).mkv' }],
    get: () => null,
  };
  const notes = [];
  const stateFile = join(dir, 'tracks.json');
  /** Courierr started again, on the same files. */
  const again = (more) =>
    trimmer({
      radarr,
      sonarr,
      jellyfin,
      bazarr,
      client,
      library,
      notify: async (n) => notes.push(n),
      log: (l) => logs.push(l),
      file: stateFile,
      run,
      pauseMs: 0,
      sleep: async () => {},
      ...more,
    });
  return {
    dir,
    path,
    stateFile,
    again,
    t: again(),
    calls,
    ran,
    notes,
    logs,
    file: { kind: 'movie', id: 7, title: 'Stone Orchard (2003)', path, original: 'Korean' },
  };
}

test('tracks: a file is remuxed, checked and swapped in (mode kept); Radarr rescans, Jellyfin refreshes; then it is remembered', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus'), sub(3, 'eng'), sub(4, 'tha')] });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'trimmed');
  const st = statSync(s.path);
  assert.equal(st.size, 2500);
  assert.equal(st.mode & 0o777, 0o640);
  assert.ok(!existsSync(join(s.dir, 'movies', 'Stone Orchard (2003)', '.Stone Orchard (2003).mkv.courierr.partial~')));
  assert.ok(s.calls.includes('radarr POST /api/v3/command {"name":"RescanMovie","movieId":7}'));
  assert.ok(s.calls.some((c) => c.startsWith('jellyfin POST /Items/abc/Refresh?MetadataRefreshMode=Default')));
  assert.equal(s.t.status().trimmed, 1);
  assert.equal(s.t.status().freed, 1500);
  const probes = s.ran.length;
  assert.equal(await s.t.handle(s.file), 'done');
  assert.equal(s.ran.length, probes, 'not probed again');
  rmSync(s.dir, { recursive: true, force: true });
});

test('tracks: a copy shorter than the original is right when a dropped track was the longest; a copy really cut short, or an end that can’t be measured, is refused', async () => {
  // Where each track of the original ends (s): video 10545.6, kept audio 10546.4, the dropped dub 10551.5
  const ends = {
    packets: [
      { stream_index: 0, pts_time: '10545.558', duration_time: '0.042' },
      { stream_index: 1, pts_time: '10546.368', duration_time: '0.032' },
      { stream_index: 2, pts_time: '10551.456', duration_time: '0.032' },
    ],
  };
  assert.equal(keptEndFrom(ends, [0, 1]), 10546.4);
  assert.equal(keptEndFrom(ends, [0, 1], '0.4'), 10546);
  assert.equal(
    keptEndFrom({ packets: [{ stream_index: 2, pts_time: '1' }] }, [0, 1]),
    null,
    'no kept packet: can’t tell',
  );
  const streams = [video(0), audio(1, 'kor'), audio(2, 'rus')];
  const longer = trimSetup({ streams, duration: '10551.488', copyDuration: '10546.368', packets: ends });
  await longer.t.refresh();
  assert.equal(await longer.t.handle(longer.file), 'trimmed', 'the dropped dub was the longest track');
  assert.match(longer.logs.join('\n'), /its longest track was a dropped one \(the kept ones end at 10546\.4 s\)/);
  const cut = trimSetup({ streams, duration: '10551.488', copyDuration: '9000.0', packets: ends });
  await cut.t.refresh();
  assert.equal(await cut.t.handle(cut.file), 'failed', 'really cut short');
  assert.match(cut.t.files().failed[0].why, /duration changed .*kept tracks end at 10546\.4 s/);
  const unknown = trimSetup({ streams, duration: '10551.488', copyDuration: '10546.368', packets: null });
  await unknown.t.refresh();
  assert.equal(await unknown.t.handle(unknown.file), 'failed', 'the end can’t be measured: refused as before');
  for (const x of [longer, cut, unknown]) rmSync(x.dir, { recursive: true, force: true });
});

test('tracks: a file someone is watching is never replaced: not copied, or its copy thrown away; the next run does it', async () => {
  const streams = [video(0), audio(1, 'kor'), audio(2, 'rus')];
  const watched = [
    { UserId: 'u1' },
    {
      NowPlayingItem: { Path: '/media/movies/Stone Orchard (2003)/Stone Orchard (2003).mkv' },
      PlayState: { IsPaused: true },
    },
  ];
  let now = watched;
  const s = trimSetup({ streams, sessions: () => now });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'playing');
  assert.ok(!s.ran.includes('ffmpeg'), 'not copied');
  assert.match(s.logs.join('\n'), /someone is watching it, left for the next run/);
  now = [{ NowPlayingItem: { Path: '/media/movies/The Quiet Harbor (2021)/The Quiet Harbor (2021).mkv' } }];
  assert.equal(await s.t.handle(s.file), 'trimmed', 'another film playing changes nothing');
  // Started during the copy; and Jellyfin not answering just before the swap: can't tell, so it waits too
  for (const then of [
    () => watched,
    () => {
      throw new Error('timeout');
    },
  ]) {
    let asked = 0;
    const s2 = trimSetup({ streams, sessions: () => (asked++ ? then() : []) });
    await s2.t.refresh();
    const before = statSync(s2.path);
    assert.equal(await s2.t.handle(s2.file), 'playing');
    assert.ok(s2.ran.includes('ffmpeg'));
    assert.equal(statSync(s2.path).ino, before.ino, 'the original stays');
    assert.ok(
      !existsSync(join(s2.dir, 'movies', 'Stone Orchard (2003)', '.Stone Orchard (2003).mkv.courierr.partial~')),
    );
    assert.equal(s2.t.files().failed.length, 0, 'not a failure');
    rmSync(s2.dir, { recursive: true, force: true });
  }
  rmSync(s.dir, { recursive: true, force: true });
});

test("tracks: foreign subtitles kept for want of one in the profile's languages go once Bazarr's arrives; nothing is probed before", async () => {
  const streams = [video(0), audio(1, 'kor'), sub(2, 'rus'), sub(3, 'ara')];
  const s = trimSetup({ streams });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'kept');
  assert.equal(await s.t.handle(s.file), 'done');
  const besides = s.path.replace(/mkv$/, '');
  writeFileSync(`${besides}de.srt`, 'x');
  assert.equal(await s.t.handle(s.file), 'done', 'not a profile language');
  assert.deepEqual(s.ran, ['ffprobe']);
  writeFileSync(`${besides}es.srt`, 'x');
  assert.equal(await s.t.handle(s.file), 'trimmed');
  assert.match(s.logs.join('\n'), /removed 2 subtitles/);
  assert.equal(await s.t.handle(s.file), 'done');
  // A tracks.json from before 3.18: everything done is looked at once more
  const old = trimSetup({ streams });
  const st = statSync(old.path);
  const kept = { done: { [old.path]: `${st.size}:${Math.round(st.mtimeMs)}` } };
  writeFileSync(old.stateFile, JSON.stringify(kept));
  const t = old.again();
  await t.refresh();
  assert.equal(await t.handle(old.file), 'kept');
  const later = old.again();
  await later.refresh();
  assert.equal(await later.handle(old.file), 'done', 'remembered after a restart too');
  assert.deepEqual(old.ran, ['ffprobe']);
  writeFileSync(`${old.path.replace(/mkv$/, '')}en.srt`, 'x');
  assert.equal(await t.handle(old.file), 'trimmed');
  for (const x of [s, old]) rmSync(x.dir, { recursive: true, force: true });
});

test('tracks: a file upgraded or deleted while Jellyfin says whether it plays is never replaced by the copy of the old one', async () => {
  for (const [expected, change] of [
    ['changed', (path) => writeFileSync(path, Buffer.alloc(9000))],
    ['missing', (path) => rmSync(path)],
  ]) {
    let asked = 0;
    const s = trimSetup({
      streams: [video(0), audio(1, 'kor'), audio(2, 'rus')],
      // The second time: after the copy, right before the swap
      sessions: () => {
        if (++asked === 2) change(s.path);
        return [];
      },
    });
    await s.t.refresh();
    assert.equal(await s.t.handle(s.file), expected);
    assert.equal(existsSync(s.path) ? statSync(s.path).size : null, expected === 'changed' ? 9000 : null);
    assert.deepEqual(
      readdirSync(dirname(s.path)).filter((name) => name.endsWith('~')),
      [],
      'no copy left',
    );
    rmSync(s.dir, { recursive: true, force: true });
  }
});

test("tracks: a file whose group Courierr can't give is left alone, not copied every time", async (ctx) => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')] });
  const folder = dirname(s.path);
  const { gid } = statSync(s.path);
  const isRoot = process.getuid() === 0;
  const uid = isRoot ? 1000 : process.getuid();
  const group = isRoot ? 1001 : process.getgroups().find((g) => g !== gid);
  try {
    if (group === undefined) return ctx.skip('this user has only one group');
    chownSync(s.path, uid, group);
    const names = readdirSync(folder);
    // None of its groups, and a file made next to it gets another one
    const left = s.again({ uid, gids: [gid] });
    await left.refresh();
    assert.equal(await left.handle(s.file), 'not ours');
    assert.deepEqual([s.ran, readdirSync(folder)], [[], names]);
    // The folder gives its group to what's made in it (setgid)
    chownSync(folder, uid, group);
    chmodSync(folder, 0o2775);
    const given = s.again({ uid, gids: [gid] });
    await given.refresh();
    assert.equal(await given.handle(s.file), 'trimmed');
    assert.equal(statSync(s.path).gid, group);
  } finally {
    rmSync(s.dir, { recursive: true, force: true });
  }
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
  let isAnswering = true;
  const t2 = trimmer({
    radarr: {},
    sonarr: {},
    jellyfin: {},
    bazarr: {
      profiles: async () => [{ profileId: 1, items: [{ language: 'es' }] }],
      languages: async () => LIST,
      assigned: async () => ({ series: [], movies: [{ id: 7, ref: '', profile: 1 }] }),
    },
    client: () => ({
      torrents: async () => {
        if (!isAnswering) throw new Error('no answer');
        return [
          { folder: join(s2.dir, 'movies', 'Stone Orchard (2003)'), files: [{ name: 'Stone Orchard (2003).mkv' }] },
        ];
      },
    }),
    notify: async () => {},
    log: () => {},
    run: async () => assert.fail('probed'),
  });
  await t2.refresh();
  assert.equal(await t2.handle(s2.file), 'seeding');
  // The client doesn't answer when a new import has it asked again: what it was seeding still counts
  isAnswering = false;
  await assert.rejects(t2.refresh(), /no answer/);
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

test('tracks: the first run ends with one short message: the space freed, the files, what was skipped; the log says the same count', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')] });
  await s.t.pass();
  assert.equal(s.notes.length, 1);
  assert.equal(s.notes[0].title, 'Library cleaned up: under 1 MB freed');
  assert.equal(s.notes[0].message, 'Removed unused languages from 1 file.');
  assert.match(s.logs.join('\n'), /Stone Orchard \(2003\): removed 1 audio track \(under 1 MB\)/);
  await s.t.pass();
  assert.equal(s.notes.length, 1, 'once');
  rmSync(s.dir, { recursive: true, force: true });
  // A file skipped (its copy didn't check out): named, with its reason in plain words on the page; never "docker logs"
  const bad = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')], copyDuration: '100' });
  await bad.t.pass();
  assert.equal(bad.notes[0].title, 'Library checked: nothing removed');
  assert.equal(bad.notes[0].message, '1 file was skipped: Stone Orchard (2003).');
  assert.equal(
    bad.t.files().failed[0].reason,
    "The new copy didn't match the original, so the file was left as it was.",
  );
  assert.ok(!/docker/.test(JSON.stringify(bad.notes)));
  rmSync(bad.dir, { recursive: true, force: true });
});

test("subtitles: Bazarr's first language in Jellyfin's own code (spa, not the B form); set for everyone once, then only for new users; everyone kept on Smart", async () => {
  const cultures = [
    { TwoLetterISOLanguageName: 'es', ThreeLetterISOLanguageName: 'spa', ThreeLetterISOLanguageNames: ['spa'] },
    { TwoLetterISOLanguageName: 'de', ThreeLetterISOLanguageName: 'deu', ThreeLetterISOLanguageNames: ['deu', 'ger'] },
    { TwoLetterISOLanguageName: 'pt', ThreeLetterISOLanguageName: 'por', ThreeLetterISOLanguageNames: ['por'] },
  ];
  assert.equal(jellyfinCode(cultures, 'es'), 'spa');
  assert.equal(jellyfinCode(cultures, 'de'), 'deu');
  assert.equal(jellyfinCode(cultures, 'xx'), null);
  // Bazarr's own variant codes: pb is Brazilian Portuguese
  assert.equal(jellyfinCode(cultures, 'pb', code), 'por');
  const ASKED = { SubtitleLanguagePreference: 'spa', SubtitleMode: 'Smart', RememberSubtitleSelections: false };
  const users = [
    {
      Id: 'a',
      Name: 'ana',
      Configuration: { SubtitleLanguagePreference: 'eng', SubtitleMode: 'Always', AudioLanguagePreference: 'eng' },
    },
    { Id: 'b', Name: 'sam', Configuration: { SubtitleLanguagePreference: '', SubtitleMode: 'Default' } },
    { Id: 'c', Name: 'kid', Configuration: ASKED },
  ];
  const first = preferenceChanges(users, 'spa', null);
  assert.deepEqual(
    first.map((c) => [
      c.id,
      c.config.SubtitleLanguagePreference,
      c.config.SubtitleMode,
      c.config.AudioLanguagePreference,
    ]),
    [
      ['a', 'spa', 'Smart', 'eng'],
      ['b', 'spa', 'Smart', undefined],
    ],
  );
  const done = { lang: 'spa', users: ['a', 'b', 'c', 'e'] };
  // ana picked English herself afterwards: her language stays; someone set Default again: Smart; a new user: both
  const later = [
    { Id: 'a', Name: 'ana', Configuration: { ...ASKED, SubtitleLanguagePreference: 'eng' } },
    { Id: 'b', Name: 'sam', Configuration: { ...ASKED, SubtitleMode: 'Default' } },
    users[2],
    { Id: 'd', Name: 'new', Configuration: { SubtitleLanguagePreference: '', SubtitleMode: '' } },
    { Id: 'e', Name: 'tv', Configuration: { ...ASKED, RememberSubtitleSelections: true } },
  ];
  assert.deepEqual(
    preferenceChanges(later, 'spa', done).map((c) => [
      c.id,
      c.config.SubtitleLanguagePreference,
      c.config.SubtitleMode,
      c.config.RememberSubtitleSelections,
    ]),
    [
      ['b', 'spa', 'Smart', false],
      ['d', 'spa', 'Smart', false],
      ['e', 'spa', 'Smart', false],
    ],
  );
  // The profile's language changed: everyone again
  assert.deepEqual(
    preferenceChanges(later, 'eng', done).map((c) => c.id),
    ['b', 'c', 'd', 'e'],
  );

  const posts = [];
  // What someone changes between the list and their turn stays
  const meanwhile = (id) => ({
    Configuration: { ...users.find((u) => u.Id === id).Configuration, HidePlayedInLatest: id },
  });
  const kept = [];
  const jellyfin = {
    get: async (p) => (p === '/Users' ? users : p.startsWith('/Users/') ? meanwhile(p.slice(7)) : cultures),
    post: async (p, body) => (
      kept.push(body.HidePlayedInLatest),
      posts.push([p, body.SubtitleLanguagePreference, body.SubtitleMode])
    ),
  };
  const bazarr = {
    defaultProfile: async () => 1,
    languages: async () => LIST,
    profiles: async () => [{ profileId: 1, name: 'Default ES EN', items: [{ language: 'es' }, { language: 'en' }] }],
  };
  const dir = mkdtempSync(join(tmpdir(), 'courierr-subs-'));
  const job = subtitlePreference({ jellyfin, bazarr, log: () => {}, file: join(dir, 'subtitles.json') });
  await job.run();
  assert.deepEqual(posts, [
    ['/Users/Configuration?userId=a', 'spa', 'Smart'],
    ['/Users/Configuration?userId=b', 'spa', 'Smart'],
  ]);
  assert.deepEqual(kept, ['a', 'b']);
  users[0].Configuration = { ...users[0].Configuration, ...ASKED };
  users[1].Configuration = { ...users[1].Configuration, ...ASKED };
  await subtitlePreference({ jellyfin, bazarr, log: () => {}, file: join(dir, 'subtitles.json') }).run();
  assert.equal(posts.length, 2, 'remembered across restarts');
  rmSync(dir, { recursive: true, force: true });
});

test("subtitles: a user's own language stays: picked just now, while another user can't be changed, or after an empty answer", async () => {
  const cultures = [{ TwoLetterISOLanguageName: 'es', ThreeLetterISOLanguageName: 'spa' }];
  const users = ['ana', 'sam', 'kid'].map((Name) => ({ Id: Name, Name, Configuration: { SubtitleMode: 'Default' } }));
  const language = (name) => users.find((u) => u.Id === name).Configuration.SubtitleLanguagePreference;
  const w = { list: users, refused: 'sam', onRead: () => {} };
  const job = subtitlePreference({
    jellyfin: {
      get: async (path) => {
        if (path === '/Localization/Cultures') return cultures;
        if (path === '/Users') return structuredClone(w.list);
        const user = users.find((u) => path === `/Users/${u.Id}`);
        w.onRead(user);
        return structuredClone(user);
      },
      post: async (path, body) => {
        const user = users.find((u) => path.endsWith(`userId=${u.Id}`));
        if (user.Id === w.refused) throw new Error('Jellyfin: 500');
        user.Configuration = body;
      },
    },
    bazarr: {
      defaultProfile: async () => 1,
      languages: async () => LIST,
      profiles: async () => [{ profileId: 1, name: 'ES', items: [{ language: 'es' }] }],
    },
    log: () => {},
  });
  await assert.rejects(job.run(), /Jellyfin: 500/);
  assert.deepEqual(['ana', 'sam', 'kid'].map(language), ['spa', undefined, 'spa'], 'the others are set');
  // ana picks English, and sam's still can't be changed
  users[0].Configuration.SubtitleLanguagePreference = 'eng';
  await assert.rejects(job.run());
  assert.equal(language('ana'), 'eng');
  w.refused = null;
  await job.run();
  assert.deepEqual(['ana', 'sam'].map(language), ['eng', 'spa']);
  for (const nobody of [null, []]) {
    w.list = nobody;
    await assert.rejects(job.run(), /doesn't list its users/);
  }
  // Picked between the two reads, while only the mode is to be set
  w.list = users;
  users[2].Configuration.SubtitleMode = 'Default';
  w.onRead = (user) => (user.Configuration.SubtitleLanguagePreference = 'fra');
  await job.run();
  assert.deepEqual([language('ana'), language('kid'), users[2].Configuration.SubtitleMode], ['eng', 'fra', 'Smart']);
});

test('downloads: removed only when stopped, complete, in an arr folder, every video (extras aside) in the library and no file shared with another torrent; never-imported ones told after 2 days', () => {
  const NOW = Date.parse('2026-12-21T12:00:00Z');
  const days = (n) => Math.floor((NOW - n * 86400000) / 1000);
  // Each file its own inode; these are in the library (hardlinked there)
  const lib = (ino) => ({ nlink: 2, dev: 1, ino });
  const linkedElsewhere = { nlink: 2, dev: 1, ino: 11 };
  let next = 100;
  const alone = () => ({ nlink: 1, dev: 1, ino: next++ });
  const files = {
    '/d/complete/sonarr/Show.S01/e1.mkv': lib(20),
    '/d/complete/sonarr/Show.S01/e2.mkv': lib(21),
    '/d/complete/sonarr/Show.S01/sample.mkv': alone(),
    '/d/complete/sonarr/Other/e1.mkv': alone(),
    '/d/complete/radarr/Film/film.mkv': linkedElsewhere,
    '/d/complete/Northbound Sky/i.mp4': alone(),
    '/d/complete/radarr/Done/d.mkv': lib(22),
    '/d/complete/radarr/Seed/s.mkv': lib(23),
    '/d/complete/sonarr/Fresh/e1.mkv': alone(),
    '/d/complete/sonarr/Small/e1.mkv': lib(24),
    '/d/complete/sonarr/Small/e2.mkv': alone(),
    '/d/complete/radarr/X1/x.mkv': { nlink: 3, dev: 1, ino: 14 },
    '/d/complete/radarr/X2/x.mkv': { nlink: 3, dev: 1, ino: 14 },
  };
  const stat = (p) => files[p] ?? null;
  const big = 2e9;
  const library = new Set(['1:14', '1:20', '1:21', '1:22', '1:23', '1:24']);
  const torrents = [
    {
      hashString: 'h1',
      name: 'Show.S01',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(30),
      files: [
        { name: 'Show.S01/e1.mkv', length: big },
        { name: 'Show.S01/e2.mkv', length: big },
        { name: 'Show.S01/sample.mkv', length: 50e6 },
      ],
    },
    {
      hashString: 'h2',
      name: 'Other',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(100),
      sizeWhenDone: 4.4e9,
      files: [{ name: 'Other/e1.mkv', length: big }],
    },
    {
      hashString: 'h3',
      name: 'Film',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/radarr',
      doneDate: days(5),
      sizeWhenDone: 2e9,
      files: [{ name: 'Film/film.mkv', length: big }],
    },
    {
      hashString: 'h4',
      name: 'Northbound Sky',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete',
      doneDate: days(14),
      sizeWhenDone: 15e9,
      files: [{ name: 'Northbound Sky/i.mp4', length: big }],
    },
    {
      hashString: 'h5',
      name: 'Missing',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(118),
      sizeWhenDone: 16e9,
      files: [{ name: 'Missing/e1.mkv', length: big }],
    },
    {
      hashString: 'h6',
      name: 'Seeding',
      status: 6,
      percentDone: 1,
      downloadDir: '/d/complete/radarr',
      doneDate: days(1),
      files: [{ name: 'Seed/s.mkv', length: big }],
    },
    {
      hashString: 'h7',
      name: 'Fresh',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(1),
      files: [{ name: 'Fresh/e1.mkv', length: big }],
    },
    // A small episode counts as much as a big one: one not imported keeps the torrent
    {
      hashString: 'h11',
      name: 'Small',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(9),
      sizeWhenDone: 2.2e9,
      files: [
        { name: 'Small/e1.mkv', length: big },
        { name: 'Small/e2.mkv', length: 200e6 },
      ],
    },
    // The same film in two torrents (a cross-seed, hardlinked): neither is removed
    {
      hashString: 'h12',
      name: 'X1',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/radarr',
      doneDate: days(9),
      files: [{ name: 'X1/x.mkv', length: big }],
    },
    {
      hashString: 'h13',
      name: 'X2',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/radarr',
      doneDate: days(9),
      files: [{ name: 'X2/x.mkv', length: big }],
    },
    {
      hashString: 'h8',
      name: 'Half',
      status: 4,
      percentDone: 0.5,
      downloadDir: '/d/complete/sonarr',
      doneDate: 0,
      addedDate: days(10),
      files: [{ name: 'Half/x.mkv', length: big }],
    },
    {
      hashString: 'h9',
      name: 'Music',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/sonarr',
      doneDate: days(10),
      files: [{ name: 'Music/a.flac', length: big }],
    },
    {
      hashString: 'h10',
      name: 'Done',
      status: 0,
      percentDone: 1,
      downloadDir: '/d/complete/radarr',
      doneDate: days(3),
      files: [{ name: 'Done/d.mkv', length: big }],
    },
  ];
  // As the download client gives them (downloadclient.mjs): written here in Transmission's own terms
  const generic = (t) => ({
    id: t.hashString,
    name: t.name,
    active: t.status !== 0,
    complete: t.percentDone === 1,
    folder: t.downloadDir,
    files: t.files.map((f) => ({ name: f.name, size: f.length })),
    size: t.sizeWhenDone ?? 0,
    done: t.doneDate ? t.doneDate * 1000 : null,
    added: (t.addedDate ?? 0) * 1000,
  });
  const out = decide(torrents.map(generic), {
    folders: ['/d/complete/sonarr', '/d/complete/radarr'],
    stat,
    library,
    now: NOW,
  });
  // Whatever its video is, one that isn't in the library isn't imported
  for (const ext of ['mpg', 'ISO', 'ogm', 'divx', 'vob', 'flv', 'rmvb', 'mk3d']) {
    const folder = '/d/complete/sonarr';
    files[`${folder}/Mixed/e2.${ext}`] = alone();
    files[`${folder}/Mixed/e1.mkv`] = lib(20);
    const mixed = ['Mixed/e1.mkv', `Mixed/e2.${ext}`].map((name) => ({ name, size: big }));
    const torrent = { id: 'm', name: 'Mixed', active: false, complete: true, folder, files: mixed, done: 1 };
    const [d] = decide([torrent], { folders: [folder], stat, library, now: NOW });
    assert.equal(`${d.action}: ${d.why}`, 'report: partly imported', ext);
  }
  const by = Object.fromEntries(out.map((d) => [d.torrent.name, `${d.action}: ${d.why}`]));
  assert.deepEqual(by, {
    'Show.S01': 'remove: imported',
    Other: 'report: never imported',
    // Hardlinked, but not into the library: not imported
    Film: 'report: never imported',
    'Northbound Sky': 'report: never imported',
    Missing: 'report: files missing',
    Seeding: 'keep: imported, still seeding',
    Fresh: 'keep: not imported yet',
    Half: 'keep: not complete',
    Music: 'keep: no video',
    Done: 'remove: imported',
    Small: 'report: partly imported',
    X1: 'keep: imported, but another torrent shares its files (a cross-seed)',
    X2: 'keep: imported, but another torrent shares its files (a cross-seed)',
  });
  assert.equal(out.find((d) => d.torrent.name === 'Northbound Sky').outside, true);
  // The library's own file is the torrent's (imported where it lies; its other link is a backup's): never removed
  const [inPlace] = decide([generic(torrents.find((t) => t.name === 'Done'))], {
    folders: ['/d/complete/radarr'],
    stat,
    library,
    libraryPaths: new Set(['/d/complete/radarr/Done/d.mkv']),
    now: NOW,
  });
  assert.equal(`${inPlace.action}: ${inPlace.why}`, "keep: its files are the library's own");
  // One video imported, one not: whether that one is only an extra
  const isLeftOut = (missing, imported) => {
    const files = [missing, imported].map(([name, size]) => ({ name, size }));
    const [d] = decide([{ ...generic(torrents.find((t) => t.name === 'Done')), files }], {
      folders: ['/d/complete/radarr'],
      stat: (path) => (path.endsWith(imported[0]) ? lib(20) : alone()),
      library,
      now: NOW,
    });
    return d.action === 'remove';
  };
  for (const [missing, imported] of [
    [
      ['Comet/Trailer.mkv', 90e6],
      ['Comet/Glass.Comet.2024.mkv', 8e9],
    ],
    [
      ['Comet/glass-comet-sample.mkv', 80e6],
      ['Comet/The.Interview.At.Sea.2024.mkv', 9e9],
    ],
    [
      ['Comet/Interviews/Ana.mkv', 1e9],
      ['Comet/Glass.Comet.2024.mkv', 8e9],
    ],
    [
      ['Lights/Extras/Lights.S00E01.mkv', 1e9],
      ['Lights/Lights.S01E01.mkv', 2e9],
    ],
    [
      ['Lights/Sample/lights.s01e01.mkv', 6e7],
      ['Lights/Lights.S01E01.mkv', 2e9],
    ],
  ])
    assert.equal(isLeftOut(missing, imported), true, missing[0]);
  for (const [missing, imported] of [
    // The word is in the title, or in the torrent's: a small old copy beside a big one
    [
      ['Trailer.Harbor.Movies/Trailer.Harbor.2006.avi', 734e6],
      ['Trailer.Harbor.Movies/Trailer.Harbor.Two.mkv', 8.5e9],
    ],
    [
      ['The.Interview.And.Others/Small.Film.1999.avi', 700e6],
      ['The.Interview.And.Others/Comet.2160p.mkv', 50e9],
    ],
    [
      ['Pack/The.Interview/The.Interview.1999.avi', 700e6],
      ['Pack/Glass.Comet.2160p.mkv', 50e9],
    ],
    // Short episodes with no number that says so
    [
      ['Interviews/Interviews with Ana - 01.mkv', 48e6],
      ['Interviews/Interviews with Ana - 02.mkv', 53e6],
    ],
    [
      ['Extra/Extra.2026.12.01.mp4', 45e6],
      ['Extra/Extra.2026.12.02.mp4', 52e6],
    ],
    [
      ['Pack/Bonus.Night.mp4', 45e6],
      ['Pack/Quiet.Harbor.mp4', 52e6],
    ],
    [
      ['Pack/The.Interview.1999.480p.avi', 290e6],
      ['Pack/Glass.Comet.2024.mkv', 3e9],
    ],
    // A show called so, in its own folder
    [
      ['Pack/Extras/Extras.S01E01.1080p.mkv', 1.5e9],
      ['Pack/Harbor/Harbor.Lights.S01E01.mkv', 2e9],
    ],
  ])
    assert.equal(isLeftOut(missing, imported), false, missing[0]);
  // Imported, but somewhere the arrs don't download to: never removed
  const manual = decide(
    [generic({ ...torrents[0], downloadDir: '/d/complete', files: [{ name: 'sonarr/Show.S01/e1.mkv', length: big }] })],
    { folders: ['/d/complete/sonarr'], stat, library, now: NOW },
  );
  assert.equal(manual[0].action, 'keep');

  const note = reportNote(
    out.filter((d) => d.action === 'report'),
    NOW,
    'Transmission',
  );
  assert.equal(note.title, '5 downloads were never imported');
  assert.match(note.message, /• Northbound Sky \(14 GB\): added by hand, finished 2 weeks ago/);
  assert.match(note.message, /• Missing \(14\.9 GB\): its files are missing/);
  assert.match(note.message, /\nImport them in Radarr or Sonarr, or remove them from Transmission\.$/);
  const one = reportNote(
    out.filter((d) => d.torrent.name === 'Other'),
    NOW,
    'qBittorrent',
  );
  assert.equal(one.title, 'Other was never imported');
  assert.equal(
    one.message,
    'Not in the library, finished 3 months ago. Import it in Radarr or Sonarr, or remove it from qBittorrent.',
  );
  const fromRadarr = reportNote(
    [{ ...out.find((d) => d.torrent.name === 'Film'), app: 'Radarr' }],
    NOW,
    'Transmission',
  );
  assert.equal(
    fromRadarr.message,
    'Not in the library, finished 5 days ago. Import it in Radarr, or remove it from Transmission.',
  );
});

test('tracks: a Matroska file with a cover is left as it is (its copy would have the cover as a video track); an mp4 keeps its own', async () => {
  const cover = { ...video(3, { codec_name: 'mjpeg' }), disposition: { attached_pic: 1 } };
  const streams = [video(0), audio(1, 'kor'), audio(2, 'rus'), cover];
  const s = trimSetup({ streams });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'failed');
  assert.ok(!s.ran.includes('ffmpeg'), 'not copied for nothing');
  assert.match(s.logs.join('\n'), /it has a cover image/);
  // One with nothing to drop is as good as any
  const clean = trimSetup({ streams: [video(0), audio(1, 'kor'), cover] });
  await clean.t.refresh();
  assert.equal(await clean.t.handle(clean.file), 'kept');
  for (const x of [s, clean]) rmSync(x.dir, { recursive: true, force: true });
  // The cover, still one or not in the copy of an mp4
  const before = { streams, format: { duration: '5400', format_name: 'mov,mp4,m4a' } };
  const copy = (disposition) => probe([streams[0], streams[1], { ...cover, index: 2, disposition }], '5400');
  assert.equal(verifyRemux(before, copy({ attached_pic: 1 }), [0, 1, 3], { code }), null);
  assert.match(verifyRemux(before, copy({}), [0, 1, 3], { code }), /no longer marked attached_pic/);
});

const MKV = 'matroska,webm';

test('tracks: no default audio track in an mkv → the original one is to be marked (no commentary nor audio description); an mp4 or a marked one is left', () => {
  const marked = (streams, { format_name = MKV, original = 'kor' } = {}) =>
    chooseStreams({ streams, format: { format_name } }, { wanted: ES_EN, original, code }).mark;
  const flag = (name) => ({ disposition: { [name]: 1 } });
  assert.equal(marked([video(0), audio(1, 'eng'), audio(2, 'kor')]), 2);
  assert.equal(marked([video(0), audio(1, 'kor', flag('comment')), audio(2, 'kor')]), 2);
  assert.equal(marked([video(0), audio(1, 'kor', flag('comment'))]), 1, 'the only one');
  assert.equal(marked([video(0), audio(1, 'eng'), audio(2, 'rus')], { original: null }), 1, 'original unknown');
  assert.equal(marked([video(0), audio(1, 'rus', flag('default')), audio(2, 'kor')]), 2, 'the default one is dropped');
  assert.equal(marked([video(0), audio(1, 'eng', flag('default')), audio(2, 'kor')]), null);
  assert.equal(marked([video(0), audio(1, 'kor', flag('visual_impaired')), audio(2, 'kor')]), 2);
  const titled = audio(1, 'kor', { tags: { language: 'kor', title: "Director's Commentary" } });
  assert.equal(marked([video(0), titled, audio(2, 'kor')]), 2);
  assert.equal(marked([video(0), audio(1, 'eng'), audio(2)]), 2, 'an untagged one may be the original');
  assert.equal(marked([video(0), audio(1, 'kor')], { format_name: 'mov,mp4,m4a' }), null);
  assert.equal(marked([video(0)]), null, 'no audio');
});

test('tracks: an mkv with nothing to drop is copied only to mark its audio as default, checked, and not counted as cleaned up', async () => {
  const s = trimSetup({ streams: [video(0), audio(1, 'kor'), sub(2, 'eng')], formatName: MKV });
  await s.t.refresh();
  assert.equal(await s.t.handle(s.file), 'marked');
  assert.deepEqual(
    JSON.parse(readFileSync(`${s.path}.keep`, 'utf8')).map((k) => k.flags),
    ['0', 'default', '0'],
  );
  assert.equal(statSync(s.path).mode & 0o777, 0o640);
  assert.ok(s.calls.some((c) => c.startsWith('jellyfin POST /Items/abc/Refresh')));
  assert.equal(s.t.status().trimmed, 0);
  assert.deepEqual(s.t.files().trimmed, []);
  assert.match(s.logs.join('\n'), /audio marked as the default track/);
  assert.equal(await s.t.handle(s.file), 'done');

  // Together with a removal: one copy
  const both = trimSetup({ streams: [video(0), audio(1, 'kor'), audio(2, 'rus')], formatName: MKV });
  await both.t.refresh();
  assert.equal(await both.t.handle(both.file), 'trimmed');
  assert.equal(JSON.parse(readFileSync(`${both.path}.keep`, 'utf8'))[1].flags, 'default');

  // AAC isn't worth a copy by itself; made anyway, it gets the mark
  const aac = (...more) => [video(0), audio(1, 'kor', { codec_name: 'aac' }), ...more];
  const fine = trimSetup({ streams: aac(), formatName: MKV });
  await fine.t.refresh();
  assert.equal(await fine.t.handle(fine.file), 'kept');
  const copied = trimSetup({ streams: aac(audio(2, 'rus')), formatName: MKV });
  await copied.t.refresh();
  assert.equal(await copied.t.handle(copied.file), 'trimmed');
  assert.equal(JSON.parse(readFileSync(`${copied.path}.keep`, 'utf8'))[1].flags, 'default');
  // A Matroska file named .mp4 would be written as another format
  const named = `${s.path.slice(0, -3)}mp4`;
  writeFileSync(named, 'x');
  writeFileSync(`${named}.keep`, JSON.stringify([0, 1].map((i) => ({ i, flags: '0' }))));
  assert.equal(await s.t.handle({ ...s.file, path: named }), 'kept');

  // A copy that didn't get the mark is refused; a cover isn't worth losing for it, nor a warning
  const bad = trimSetup({
    streams: [video(0), audio(1, 'kor')],
    formatName: MKV,
    ffmpeg: (target) => {
      writeFileSync(target, 'x');
      writeFileSync(`${target}.keep`, JSON.stringify([0, 1].map((i) => ({ i, flags: '0' }))));
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  await bad.t.refresh();
  assert.equal(await bad.t.handle(bad.file), 'failed');
  assert.equal(statSync(bad.path).size, 4000);
  const cover = { ...video(2, { codec_name: 'mjpeg' }), disposition: { attached_pic: 1 } };
  const covered = trimSetup({ streams: [video(0), audio(1, 'kor'), cover], formatName: MKV });
  await covered.t.refresh();
  assert.equal(await covered.t.handle(covered.file), 'kept');
  assert.ok(!covered.ran.includes('ffmpeg'));
  for (const x of [s, both, fine, copied, bad, covered]) rmSync(x.dir, { recursive: true, force: true });
});

test('tracks: an mp4 refused before 3.16 for its chapter track is tried again; any other failure stays', () => {
  const s = trimSetup({ streams: [video(0)] });
  const why = "the copy didn't check out: 3 streams instead of 4";
  const failed = {
    '/m/Chapters.mp4': { key: '1:1', why },
    '/m/Chapters.mkv': { key: '1:1', why },
    '/m/Broken.mp4': { key: '1:1', why: 'ffmpeg failed (Invalid data)' },
  };
  writeFileSync(s.stateFile, JSON.stringify({ done: {}, waiting: {}, failed }));
  assert.equal(s.again().status().failed, 2);
  rmSync(s.dir, { recursive: true, force: true });
});

test("Bazarr's key is read from its config.yaml's auth section", () => {
  assert.equal(
    bazarrKey('analytics:\n  enabled: false\nauth:\n  apikey: abc123\n  password: x\nsonarr:\n  apikey: nope\n'),
    'abc123',
  );
  assert.equal(bazarrKey("sonarr:\n  apikey: nope\nauth:\n  type: null\n  apikey: 'q1'\n"), 'q1');
  assert.equal(bazarrKey('auth:\n  apikey: \n'), null);
});

test("tracks: a failure of the machine (no space, a disk error, a stop) is tried again; only a copy that didn't check out is remembered", async () => {
  const streams = [video(0), audio(1, 'kor'), audio(2, 'rus')];
  const full = trimSetup({
    streams,
    ffmpeg: async () => ({ status: 1, stdout: '', stderr: 'Error writing trailer: No space left on device' }),
  });
  await full.t.refresh();
  assert.equal(await full.t.handle(full.file), 'retry');
  assert.equal(full.t.status().failed, 0);
  const killed = trimSetup({ streams, ffmpeg: async () => ({ status: null, stdout: '', stderr: '' }) });
  await killed.t.refresh();
  assert.equal(await killed.t.handle(killed.file), 'retry');
  const bad = trimSetup({
    streams,
    ffmpeg: async () => ({ status: 1, stdout: '', stderr: 'Could not find tag for codec none in stream #2' }),
  });
  await bad.t.refresh();
  assert.equal(await bad.t.handle(bad.file), 'failed');
  assert.equal(bad.t.status().failed, 1);
  assert.equal(await bad.t.handle(bad.file), 'failed', 'remembered: not tried again until the file changes');
  // Stopped while the copy is made: nothing remembered, the copy gone
  const stopping = trimSetup({
    streams,
    ffmpeg: async (target) => (writeFileSync(target, 'x'), stopping.t.stop(), { status: 0, stdout: '', stderr: '' }),
  });
  await stopping.t.refresh();
  assert.equal(await stopping.t.handle(stopping.file), 'stopped');
  assert.equal(stopping.t.status().failed, 0);
  assert.ok(
    !existsSync(join(stopping.dir, 'movies', 'Stone Orchard (2003)', '.Stone Orchard (2003).mkv.courierr.partial~')),
  );
  for (const x of [full, killed, bad, stopping]) rmSync(x.dir, { recursive: true, force: true });
});
