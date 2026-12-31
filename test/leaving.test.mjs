// What's in Janitorr's Leaving Soon: told once, by day, together; whoever asked for it is reminded on WhatsApp to play
// it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { freeSpaceIn, janitorrAhead, leavingAhead } from '../src/janitorr.mjs';
import { setup, jf } from './fakes.mjs';

const MIN = 60000;
const DAY = 86400000;
const at = (id) => `\nhttps://watch.example/web/#/details?id=${id}`;
const noon = () => new Date().setHours(12, 0, 0, 0);
const PEOPLE = {
  1: { email: 'ana@example.com', displayName: 'Ana', jellyfinUserId: 'u-ana' },
  2: { displayName: 'sam', jellyfinUserId: 'u-sam' },
};

const comet = jf.movie('m-comet', 'Glass Comet', 2024, 700301);
const cometLeaving = jf.movie('ls-comet', 'Glass Comet', 2024, 700301, {
  path: '/data/leaving_soon/movies/media/Glass Comet (2024)/x.mkv',
});
const copper = jf.series('s-copper', 'Copper Lane', 2026, { tvdb: 900201, tmdb: 800201 });
const show = [
  copper,
  jf.season('s1', copper, 1),
  ...[1, 2, 3, 4].map((n) => jf.episode(`e${n}`, copper, 1, n, `Part ${n}`)),
];
const LS = '/data/leaving_soon/tv/media/Copper Lane (2026)';
const copperLs = jf.series('ls-copper', 'Copper Lane', 2026, { tvdb: 900201, tmdb: 800201, path: LS });
const showLeaving = [
  copperLs,
  jf.season('ls-s1', copperLs, 1),
  jf.episode('ls-e1', copperLs, 1, 1, 'Part 1', { path: `${LS}/Season 01/x.mkv` }),
];

const folder = mkdtempSync(join(tmpdir(), 'courierr-janitorr-'));
after(() => rmSync(folder, { recursive: true, force: true }));
const settingsFile = join(folder, 'application.yml');
/** Janitorr's application.yml, with these lines under `application:` (null: not mounted), as changed at `changedAt`. */
function janitorrSays(lines, changedAt) {
  if (!lines) return rmSync(settingsFile, { force: true });
  writeFileSync(settingsFile, ['application:', ...lines, ...LEVELS].join('\n  '));
  utimesSync(settingsFile, changedAt / 1000, changedAt / 1000);
}
const LEVELS = [
  'media-deletion:',
  '  movie-expiration:',
  '    15: 60d',
  '    60: 90d',
  '  season-expiration:',
  '    10: 20d',
  '    60: 120d',
];
/** What its log says at each run: the free space (%), by how many days before `now`. */
const runsLog = (now, free) =>
  Object.entries(free)
    .map(([days, percent]) => [now - days * DAY, percent])
    .sort(([a], [b]) => a - b)
    .map(
      ([ms, percent]) =>
        `${new Date(ms).toISOString()}  INFO 1 --- [scheduling-1] c.g.s.j.cleanup.AbstractCleanupSchedule  : Free disk space: ${percent}%\n`,
    )
    .join('');
const ALWAYS = { 3: 36.1, 2: 36, 1: 35.96273844614417, 0: 35.9 };

/**
 * movie, tv: who asked for the movie and for season 1 (their number in PEOPLE); days: how long ago, for each; janitorr:
 * janitorrSays()'s lines; free: the disk's free space, runsLog()'s.
 */
