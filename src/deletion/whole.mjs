// A movie or a whole show gone from Jellyfin: removed from each Radarr or Sonarr instance that no longer has a file of
// it, kept in each that still has one; its Seerr entry goes only when no instance still has it.
import { listed, person, size } from '../text.mjs';
import { NotYet, Stopped } from './errors.mjs';
import { GREEN, GREY, UNWATCHED, rehearsal } from './words.mjs';

/** The name of its folder on the disk, from its path in Jellyfin (a movie's is its file's); else "Name (Year)". */
function folderName({ type, name, year, path }) {
  const own = path?.split(/[/\\]/).at(type === 'Movie' ? -2 : -1);
  return own || (year ? `${name} (${year})` : name);
}

/**
 * { arr (arr.mjs), seerr (api.mjs), limits (limits.mjs), dryRun(), isOff(item, what, test) and cleanupOn() (whether the
 *   cleanup was turned off meanwhile: ../deletion.mjs), changed(), told(item, outcome, extra, test), log }.
 * Returns removeWhole({
 *   kind        MOVIE or SERIES (kinds.mjs),
 *   item        its record in the library's index,
 *   apps        every instance of its kind,
 *   found       those that have it: [{ app, record, again (look()'s answer) }],
 *   look(f)     asks one of `found` again (arr.askAgain()),
 *   isBack()    whether Jellyfin has it again,
 *   janitorr    whether Janitorr removed it,
 *   indexed     its size in the library's index, for when no instance says one,
 *   what        how the log calls this check,
 *   test, entry (the check: state.mjs),
 *   send(by, color, lines)   sends the message }).
 */
