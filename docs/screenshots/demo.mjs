// The README's screenshots, from made-up data only: Courierr's real page (src/ui) served with a fake API, every title,
// release and size invented. Run it, then screenshot the pages (docs/screenshots/shoot.sh does both):
//   node docs/screenshots/demo.mjs 8499
//   open http://127.0.0.1:8499/activity?theme=dark   (theme: dark or light; /setup shows the first start's setup)
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const UI = new URL('../../src/ui/', import.meta.url).pathname;
const port = Number(process.argv[2] ?? 8499);
const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const GB = 2 ** 30;
const MB = 2 ** 20;

const connections = [
  ['Seerr', '3.5.2', 'http://seerr:5055'],
  ['Jellyfin', '10.11.4', 'http://jellyfin:8096'],
  ['Sonarr', '4.0.16', 'http://sonarr:8989', true],
  ['Radarr', '6.0.4', 'http://radarr:7878', true],
  ['Radarr 4K', '6.0.4', 'http://radarr-4k:7878', true],
  ['Bazarr', '1.5.3', 'http://bazarr:6767'],
  ['qBittorrent', '5.1.2', 'qbittorrent:8080'],
  ['MQTT', undefined, 'mosquitto:1883'],
].map(([name, version, where, fromSeerr]) => ({
  name,
  configured: true,
  ok: true,
  version,
  where,
  ...(fromSeerr ? { fromSeerr } : {}),
}));

const pass = {
  at: 212,
  of: 315,
  since: at(108),
  running: true,
  eta: new Date(Date.now() + 66 * 60000).toISOString(),
  done: null,
};
const status = {
  version: JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).version,
  connections,
  health: [{ level: 'warning', source: 'Downloads', message: '2 downloads were never imported (Downloads)' }],
  status: { jellyfinSocket: 'connected', libraryOk: Date.now() - 20000, seerrOk: Date.now() - 40000 },
  features: {
    notifications: true,
    haSensors: true,
    cleanupOnDelete: true,
    trimTracks: true,
    setSubtitles: true,
    cleanupDownloads: true,
  },
  jobs: {
    tracks: { trimmed: 37, freed: 48.3 * GB, failed: 1, pass, waiting: 3, firstPassDone: true },
    subtitles: { users: 4 },
    downloads: { client: 'qBittorrent', removed: 21, torrents: 5, notImported: 2 },
  },
};

const activity = [
  {
    kind: 'tracks',
    subject: 'Harbor Lights',
    text: 'Harbor Lights - S02E03 - Low Water: removed 11 subtitles, 1 audio track (296 MB)',
    at: at(24),
  },
  {
    kind: 'tracks',
    subject: 'Harbor Lights',
    text: 'Harbor Lights - S02E04 - Salt Marsh: removed 7 subtitles, 1 audio track (284 MB)',
    at: at(30),
  },
  {
    kind: 'tracks',
    subject: 'The Quiet Harbor (2021)',
    text: 'The Quiet Harbor (2021): removed 14 subtitles, 2 audio tracks (1.8 GB)',
    at: at(72),
  },
  {
    kind: 'jellyfin',
    subject: 'New episode of Harbor Lights',
    text: 'S2E4 "Salt Marsh" is ready to watch. Released 2 hours ago.',
    at: at(130),
  },
  {
    kind: 'downloads',
    subject: 'The.Glass.Orchard.2024.1080p.BluRay.x264',
    text: 'The.Glass.Orchard.2024.1080p.BluRay.x264: removed from qBittorrent after import (9.1 GB)',
    at: at(190),
  },
  {
    kind: 'jellyfin_deleted',
    subject: 'Northern Signal was deleted',
    text: 'Removed from Radarr and Radarr 4K, 11 GB freed. You can request it again.',
    at: at(250),
  },
  {
    kind: 'downloads',
    level: 'warn',
    subject: 'Paper.Lanterns.S01.COMPLETE.720p',
    text: 'Paper.Lanterns.S01.COMPLETE.720p: never imported',
    at: at(310),
  },
  {
    kind: 'jellyseerr',
    subject: 'The Glass Orchard (2024) is now available',
    text: 'Requested by Ana. It took 2 hours 5 minutes.',
    at: at(370),
  },
  {
    kind: 'subtitles',
    subject: 'ana',
    text: 'ana: Spanish subtitles when the audio is in another language',
    at: at(540),
  },
];

