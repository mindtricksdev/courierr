// What more than one page shows: an entry's kind, the languages run, a task started by hand.
import { attempt, post, toast } from '../lib/api.js';
import { ago, plural, until } from '../lib/format.js';
import { redraw } from '../lib/frame.js';
import { esc, statusIcon } from '../lib/html.js';

const KINDS = {
  tracks: ['tracks', 'Unused languages'],
  downloads: ['downloads', 'Downloads'],
  subtitles: ['subtitles', 'Subtitles'],
  jellyseerr: ['request', 'Requests'],
  jellyfin_deleted: ['trash', 'Deleted'],
  jellyfin: ['tv', 'Jellyfin'],
  jellyfin_leaving: ['warning', 'Leaving soon'],
  jellyfin_security: ['shield', 'Security'],
  library_upkeep: ['library', 'Library'],
};
const LEVELS = { error: 'error', warn: 'warning' };

/** An activity entry's icon, colored by how bad it is. */
export function kindIcon({ kind, level }) {
  const [name, title] = KINDS[kind] ?? ['bell', kind];
  return statusIcon(name, LEVELS[level], title);
}

/** How far the "remove unused languages" run is. `waiting`: the files still seeding, left for later. */
export function languagesRun(run, isOn, waiting = 0) {
  if (!isOn) return '<p class="muted">Remove unused languages is off (Settings → Features).</p>';
  if (!run) return '<p class="muted">The first run starts in a moment.</p>';
  const percent = run.of ? Math.round((run.at / run.of) * 100) : 0;
  const facts = [
    `${run.at} of ${run.of} files looked at`,
    run.running && `started ${ago(run.since)}`,
    !run.running && run.done && `finished ${ago(run.done)}`,
    run.eta && `about ${until(run.eta)} to go`,
    waiting && `${plural(waiting, 'file')} waiting: still seeding`,
  ].filter(Boolean);
  return `
    <div class="progress" role="progressbar" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100">
      <div class="bar" style="width:${percent}%"></div><div class="txt">${percent}%</div>
    </div>
    <div class="small muted">${esc(facts.join(' · '))}</div>`;
}

/** Runs one of System → Tasks now, from the page drawing in `el`. */
export const runTask = (el, id) =>
  attempt(async () => {
    const { result } = await post(`/tasks/${id}`);
    toast(`Done: ${result}`);
    await redraw(el);
  });