export function wholeRemover({ arr, seerr, limits, dryRun, isOff, cleanupOn, changed, told, log }) {
  return async function removeWhole(check) {
    const { kind, item, apps, found, janitorr, indexed, what, test, entry, send } = check;
    const keptEverywhere = (answers) => {
      const why = answers.map((a) => a.keep).join('; ');
      const copy = answers.every((a) => a.copy);
      log(`${what}: ${why}: ${copy ? 'only a copy went' : 'not a deletion'}, nothing removed`);
      told(item, copy ? 'copy' : 'not_deleted', { detail: why }, test);
      return null;
    };
    if (found.length && found.every((f) => f.again.keep)) return keptEverywhere(found.map((f) => f.again));

    if (isOff(item, what, test)) return null;

    const tmdb = item.tmdb || found.find((f) => f.record.tmdbId)?.record.tmdbId;
    if (entry.triesLeft) await seerrAnswers(kind, tmdb);
    const result = found.length ? await removeFromEach(check) : await alreadyGone({ kind, item, apps, janitorr });
    // Every one of them kept it after all, when its turn came
    if (found.length && result.keptIn.length === found.length)
      return isOff(item, what, test) ? null : keptEverywhere(result.keptIn);
    const request = result.stillThere
      ? { state: 'kept', why: result.stillThere }
      : await forgetInSeerr(kind, tmdb, test);
    // The app's size while it had it (each instance it went from), else the index's
    const known = result.goneFrom.reduce((sum, f) => sum + kind.sizeOf(f.record), 0);
    const bytes = result.removed ? known || indexed : 0;
    const freed = bytes > 0 ? size(bytes) : null;

    log(`${what}: ${logFacts(result, request, freed, test).join(', ')}`);
    const lines = messageLines(kind, result, request, freed, test);
    const byJanitorr = result.by === 'janitorr';
    if (byJanitorr) lines.unshift(UNWATCHED);
    told(
      item,
      result.removed ? 'removed' : 'not_removed',
      {
        ...(result.by ? { by: result.by } : {}),
        ...(freed ? { freed: bytes } : {}),
        detail: [...(byJanitorr ? ['Removed by Janitorr.'] : []), ...lines].join('\n'),
      },
      test,
    );
    if (result.removed && !test) changed();
    return send(result.by, result.removed ? GREEN : GREY, lines);
  };

  /** No instance has it: whether Janitorr, or someone in Radarr or Sonarr, removed it (nothing left to remove). */
  async function alreadyGone({ kind, item, apps, janitorr }) {
    const result = emptyResult();
    const inLog = { tmdb: kind.tmdbInLog ? item.tmdb : '', folder: folderName(item) };
    const reasons = [];
    for (const app of apps) reasons.push(await arr.whyNotRemoved(app, inLog));
    const removedIn = apps.find((_, i) => reasons[i] === null);
    if (!apps.length) result.stillThere = `${kind.app} isn't set up in Seerr`;
    else if (!removedIn) result.stillThere = reasons.join('; ');

    if (janitorr) {
      Object.assign(result, { removed: true, by: 'janitorr' });
      result.facts.push('removed by Janitorr');
    } else if (removedIn) {
      Object.assign(result, { removed: true, by: kind.by });
      result.facts.push(`already removed from ${removedIn.name}`);
    } else result.facts.push(`not in ${apps.length > 1 ? apps.map((a) => a.name).join(' or ') : kind.app}`);
    return result;
  }

  /** Removes it from each instance that has it without a file (a test or a rehearsal only says so). */
  async function removeFromEach({ kind, found, look, isBack, janitorr, test, entry }) {
    const result = emptyResult();
    const real = !test && !dryRun();
    const toRemove = found.filter((f) => !f.again.keep && !f.again.gone);
    // Within the cap for all of them together, before any goes (else held: nothing removed)
    if (real && toRemove.length) limits.allow(entry, toRemove.length);
    for (const f of found) {
      const { app, record } = f;
      const again = real && toRemove.includes(f) ? await onceMore(f, look, isBack) : f.again;
      if (again.keep) {
        result.keptIn.push({ name: app.name, keep: again.keep, copy: again.copy });
        result.facts.push(`kept in ${app.name} (${again.keep})`);
        result.stillThere ??= `${app.name} still has it`;
      } else if (again.gone) {
        result.removed = true;
        result.goneFrom.push(f);
        if (result.by !== 'courierr') result.by = janitorr ? 'janitorr' : kind.by;
        result.facts.push(janitorr ? `removed by Janitorr from ${app.name}` : `already removed from ${app.name}`);
      } else if (!real) {
        result.wouldGoFrom.push(app.name);
        result.facts.push(`would be removed from ${app.name} (${rehearsal(test).toLowerCase()})`);
      } else {
        try {
          if (again.error) throw again.error;
          await app.del(kind.removal(record.id));
          result.removed = true;
          result.by = 'courierr';
          result.goneFrom.push(f);
          result.removedFrom.push(app.name);
        } catch (error) {
          result.failedIn.push({ name: app.name, error: error.message });
          result.facts.push(`${app.name} couldn't remove it (${error.message})`);
          result.stillThere ??= `${app.name} still has it`;
        }
      }
    }
    return result;
  }

  /**
   * Its turn to go: waits for it, then looks again right before (minutes can have passed: a new file imported, the
   * cleanup turned off): look()'s answer, or { error }.
   */
  async function onceMore(f, look, isBack) {
    await limits.pace();
    try {
      const again = (await isBack()) ? { keep: 'Jellyfin has it again' } : await look(f);
      // Asked last: a rescan takes a while
      if (!cleanupOn()) return { keep: `The cleanup was turned off before ${f.app.name}'s turn` };
      return dryRun() ? { keep: `A dry run was turned on before ${f.app.name}'s turn` } : again;
    } catch (error) {
      if (error instanceof Stopped) throw error;
      return { error };
    }
  }

  /** What Seerr knows of it (throws when it doesn't answer; 404: nothing). */
  function mediaIn(kind, tmdb) {
    return seerr.get(`/api/v1/${kind.seerr}/${encodeURIComponent(tmdb)}`);
  }

  /**
   * Throws NotYet when Seerr doesn't answer (it may still be starting). Asked before anything is removed: were it asked
   * after, another stop while it waits would leave its entry there for good.
   */
  async function seerrAnswers(kind, tmdb) {
    if (!tmdb) return;
    try {
      await mediaIn(kind, tmdb);
    } catch (error) {
      if (error.status !== 404) throw new NotYet(`Seerr: ${error.message}`);
    }
  }

  /**
   * Seerr's entry goes, so it can be requested again: { state: 'cleared' | 'would' (a test, a rehearsal) | 'none' (it
   * has none) | 'failed', requester (who had asked for it), error }.
   */
  async function forgetInSeerr(kind, tmdb, test) {
    if (!tmdb) return { state: 'none' };
    let info;
    try {
      info = (await mediaIn(kind, tmdb))?.mediaInfo;
    } catch (error) {
      if (error.status !== 404) return { state: 'failed', error: error.message };
    }
    if (!info) return { state: 'none' };
    const by = info.requests?.[0]?.requestedBy;
    const requester = by?.displayName || by?.username || by?.email || '';
    if (test || dryRun()) return { state: 'would', requester };
    try {
      await seerr.del(`/api/v1/media/${info.id}`);
      return { state: 'cleared', requester };
    } catch (error) {
      return { state: 'failed', error: error.message, requester };
    }
  }
}

