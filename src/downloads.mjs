// Downloads don't pile up (the page's feature "Clean up finished downloads"). Radarr and Sonarr remove a torrent only
// once the download client calls it finished by its seeding rules, so a torrent stopped by hand, or never seeded,
// stays forever with its data. Every 10 minutes Courierr looks at the client's torrents (downloadclient.mjs:
// Transmission or qBittorrent):
//   removed, with its data   stopped or finished, complete, in Radarr's or Sonarr's download folder (their category's
//                            folder in the client), every video in it (samples, trailers and extras aside) hardlinked
//                            into the library: imported. The library keeps its own link, so nothing it plays goes.
//                            Never when another torrent shares a file with it (a cross-seed): removing one would take
//                            the other's data; nor when the library's own file is the torrent's (imported where it lies)
//   not imported             complete for 2 days and its videos never imported (not all of them, or files missing): the
//                            arr it belongs to is asked why (whynot.mjs). Already in the library, as good or better (a
//                            720p that came before the 1080p): removed too, under the same conditions, and only on an
//                            answer from that moment that accounts for every file of it, from the one that downloaded
//                            it by its own choice (not picked by hand). Anything else, any doubt too, is told, once,
//                            with the reason: one message for all of them, never removed. A torrent outside the arrs'
//                            folders (added by hand) is only ever told about
// Anything else (downloading, seeding with nothing wrong, no video at all) is left alone.
// Every Radarr and Sonarr instance Seerr knows counts (a 4K one too): a torrent in any instance's folder is the arrs',
// imported means hardlinked into any instance's library. An instance that doesn't answer: nothing is told that round
// (its torrents would look added by hand, its imports missing), and only a torrent with every video imported is
// removed.
//
// This file: a round, from asking the client to the message. In downloads/: the rules (rules.mjs) and the message
// (words.mjs).
import { readFileSync, statSync } from 'node:fs';
import { ARR_NAME } from './downloadclient.mjs';
import { decide } from './downloads/rules.mjs';
import { reportNote } from './downloads/words.mjs';
import { inode, saveJson, trimSlash } from './files.mjs';
import { size } from './format.mjs';
import { arrFiles } from './media.mjs';
import { rounds, together, trouble } from './trouble.mjs';
import { whyNot } from './whynot.mjs';

const EVERY = 10 * 60000;
/** The library's files are read again after this long (one Sonarr call per show). */
const LIBRARY_KEPT = 30 * 60000;
/** Why one wasn't imported is asked again after this long. */
const ASK_AGAIN = 6 * 3600000;
const HAVE = 'the library has it in the same or better quality';
const CROSS_SEED = 'but another torrent shares its files (a cross-seed)';

