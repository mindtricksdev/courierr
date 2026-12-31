// What's in Janitorr's Leaving Soon: told once, by day, together; whoever asked for it is reminded on WhatsApp to play
// it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { janitorrAhead, leavingAhead } from '../src/janitorr.mjs';
import { setup, jf } from './fakes.mjs';

const MIN = 60000;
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
/** Janitorr's application.yml, with these lines under `application:` (null: not mounted). */
const janitorrSays = (lines) =>
  lines ? writeFileSync(settingsFile, ['application:', ...lines].join('\n  ')) : rmSync(settingsFile, { force: true });

/**
 * movie, tv: who asked for the movie and for season 1 (their number in PEOPLE); days: how long ago, for each; janitorr:
 * janitorrSays()'s.
 */
async function world({
  movie = 1,
  tv = 1,
  days = { movie: 122, tv: 122 },
  janitorr = ['leaving-soon: 14d'],
  clock = { at: noon() },
  dataDir,
  items = [comet, ...show],
} = {}) {
  const w = { clock, down: false };
  janitorrSays(janitorr);
  const start = clock.at;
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

run('its settings changed meanwhile: followed; several titles', {}, async (w) => {
  janitorrSays(['leaving-soon: 7d']);
  await w.leave(cometLeaving, ...showLeaving);
  await w.check(6);
  assert.equal(w.told()[0].title, '2 titles are leaving in 7 days');
  assert.match(w.told()[0].whatsapp_message, /^These will be removed in about 7 days because /);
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
  ])
    assert.equal(own(line), NaN, `not sure: ${line}`);
  assert.equal(days('"application":', '  leaving-soon: 30d'), 30);
  assert.equal(days('clients:', '  leaving-soon: 4d'), NaN, 'not its settings');
  assert.equal(days(''), NaN);
});

test("Janitorr's settings, wherever they are in its folder; not there or not to be read: the log says why", () => {
  const dir = mkdtempSync(join(tmpdir(), 'courierr-janitorr-'));
  const lines = [];
  const ahead = janitorrAhead(dir, (line) => lines.push(line.replaceAll(dir, '/janitorr')));
  try {
    assert.equal(ahead(), null);
    mkdirSync(join(dir, 'config'));
    writeFileSync(join(dir, 'config', 'application.yml'), 'application:\n  leaving-soon: 30d');
    assert.equal(ahead(), 30 * 86400000);
    writeFileSync(join(dir, 'application.yml'), 'application:\n  leaving-soon: 7d');
    assert.equal(ahead(), 7 * 86400000);
    rmSync(join(dir, 'config'), { recursive: true });
    rmSync(join(dir, 'application.yml'));
    // What Docker makes of a file that isn't there: a folder
    mkdirSync(join(dir, 'application.yml'));
    assert.equal(ahead(), null);
    assert.deepEqual(lines, [
      "leaving soon: can't say when, no application.yml in /janitorr",
      "leaving soon: can't say when, /janitorr/application.yml can't be read (EISDIR)",
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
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