/** What happened to it in each instance: the log and the message say it from this. */
const emptyResult = () => ({
  removed: false,
  // Who removed it: 'courierr', 'janitorr', 'radarr' or 'sonarr' (someone, there); null: it wasn't
  by: null,
  // Why its Seerr entry stays, or null
  stillThere: null,
  // The instances it's gone from, whoever removed it: [{ app, record }]
  goneFrom: [],
  // The names of those Courierr removed it from, and of those a rehearsal would have
  removedFrom: [],
  wouldGoFrom: [],
  keptIn: [],
  failedIn: [],
  // The same, as the log says it
  facts: [],
});

/** Everything that happened, for the log. */
function logFacts(result, request, freed, test) {
  const facts = [...result.facts];
  if (result.removedFrom.length)
    facts.unshift(`removed from ${listed(result.removedFrom)}${freed ? ` (${freed})` : ''}`);
  else if (freed) facts.push(`${freed} freed`);
  const requests = {
    cleared: 'can be requested again',
    would: `its request would be cleared (${rehearsal(test).toLowerCase()})`,
    none: 'no request in Seerr',
    failed: `Seerr couldn't clear its request (${request.error})`,
    kept: `its request stays (${request.why})`,
  };
  facts.push(requests[request.state]);
  return facts;
}

/** The message: only what the title doesn't say, and nothing that didn't happen. */
function messageLines(kind, result, request, freed, test) {
  const { removedFrom, wouldGoFrom, keptIn, failedIn } = result;
  const lines = [];
  if (removedFrom.length) lines.push(`Removed from ${listed(removedFrom)}${freed ? `, ${freed} freed` : ''}.`);
  else if (freed) lines.push(`${freed} freed.`);
  if (wouldGoFrom.length) {
    const andRequest = request.state === 'would' ? ', and its request cleared' : '';
    lines.push(`${rehearsal(test)}: would be removed from ${listed(wouldGoFrom)}${andRequest}.`);
  }
  for (const { name, keep, copy } of keptIn)
    lines.push(`${copy ? `${name} still has ${kind.files}` : keep}, so it stays there.`);
  for (const { name, error } of failedIn) lines.push(`${name} couldn't remove it (${error}).`);
  if (request.state === 'cleared')
    lines.push(`${request.requester ? `${person(request.requester)} can` : 'You can'} request it again.`);
  else if (request.state === 'would' && !wouldGoFrom.length)
    lines.push(`${rehearsal(test)}: its request would be cleared.`);
  else if (request.state === 'failed') lines.push(`Seerr couldn't clear its request (${request.error}).`);
  return lines.length ? lines : ['Nothing else to clean up.'];
}
