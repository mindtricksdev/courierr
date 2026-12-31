// Activity: what needs a look, how the jobs are doing, and what Courierr did.
import { api, attempt, post, toast } from '../lib/api.js';
import { ago, plural, size, until, when } from '../lib/format.js';
import { keepStatus, redraw, REFRESH, toolbar, withButtonOff } from '../lib/frame.js';
import { cell, empty, esc, iconCell, onClick, row, section, statusIcon, table } from '../lib/html.js';
import { kindIcon, languagesRun } from './shared.js';

export async function activityPage(el) {
  toolbar(el, REFRESH);
  const [entries, status, held] = await Promise.all([
    api('/activity?limit=200'),
    api('/status'),
    api('/deletions/held'),
  ]);
  keepStatus(status);
  // Deletions held for a person, and the health problems that point at a page
  const problems = status.health.filter((h) => h.source !== 'Deletions' && h.level !== 'notice');
  const needsLook = [...held.map(heldRow), ...problems.map(problemRow)];
  const { tracks, downloads } = status.jobs;
  el.innerHTML = `
    ${needsLook.length ? section('Needs a look', table(needsLook)) : ''}
    ${section(
      'Queue',
      `<h3 style="margin:0 0 4px;font-size:15px">Unused languages</h3>
      ${languagesRun(tracks?.pass, !!tracks, tracks?.waiting)}
      ${tracks ? `<p class="small muted" style="margin-top:10px">${tracksSoFar(tracks)}</p>` : ''}
      ${downloads ? `<p class="small muted">${downloadsSoFar(downloads)}</p>` : ''}`,
    )}
    ${section(
      'History',
      entries.length ? table(entries.map(entryRow)) : empty('Nothing yet: what Courierr does shows up here.'),
    )}`;
  onClick(el, 'button[data-confirm]', (button) => confirmDeletion(el, button));
  onClick(el, 'button[data-dismiss]', (button) => keepDeleted(el, button));
}

const heldRow = ({ id, names }) =>
  row(
    iconCell(statusIcon('trash', 'error')),
    cell(`<b>${esc(names)}</b>
      <div class="small muted">
        Deleted in Jellyfin, held: many deletions at once. Confirm only if you deleted it.
      </div>`),
    cell(
      `<button class="btn primary" data-confirm="${esc(id)}">Confirm</button>
      <button class="btn" data-dismiss="${esc(id)}">Keep</button>`,
      'num nowrap',
    ),
  );

function problemRow({ level, message }) {
  const kind = level === 'error' ? 'error' : 'warning';
  return row(iconCell(statusIcon(kind, kind)), `<td colspan="2">${esc(message)}</td>`);
}

const entryRow = (e) =>
  row(
    iconCell(kindIcon(e)),
    cell(`<b>${esc(e.subject)}</b><div class="small muted">${esc(e.text)}</div>`),
    `<td class="nowrap muted small" title="${esc(when(e.at))}">${esc(ago(e.at))}</td>`,
  );

function tracksSoFar({ trimmed, freed, next }) {
  const done = trimmed ? `${plural(trimmed, 'file')} cleaned up so far, ${size(freed)} freed.` : 'Nothing removed yet.';
  return next ? `${done} Next run in ${until(next)}.` : done;
}

function downloadsSoFar({ torrents, client, removed, notImported }) {
  const where = `${plural(torrents, 'torrent')} in ${esc(client ?? 'the download client')}`;
  const missing = notImported ? `, <b>${notImported} never imported</b> (Downloads)` : '';
  return `Downloads: ${where}, ${removed} removed so far${missing}.`;
}

async function confirmDeletion(el, button) {
  if (!confirm('Remove it from Radarr/Sonarr (after checking it again)?')) return;
  await withButtonOff(el, button, () =>
    attempt(async () => {
      const { said } = await post('/deletions/confirm', { ids: [button.dataset.confirm] });
      toast(said.join(' ') || 'Checked again: nothing was removed (System → Logs says why).');
    }),
  );
  await redraw(el);
}

async function keepDeleted(el, button) {
  await attempt(async () => {
    await post('/deletions/dismiss', { ids: [button.dataset.dismiss] });
    toast('Kept in Radarr/Sonarr');
  });
  await redraw(el);
}
