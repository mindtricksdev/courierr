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
import { settingsStore } from './settings.mjs';
import { services } from './services.mjs';
import { outbox } from './outbox.mjs';
import { libraryIndex } from './library.mjs';
import { deletions } from './deletion.mjs';
import { seerrEvents } from './seerr.mjs';
import { seerrPoller } from './seerr-poll.mjs';
import { seerrKeyFrom } from './discover.mjs';

const [command, ...args] = process.argv.slice(2);
const cfg = readConfig();
const log = (line) => console.log(line);
// The connections as Courierr uses them (settings.json and the environment); never written from here
const conn = settingsStore({ file: join(cfg.dataDir, 'settings.json'), overrides: cfg.overrides, readOnly: true, log, seerrKey: () => seerrKeyFrom(cfg.seerrSettings) }).connections();
const svc = services({ seerr: conn.seerr, log });
const { notify, event } = outbox({ publish: () => {}, log, notify: false });

if (command === 'status') {
  console.log(readFileSync(join(cfg.dataDir, 'status.json'), 'utf8'));
} else if (command === 'services') {
  await svc.refresh();
  const arrs = (kind, list) => {
    try {
      const l = list();
      return l.length ? l.map((a) => [a.name, a, '/api/v3/system/status', a.base]) : [[kind, null, null, 'not set up in Seerr']];
    } catch (error) {
      return [[kind, null, null, error.message]];
    }
  };
  for (const [name, app, path, where] of [...arrs('Radarr', svc.radarrs), ...arrs('Sonarr', svc.sonarrs), ['Jellyfin', svc.jellyfin, '/System/Info', svc.current().jellyfin?.base ?? 'not set up in Seerr'], ['Seerr', svc.seerr, '/api/v1/status', conn.seerr?.url ?? 'not set up']]) {
    const r = app ? await app.get(path).then((b) => `answers (version ${b.version ?? b.Version})`, (e) => e.message) : '';
    console.log(`${name}: ${where}${r ? `: ${r}` : ''}`);
  }
} else if (command === 'deletion' && args[0]) {
  await svc.refresh();
  const library = libraryIndex({ jellyfin: svc.jellyfin, log });
  await library.refresh();
  const it = library.get(args[0]);
  if (!it) throw new Error(`no item ${args[0]} in Jellyfin's library`);
  const items = it.type === 'Series' ? library.all().filter((r) => r.id === it.id || r.seriesId === it.id) : it.type === 'Season' ? library.all().filter((r) => r.id === it.id || (r.type === 'Episode' && r.seriesId === it.seriesId && r.season === it.season)) : [it];
  log(`as if Jellyfin had dropped ${items.length} item${items.length > 1 ? 's' : ''} (${it.type} "${it.name}"), cleanup on, nothing removed:`);
  const d = deletions({ radarrs: svc.radarrs, sonarrs: svc.sonarrs, seerr: svc.seerr, library: { ...library, all: () => library.all().filter((r) => !items.includes(r)), refresh: async () => {} }, notify, event, log, cleanup: true, dryRun: true, settleMs: 0 });
  await d.handle(items, { test: true });
} else if (command === 'seerr' && args[0]) {
  await svc.refresh();
  const request = await svc.seerr.get(`/api/v1/request/${args[0]}`);
  let payload;
  const poller = seerrPoller({ seerr: svc.seerr, log, handle: (p) => (payload = p) });
  payload = await poller.payloadFor(args[1] ?? 'MEDIA_AVAILABLE', request);
  console.log(JSON.stringify(payload, undefined, 1));
  const s = seerrEvents({ seerr: svc.seerr, radarr: svc.radarr, sonarr: svc.sonarr, notify, event, log, publicUrl: () => conn.seerrPublicUrl || svc.current().main?.applicationUrl || '' });
  await s.handle(payload, { test: true });
} else if (command === 'tracks' && args[0]) {
  if (!conn.bazarr) throw new Error("Bazarr isn't set up (Settings → Connections)");
  await svc.refresh();
  const { bazarrApi } = await import('./bazarr.mjs');
  const { arrFiles } = await import('./media.mjs');
  const { trimmer } = await import('./tracks.mjs');
  const read = await arrFiles({ radarrs: svc.radarrs(), sonarrs: svc.sonarrs() });
  for (const x of read.failed) log(`${x.name} couldn't be read (${x.error})`);
  const f = read.files.find((x) => x.path === args[0]);
  if (!f) throw new Error(`${args[0]} isn't a file Radarr or Sonarr has`);
  // The trimmer's own choice, nothing written
  const t = trimmer({ radarrs: svc.radarrs, sonarrs: svc.sonarrs, jellyfin: svc.jellyfin, bazarr: bazarrApi({ ...conn.bazarr, configFile: cfg.bazarrConfig }), notify, log });
  await t.refresh();
  const p = await t.plan(f);
  if (!p.profile) throw new Error(`${f.title} has no Bazarr language profile: nothing would be done`);
  console.log(`${f.title}: profile ${p.profile.name} (${p.wanted.join(', ')}), original language ${p.original ?? `unknown (${f.original})`}${p.external.length ? `, subtitle files next to it: ${p.external.join(', ')}` : ''}`);
  for (const s of p.probe.streams) console.log(`${p.keep.includes(s.index) ? 'keep' : 'DROP'}  #${s.index} ${s.codec_type} ${s.codec_name ?? ''} ${s.tags?.language ?? '-'}${s.tags?.title ? ` "${s.tags.title}"` : ''}${s.disposition?.forced ? ' forced' : ''}${s.disposition?.hearing_impaired ? ' sdh' : ''}`);
} else {
  console.log('node src/check.mjs services | deletion <jellyfin item id> | seerr <request id> [type] | tracks <file> | status');
  process.exit(command ? 1 : 0);
}