async function world({
  movie = 1,
  tv = 1,
  days = { movie: 122, tv: 122 },
  janitorr = ['leaving-soon: 14d'],
  free = ALWAYS,
  clock = { at: noon() },
  dataDir,
  items = [comet, ...show],
} = {}) {
  const w = { clock, down: false };
  const start = clock.at;
  janitorrSays(janitorr, start - 30 * DAY);
  writeFileSync(join(folder, 'janitorr.log'), runsLog(start, free));
  const asked = (id, by, ago, more = {}) => {
    const createdAt = ago && new Date(start - ago * 86400000).toISOString();
    return { mediaInfo: { requests: by ? [{ id, status: 5, createdAt, ...more }] : [] } };
  };
  w.t = await setup({
    now: () => clock.at,
    dataDir,
    cfg: { janitorrDir: folder },
    jellyfin: { items: [...items] },
    seerr: (method, path) => {
      const p = path.split('?')[0];
      if (p === '/api/v1/request' || p === '/api/v1/issue') return [200, { results: [] }];
      if (w.down) return [500, {}];
      if (p === '/api/v1/movie/700301') return [200, asked(11, movie, days.movie)];
      if (p === '/api/v1/tv/800201') return [200, asked(12, tv, days.tv, { seasons: [{ seasonNumber: 1 }] })];
      if (p === '/api/v1/request/11') return [200, { requestedBy: PEOPLE[movie] }];
      if (p === '/api/v1/request/12') return [200, { requestedBy: PEOPLE[tv] }];
    },
  });
  w.t.jellyfin.watched = {};
  w.check = (minutes = 0) => ((clock.at += minutes * MIN), w.t.app.leaving.check());
  w.leave = async (...list) => {
    w.t.jellyfin.items.push(...list);
    await w.t.rescan();
    await w.check();
  };
  w.told = () => w.t.notes().filter((n) => n.group === 'jellyfin_leaving');
  await w.check();
  return w;
}
const run = (name, options, fn) =>
  test(name, async () => {
    const w = await world(options);
    try {
      await fn(w);
    } finally {
      await w.t.stop();
    }
  });

run('a movie: told once, and whoever asked for it is reminded', {}, async (w) => {
  await w.leave(cometLeaving);
  assert.deepEqual(w.told(), [], 'waits for what comes with it');
  await w.check(6);
  await w.check(60);
  const [n, ...more] = w.told();
  assert.deepEqual(more, []);
  assert.deepEqual(
    [n.title, n.message],
    [
      'Glass Comet is leaving in 2 weeks',
      'It stays if someone watches it. Requested 4 months ago by Ana, who gets a WhatsApp reminder.',
    ],
  );
  assert.equal(n.whatsapp_to, 'ana@example.com');
  assert.equal(
    n.whatsapp_message,
    `Glass Comet will be removed in about 2 weeks because nobody has watched it lately. You requested it 4 months ago. Play it before then to keep it, or request it again later.${at('m-comet')}`,
  );
});

run('several of one person: one message, with how far they are', {}, async (w) => {
  w.t.jellyfin.watched['u-ana'] = { e1: { Played: true }, e2: { Played: true } };
  await w.leave(cometLeaving, ...showLeaving);
  await w.check(6);
  const [n, ...more] = w.told();
  assert.deepEqual(more, []);
  assert.equal(n.title, '2 titles are leaving in 2 weeks');
  const lines = n.whatsapp_message.split('\n');
  assert.equal(lines[0], 'These will be removed in about 2 weeks because nobody has watched them lately:');
  assert.ok(lines.includes('• Glass Comet (requested 4 months ago)'));
  assert.ok(lines.includes("• Copper Lane season 1 (requested 4 months ago, you're on episode 3 of 4)"));
  assert.ok(lines.includes(at('s1').trim()));
  assert.equal(lines.at(-1), 'Play them before then to keep them, or request them again later.');
});

