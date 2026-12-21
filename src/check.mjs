// Trying Courierr live, with the container's own settings, changing nothing and sending nothing (what it would send is
// logged): `docker exec courierr node src/check.mjs <command>`.
//   services                       where Radarr, Sonarr and Jellyfin are (from Seerr's settings) and whether they answer
//   deletion <jellyfin item id>    what a deletion of that item would do, safety checks and all (Radarr/Sonarr rescan
//                                  it: harmless); nothing is removed. An item still on disk is never a deletion.
//   seerr <request id> [type]      the payload the poller makes for that request (type: MEDIA_AVAILABLE by default),
//                                  and what the handler would send for it
//   tracks <file>                  what trimming would keep and drop in that file (Bazarr's profile for its movie or
//                                  show, its original language); nothing is changed
//   status                         Courierr's status file
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from './config.mjs';
import { services } from './services.mjs';
import { outbox } from './outbox.mjs';
import { libraryIndex } from './library.mjs';
import { deletions } from './deletion.mjs';
import { seerrEvents } from './seerr.mjs';
import { seerrPoller } from './seerr-poll.mjs';

const [command, ...args] = process.argv.slice(2);
const cfg = readConfig();
const log = (line) => console.log(line);
const svc = services({ seerr: cfg.seerr, log });
const { notify, event } = outbox({ publish: () => {}, log, notify: false });

if (command === 'status') {
  console.log(readFileSync(join(cfg.dataDir, 'status.json'), 'utf8'));
} else if (command === 'services') {
  await svc.refresh();
  for (const [name, app, path] of [['Radarr', svc.radarr, '/api/v3/system/status'], ['Sonarr', svc.sonarr, '/api/v3/system/status'], ['Jellyfin', svc.jellyfin, '/System/Info'], ['Seerr', svc.seerr, '/api/v1/status']]) {
    const r = await app.get(path).then((b) => `answers (version ${b.version ?? b.Version})`, (e) => e.message);
    console.log(`${name}: ${name === 'Seerr' ? cfg.seerr.url : (svc.current()[name.toLowerCase()]?.base ?? 'not set up in Seerr')}: ${r}`);
  }
} else if (command === 'deletion' && args[0]) {
  await svc.refresh();
  const library = libraryIndex({ jellyfin: svc.jellyfin, log });
  await library.refresh();
  const it = library.get(args[0]);
  if (!it) throw new Error(`no item ${args[0]} in Jellyfin's library`);
  const items = it.type === 'Series' ? library.all().filter((r) => r.id === it.id || r.seriesId === it.id) : it.type === 'Season' ? library.all().filter((r) => r.id === it.id || (r.type === 'Episode' && r.seriesId === it.seriesId && r.season === it.season)) : [it];
  log(`as if Jellyfin had dropped ${items.length} item${items.length > 1 ? 's' : ''} (${it.type} "${it.name}"), cleanup on, nothing removed:`);
  const d = deletions({ radarr: svc.radarr, sonarr: svc.sonarr, seerr: svc.seerr, library: { ...library, all: () => library.all().filter((r) => !items.includes(r)), refresh: async () => {} }, notify, event, log, cleanup: true, dryRun: true, settleMs: 0 });
  await d.handle(items, { test: true });
} else if (command === 'seerr' && args[0]) {
  await svc.refresh();
  const request = await svc.seerr.get(`/api/v1/request/${args[0]}`);
  let payload;
  const poller = seerrPoller({ seerr: svc.seerr, log, handle: (p) => (payload = p) });
  payload = await poller.payloadFor(args[1] ?? 'MEDIA_AVAILABLE', request);
  console.log(JSON.stringify(payload, undefined, 1));
  const s = seerrEvents({ seerr: svc.seerr, radarr: svc.radarr, sonarr: svc.sonarr, notify, event, log, publicUrl: () => cfg.seerrPublicUrl || svc.current().main?.applicationUrl || '' });
  await s.handle(payload, { test: true });
} else if (command === 'tracks' && args[0]) {
  if (!cfg.bazarr) throw new Error('BAZARR_URL isn\'t set');
  await svc.refresh();
  const { bazarrApi } = await import('./bazarr.mjs');
  const { arrFiles } = await import('./media.mjs');
  const { languages } = await import('./languages.mjs');
  const { chooseStreams, exec } = await import('./tracks.mjs');
  const bazarr = bazarrApi(cfg.bazarr);
  const f = (await arrFiles({ radarr: svc.radarr, sonarr: svc.sonarr })).find((x) => x.path === args[0]);
  if (!f) throw new Error(`${args[0]} isn't a file Radarr or Sonarr has`);
  const [profiles, list, assigned] = await Promise.all([bazarr.profiles(), bazarr.languages(), bazarr.assigned()]);
  const lang = languages(list);
  const pid = (f.kind === 'movie' ? assigned.movies : assigned.series).get(f.id);
  const profile = profiles.find((p) => p.profileId === pid);
  if (!profile) throw new Error(`${f.title} has no Bazarr language profile: nothing would be done`);
  const r = await exec('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', f.path]);
  if (r.status !== 0) throw new Error(`ffprobe: ${r.stderr}`);
  const probe = JSON.parse(r.stdout);
  const wanted = profile.items.map((i) => lang.code(i.language)).filter(Boolean);
  const original = lang.byName(f.original);
  const { keep } = chooseStreams(probe, { wanted, original, code: lang.code });
  console.log(`${f.title}: profile ${profile.name} (${wanted.join(', ')}), original language ${original ?? `unknown (${f.original})`}`);
  for (const s of probe.streams) console.log(`${keep.includes(s.index) ? 'keep' : 'DROP'}  #${s.index} ${s.codec_type} ${s.codec_name ?? ''} ${s.tags?.language ?? '-'}${s.tags?.title ? ` "${s.tags.title}"` : ''}${s.disposition?.forced ? ' forced' : ''}${s.disposition?.hearing_impaired ? ' sdh' : ''}`);
} else {
  console.log('node src/check.mjs services | deletion <jellyfin item id> | seerr <request id> [type] | tracks <file> | status');
  process.exit(command ? 1 : 0);
}