const trimmed = (title, kind, instance, minutes, freed, audio, subtitle, kept, file) => ({
  path: `/data/${kind === 'movie' ? 'movies' : 'tv'}/${title}/${file}`,
  title,
  kind,
  ...(instance ? { instance } : {}),
  at: at(minutes),
  freed,
  dropped: { audio, subtitle, count: audio.length + subtitle.length },
  kept,
});
const library = {
  on: true,
  pass: status.jobs.tracks,
  trimmed: [
    trimmed(
      'Harbor Lights',
      'series',
      null,
      24,
      296 * MB,
      ['rus'],
      ['ara', 'bul', 'ces', 'dan', 'deu', 'ell', 'fin', 'fra', 'hun', 'ita', 'pol'],
      { audio: ['eng'], subtitle: ['eng', 'spa'] },
      'Harbor Lights - S02E03 - Low Water.mkv',
    ),
    trimmed(
      'Harbor Lights',
      'series',
      null,
      30,
      284 * MB,
      ['rus'],
      ['ara', 'bul', 'ces', 'dan', 'deu', 'fra', 'pol'],
      { audio: ['eng'], subtitle: ['eng', 'spa'] },
      'Harbor Lights - S02E04 - Salt Marsh.mkv',
    ),
    trimmed(
      'The Quiet Harbor (2021)',
      'movie',
      'Radarr 4K',
      72,
      1.8 * GB,
      ['ita', 'rus'],
      ['ara', 'zho', 'hrv', 'ces', 'dan', 'nld', 'fin', 'fra', 'deu', 'ell', 'heb', 'hun'],
      { audio: ['kor', 'eng'], subtitle: ['eng', 'spa'] },
      'The Quiet Harbor (2021) Remux-2160p.mkv',
    ),
    trimmed(
      'The Quiet Harbor (2021)',
      'movie',
      'Radarr',
      75,
      640 * MB,
      ['ita'],
      ['ara', 'zho', 'fra'],
      { audio: ['kor', 'eng'], subtitle: ['eng', 'spa'] },
      'The Quiet Harbor (2021) Bluray-1080p.mkv',
    ),
    trimmed(
      'Northern Signal (2023)',
      'movie',
      'Radarr',
      125,
      1 * MB,
      [],
      ['ita', 'por'],
      { audio: ['eng'], subtitle: ['eng'] },
      'Northern Signal (2023) WEBDL-1080p.mkv',
    ),
  ],
  failed: [
    {
      path: '/data/movies/Copper Lane (2019)/Copper Lane (2019) Bluray-1080p.mkv',
      title: 'Copper Lane (2019)',
      kind: 'movie',
      at: at(200),
      why: "the copy didn't check out: its duration changed (6120.4 s → 6001.2 s)",
      reason: "The new copy didn't match the original, so the file was left as it was.",
    },
  ],
};

const torrents = [
  [
    'The.Glass.Orchard.2024.2160p.WEB-DL',
    18.2 * GB,
    'seeding',
    'keep',
    'imported, still seeding',
    '/downloads/radarr-4k',
    'Radarr 4K',
  ],
  ['Harbor.Lights.S02E05.1080p.WEB', 1.4 * GB, 'downloading', 'keep', 'not complete', '/downloads/sonarr'],
  ['Paper.Lanterns.S01.COMPLETE.720p', 6.3 * GB, 'stopped', 'report', 'never imported', '/downloads/sonarr'],
  ['Home.Movies.2009.DVD', 4.4 * GB, 'stopped', 'report', 'never imported', '/downloads/manual', null, true],
  ['Northern.Signal.2023.1080p.BluRay', 9.8 * GB, 'stopped', 'removed', 'imported', '/downloads/radarr', 'Radarr'],
].map(([name, size, state, action, why, folder, instance, outside]) => ({
  name,
  size,
  state,
  complete: state !== 'downloading',
  folder,
  ...(instance ? { instance } : {}),
  action,
  why,
  outside: !!outside,
  missing: 0,
}));

const found = {
  seerr: { url: 'http://seerr:5055', version: '3.5.2', keyFromFile: false },
  bazarr: { url: 'http://bazarr:6767', keyFromFile: true },
  downloadClient: { type: 'qbittorrent', url: 'http://qbittorrent:8080', needsLogin: true },
  mqtt: { url: 'mqtt://mosquitto:1883', needsLogin: false },
};
const empty = { seerr: null, bazarr: null, downloadClient: null, mqtt: null };

const API = {
  'GET /api/v1/status': () => status,
  'GET /api/v1/activity': () => activity,
  'GET /api/v1/deletions/held': () => [],
  'GET /api/v1/library': () => library,
  'GET /api/v1/downloads': () => ({
    on: true,
    at: at(4),
    client: 'qBittorrent',
    torrents,
    status: status.jobs.downloads,
    history: activity.filter((e) => e.kind === 'downloads'),
  }),
  'GET /api/v1/settings': () => ({
    keyFiles: { seerr: true, bazarr: true },
    locked: [],
    general: {},
    features: {},
    notifications: [],
    clientTypes: { transmission: 'Transmission', qbittorrent: 'qBittorrent' },
    ...empty,
    seerr: { url: 'http://seerr:5055', apiKey: '' },
    bazarr: { url: 'http://bazarr:6767', apiKey: '' },
  }),
  'GET /api/v1/connections/found': () => ({
    downloadClient: { ...found.downloadClient, username: 'admin', from: 'Radarr' },
    mqtt: found.mqtt,
  }),
  'POST /api/v1/setup/check': () => ({
    ...empty,
    keyFiles: { seerr: false, bazarr: true },
    locked: [],
    general: {},
    clientTypes: { transmission: 'Transmission', qbittorrent: 'qBittorrent' },
    found,
  }),
};

// The theme from ?theme= (kept by the page in localStorage), and the setup page at /setup
const boot = (theme, setup) =>
  `<script>try{localStorage.setItem('courierr-theme',${JSON.stringify(theme)})}catch{}${setup ? "addEventListener('load',()=>setTimeout(()=>{const f=document.getElementById('token');if(f){f.token.value='demo-token';f.requestSubmit()}},300))" : ''}</script>`;
const TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.html': 'text/html',
};

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const key = `${req.method} ${url.pathname}`;
  if (url.pathname === '/api/v1/auth')
    return json(
      res,
      url.searchParams.has('setup') || (req.headers.referer ?? '').includes('/setup')
        ? { signedIn: false, user: null, setup: true }
        : { signedIn: true, user: 'admin', setup: false },
    );
  if (API[key]) return json(res, API[key]());
  if (url.pathname.startsWith('/api/')) return json(res, {}, 404);
  const file = extname(url.pathname) ? join(UI, url.pathname) : join(UI, 'index.html');
  try {
    let body = readFileSync(file);
    if (file.endsWith('index.html'))
      body = body
        .toString()
        .replace('<head>', `<head>${boot(url.searchParams.get('theme') ?? 'dark', url.pathname === '/setup')}`);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`demo page on http://127.0.0.1:${port}`));

function json(res, body, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
