// Trying Courierr live, with the container's own settings, changing nothing and sending nothing (what it would send is
// logged): `docker exec courierr node src/check.mjs <command>`.
//   services                       where Radarr, Sonarr and Jellyfin are (from Seerr's settings), whether they answer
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
import { mountedKeys } from './keys.mjs';
import { bazarrApi } from './bazarr.mjs';
import { arrFiles } from './media.mjs';
import { trimmer } from './tracks.mjs';

const USAGE =
  'node src/check.mjs services | deletion <jellyfin item id> | seerr <request id> [type] | tracks <file> | status';

const [command, ...args] = process.argv.slice(2);
const cfg = readConfig();
const log = (line) => console.log(line);
// The connections as Courierr uses them (settings.json and the environment); never written from here
const conn = settingsStore({
  file: join(cfg.dataDir, 'settings.json'),
  overrides: cfg.overrides,
  readOnly: true,
  log,
  keys: mountedKeys(cfg.keyFiles),
}).connections();
const svc = services({ seerr: conn.seerr, log });
const { notify, event } = outbox({ publish: () => {}, log, notify: false });

const COMMANDS = {
  services: checkServices,
  deletion: checkDeletion,
  seerr: checkRequest,
  tracks: checkTracks,
  status: () => console.log(readFileSync(join(cfg.dataDir, 'status.json'), 'utf8')),
};
const NEEDS_ARGUMENT = ['deletion', 'seerr', 'tracks'];
if (!Object.hasOwn(COMMANDS, command ?? '') || (NEEDS_ARGUMENT.includes(command) && !args[0])) {
  console.log(USAGE);
  process.exit(command ? 1 : 0);
}
await COMMANDS[command](...args);

async function checkServices() {
  await svc.refresh();
  const missing = 'not set up in Seerr';
  const instances = (kind, list) => {
    try {
      const found = list().map((app) => [app.name, app, '/api/v3/system/status', app.base]);
      return found.length ? found : [[kind, null, null, missing]];
    } catch (error) {
      return [[kind, null, null, error.message]];
    }
  };
  const all = [
    ...instances('Radarr', svc.radarrs),
    ...instances('Sonarr', svc.sonarrs),
    ['Jellyfin', svc.jellyfin, '/System/Info', svc.current().jellyfin?.base ?? missing],
    ['Seerr', svc.seerr, '/api/v1/status', conn.seerr?.url ?? 'not set up'],
  ];
  for (const [name, app, path, where] of all) {
    const answer = await app?.get(path).then(
      (info) => `answers (version ${info.version ?? info.Version})`,
      (error) => error.message,
    );
    console.log([name, where, answer].filter(Boolean).join(': '));
  }
}

async function checkDeletion(id) {
  await svc.refresh();
  const library = libraryIndex({ jellyfin: svc.jellyfin, log });
  await library.refresh();
  const it = library.get(id);
  if (!it) throw new Error(`no item ${id} in Jellyfin's library`);
  const goesWithIt = {
    Series: (r) => r.seriesId === it.id,
    Season: (r) => r.type === 'Episode' && r.seriesId === it.seriesId && r.season === it.season,
  }[it.type];
  const items = library.all().filter((r) => r.id === it.id || goesWithIt?.(r));
  const what = `${items.length} item${items.length > 1 ? 's' : ''} (${it.type} "${it.name}")`;
  log(`as if Jellyfin had dropped ${what}, cleanup on, nothing removed:`);
  const removed = deletions({
    radarrs: svc.radarrs,
    sonarrs: svc.sonarrs,
    seerr: svc.seerr,
    library: { ...library, all: () => library.all().filter((r) => !items.includes(r)), refresh: async () => {} },
    notify,
    event,
    log,
    cleanup: true,
    dryRun: true,
    settleMs: 0,
  });
  await removed.handle(items, { test: true });
}

async function checkRequest(id, type = 'MEDIA_AVAILABLE') {
  await svc.refresh();
  const request = await svc.seerr.get(`/api/v1/request/${id}`);
  const payload = await seerrPoller({ seerr: svc.seerr, log, handle: () => {} }).payloadFor(type, request);
  console.log(JSON.stringify(payload, undefined, 1));
  const events = seerrEvents({
    seerr: svc.seerr,
    radarr: svc.radarr,
    sonarr: svc.sonarr,
    notify,
    event,
    log,
    publicUrl: () => conn.seerrPublicUrl || svc.current().main?.applicationUrl || '',
  });
  await events.handle(payload, { test: true });
}

async function checkTracks(path) {
  if (!conn.bazarr) throw new Error("Bazarr isn't set up (Settings → Connections)");
  await svc.refresh();
  const { files, failed } = await arrFiles({ radarrs: svc.radarrs(), sonarrs: svc.sonarrs() });
  for (const x of failed) log(`${x.name} couldn't be read (${x.error})`);
  const file = files.find((x) => x.path === path);
  if (!file) throw new Error(`${path} isn't a file Radarr or Sonarr has`);
  // The trimmer's own choice, nothing written
  const tracks = trimmer({
    radarrs: svc.radarrs,
    sonarrs: svc.sonarrs,
    jellyfin: svc.jellyfin,
    bazarr: bazarrApi({ conn: () => conn.bazarr }),
    notify,
    log,
  });
  await tracks.refresh();
  const plan = await tracks.plan(file);
  if (!plan.profile) throw new Error(`${file.title} has no Bazarr language profile: nothing would be done`);
  const about = [
    `profile ${plan.profile.name} (${plan.wanted.join(', ')})`,
    `original language ${plan.original ?? `unknown (${file.original})`}`,
    plan.external.length && `subtitle files next to it: ${plan.external.join(', ')}`,
  ];
  console.log(`${file.title}: ${about.filter(Boolean).join(', ')}`);
  for (const stream of plan.probe.streams) console.log(`${keptOrNot(plan, stream)}  ${described(stream)}`);
}

/** A track as ffprobe says it: "#2 subtitle subrip eng "SDH" sdh". */
function described({ index, codec_type: type, codec_name: codec, tags, disposition }) {
  const parts = [`#${index} ${type} ${codec ?? ''} ${tags?.language ?? '-'}`];
  if (tags?.title) parts.push(`"${tags.title}"`);
  if (disposition?.forced) parts.push('forced');
  if (disposition?.hearing_impaired) parts.push('sdh');
  return parts.join(' ');
}

/** What a trim would do with a track of plan()'s. */
function keptOrNot({ keep, mark }, { index }) {
  if (!keep.includes(index)) return 'DROP';
  return index === mark ? 'keep, mark as default' : 'keep';
}