const TOGETHER = 'Each stays if someone watches it.';
for (const [when, days, message] of [
  [
    'at the same time: said once',
    { movie: 122, tv: 120 },
    `Glass Comet and Copper Lane season 1. ${TOGETHER} Requested 4 months ago by Ana, who gets a WhatsApp reminder.`,
  ],
  [
    'at different times: each its own',
    { movie: 122, tv: 21 },
    `Glass Comet (requested 4 months ago) and Copper Lane season 1 (requested 3 weeks ago). ${TOGETHER} Requested by Ana, who gets a WhatsApp reminder.`,
  ],
  [
    'when is only known for one',
    { movie: 122 },
    `Glass Comet (requested 4 months ago) and Copper Lane season 1. ${TOGETHER} Requested by Ana, who gets a WhatsApp reminder.`,
  ],
  [
    "when isn't known",
    {},
    `Glass Comet and Copper Lane season 1. ${TOGETHER} Requested by Ana, who gets a WhatsApp reminder.`,
  ],
])
  run(`several asked for ${when}`, { days }, async (w) => {
    await w.leave(cometLeaving, ...showLeaving);
    await w.check(6);
    assert.deepEqual(
      w.told().map((n) => n.message),
      [message],
    );
    // The WhatsApp text says it beside each, as far as it's known
    const [first, , second] = w.told()[0].whatsapp_message.split('\n').slice(1);
    const known = (ago) => (ago ? /^• .+ \(requested \d (months|weeks) ago\)$/ : /^• [^(]+$/);
    assert.match(first, known(days.movie));
    assert.match(second, known(days.tv));
  });

for (const [when, janitorr, leaving, removed] of [
  ['a month ahead', ['leaving-soon: 30d'], 'in 4 weeks', 'in about 4 weeks'],
  ["when isn't sure", ['leaving-soon-threshold-offset-percent: 5'], 'soon', 'soon'],
  ['its settings not mounted', null, 'soon', 'soon'],
])
  run(`how long is what Janitorr's settings say: ${when}`, { janitorr }, async (w) => {
    await w.leave(cometLeaving);
    await w.check(6);
    await w.leave(...showLeaving);
    await w.check(6);
    assert.deepEqual(
      w.told().map((n) => n.title),
      [`Glass Comet is leaving ${leaving}`, `Copper Lane season 1 is leaving ${leaving}`],
    );
    for (const n of w.told()) assert.ok(n.whatsapp_message.includes(` will be removed ${removed} because `));
  });

for (const [when, free, movie, tv] of [
  ['the disk filled past a level', { 3: 16, 1.1: 16, 0.9: 14.9, 0: 14.8 }, 'within', 'in'],
  ['it was past it, and back since', { 3: 16, 1.1: 14.9, 0.9: 14.9, 0: 16 }, 'within', 'in'],
  ['long past it', { 4: 16, 3: 14, 2: 14, 1: 13, 0: 14 }, 'in', 'in'],
  ['too little of its log', { 0.5: 36, 0: 36 }, 'within', 'within'],
])
  run(`some may go sooner: ${when}`, { free }, async (w) => {
    await w.leave(cometLeaving);
    await w.check(6);
    await w.leave(...showLeaving);
    await w.check(6);
    assert.deepEqual(
      w.told().map((n) => n.title),
      [`Glass Comet is leaving ${movie} 2 weeks`, `Copper Lane season 1 is leaving ${tv} 2 weeks`],
    );
    const said = { in: 'removed in about 2 weeks', within: 'removed within 2 weeks' };
    assert.ok(w.told()[0].whatsapp_message.includes(said[movie]));
    assert.ok(w.told()[1].whatsapp_message.includes(said[tv]));
  });

run('its settings changed meanwhile: followed; several titles', {}, async (w) => {
  janitorrSays(['leaving-soon: 7d'], w.clock.at);
  await w.leave(cometLeaving, ...showLeaving);
  await w.check(6);
  assert.equal(w.told()[0].title, '2 titles are leaving within 7 days', 'some may have had less left');
  assert.match(w.told()[0].whatsapp_message, /^These will be removed within 7 days because /);
});

test("Janitorr's settings, however they're written", () => {
  const days = (...lines) => (leavingAhead(lines.join('\n')) ?? NaN) / 86400000;
  const own = (...lines) => days('application:', ...lines.map((l) => `  ${l}`));
  assert.equal(own('dry-run: false'), 14, "not there: Janitorr's own default");
  for (const line of [
    'leaving-soon: 30d # a month ahead',
    'leaving-soon: "30d"',
    "leavingSoon: '30D'",
    '"leaving-soon": 30d',
    'leaving-soon : 30d',
    'leaving-soon: 735h',
    'leaving-soon: P30D',
    'leaving-soon: PT720H',
  ])
    assert.equal(own(line), 30, line);
  assert.equal(own('leaving-soon: 30d', 'leaving-soon-threshold-offset-percent: 0'), 30);
  const around = ['# leaving-soon: 1d', 'file-system:', '  leaving-soon: 2d', 'application: # its rules', ''];
  const nested = [
    '  media-deletion:',
    '    leaving-soon: 3d',
    '# note',
    '  leaving-soon: 30d',
    '  episode-deletion:',
    '    leaving-soon: 5d',
    'clients:',
    '  leaving-soon: 4d',
  ];
  assert.equal(days(...around, ...nested), 30, "only application's own");
  for (const line of [
    'leaving-soon-threshold-offset-percent: 5',
    'leaving-soon-threshold-offset-percent: "${OFFSET}"',
    'leaving-soon: 0d',
    'leaving-soon: 30',
    'leaving-soon: ${AHEAD}',
    'leaving-soon:',
    'leaving-soon: ""',
    'leaving-soon: *days',
    'leaving-soon: >',
    'leaving-soon:\n    30d',
    'leaving-soon-threshold-offset-percent:\n    5',
    'leaving-soon: 14d\n  leavingSoon: 30d',
    '<<: *ours',
    '? leaving-soon\n  : 30d',
    'media-deletion: { enabled: true }',
    'exclusion-tags: [{ a: b }]',
  ])
    assert.equal(own(line), NaN, `not sure: ${line}`);
  assert.equal(own('exclusion-tags:', '  - "keep: it" # a list', "  - 'x'", '  - keep too', 'leaving-soon: 30d'), 30);
  assert.equal(own('exclusion-tags: [keep, "it"]', 'leaving-soon: 30d'), 30);
  assert.equal(days('application: { leaving-soon: 30d }'), NaN);
  const theirs = [
    'clients:',
    '  sonarr: &arr { url: x }',
    '  radarr:',
    '    <<: *arr',
    '    note: |',
    '      any text',
  ];
  assert.equal(days(...theirs, 'application:', '  leaving-soon: 30d'), 30, "other sections' own business");
  assert.equal(days('"application":', '  leaving-soon: 30d'), 30);
  assert.equal(days('clients:', '  leaving-soon: 4d'), NaN, 'not its settings');
  assert.equal(days(''), NaN);
  assert.equal(days('---', 'application:', '  leaving-soon: 30d'), 30);
  assert.equal(days('application:', '  leaving-soon: 30d', '---', 'application:', '  leaving-soon: 7d'), NaN, 'which?');
});

test("Janitorr's settings, wherever they are in its folder; not there or not to be read: the log says why", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-janitorr-'));
  const lines = [];
  const read = janitorrAhead({ dir, log: (line) => lines.push(line.replaceAll(dir, '/janitorr')) });
  const ahead = async () => (await read([]))?.ms;
  try {
    assert.equal(await ahead(), undefined);
    mkdirSync(join(dir, 'config'));
    writeFileSync(join(dir, 'config', 'application.yml'), 'application:\n  leaving-soon: 30d');
    assert.equal(await ahead(), 30 * 86400000);
    writeFileSync(join(dir, 'application.yml'), 'application:\n  leaving-soon: 7d');
    assert.equal(await ahead(), 7 * 86400000);
    rmSync(join(dir, 'config'), { recursive: true });
    rmSync(join(dir, 'application.yml'));
    // What Docker makes of a file that isn't there: a folder
    mkdirSync(join(dir, 'application.yml'));
    assert.equal(await ahead(), undefined);
    assert.deepEqual(lines, [
      "leaving soon: can't say when, no application.yml in /janitorr",
      "leaving soon: can't say when, /janitorr/application.yml can't be read (EISDIR)",
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('how sure the time is, from its log of the days before, its settings and the tags it goes by', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-janitorr-'));
  const now = Date.now();
  const logs = join(dir, 'data', 'logs');
  mkdirSync(logs, { recursive: true });
  const tagRules = (...lines) => ['tag-based-deletion:', ...lines.map((line) => `  ${line}`)];
  const schedules = ['schedules:', '  - tag: Short', '    expiration: 7d'];
  const always = 'minimum-free-disk-percent: 100';
  const tags = tagRules('enabled: true', always, ...schedules);
  let tagged = [];
  const arrs = () => [{ get: async (path) => (assert.equal(path, '/api/v3/tag/detail'), tagged) }];
  const ahead = janitorrAhead({ dir, arrs });
  const isExact = async (isMovie = true) => (await ahead([{ isMovie, since: now }]))?.isExact;
  const say = (lines, days = 30, top = '') => {
    const file = join(dir, 'application.yml');
    writeFileSync(file, `${top}${['application:', ...lines].join('\n  ')}\n`);
    utimesSync(file, (now - days * DAY) / 1000, (now - days * DAY) / 1000);
  };
  try {
    say([...LEVELS, ...tags]);
    writeFileSync(join(logs, 'janitorr.log'), runsLog(now, { 0.1: 36, 0: 36 }));
    assert.equal(await isExact(), false, 'only today');
    const before = (day, free) =>
      writeFileSync(join(logs, `janitorr.log.2026-01-0${day}.0.gz`), gzipSync(runsLog(now, free)));
    before(1, { 4: 14 });
    before(2, { 2: 36, 1.5: 36 });
    before(3, { 1: 36, 0.5: 36 });
    assert.equal(await isExact(), true);
    before(3, { 1: 36, 0.5: 14 });
    assert.equal(await isExact(), false);
    assert.equal(await isExact(false), true, 'its own levels');
    before(3, { 1: 36, 0.5: 61 });
    assert.equal(await isExact(), false, 'nothing went for a while');
    before(3, { 0.5: 36 });
    assert.equal(await isExact(), true, 'once a day');
    before(2, { 2: 36 });
    assert.equal(await isExact(), false, 'it did not run for longer than a day');
    before(2, { 2: 36, 1.5: 36 });
    before(3, { 1: 36, 0.5: 36 });
    writeFileSync(join(logs, 'janitorr.log.2026-01-04.0.gz'), 'not gzip');
    say([...LEVELS, ...tags]);
    assert.equal(await isExact(), false, 'a log that cannot be read');
    rmSync(join(logs, 'janitorr.log.2026-01-04.0.gz'));

    tagged = [
      { label: 'short', seriesIds: [] },
      { label: 'other', movieIds: [1] },
    ];
    assert.equal(await isExact(), true, 'a tag nothing has');
    tagged = [{ label: 'short', movieIds: [1] }];
    assert.equal(await isExact(), false, 'may go by its tag, sooner');
    say([...LEVELS, ...tagRules(always, ...schedules)]);
    assert.equal(await isExact(), false, 'on unless turned off');
    say([...LEVELS, ...tagRules(...schedules)]);
    assert.equal(await isExact(), undefined, 'by its tag only once the disk is fuller (20% unless set): no known day');
    say([...LEVELS, ...tagRules(...schedules)], 30, 'file-system:\n  access: no\n');
    assert.equal(await isExact(), false, 'the disk is not looked at');
    say([...LEVELS, ...tags.map((line) => line.replace('true', 'false'))]);
    assert.equal(await isExact(), true, 'tags not used');
    tagged = Promise.reject(new Error('down'));
    say([...LEVELS, ...tags]);
    assert.equal(await isExact(), false, "an app that doesn't answer");
    say(LEVELS, 0.5);
    assert.equal(await isExact(), false, 'changed today');
  } finally {
    rmSync(dir, { recursive: true });
  }
  assert.deepEqual(freeSpaceIn('2026-01-01T00:00:00.000Z  INFO x : Deleting movie (Free disk space: 3%)'), []);
});

run('two people: each only what they asked for', { tv: 2 }, async (w) => {
  await w.leave(cometLeaving, ...showLeaving);
  await w.check(6);
  assert.deepEqual(
    w
      .told()
      .map((n) => [n.title, n.whatsapp_to])
      .sort(),
    [
      ['Copper Lane season 1 is leaving in 2 weeks', 'sam'],
      ['Glass Comet is leaving in 2 weeks', 'ana@example.com'],
    ],
  );
});

run('who watched it all, and what nobody asked for: the phones only', { movie: null }, async (w) => {
  w.t.jellyfin.watched['u-ana'] = Object.fromEntries([1, 2, 3, 4].map((n) => [`e${n}`, { Played: true }]));
  await w.leave(cometLeaving, ...showLeaving);
  await w.check(6);
  assert.deepEqual(
    w
      .told()
      .map((n) => [n.title, n.message, n.whatsapp_to])
      .sort(),
    [
      [
        'Copper Lane season 1 is leaving in 2 weeks',
        'It stays if someone watches it. Requested 4 months ago by Ana, who has watched it.',
        undefined,
      ],
      ['Glass Comet is leaving in 2 weeks', 'It stays if someone watches it.', undefined],
    ],
  );
});

const daysAgo = (n) => new Date(noon() - n * 86400000).toISOString();
/** Season 1, all watched by Ana: each episode that many days ago (null: Jellyfin doesn't say when). */
const watchedAgo = (...days) =>
  Object.fromEntries(days.map((n, i) => [`e${i + 1}`, { Played: true, ...(n && { LastPlayedDate: daysAgo(n) }) }]));
for (const [when, watched, says] of [
  ['the last play counts', [120, 92, null, 121], 'Requested 4 months ago by Ana, who watched it 3 months ago.'],
  ['in the same month: said once', [121, 120, 119, 118], 'Requested and watched 4 months ago by Ana.'],
])
  run(`when it was watched, ${when}`, {}, async (w) => {
    w.t.jellyfin.watched['u-ana'] = watchedAgo(...watched);
    await w.leave(...showLeaving);
    await w.check(6);
    const [n] = w.told();
    assert.deepEqual([n.message, n.whatsapp_to], [`It stays if someone watches it. ${says}`, undefined]);
  });

run('neither when it was requested nor when it was watched is known: neither is said', { days: {} }, async (w) => {
  w.t.jellyfin.watched['u-ana'] = watchedAgo(null, null, null, null);
  await w.leave(...showLeaving);
  await w.check(6);
  assert.equal(w.told()[0].message, 'It stays if someone watches it. Requested by Ana, who has watched it.');
});

for (const [when, comet, says] of [
  ['about the same time: when', 93, 'who watched them 3 months ago.'],
  ['different times: only that they were', 30, 'who has watched them.'],
])
  run(`several watched at ${when}`, {}, async (w) => {
    w.t.jellyfin.watched['u-ana'] = {
      ...watchedAgo(92, 92, 92, 92),
      'm-comet': { Played: true, LastPlayedDate: daysAgo(comet) },
    };
    await w.leave(cometLeaving, ...showLeaving);
    await w.check(6);
    assert.ok(w.told()[0].message.endsWith(` Requested 4 months ago by Ana, ${says}`), w.told()[0].message);
  });

const listed = { ...jf.episode('missing-5', copper, 1, 5, 'Part 5'), Path: undefined };
run('an episode a plugin lists as missing (no file) is none to watch', { items: [...show, listed] }, async (w) => {
  w.t.jellyfin.watched['u-ana'] = { e1: { Played: true } };
  await w.leave(...showLeaving);
  await w.check(6);
  assert.match(w.told()[0].whatsapp_message, /You're on episode 2 of 4\./);
});

run('stopped mid-episode: that one', {}, async (w) => {
  w.t.jellyfin.watched['u-ana'] = { e1: { Played: true }, e2: { PlaybackPositionTicks: 5 } };
  await w.leave(...showLeaving);
  await w.check(6);
  assert.match(
    w.told()[0].whatsapp_message,
    /lately\. You requested it 4 months ago\. You're on episode 2 of 4\. Play it/,
  );
});

run('at night it waits for the morning', { clock: { at: new Date().setHours(23, 0, 0, 0) } }, async (w) => {
  await w.leave(cometLeaving);
  await w.check(6);
  assert.deepEqual(w.told(), []);
  await w.check(11 * 60);
  assert.equal(w.told().length, 1);
});

run("Seerr doesn't answer: tried again, a day later told without it", {}, async (w) => {
  w.down = true;
  await w.leave(cometLeaving);
  await assert.rejects(w.check(6));
  assert.deepEqual(w.told(), []);
  await w.check(24 * 60);
  assert.deepEqual(
    w.told().map((n) => [n.title, n.whatsapp_to]),
    [['Glass Comet is leaving in 2 weeks', undefined]],
  );
});

run(
  'gone for a moment (Janitorr rebuilds its folder): not told again; back after a week: told again',
  {},
  async (w) => {
    await w.leave(cometLeaving);
    await w.check(6);
    const without = async () => {
      w.t.jellyfin.items.splice(
        w.t.jellyfin.items.findIndex((i) => i.Id === 'ls-comet'),
        1,
      );
      await w.t.rescan();
    };
    await without();
    await w.check(60);
    await w.leave(cometLeaving);
    await w.check(6);
    assert.equal(w.told().length, 1);
    await without();
    await w.check(7 * 24 * 60);
    await w.leave(cometLeaving);
    await w.check(6);
    assert.equal(w.told().length, 2);
  },
);

run('Janitorr only rehearses: not told, until it deletes for real', { janitorr: ['dry-run: true'] }, async (w) => {
  await w.leave(cometLeaving);
  const asked = w.t.seerr.calls.length;
  await w.check(6);
  await w.check(6);
  assert.deepEqual(w.told(), []);
  assert.equal(w.t.seerr.calls.length, asked, 'nobody is asked about it meanwhile');
  assert.equal(w.t.logs.filter((l) => l.includes('dry-run')).length, 1);
  // Even with something else there that isn't read
  janitorrSays(['dry-run: "true"', 'episode-deletion: { enabled: false }'], w.clock.at);
  await w.check(6);
  assert.deepEqual(w.told(), []);
  janitorrSays(['dry-run: false'], w.clock.at);
  await w.check();
  assert.deepEqual(
    w.told().map((n) => n.title),
    ['Glass Comet is leaving within 2 weeks'],
  );
});

test("came while Courierr wasn't looking: it may go sooner; no MQTT, no word of WhatsApp", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'courierr-leaving-'));
  const items = [comet, ...show];
  let w = await world({ dataDir, items });
  try {
    await w.leave();
    await w.t.stop();
    w.clock.at += 5 * DAY;
    w = await world({ dataDir, items: [...items, cometLeaving], clock: w.clock });
    w.t.app.mqtt.configured = () => false;
    await w.check(6);
    assert.deepEqual(
      w.told().map((n) => [n.title, n.message]),
      [['Glass Comet is leaving within 2 weeks', 'It stays if someone watches it. Requested 4 months ago by Ana.']],
    );
    await w.leave(...showLeaving);
    await w.check(6);
    assert.equal(w.told()[1].title, 'Copper Lane season 1 is leaving in 2 weeks', 'looking again');
  } finally {
    await w.t.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('told is written down before the message goes: a crash in between never tells it twice', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'courierr-leaving-'));
  const w = await world({ dataDir, items: [comet] });
  try {
    const written = [];
    const { publish } = w.t.mqtt;
    w.t.mqtt.publish = (topic, ...rest) => {
      if (topic === 'arr/notify') written.push(JSON.parse(readFileSync(join(dataDir, 'leaving.json'), 'utf8')));
      return publish.call(w.t.mqtt, topic, ...rest);
    };
    await w.leave(cometLeaving);
    await w.check(6);
    assert.equal(w.told().length, 1);
    assert.deepEqual(
      written.map((state) => Object.values(state).map((x) => x.told)),
      [[w.clock.at]],
    );
  } finally {
    await w.t.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('there at the very first start: not told; told ones stay told after a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'courierr-leaving-'));
  const items = [comet, ...show, cometLeaving];
  let w = await world({ dataDir, items });
  try {
    await w.check(6);
    assert.deepEqual(w.told(), []);
    await w.leave(...showLeaving);
    await w.check(6);
    assert.deepEqual(
      w.told().map((n) => n.title),
      ['Copper Lane season 1 is leaving in 2 weeks'],
    );
    await w.t.stop();
    w = await world({ dataDir, items: [...items, ...showLeaving], clock: w.clock });
    await w.check(6);
    assert.deepEqual(w.told(), []);
  } finally {
    await w.t.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