function statOrNull(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/**
 * { client() (downloadclient.mjs, or null: read at each round, so a change on the page applies), radarrs(), sonarrs()
 *   (every instance; or radarr, sonarr: one each), notify, log, journal, file (downloads.json or null), now,
 *   stat(path) }. Returns { run(), runNow(), decisions(), start(), stop(), status() }.
 */
export function downloadCleanup({
  client,
  radarr,
  sonarr,
  radarrs = () => (radarr ? [radarr] : []),
  sonarrs = () => (sonarr ? [sonarr] : []),
  notify,
  log,
  journal = null,
  file = null,
  now = () => Date.now(),
  stat = statOrNull,
}) {
  // downloads.json: the ids of the torrents already told about, and how many were removed in all
  const state = { reported: [], removed: 0 };
  try {
    if (file) Object.assign(state, JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    // None yet
  }
  // The last round, for the page
  let last = { torrents: 0, notImported: 0, decisions: [], at: 0, client: null };
  let saidFolders = '';
  // Some instances not answering: which, in words, or null. The others' torrents are still looked at
  let partial = null;
  const instanceTrouble = trouble({ name: 'downloads', log, now });
  // Why each torrent wasn't imported, as last asked: id → { at, answer, failed }
  const asked = new Map();

  function save() {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`downloads: couldn't keep ${file} (${error.message})`);
    }
  }

  async function run() {
    const dc = client();
    if (!dc) throw new Error('no download client set up (Settings → Connections)');
    const [torrents, read] = await Promise.all([dc.torrents(), readLibrary()]);
    const { folders, failed } = await readFolders(dc);
    sayPartial([...read.failed, ...failed]);

    const { library, libraryPaths } = read;
    const look = (list) => decide(list, { folders, stat, library, libraryPaths, now: now() });
    const decisions = look(torrents);
    await decideOnReasons(decisions);
    await keepWhatChanged(decisions, async () => look(await dc.torrents()));
    for (const d of decisions) if (d.action === 'remove') await remove(d, dc);
    // An instance that didn't answer: its torrents look added by hand and its imports missing, so nothing is told
    const reports = partial ? [] : decisions.filter((d) => d.action === 'report');
    await tell(reports, dc);

    // Remembered while the client has them
    const has = new Set(torrents.map((t) => t.id));
    state.reported = state.reported.filter((id) => has.has(id));
    for (const id of asked.keys()) if (!has.has(id)) asked.delete(id);
    save();
    last = {
      client: dc.name,
      torrents: torrents.length,
      notImported: reports.length,
      at: now(),
      decisions: decisions.map(view),
    };
    return decisions;
  }

  // ---- what the arrs say

  /** Every instance: [{ app, kind ('movie' | 'tv'), several (of its kind) }]. */
  function instances() {
    const of = (apps, kind) => apps.map((app) => ({ app, kind, several: apps.length > 1 }));
    return [...of(radarrs(), 'movie'), ...of(sonarrs(), 'tv')];
  }

  /**
   * The library's files, as inodes and as paths: { library, libraryPaths, failed }. Read again only now and then: a
   * torrent imported meanwhile is simply removed a round or two later.
   */
  async function readLibrary() {
    const apps = { radarrs: radarrs(), sonarrs: sonarrs() };
    const { files, failed } = await arrFiles(apps, { maxAge: LIBRARY_KEPT });
    if (failed.length && failed.length === instances().length) throw together(failed);
    const stats = files.map((f) => stat(f.path)).filter(Boolean);
    return { library: new Set(stats.map(inode)), libraryPaths: new Set(files.map((f) => f.path)), failed };
  }

  /**
   * Every instance's download folders in the client: { folders: [{ dir, app (its name), arr (its API), kind, instance
   * (its name, when there are several) }], failed: [{ name, error, status }] }.
   */
  async function readFolders(dc) {
    const folders = [];
    const failed = [];
    const apps = instances();
    for (const { app, kind, several } of apps) {
      try {
        for (const settings of (await app.get('/api/v3/downloadclient')) ?? []) {
          if (settings.implementation !== ARR_NAME[dc.type] || !settings.enable) continue;
          const dir = await folderIn(dc, settings, kind);
          if (dir) folders.push({ dir, app: app.name, arr: app, kind, ...(several ? { instance: app.name } : {}) });
        }
      } catch (error) {
        failed.push({ name: app.name, error: error.message, status: error.status });
      }
    }
    if (failed.length && failed.length === apps.length) throw together(failed);
    const unseen = folders.find(({ dir }) => !stat(dir) && !stat(dir.replace(/\/[^/]+$/, '')));
    if (unseen) throw new Error(`${dc.name}'s download folder ${unseen.dir} isn't mounted in Courierr at that path`);
    if (!failed.length) sayFolders(folders, dc);
    return { folders, failed };
  }

  /** An arr's folder in the client, from its settings: its own directory (Transmission), else its category's; or ''. */
  function folderIn(dc, settings, kind) {
    const value = (name) => settings.fields?.find((f) => f.name === name)?.value;
    const category = value(`${kind}Category`);
    return trimSlash(value(`${kind}Directory`)) || (category ? dc.categoryFolder(category) : '');
  }

  function sayFolders(folders, dc) {
    const said = [...new Set(folders.map((f) => (f.instance ? `${f.dir} (${f.instance})` : f.dir)))].join(', ');
    if (said === saidFolders) return;
    saidFolders = said;
    const none = `no folder of their own (no category set in their ${dc.name} client): nothing is removed`;
    log(`downloads: Radarr's and Sonarr's torrents are in ${said || none}`);
  }

  function sayPartial(failed) {
    if (!failed.length) {
      partial = null;
      instanceTrouble.ok();
      return;
    }
    const names = [...new Set(failed.map((x) => x.name))];
    const errors = failed.map((x) => x.error).join('; ');
    const until = names.length > 1 ? 'they answer' : 'it answers';
    partial = `${names.join(', ')} couldn't be read (${errors}): nothing reported until ${until}`;
    instanceTrouble.failed(together(failed, partial));
  }

  // ---- the ones not imported

  /** Asks why each one wasn't imported; one the library has as good or better is removed instead. */
  async function decideOnReasons(decisions) {
    for (const d of decisions) {
      if (d.action !== 'report' || !d.owners.length || d.missing) continue;
      const answer = await askWhy(d);
      if (answer === undefined) keep(d, `${d.why} (${d.app} didn't say why: asked again)`);
      if (!answer) continue;
      d.title = answer.title;
      d.reason = answer.reason;
      if (answer.app) d.app = answer.app;
      if (answer.imported) keep(d, 'imported before, no longer linked to the library');
      if (!answer.better) continue;
      d.have = true;
      const stays = whyItStays(d);
      if (stays) keep(d, `${HAVE}, ${stays}`);
      else Object.assign(d, { action: 'remove', why: HAVE });
    }
  }

  const keep = (d, why) => Object.assign(d, { action: 'keep', why });

  /** Why one the library has already isn't removed, or null. */
  function whyItStays(d) {
    if (d.torrent.active) return 'still seeding';
    if (d.shared) return CROSS_SEED;
    return partial ? `but ${partial}` : null;
  }

  /**
   * Why one wasn't imported (whynot.mjs), or null when that isn't known; undefined the first time the arr fails to say
   * (nothing is told that round). Never an old answer for one that would be removed. Of several arrs with the same
   * folder, the one (or ones) that downloaded it answer.
   */
  async function askWhy(d) {
    const { id, name, active } = d.torrent;
    const before = asked.get(id);
    const isRecent = before && !before.failed && now() - before.at < ASK_AGAIN;
    if (isRecent && (!before.answer?.better || active || d.shared)) return before.answer;
    try {
      const answers = await Promise.all(
        d.owners.map(async ({ arr, kind }) => {
          const said = await whyNot({ arr, kind, id, files: d.files, left: d.left, stat });
          return said && { ...said, app: arr.name };
        }),
      );
      // Downloaded by several: it goes only if every one of them agrees
      const theirs = answers.filter((a) => a?.grabbed);
      const answer = theirs.find((a) => !a.better) ?? theirs[0] ?? answers.find(Boolean) ?? null;
      asked.set(id, { at: now(), answer });
      return answer;
    } catch (error) {
      log(`${name}: couldn't ask ${d.app} why it wasn't imported (${error.message})`);
      const answer = before?.failed ? { title: null, better: false, reason: `${d.app} didn't say why.` } : undefined;
      asked.set(id, { at: now(), answer, failed: !answer });
      return answer;
    }
  }

  // ---- what's done about them

  /**
   * Asking takes a while: before anything is removed, the client's torrents once more (`lookAgain()`: their decisions
   * now), and one started again, or sharing its files with one added meanwhile, is kept.
   */
  async function keepWhatChanged(decisions, lookAgain) {
    const going = decisions.filter((d) => d.action === 'remove');
    if (!going.length) return;
    const current = new Map((await lookAgain()).map((d) => [d.torrent.id, d]));
    for (const d of going) {
      const again = current.get(d.torrent.id);
      // (one the library has already is still "not imported" by the rules)
      const isSame = again?.action === (d.have ? 'report' : 'remove') && !again.shared && !again.torrent.active;
      if (!isSame) keep(d, `${d.why}, but it changed just now: looked at again next time`);
    }
  }

  async function remove(d, dc) {
    const { id, name } = d.torrent;
    try {
      await dc.remove(id);
    } catch (error) {
      log(`${name}: couldn't be removed from ${dc.name} (${error.message})`);
      return;
    }
    d.done = 'removed';
    state.removed++;
    const freed = size(d.torrent.size);
    const because = d.have ? `not needed, ${HAVE}` : 'imported, the library keeps its copy';
    log(`${name}: removed from ${dc.name} with its data (${freed}), ${because}`);
    journal?.add({
      kind: 'downloads',
      subject: name,
      text: d.have
        ? `${d.title ?? name}: a download that wasn't needed removed from ${dc.name}, ${HAVE} (${freed})`
        : `${name}: removed from ${dc.name} after import (${freed})`,
    });
  }

  /** Tells about the ones not told yet, in one message. */
  async function tell(reports, dc) {
    const fresh = reports.filter((d) => !state.reported.includes(d.torrent.id));
    if (!fresh.length) return;
    for (const { torrent, title, why, outside, reason } of fresh) {
      const neverRemoved = outside ? ', added by hand (never removed)' : '';
      log(`${torrent.name}: ${why}${neverRemoved}, told${reason ? ` (${reason})` : ''}`);
      journal?.add({
        kind: 'downloads',
        level: 'warn',
        subject: torrent.name,
        text: `${title ?? torrent.name}: ${why}${outside ? ', added by hand' : ''}${reason ? `. ${reason}` : ''}`,
      });
    }
    await notify(reportNote(fresh, now(), dc.name));
    state.reported = [...new Set([...state.reported, ...fresh.map((d) => d.torrent.id)])];
  }

  /** A torrent and what was decided for it, as the page's Downloads shows it. */
  function view(d) {
    const { torrent } = d;
    let action = d.done ?? d.action;
    let { why } = d;
    if (d.action === 'report' && partial) {
      action = 'keep';
      why = `${why} (not told: ${partial.split(' couldn')[0]} didn't answer)`;
    } else if (d.action === 'report' && d.reason) why = d.reason;
    return {
      name: torrent.name,
      size: torrent.size ?? 0,
      state: torrent.state,
      complete: torrent.complete,
      finished: torrent.done ? new Date(torrent.done).toISOString() : null,
      folder: torrent.folder,
      ...(d.instance ? { instance: d.instance } : {}),
      action,
      why,
      outside: d.outside,
      missing: d.missing,
    };
  }

  const job = rounds({ name: 'downloads', run, every: EVERY, first: 60000, log, now });
  return {
    run,
    /** A round now (the page's System → Tasks): what's wrong is said to whoever asked, at once. */
    async runNow() {
      const error = await job.tick();
      if (error) throw error;
    },
    /** The torrents as last seen and what was decided for each (the page's Downloads). */
    decisions: () => ({
      at: last.at ? new Date(last.at).toISOString() : null,
      client: last.client,
      torrents: last.decisions,
    }),
    start: job.start,
    stop: job.stop,
    status() {
      const problem = job.problem() ?? instanceTrouble.problem();
      return {
        client: last.client,
        removed: state.removed,
        torrents: last.torrents,
        notImported: last.notImported,
        lastOk: job.lastOk(),
        problem: problem && `downloads: ${problem}`,
      };
    },
  };
}
